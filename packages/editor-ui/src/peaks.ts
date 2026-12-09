/**
 * Waveform peaks of one channel (min/max pairs) with a mip-map pyramid for fast drawing
 * at any zoom level. `parseAudioPeaks` reads the server's peaks files.
 */
export class Peaks {
  /** levels[0] is full resolution; each next level halves the rate. */
  private readonly levels: Int8Array[] = [];
  readonly peaksPerSecond: number;
  /** Largest absolute sample, for normalization (1..127). */
  readonly maxAbs: number;

  /** `maxAbs` overrides the normalization (channels drawn side by side share one). */
  constructor(data: Int8Array, peaksPerSecond: number, maxAbs?: number) {
    this.peaksPerSecond = peaksPerSecond;
    this.levels.push(data);
    let cur = data;
    while (cur.length / 2 > 512) {
      const n = Math.ceil(cur.length / 4);
      const next = new Int8Array(n * 2);
      for (let i = 0; i < n; i++) {
        const a = i * 4;
        const min1 = cur[a]!;
        const max1 = cur[a + 1]!;
        const min2 = a + 2 < cur.length ? cur[a + 2]! : min1;
        const max2 = a + 3 < cur.length ? cur[a + 3]! : max1;
        next[i * 2] = Math.min(min1, min2);
        next[i * 2 + 1] = Math.max(max1, max2);
      }
      this.levels.push(next);
      cur = next;
    }
    this.maxAbs = maxAbs ?? peakAbs(data);
  }

  get durationMs(): number {
    return ((this.levels[0]!.length / 2) / this.peaksPerSecond) * 1000;
  }

  /**
   * Fill `out` (length 2 * columns) with normalized min/max (-1..1) for each pixel column
   * of the time window [startMs, startMs + columns * msPerPx).
   */
  columns(startMs: number, msPerPx: number, columns: number, out: Float32Array): void {
    const peaksPerPx = (msPerPx / 1000) * this.peaksPerSecond;
    let level = 0;
    while (level + 1 < this.levels.length && peaksPerPx / 2 ** (level + 1) >= 1) level++;
    const data = this.levels[level]!;
    const rate = this.peaksPerSecond / 2 ** level;
    const n = data.length / 2;
    const norm = 1 / this.maxAbs;
    for (let c = 0; c < columns; c++) {
      const t0 = startMs + c * msPerPx;
      let i0 = Math.floor((t0 / 1000) * rate);
      let i1 = Math.floor(((t0 + msPerPx) / 1000) * rate);
      if (i1 <= i0) i1 = i0 + 1;
      if (i0 >= n || i1 <= 0) {
        out[c * 2] = 0;
        out[c * 2 + 1] = 0;
        continue;
      }
      i0 = Math.max(0, i0);
      i1 = Math.min(n, i1);
      let lo = 127;
      let hi = -128;
      for (let i = i0; i < i1; i++) {
        const a = data[i * 2]!;
        const b = data[i * 2 + 1]!;
        if (a < lo) lo = a;
        if (b > hi) hi = b;
      }
      out[c * 2] = lo * norm;
      out[c * 2 + 1] = hi * norm;
    }
  }
}

/** Largest absolute value in `data` (at least 1). */
function peakAbs(data: Int8Array): number {
  let m = 1;
  for (let i = 0; i < data.length; i++) {
    const v = Math.abs(data[i]!);
    if (v > m) m = v;
  }
  return m;
}

/** Waveform of a media file: the mix, plus left and right for stereo sources. */
export interface AudioPeaks {
  mix: Peaks;
  /** Null for mono sources (both channels identical). */
  left: Peaks | null;
  right: Peaks | null;
}

/**
 * Parse a server peaks file: `FSE2` (mix, optionally followed by left and right; see
 * packages/server/src/peaks.ts) or the older mono-only `FSEP`.
 */
export function parseAudioPeaks(buf: ArrayBuffer): AudioPeaks {
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const pps = view.getUint32(4, true);
  const count = view.getUint32(8, true);
  if (magic === 'FSEP') return { mix: new Peaks(new Int8Array(buf, 12, count * 2), pps), left: null, right: null };
  if (magic !== 'FSE2') throw new Error('Invalid peaks data');
  const channels = view.getUint32(12, true);
  const block = (i: number) => new Int8Array(buf, 16 + i * count * 2, count * 2);
  const mix = new Peaks(block(0), pps);
  if (channels < 3) return { mix, left: null, right: null };
  const l = block(1);
  const r = block(2);
  // one scale for both channels keeps their loudness comparable
  const norm = Math.max(peakAbs(l), peakAbs(r));
  return { mix, left: new Peaks(l, pps, norm), right: new Peaks(r, pps, norm) };
}
