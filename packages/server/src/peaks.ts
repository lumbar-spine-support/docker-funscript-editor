import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Decode sample rate for peak extraction. */
export const PEAKS_SAMPLE_RATE = 8000;
/** Samples per min/max pair → 250 peaks per second (4 ms resolution). */
export const SAMPLES_PER_PEAK = 32;
export const PEAKS_PER_SECOND = PEAKS_SAMPLE_RATE / SAMPLES_PER_PEAK;

/**
 * Peaks file format (little endian):
 *   bytes 0..3   magic "FSE2"
 *   bytes 4..7   uint32 peaks per second
 *   bytes 8..11  uint32 number of peaks per channel
 *   bytes 12..15 uint32 number of channels: 1 = mix only (mono source), 3 = mix, left, right
 *   bytes 16..   int8 [min, max] pairs, full scale ±127, one block per channel (planar)
 * The mix is (left + right) / 2, the same as ffmpeg's stereo → mono downmix.
 */
export const PEAKS_MAGIC = 'FSE2';
export const PEAKS_HEADER = 16;
/** Bumped whenever the peaks file format changes, so cached files of the old format are not served. */
const PEAKS_CACHE_VERSION = 2;

export class PeaksError extends Error {
  override name = 'PeaksError';
}

/** Growing int8 list of min/max pairs for one channel. */
class PeakList {
  private chunks: Int8Array[] = [];
  private current = new Int8Array(64 * 1024);
  private n = 0;
  min = 0;
  max = 0;

  sample(v: number, first: boolean): void {
    if (first) {
      this.min = v;
      this.max = v;
    } else if (v < this.min) this.min = v;
    else if (v > this.max) this.max = v;
  }

  flush(): void {
    if (this.n + 2 > this.current.length) {
      this.chunks.push(this.current);
      this.current = new Int8Array(this.current.length);
      this.n = 0;
    }
    this.current[this.n++] = this.min >> 8;
    this.current[this.n++] = this.max >> 8;
  }

  get length(): number {
    return this.chunks.reduce((s, c) => s + c.length, 0) + this.n;
  }

  writeTo(out: Buffer, off: number): number {
    for (const c of [...this.chunks, this.current.subarray(0, this.n)]) {
      out.set(new Uint8Array(c.buffer, c.byteOffset, c.length), off);
      off += c.length;
    }
    return off;
  }
}

/**
 * Reduce signed 16-bit PCM (mono, or interleaved stereo) into int8 min/max pairs for the
 * mix and, when the two channels differ, left and right. Streaming-friendly.
 */
export class PeakAccumulator {
  private readonly frameBytes: number;
  private readonly mix = new PeakList();
  private readonly left = new PeakList();
  private readonly right = new PeakList();
  private count = 0; // frames in the current bucket
  private leftover: Buffer | null = null;
  /** Some left sample differed from its right one (a mono source upmixed by ffmpeg never does). */
  private differs = false;

  constructor(private readonly channels: 1 | 2 = 2) {
    this.frameBytes = channels * 2;
  }

  push(buf: Buffer): void {
    if (this.leftover) {
      buf = Buffer.concat([this.leftover, buf]);
      this.leftover = null;
    }
    const fb = this.frameBytes;
    const end = buf.length - (buf.length % fb);
    for (let i = 0; i < end; i += fb) {
      const first = this.count === 0;
      if (this.channels === 1) {
        this.mix.sample(buf.readInt16LE(i), first);
      } else {
        const l = buf.readInt16LE(i);
        const r = buf.readInt16LE(i + 2);
        if (l !== r) this.differs = true;
        this.mix.sample((l + r) >> 1, first);
        this.left.sample(l, first);
        this.right.sample(r, first);
      }
      if (++this.count === SAMPLES_PER_PEAK) this.flushBucket();
    }
    if (end < buf.length) this.leftover = Buffer.from(buf.subarray(end));
  }

  private flushBucket(): void {
    this.mix.flush();
    if (this.channels === 2) {
      this.left.flush();
      this.right.flush();
    }
    this.count = 0;
  }

  finish(): Buffer {
    if (this.count > 0) this.flushBucket();
    const lists = this.differs ? [this.mix, this.left, this.right] : [this.mix];
    const values = this.mix.length;
    const out = Buffer.alloc(PEAKS_HEADER + values * lists.length);
    out.write(PEAKS_MAGIC, 0, 'ascii');
    out.writeUInt32LE(PEAKS_PER_SECOND, 4);
    out.writeUInt32LE(values / 2, 8);
    out.writeUInt32LE(lists.length, 12);
    let off = PEAKS_HEADER;
    for (const l of lists) off = l.writeTo(out, off);
    return out;
  }
}

/** Run ffmpeg, decode as stereo (mono and surround are converted) and compute peaks. Rejects if the file has no audio. */
export function extractPeaks(ffmpegPath: string, file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      '-hide_banner', '-v', 'error', '-nostdin',
      '-i', file,
      '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-ac', '2', '-ar', String(PEAKS_SAMPLE_RATE),
      '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const acc = new PeakAccumulator(2);
    let stderr = '';
    proc.stdout.on('data', (b: Buffer) => acc.push(b));
    proc.stderr.on('data', (b: Buffer) => {
      if (stderr.length < 4000) stderr += b.toString();
    });
    proc.on('error', (err) => {
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      reject(new PeaksError(missing ? `ffmpeg not found (FFMPEG_PATH=${ffmpegPath})` : `ffmpeg failed to start: ${err.message}`));
    });
    proc.on('close', (code, signal) => {
      if (code === 0) return resolve(acc.finish());
      // the last lines say what went wrong; earlier ones are usually per-frame noise
      const detail = stderr.trim().split('\n').slice(-4).join(' | ').slice(-500);
      if (/matches no streams/i.test(detail)) return reject(new PeaksError('the file has no audio track'));
      reject(new PeaksError(`ffmpeg ${signal ? `was killed by ${signal}` : `exited with code ${code}`}${detail ? `: ${detail}` : ''}`));
    });
  });
}

/** Result of `PeaksCache.get` with a wait limit: the peaks, or still being generated. */
export type PeaksResult = { status: 'ready'; peaks: Buffer } | { status: 'processing' };

export interface PeaksLogger {
  info(msg: string): void;
  warn(msg: string): void;
  debug(msg: string): void;
}

const consoleLogger: PeaksLogger = { info: (m) => console.info(m), warn: (m) => console.warn(m), debug: () => {} };

/** Human readable byte size. */
export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** How to fix volume permissions, naming the uid/gid the server runs as. */
export function permissionHint(): string {
  const uid = process.getuid?.() ?? '?';
  const gid = process.getgid?.() ?? '?';
  return `The server runs as uid ${uid} / gid ${gid}: set PUID/PGID to the owner of your volumes (Unraid: PUID=99 PGID=100) or make them writable for that user.`;
}

/** How many failed extractions are remembered (so polling clients get the error, not a retry loop). */
const MAX_FAILURES = 200;

/**
 * Cache of peaks files keyed by path + size + mtime, with in-flight dedupe. Extraction runs
 * in the background independent of the request that started it, so long-running files
 * (large videos on slow storage) can be polled instead of holding one request open for
 * minutes — reverse proxies and browsers tend to give up on those.
 */
export class PeaksCache {
  private inflight = new Map<string, Promise<Buffer>>();
  /** Failed extractions per key; a changed file gets a new key and is tried again. */
  private failures = new Map<string, PeaksError>();
  private warnedWrite = false;

  constructor(
    private readonly cacheDir: string,
    private readonly ffmpegPath: string,
    private readonly log: PeaksLogger = consoleLogger,
  ) {}

  /**
   * Peaks for `file` (`label` is how it is named in logs). Without `waitMs` it waits for the
   * extraction to finish; with it, returns `processing` when not done in time (call again).
   * Rejects with `PeaksError` when extraction failed.
   */
  async get(file: string, opts: { label?: string; waitMs?: number } = {}): Promise<PeaksResult> {
    const label = opts.label ?? file;
    const st = await fs.stat(file);
    const key = createHash('sha1').update(`${PEAKS_CACHE_VERSION}\0${file}\0${st.size}\0${st.mtimeMs}`).digest('hex');
    const cachePath = path.join(this.cacheDir, 'peaks', `${key}.peaks`);
    const failed = this.failures.get(key);
    if (failed) throw failed;
    let p = this.inflight.get(key);
    if (!p) {
      try {
        const cached = await fs.readFile(cachePath);
        this.log.debug(`waveform: ${label} served from cache`);
        return { status: 'ready', peaks: cached };
      } catch {
        /* not cached */
      }
      p = this.inflight.get(key) ?? this.start(key, file, label, st.size, cachePath);
    }
    if (opts.waitMs === undefined) return { status: 'ready', peaks: await p };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), opts.waitMs)));
    try {
      const buf = await Promise.race([p, timeout]);
      return buf ? { status: 'ready', peaks: buf } : { status: 'processing' };
    } finally {
      clearTimeout(timer);
    }
  }

  private start(key: string, file: string, label: string, size: number, cachePath: string): Promise<Buffer> {
    const t0 = performance.now();
    const seconds = () => ((performance.now() - t0) / 1000).toFixed(1);
    this.log.info(`waveform: extracting ${label} (${formatBytes(size)}) with ffmpeg`);
    const p = (async () => {
      let buf: Buffer;
      try {
        buf = await extractPeaks(this.ffmpegPath, file);
      } catch (err) {
        const e = err instanceof PeaksError ? err : new PeaksError((err as Error).message);
        this.log.warn(`waveform: ${label} failed after ${seconds()} s: ${e.message}`);
        if (this.failures.size >= MAX_FAILURES) this.failures.delete(this.failures.keys().next().value!);
        this.failures.set(key, e);
        throw e;
      }
      const audioSeconds = buf.readUInt32LE(8) / PEAKS_PER_SECOND;
      this.log.info(`waveform: ${label} done in ${seconds()} s (${(audioSeconds / 60).toFixed(1)} min of audio)`);
      // caching is best effort: an unwritable cache must not break the waveform
      try {
        await fs.mkdir(path.dirname(cachePath), { recursive: true });
        const tmp = `${cachePath}.${process.pid}.tmp`;
        await fs.writeFile(tmp, buf);
        await fs.rename(tmp, cachePath);
      } catch (err) {
        if (!this.warnedWrite) {
          this.warnedWrite = true;
          this.log.warn(`peaks cache not writable (${(err as Error).message}); waveforms are recomputed on every load. ${permissionHint()}`);
        }
      }
      return buf;
    })().finally(() => this.inflight.delete(key));
    // nobody may be waiting anymore (client gone); the failure is logged and remembered above
    p.catch(() => {});
    this.inflight.set(key, p);
    return p;
  }
}

/** `ffmpeg -version` first line, or null when ffmpeg cannot be run. */
export function ffmpegVersion(ffmpegPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    let out = '';
    const proc = spawn(ffmpegPath, ['-hide_banner', '-version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    proc.stdout.on('data', (b: Buffer) => (out += b.toString()));
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => resolve(code === 0 ? out.split('\n')[0]!.trim() : null));
  });
}
