import { clamp, snapValue, type SnapSettings } from './snap.ts';
import type { Action } from './types.ts';

/**
 * Generated motion patterns inserted at a point.
 *
 * The anchor point is always the first point and an *extreme* of the motion: when it is
 * nearer the top of the range the pattern moves down from it, otherwise up. Generated
 * points are snapped to the grid (times relative to the anchor, so the anchor stays exact).
 */
export type PatternType = 'sine' | 'rectangle' | 'sawtooth' | 'custom';

export interface SinePattern {
  type: 'sine';
  frequencyHz: number;
  amplitude: number;
}

/** Ramp away, hold, ramp back, then rest at the anchor level for `gapMs` (period = up + hold + down + gap). */
export interface RectanglePattern {
  type: 'rectangle';
  amplitude: number;
  rampUpMs: number;
  rampDownMs: number;
  holdMs: number;
  gapMs: number;
}

/** Ramp away in `rampInMs`, back in `rampOutMs` (period = in + out). */
export interface SawtoothPattern {
  type: 'sawtooth';
  amplitude: number;
  rampInMs: number;
  rampOutMs: number;
}

/** User pattern; `points` are relative (first `at` = 0) and shifted to the anchor position. */
export interface CustomPattern {
  type: 'custom';
  points: readonly Action[];
}

export type PatternSpec = SinePattern | RectanglePattern | SawtoothPattern | CustomPattern;

export interface PatternContext {
  /** First point of the pattern (usually the selected point). */
  anchor: Action;
  minPos: number;
  maxPos: number;
  /** Grid: X step is the sampling resolution; when enabled, times and positions snap. */
  snap: SnapSettings;
  /** Number of repetitions (≥ 1). */
  loops: number;
}

/** Length of one loop in ms. */
export function patternPeriodMs(spec: PatternSpec): number {
  switch (spec.type) {
    case 'sine':
      return 1000 / Math.max(1e-6, spec.frequencyHz);
    case 'rectangle':
      return Math.max(0, spec.rampUpMs) + Math.max(0, spec.holdMs) + Math.max(0, spec.rampDownMs) + Math.max(0, spec.gapMs);
    case 'sawtooth':
      return Math.max(0, spec.rampInMs) + Math.max(0, spec.rampOutMs);
    case 'custom':
      return spec.points.length ? spec.points[spec.points.length - 1]!.at - spec.points[0]!.at : 0;
  }
}

/** Direction away from the anchor: down when the anchor is in the upper half. */
export function patternDirection(anchorPos: number, minPos: number, maxPos: number): 1 | -1 {
  return anchorPos > (minPos + maxPos) / 2 ? -1 : 1;
}

/** Normalize points to a custom pattern: sorted, unique times, first at = 0. */
export function toRelativePattern(points: readonly Action[]): Action[] {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const base = sorted[0]?.at ?? 0;
  const byAt = new Map<number, Action>();
  for (const p of sorted) byAt.set(Math.round(p.at - base), { at: Math.round(p.at - base), pos: p.pos });
  return [...byAt.values()];
}

/** Absolute points of the pattern, starting at the anchor, repeated `ctx.loops` times. */
export function generatePattern(spec: PatternSpec, ctx: PatternContext): Action[] {
  const loops = Math.max(1, Math.floor(ctx.loops));
  const period = patternPeriodMs(spec);
  const one = oneLoop(spec, ctx, period);
  if (one.length === 0) return [{ ...ctx.anchor }];
  const rel: Sample[] = [];
  for (let k = 0; k < loops; k++) {
    for (const p of one) rel.push({ at: p.at + k * period, pos: p.pos, key: p.key });
  }
  const { anchor, snap } = ctx;
  const out = new Map<number, Sample>();
  for (const p of rel) {
    const t = snap.enabled ? snapValue(p.at, snap.xGridMs) : p.at;
    const pos = snap.enabled ? snapValue(p.pos, snap.yGrid) : p.pos;
    const at = Math.max(0, Math.round(anchor.at + t));
    // on a collision key points (extremes, corners) beat in-between samples; otherwise the
    // later point wins (e.g. a zero-length ramp becomes a jump)
    if (out.get(at)?.key && !p.key) continue;
    out.set(at, { at, pos: clamp(Math.round(pos), ctx.minPos, ctx.maxPos), key: p.key });
  }
  out.set(Math.max(0, Math.round(anchor.at)), { at: Math.max(0, Math.round(anchor.at)), pos: anchor.pos, key: true });
  return [...out.values()].map(({ at, pos }) => ({ at, pos })).sort((a, b) => a.at - b.at);
}

/** Generated point; `key` marks shape-defining points (extremes, corners). */
interface Sample extends Action {
  key: boolean;
}

/** One loop as points relative to the anchor time (t = 0 … period), unsnapped. */
function oneLoop(spec: PatternSpec, ctx: PatternContext, period: number): Sample[] {
  const a = ctx.anchor.pos;
  const dir = patternDirection(a, ctx.minPos, ctx.maxPos);
  const far = (amplitude: number) => clamp(a + dir * Math.max(0, amplitude), ctx.minPos, ctx.maxPos);
  switch (spec.type) {
    case 'sine': {
      if (!(period > 0)) return [];
      const swing = far(spec.amplitude) - a;
      const step = Math.max(1, ctx.snap.xGridMs);
      const extremes = [0, period / 2, period];
      const times = new Set<number>(extremes);
      for (let t = step; t < period; t += step) times.add(t);
      return [...times].sort((x, y) => x - y).map((t) => ({
        at: t,
        pos: a + swing * (1 - Math.cos((2 * Math.PI * t) / period)) / 2,
        key: extremes.includes(t),
      }));
    }
    case 'rectangle': {
      if (!(period > 0)) return [];
      const top = far(spec.amplitude);
      const up = Math.max(0, spec.rampUpMs);
      const hold = Math.max(0, spec.holdMs);
      const down = Math.max(0, spec.rampDownMs);
      const pts = [{ at: 0, pos: a }, { at: up, pos: top }, { at: up + hold, pos: top }, { at: up + hold + down, pos: a }];
      if (up + hold + down < period) pts.push({ at: period, pos: a });
      return pts.map((p) => ({ ...p, key: true }));
    }
    case 'sawtooth': {
      if (!(period > 0)) return [];
      const inMs = Math.max(0, spec.rampInMs);
      return [{ at: 0, pos: a, key: true }, { at: inMs, pos: far(spec.amplitude), key: true }, { at: period, pos: a, key: true }];
    }
    case 'custom': {
      const pts = toRelativePattern(spec.points);
      if (pts.length === 0) return [];
      const offset = a - pts[0]!.pos;
      return pts.map((p) => ({ at: p.at, pos: p.pos + offset, key: true }));
    }
  }
}
