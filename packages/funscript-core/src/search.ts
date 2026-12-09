import type { Action } from './types.ts';

/** Index of the first action with `at >= t` (actions must be sorted by `at`). */
export function lowerBound(actions: readonly Action[], t: number): number {
  let lo = 0;
  let hi = actions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (actions[mid]!.at < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of the first action with `at > t`. */
export function upperBound(actions: readonly Action[], t: number): number {
  let lo = 0;
  let hi = actions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (actions[mid]!.at <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of action exactly at `t`, or -1. */
export function indexAt(actions: readonly Action[], t: number): number {
  const i = lowerBound(actions, t);
  return i < actions.length && actions[i]!.at === t ? i : -1;
}

/**
 * Index range `[start, end)` of actions to draw for the visible window `[from, to]`,
 * extended by one point on each side so connecting lines reach the edges.
 */
export function visibleRange(actions: readonly Action[], from: number, to: number): [number, number] {
  const start = Math.max(0, lowerBound(actions, from) - 1);
  const end = Math.min(actions.length, upperBound(actions, to) + 1);
  return [start, end];
}

/** Linearly interpolated position at time `t` (clamped to first/last action). NaN if empty. */
export function positionAt(actions: readonly Action[], t: number): number {
  if (actions.length === 0) return Number.NaN;
  const i = lowerBound(actions, t);
  if (i === 0) return actions[0]!.pos;
  if (i >= actions.length) return actions[actions.length - 1]!.pos;
  const b = actions[i]!;
  if (b.at === t) return b.pos;
  const a = actions[i - 1]!;
  return a.pos + ((b.pos - a.pos) * (t - a.at)) / (b.at - a.at);
}

/** Action nearest in time to `t`, or undefined if empty. */
export function nearestAction(actions: readonly Action[], t: number): Action | undefined {
  if (actions.length === 0) return undefined;
  const i = lowerBound(actions, t);
  const after = actions[i];
  const before = actions[i - 1];
  if (!before) return after;
  if (!after) return before;
  return t - before.at <= after.at - t ? before : after;
}
