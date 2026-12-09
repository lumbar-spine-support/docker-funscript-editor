import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MediaInfoResponse } from './api-types.ts';
import { permissionHint, type PeaksLogger } from './peaks.ts';

/** Width of extracted cover thumbnails (px). */
export const COVER_WIDTH = 320;
/** ffmpeg runs at a time: a flattened listing can ask for hundreds of files at once. */
const MAX_JOBS = 2;
/** In-memory entries (the disk cache keeps everything). */
const MAX_MEMORY = 2000;

/** What one `ffmpeg -i <file> -f ffmetadata -` run tells about a file. */
export interface ProbeResult {
  title: string | null;
  artist: string | null;
  /** Seconds, or null when unknown. */
  duration: number | null;
  /** Input stream index of embedded cover art, or null. */
  attachedPic: number | null;
  /** Has a real video stream (not just cover art). */
  hasVideo: boolean;
}

/** Global tags of an ffmetadata file (`;FFMETADATA1` + `key=value`, `\` escapes `=;#\` and newlines). */
export function parseFfmetadata(text: string): Map<string, string> {
  const tags = new Map<string, string>();
  let line = '';
  const lines: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\' && i + 1 < text.length) {
      line += `\\${text[++i]}`;
      continue;
    }
    if (c === '\n') {
      lines.push(line);
      line = '';
    } else if (c !== '\r') line += c;
  }
  lines.push(line);
  for (const raw of lines) {
    if (raw.startsWith('[')) break; // stream / chapter sections follow the global ones
    if (!raw || raw.startsWith(';') || raw.startsWith('#')) continue;
    let key = '';
    let value = '';
    let inValue = false;
    for (let i = 0; i < raw.length; i++) {
      let c = raw[i]!;
      const escaped = c === '\\';
      if (escaped) c = raw[++i] ?? '';
      if (!inValue && c === '=' && !escaped) {
        inValue = true;
        continue;
      }
      if (inValue) value += c;
      else key += c;
    }
    if (inValue && key) tags.set(key.toLowerCase(), value.trim());
  }
  return tags;
}

/** Combine ffmetadata (stdout) and ffmpeg's input description (stderr). */
export function parseProbe(stdout: string, stderr: string): ProbeResult {
  const tags = parseFfmetadata(stdout);
  const tag = (...keys: string[]) => {
    for (const k of keys) {
      const v = tags.get(k);
      if (v) return v;
    }
    return null;
  };
  const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr);
  const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null;
  let attachedPic: number | null = null;
  let hasVideo = false;
  for (const m of stderr.matchAll(/Stream #0:(\d+)[^\n]*?: Video:([^\n]*)/g)) {
    if (/\(attached pic\)/.test(m[2]!)) attachedPic ??= Number(m[1]);
    else hasVideo = true;
  }
  return { title: tag('title'), artist: tag('artist', 'album_artist', 'performer', 'composer'), duration, attachedPic, hasVideo };
}

function run(ffmpegPath: string, args: string[]): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    proc.stdout.on('data', (b: Buffer) => out.push(b));
    proc.stderr.on('data', (b: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += b.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr }));
  });
}

/** Read tags, duration and streams of a media file. */
export async function probeMedia(ffmpegPath: string, file: string): Promise<ProbeResult> {
  const r = await run(ffmpegPath, ['-hide_banner', '-nostdin', '-i', file, '-f', 'ffmetadata', 'pipe:1']);
  return parseProbe(r.code === 0 ? r.stdout.toString('utf8') : '', r.stderr);
}

/** JPEG thumbnail: embedded cover art, else a video frame at 10% of the duration. Null if none. */
export async function extractCover(ffmpegPath: string, file: string, probe: ProbeResult): Promise<Buffer | null> {
  if (probe.attachedPic === null && !probe.hasVideo) return null;
  const grab = async (seek: number) => {
    const r = await run(ffmpegPath, [
      '-hide_banner', '-v', 'error', '-nostdin',
      ...(seek > 0 ? ['-ss', seek.toFixed(2)] : []),
      '-i', file,
      '-map', probe.attachedPic !== null ? `0:${probe.attachedPic}` : '0:v:0',
      '-frames:v', '1', '-an', '-sn', '-dn',
      '-vf', `scale=w='min(${COVER_WIDTH},iw)':h=-2`,
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', 'pipe:1',
    ]);
    return r.code === 0 && r.stdout.length > 0 ? r.stdout : null;
  };
  const seek = probe.attachedPic === null && probe.duration ? Math.min(probe.duration * 0.1, 300) : 0;
  return (await grab(seek)) ?? (seek > 0 ? grab(0) : null);
}

interface Entry {
  info: MediaInfoResponse;
  coverPath: string | null;
  /** Cover kept in memory when the cache folder is not writable. */
  coverData?: Buffer;
}

/**
 * Media tags, duration and cover thumbnail per file version (path + size + mtime), cached in
 * `<cacheDir>/mediainfo`. ffmpeg runs are deduped and limited to a few at a time.
 */
export class MediaInfoCache {
  private memory = new Map<string, Promise<Entry>>();
  private running = 0;
  private waiting: (() => void)[] = [];
  private warned = new Set<string>();

  constructor(
    private readonly cacheDir: string,
    private readonly ffmpegPath: string,
    private readonly log: PeaksLogger,
  ) {}

  async info(file: string, label: string): Promise<MediaInfoResponse> {
    return (await this.entry(file, label)).info;
  }

  /** Cover JPEG of the file's current version, or null. */
  async cover(file: string, label: string): Promise<Buffer | null> {
    const e = await this.entry(file, label);
    if (e.coverData) return e.coverData;
    return e.coverPath ? fs.readFile(e.coverPath).catch(() => null) : null;
  }

  private async entry(file: string, label: string): Promise<Entry> {
    const st = await fs.stat(file);
    const key = createHash('sha1').update(`${file}\0${st.size}\0${st.mtimeMs}`).digest('hex');
    let p = this.memory.get(key);
    if (!p) {
      if (this.memory.size >= MAX_MEMORY) this.memory.delete(this.memory.keys().next().value!);
      p = this.load(key, file, label);
      this.memory.set(key, p);
      // errors (ffmpeg missing) are not remembered: retry on the next request
      p.catch(() => this.memory.delete(key));
    }
    return p;
  }

  private async load(key: string, file: string, label: string): Promise<Entry> {
    const dir = path.join(this.cacheDir, 'mediainfo');
    const jsonPath = path.join(dir, `${key}.json`);
    const coverPath = path.join(dir, `${key}.jpg`);
    try {
      const info = JSON.parse(await fs.readFile(jsonPath, 'utf8')) as MediaInfoResponse;
      return { info, coverPath: info.cover ? coverPath : null };
    } catch {
      /* not cached */
    }
    await this.acquire();
    let probe: ProbeResult;
    let cover: Buffer | null;
    try {
      const t0 = performance.now();
      try {
        probe = await probeMedia(this.ffmpegPath, file);
        cover = await extractCover(this.ffmpegPath, file, probe);
      } catch (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        const msg = missing ? `ffmpeg not found (FFMPEG_PATH=${this.ffmpegPath})` : (err as Error).message;
        this.warnOnce(msg, `media info: ${msg}`);
        throw new Error(msg);
      }
      this.log.debug(`media info: ${label} read in ${Math.round(performance.now() - t0)} ms`);
    } finally {
      this.release();
    }
    const info: MediaInfoResponse = { title: probe.title, artist: probe.artist, duration: probe.duration, cover: cover ? key.slice(0, 12) : null };
    try {
      await fs.mkdir(dir, { recursive: true });
      if (cover) await atomicWriteFile(coverPath, cover);
      await atomicWriteFile(jsonPath, JSON.stringify(info));
    } catch (err) {
      this.warnOnce('write', `media info cache not writable (${(err as Error).message}); covers are re-extracted after restarts. ${permissionHint()}`);
      // still serve the cover from memory for this process
      return { info, coverPath: null, ...(cover ? { coverData: cover } : {}) };
    }
    return { info, coverPath: cover ? coverPath : null };
  }

  private warnOnce(id: string, msg: string): void {
    if (this.warned.has(id)) return;
    this.warned.add(id);
    this.log.warn(msg);
  }

  private async acquire(): Promise<void> {
    if (this.running < MAX_JOBS) {
      this.running++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}

async function atomicWriteFile(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}
