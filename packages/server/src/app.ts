import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { DEFAULT_SUFFIX_DELIMITER, FunscriptParseError, groupByMedia, isFunscript, isValidDelimiter, parseFunscript } from '@fse/funscript-core';
import type { BrowseMedia, BrowseResponse, MediaInfoResponse, PatternsResponse, SavedPattern, TrickplayResolution, TrickplayResponse } from './api-types.ts';
import type { ServerConfig } from './config.ts';
import { PathError, normalizeRel, resolveInside, toRel } from './paths.ts';
import { MediaInfoCache } from './media-info.ts';
import { PeaksCache, PeaksError } from './peaks.ts';

type PathQuery = { Querystring: { path?: string } };

/** Jellyfin stores trickplay images in `<media name without extension>.trickplay/`. */
const TRICKPLAY_SUFFIX = '.trickplay';

/** Upper bound on folders visited by a recursive (flattened) browse. */
const MAX_RECURSIVE_DIRS = 5000;
/** Folders scanned at once by a recursive browse. */
const RECURSIVE_BATCH = 16;

/** How long `/api/peaks` waits for a running extraction before answering 202 (client polls). */
const PEAKS_WAIT_MS = 15_000;

/** Error message of a failed request, for its log line. */
const failures = new WeakMap<FastifyRequest, string>();

export async function buildApp(config: ServerConfig, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ? { level: config.logLevel ?? 'info' } : false,
    // Fastify's own two lines per request are replaced by one concise line (onResponse below)
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 64 * 1024 * 1024,
  });
  const peaks = new PeaksCache(config.cacheDir, config.ffmpegPath, {
    info: (m) => app.log.info(m),
    warn: (m) => app.log.warn(m),
    debug: (m) => app.log.debug(m),
  });
  const mediaInfo = new MediaInfoCache(config.cacheDir, config.ffmpegPath, {
    info: (m) => app.log.info(m),
    warn: (m) => app.log.warn(m),
    debug: (m) => app.log.debug(m),
  });

  // One line per request: "PUT /api/funscript clip.funscript → 204 (12 ms)". Media streaming
  // (many range requests), static files and health checks only at debug level.
  app.addHook('onResponse', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    const status = reply.statusCode;
    const query = req.query as { path?: unknown } | undefined;
    const target = typeof query?.path === 'string' ? ` ${query.path || '/'}` : '';
    const error = failures.get(req);
    const line = `${req.method} ${url}${target} → ${status} (${Math.round(reply.elapsedTime)} ms)${error ? `: ${error}` : ''}`;
    // a video without Jellyfin trickplay images and waveform polling (202) are routine
    const routine = ((url === '/api/trickplay' || url === '/api/cover') && status === 404) || (url === '/api/peaks' && status === 202);
    const quiet = routine || !url.startsWith('/api/') || url === '/api/media' || url === '/api/health' || url === '/api/mediainfo' || url === '/api/cover';
    if (status >= 500) req.log.error(line);
    else if (status >= 400 && !routine) req.log.warn(line);
    else if (quiet) req.log.debug(line);
    else req.log.info(line);
  });

  if (config.auth) {
    const expected = Buffer.from(`Basic ${Buffer.from(`${config.auth.user}:${config.auth.pass}`).toString('base64')}`);
    app.addHook('onRequest', async (req, reply) => {
      const got = Buffer.from(req.headers.authorization ?? '');
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
        reply.header('WWW-Authenticate', 'Basic realm="Funscript Editor", charset="UTF-8"');
        return reply.code(401).send({ error: 'unauthorized' });
      }
    });
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    failures.set(reply.request, err.message);
    if (err instanceof PathError) return reply.code(err.statusCode).send({ error: err.message });
    if (err instanceof FunscriptParseError) return reply.code(422).send({ error: err.message });
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) reply.request.log.error({ err }, `${reply.request.method} ${reply.request.url} failed: ${err.message}`);
    return reply.code(status).send({ error: err.message });
  });

  // gzip JSON / text responses (funscripts are often several MB). Media is not compressible by
  // type, so Range streaming is untouched; brotli is skipped (too slow at its default level).
  await app.register(fastifyCompress, { encodings: ['gzip', 'deflate'], threshold: 1024 });

  // Funscripts are posted as raw text so the exact bytes are written.
  app.addContentTypeParser(['text/plain', 'application/json'], { parseAs: 'string' }, (_req, body, done) => done(null, body));

  // Media streaming with Range support via @fastify/static (no route registered: serve=false).
  await app.register(fastifyStatic, { root: config.mediaRoot, serve: false, acceptRanges: true, decorateReply: true });

  if (config.publicDir) {
    await app.register(async (scope) => {
      await scope.register(fastifyStatic, { root: config.publicDir!, decorateReply: false, index: 'index.html' });
    });
  }

  app.get('/api/health', async () => ({ ok: true }));

  /** One directory: sub-directory names and media groups (with sizes). */
  const scanDir = async (dir: string, delimiter: string): Promise<{ dirs: string[]; media: BrowseMedia[] }> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const visible = entries.filter((e) => !e.name.startsWith('.'));
    // follow symlinks to classify them (escapes are still blocked when accessed)
    const typed = await Promise.all(visible.map(async (e) => {
      if (!e.isSymbolicLink()) return { name: e.name, dir: e.isDirectory(), file: e.isFile() };
      const s = await fs.stat(path.join(dir, e.name)).catch(() => null);
      return { name: e.name, dir: !!s?.isDirectory(), file: !!s?.isFile() };
    }));
    // Jellyfin trickplay folders belong to their video; they are shown in the timeline instead
    const dirs = typed.filter((e) => e.dir && !e.name.endsWith(TRICKPLAY_SUFFIX)).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    const files = typed.filter((e) => e.file).map((e) => e.name);
    const media = await Promise.all(groupByMedia(files, delimiter).map(async (g) => ({
      ...g,
      size: g.media ? (await fs.stat(path.join(dir, g.media)).catch(() => null))?.size ?? null : null,
    })));
    return { dirs, media };
  };

  app.get<{ Querystring: { path?: string; delimiter?: string; recursive?: string } }>('/api/browse', async (req): Promise<BrowseResponse> => {
    const delimiter = req.query.delimiter ?? DEFAULT_SUFFIX_DELIMITER;
    if (!isValidDelimiter(delimiter)) throw new PathError('invalid suffix delimiter', 400);
    const dir = await resolveInside(config.mediaRoot, req.query.path);
    const st = await fs.stat(dir);
    if (!st.isDirectory()) throw new PathError('not a directory');
    const realRoot = await fs.realpath(config.mediaRoot);
    const rel = toRel(realRoot, dir);
    if (req.query.recursive !== '1' && req.query.recursive !== 'true') {
      return { path: rel, ...(await scanDir(dir, delimiter)) };
    }
    // Flattened: every media group below `dir`, each tagged with its folder (relative to
    // the media root). Hidden folders, symlinks leaving the media root and loops are skipped.
    const media: BrowseMedia[] = [];
    const seen = new Set<string>();
    const queue: { abs: string; rel: string }[] = [{ abs: dir, rel }];
    let truncated = false;
    // folders are scanned in parallel batches: on network storage each one is a few round trips
    while (queue.length && !truncated) {
      const batch = queue.splice(0, RECURSIVE_BATCH);
      const reals = await Promise.all(batch.map((cur) => fs.realpath(cur.abs).catch(() => null)));
      const todo: typeof batch = [];
      batch.forEach((cur, i) => {
        const real = reals[i];
        if (truncated || !real || seen.has(real) || !(real === realRoot || real.startsWith(realRoot + path.sep))) return;
        seen.add(real);
        if (seen.size > MAX_RECURSIVE_DIRS) truncated = true;
        else todo.push(cur);
      });
      const scans = await Promise.all(todo.map((cur) => scanDir(cur.abs, delimiter).catch(() => null)));
      todo.forEach((cur, i) => {
        const scan = scans[i];
        if (!scan) return;
        for (const m of scan.media) media.push({ ...m, dir: cur.rel });
        for (const d of scan.dirs) queue.push({ abs: path.join(cur.abs, d), rel: cur.rel ? `${cur.rel}/${d}` : d });
      });
    }
    media.sort((a, b) => (a.media ?? a.base).localeCompare(b.media ?? b.base) || (a.dir ?? '').localeCompare(b.dir ?? ''));
    return { path: rel, dirs: [], media, ...(truncated ? { truncated: true } : {}) };
  });

  app.get<PathQuery>('/api/trickplay', async (req, reply) => {
    const rel = normalizeRel(req.query.path);
    const ext = path.posix.extname(rel);
    const relDir = `${ext ? rel.slice(0, -ext.length) : rel}${TRICKPLAY_SUFFIX}`;
    const dir = await resolveInside(config.mediaRoot, relDir).catch(() => null);
    const entries = dir ? await fs.readdir(dir, { withFileTypes: true }).catch(() => null) : null;
    if (!entries) return reply.code(404).send({ error: 'no trickplay images' });
    const resolutions: TrickplayResolution[] = [];
    for (const e of entries) {
      const m = /^(\d+) - (\d+)x(\d+)$/.exec(e.name);
      if (!m || !(e.isDirectory() || e.isSymbolicLink())) continue;
      const sub = await resolveInside(config.mediaRoot, `${relDir}/${e.name}`).catch(() => null);
      const files = sub ? await fs.readdir(sub).catch(() => []) : [];
      // tiles are 0.jpg … n.jpg; count the contiguous run so a gap never yields broken images
      const have = new Set(files.filter((f) => /^\d+\.jpg$/i.test(f)).map((f) => Number.parseInt(f, 10)));
      let tiles = 0;
      while (have.has(tiles)) tiles++;
      if (tiles === 0) continue;
      resolutions.push({ dir: `${relDir}/${e.name}`, width: Number(m[1]), tileWidth: Number(m[2]), tileHeight: Number(m[3]), tiles });
    }
    if (resolutions.length === 0) return reply.code(404).send({ error: 'no trickplay images' });
    resolutions.sort((a, b) => a.width - b.width);
    return { resolutions } satisfies TrickplayResponse;
  });

  const patternsFile = path.join(config.cacheDir, 'patterns.json');

  app.get('/api/patterns', async (): Promise<PatternsResponse> => {
    try {
      return { patterns: parsePatterns(JSON.parse(await fs.readFile(patternsFile, 'utf8'))) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { patterns: [] };
      throw err;
    }
  });

  app.put<{ Body: string }>('/api/patterns', async (req, reply) => {
    let body: unknown;
    try {
      body = JSON.parse(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    } catch {
      return reply.code(400).send({ error: 'invalid JSON' });
    }
    let patterns: SavedPattern[];
    try {
      patterns = parsePatterns(body);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    await fs.mkdir(config.cacheDir, { recursive: true });
    await atomicWrite(patternsFile, `${JSON.stringify({ patterns } satisfies PatternsResponse, null, 1)}\n`);
    return reply.code(204).send();
  });

  app.get<PathQuery>('/api/media', async (req, reply) => {
    const file = await resolveInside(config.mediaRoot, req.query.path);
    const realRoot = await fs.realpath(config.mediaRoot);
    return reply.sendFile(toRel(realRoot, file), realRoot, { cacheControl: false });
  });

  // 200: peaks; 202: still extracting in the background, ask again (Retry-After);
  // 422: extraction failed (message says why, also logged).
  app.get<PathQuery & { Querystring: { wait?: string } }>('/api/peaks', async (req, reply) => {
    const file = await resolveInside(config.mediaRoot, req.query.path);
    const waitMs = req.query.wait === undefined ? PEAKS_WAIT_MS : Math.min(PEAKS_WAIT_MS, Math.max(0, Number(req.query.wait) || 0));
    try {
      const res = await peaks.get(file, { label: normalizeRel(req.query.path), waitMs });
      if (res.status === 'processing') return reply.code(202).header('Retry-After', '2').send({ status: 'processing' });
      return reply.type('application/octet-stream').header('Cache-Control', 'private, max-age=3600').send(res.peaks);
    } catch (err) {
      if (err instanceof PeaksError) {
        failures.set(req, err.message);
        return reply.code(422).send({ error: err.message });
      }
      throw err;
    }
  });

  // Title / artist / duration of a media file and whether it has a cover thumbnail.
  app.get<PathQuery>('/api/mediainfo', async (req, reply) => {
    const file = await resolveInside(config.mediaRoot, req.query.path);
    if (!(await fs.stat(file)).isFile()) throw new PathError('not a file');
    try {
      const info = await mediaInfo.info(file, normalizeRel(req.query.path));
      return reply.header('Cache-Control', 'private, no-cache').send(info satisfies MediaInfoResponse);
    } catch (err) {
      failures.set(req, (err as Error).message);
      return reply.code(422).send({ error: (err as Error).message });
    }
  });

  // Cover thumbnail (JPEG); `v` is the version from /api/mediainfo, so it can be cached for good.
  app.get<PathQuery & { Querystring: { v?: string } }>('/api/cover', async (req, reply) => {
    const file = await resolveInside(config.mediaRoot, req.query.path);
    if (!(await fs.stat(file)).isFile()) throw new PathError('not a file');
    const jpeg = await mediaInfo.cover(file, normalizeRel(req.query.path)).catch(() => null);
    if (!jpeg) return reply.code(404).send({ error: 'no cover' });
    return reply.type('image/jpeg').header('Cache-Control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, no-cache').send(jpeg);
  });

  app.get<PathQuery>('/api/funscript', async (req, reply) => {
    const file = await resolveFunscript(config, req.query.path, true);
    const text = await fs.readFile(file, 'utf8');
    return reply.type('application/json; charset=utf-8').send(text);
  });

  app.put<PathQuery & { Body: string }>('/api/funscript', async (req, reply) => {
    const file = await resolveFunscript(config, req.query.path, false);
    const text = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    parseFunscript(text); // validate before touching the disk
    if (config.backups) await fs.copyFile(file, `${file}.bak`).catch(ignoreEnoent);
    await atomicWrite(file, text);
    return reply.code(204).send();
  });

  app.delete<PathQuery>('/api/funscript', async (req, reply) => {
    const file = await resolveFunscript(config, req.query.path, true);
    if (config.backups) await fs.rename(file, `${file}.bak`);
    else await fs.unlink(file);
    return reply.code(204).send();
  });

  return app;
}

async function resolveFunscript(config: ServerConfig, rel: unknown, mustExist: boolean): Promise<string> {
  const clean = normalizeRel(rel);
  if (!isFunscript(clean)) throw new PathError('only .funscript files can be accessed here');
  return resolveInside(config.mediaRoot, clean, { mustExist });
}

/** Validate a pattern catalogue (`{ patterns: [...] }`); throws with a message on bad input. */
function parsePatterns(body: unknown): SavedPattern[] {
  const list = (body as { patterns?: unknown } | null)?.patterns;
  if (!Array.isArray(list)) throw new Error('expected { patterns: [...] }');
  if (list.length > 1000) throw new Error('too many patterns (max 1000)');
  const names = new Set<string>();
  return list.map((p: unknown, i) => {
    const o = p as { name?: unknown; points?: unknown } | null;
    const name = typeof o?.name === 'string' ? o.name.trim() : '';
    if (!name || name.length > 100) throw new Error(`pattern ${i}: name must be 1-100 characters`);
    if (names.has(name)) throw new Error(`duplicate pattern name "${name}"`);
    names.add(name);
    if (!Array.isArray(o!.points) || o!.points.length > 10000) throw new Error(`pattern "${name}": points must be an array (max 10000)`);
    const points = o!.points.map((q: unknown) => {
      const a = q as { at?: unknown; pos?: unknown } | null;
      if (typeof a?.at !== 'number' || typeof a.pos !== 'number' || !Number.isFinite(a.at) || !Number.isFinite(a.pos)) {
        throw new Error(`pattern "${name}": points need numeric at/pos`);
      }
      return { at: a.at, pos: a.pos };
    });
    return { name, points };
  });
}

async function atomicWrite(file: string, text: string): Promise<void> {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

function ignoreEnoent(err: NodeJS.ErrnoException): void {
  if (err.code !== 'ENOENT') throw err;
}

export type { FastifyReply, FastifyRequest };
