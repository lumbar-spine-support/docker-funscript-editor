import type { Action } from './types.ts';
import { segmentSpeed } from './velocity.ts';

/**
 * Per pixel column summary of a polyline (M4 aggregation: first, last, min and max
 * position of the points in each column). Drawing these four values per column
 * reproduces the full-resolution line pixel-exactly, so a zoomed-out timeline costs
 * O(columns) canvas work instead of O(points).
 */
export class ColumnAggregate {
  /** Points per column; 0 = no point in that column. */
  count: Uint32Array;
  first: Float32Array;
  last: Float32Array;
  min: Float32Array;
  max: Float32Array;
  /**
   * Mean speed (units/s) of the segments ending in the column, including the one
   * entering it: a column summarises many segments, the mean shows their typical colour.
   */
  speed: Float32Array;
  /** Number of columns in use (the arrays may be larger, they are reused). */
  columns = 0;

  constructor(columns = 0) {
    this.count = new Uint32Array(columns);
    this.first = new Float32Array(columns);
    this.last = new Float32Array(columns);
    this.min = new Float32Array(columns);
    this.max = new Float32Array(columns);
    this.speed = new Float32Array(columns);
  }

  private ensure(columns: number): void {
    if (this.count.length >= columns) return;
    const n = Math.max(columns, Math.ceil(this.count.length * 1.5));
    this.count = new Uint32Array(n);
    this.first = new Float32Array(n);
    this.last = new Float32Array(n);
    this.min = new Float32Array(n);
    this.max = new Float32Array(n);
    this.speed = new Float32Array(n);
  }

  /**
   * Aggregate `actions[s..e)` into `columns` columns of `msPerPx` starting at `startMs`.
   * Column of a point: `floor((at - startMs) / msPerPx)`. Points outside
   * `[0, columns)` are skipped (callers draw the off-screen neighbours themselves), but
   * the segment from an off-screen point into the first column still counts for `speed`.
   */
  update(actions: readonly Action[], s: number, e: number, startMs: number, msPerPx: number, columns: number): this {
    const cols = Math.max(0, Math.ceil(columns));
    this.ensure(cols);
    this.columns = cols;
    const { count, first, last, min, max, speed } = this;
    count.fill(0, 0, cols);
    speed.fill(0, 0, cols);
    const inv = 1 / msPerPx;
    let segs = 0;
    let prevCol = -1;
    for (let i = s; i < e; i++) {
      const a = actions[i]!;
      const c = Math.floor((a.at - startMs) * inv);
      if (c < 0 || c >= cols) continue;
      const p = a.pos;
      if (count[c] === 0) {
        first[c] = p;
        min[c] = p;
        max[c] = p;
      } else {
        if (p < min[c]!) min[c] = p;
        if (p > max[c]!) max[c] = p;
      }
      last[c] = p;
      count[c]!++;
      if (c !== prevCol) {
        if (prevCol >= 0 && segs > 0) speed[prevCol] = speed[prevCol]! / segs;
        prevCol = c;
        segs = 0;
      }
      if (i > 0) {
        speed[c] = speed[c]! + segmentSpeed(actions[i - 1]!, a);
        segs++;
      }
    }
    if (prevCol >= 0 && segs > 0) speed[prevCol] = speed[prevCol]! / segs;
    return this;
  }
}
