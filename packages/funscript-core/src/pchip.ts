import type { Action } from './types.ts';

/**
 * Fritsch–Carlson monotone piecewise cubic Hermite interpolation (PCHIP), the same
 * scheme as MATLAB/SciPy `pchip`. Never overshoots between knots, which keeps
 * strokes inside [0, range].
 */
export class Pchip {
  readonly xs: number[];
  readonly ys: number[];
  readonly ds: number[];

  constructor(xs: readonly number[], ys: readonly number[]) {
    if (xs.length !== ys.length) throw new Error('xs and ys must have the same length');
    if (xs.length < 2) throw new Error('PCHIP needs at least 2 knots');
    for (let i = 1; i < xs.length; i++) {
      if (!(xs[i]! > xs[i - 1]!)) throw new Error('xs must be strictly increasing');
    }
    this.xs = [...xs];
    this.ys = [...ys];
    this.ds = pchipSlopes(this.xs, this.ys);
  }

  eval(x: number): number {
    const { xs, ys, ds } = this;
    const n = xs.length;
    if (x <= xs[0]!) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (xs[mid]! <= x) lo = mid;
      else hi = mid;
    }
    const h = xs[hi]! - xs[lo]!;
    const t = (x - xs[lo]!) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    return h00 * ys[lo]! + h10 * h * ds[lo]! + h01 * ys[hi]! + h11 * h * ds[hi]!;
  }
}

export function pchipSlopes(xs: readonly number[], ys: readonly number[]): number[] {
  const n = xs.length;
  const h: number[] = [];
  const delta: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(xs[i + 1]! - xs[i]!);
    delta.push((ys[i + 1]! - ys[i]!) / h[i]!);
  }
  const d = new Array<number>(n).fill(0);
  if (n === 2) {
    d[0] = d[1] = delta[0]!;
    return d;
  }
  for (let k = 1; k < n - 1; k++) {
    const d0 = delta[k - 1]!;
    const d1 = delta[k]!;
    if (d0 === 0 || d1 === 0 || Math.sign(d0) !== Math.sign(d1)) {
      d[k] = 0;
    } else {
      const w1 = 2 * h[k]! + h[k - 1]!;
      const w2 = h[k]! + 2 * h[k - 1]!;
      d[k] = (w1 + w2) / (w1 / d0 + w2 / d1);
    }
  }
  d[0] = endSlope(h[0]!, h[1]!, delta[0]!, delta[1]!);
  d[n - 1] = endSlope(h[n - 2]!, h[n - 3]!, delta[n - 2]!, delta[n - 3]!);
  return d;
}

/** Shape-preserving three-point end condition (as in SciPy). */
function endSlope(h0: number, h1: number, m0: number, m1: number): number {
  let d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
  if (Math.sign(d) !== Math.sign(m0)) d = 0;
  else if (Math.sign(m0) !== Math.sign(m1) && Math.abs(d) > Math.abs(3 * m0)) d = 3 * m0;
  return d;
}

/**
 * Ramer–Douglas–Peucker simplification using *vertical* deviation (pos units),
 * which is the meaningful error for a time series. Always keeps first and last.
 */
export function simplifyRdp(points: readonly Action[], epsilon: number): Action[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = points[s]!;
    const b = points[e]!;
    let maxDev = -1;
    let maxIdx = -1;
    for (let i = s + 1; i < e; i++) {
      const p = points[i]!;
      const lin = a.pos + ((b.pos - a.pos) * (p.at - a.at)) / (b.at - a.at);
      const dev = Math.abs(p.pos - lin);
      if (dev > maxDev) {
        maxDev = dev;
        maxIdx = i;
      }
    }
    if (maxIdx >= 0 && maxDev > epsilon) {
      keep[maxIdx] = 1;
      stack.push([s, maxIdx], [maxIdx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

export interface CleanOptions {
  /** RDP tolerance in pos units; points deviating less than this get smoothed away. */
  epsilon: number;
  /** Max position for clamping. */
  maxPos: number;
  /** Min position for clamping (default 0). */
  minPos?: number | undefined;
  /**
   * If set, the original timestamps are snapped to this grid (ms); duplicates collapse.
   * Point density stays roughly the same as the input.
   */
  resampleGridMs?: number | undefined;
}

export const DEFAULT_CLEAN: Omit<CleanOptions, 'maxPos' | 'minPos'> = { epsilon: 3 };

/**
 * Best-fit clean of a contiguous span of actions.
 *
 * 1. Simplify the span with RDP (`epsilon`) to find the significant knots.
 * 2. Fit a PCHIP through those knots, *including* the nearest neighbour outside the span
 *    on each side, so the curve's slope at the span edges stays consistent with the
 *    surrounding sections.
 * 3. Resample at the original timestamps (optionally snapped to a grid) and return the
 *    replacement points. Span endpoints keep their exact time.
 *
 * `span` must be sorted and contain at least 2 points.
 */
export function cleanSpan(
  span: readonly Action[],
  before: Action | undefined,
  after: Action | undefined,
  opts: CleanOptions,
): Action[] {
  if (span.length < 2) return span.map((a) => ({ ...a }));
  const knots = simplifyRdp(span, opts.epsilon);
  const all = [...(before ? [before] : []), ...knots, ...(after ? [after] : [])];
  const spline = new Pchip(all.map((a) => a.at), all.map((a) => a.pos));
  const first = span[0]!.at;
  const last = span[span.length - 1]!.at;
  let times: number[];
  if (opts.resampleGridMs && opts.resampleGridMs > 0) {
    const g = opts.resampleGridMs;
    const set = new Set<number>([first, last]);
    for (let i = 1; i < span.length - 1; i++) {
      const t = Math.round(span[i]!.at / g) * g;
      if (t > first && t < last) set.add(t);
    }
    times = [...set].sort((a, b) => a - b);
  } else {
    times = span.map((a) => a.at);
  }
  return times.map((at) => ({
    at,
    pos: Math.min(opts.maxPos, Math.max(opts.minPos ?? 0, Math.round(spline.eval(at)))),
  }));
}
