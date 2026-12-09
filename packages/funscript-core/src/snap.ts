import { lowerBound } from './search.ts';
import type { Action } from './types.ts';

export interface GridOption {
  value: number;
  label: string;
}

/** X grid sizes in ms, KiCad-style 1-2-5 progression. */
export const X_GRID_OPTIONS: readonly GridOption[] = [
  1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000,
].map((ms) => ({ value: ms, label: ms < 1000 ? `${ms} ms` : `${ms / 1000} s` }));

export const Y_GRID_OPTIONS: readonly GridOption[] = [1, 5, 10, 25].map((v) => ({ value: v, label: String(v) }));

export interface SnapSettings {
  enabled: boolean;
  xGridMs: number;
  yGrid: number;
}

export const DEFAULT_SNAP: SnapSettings = { enabled: true, xGridMs: 50, yGrid: 5 };

export function snapValue(v: number, grid: number): number {
  if (!(grid > 0)) return v;
  return Math.round(v / grid) * grid;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Snap (if enabled) and clamp a point to the editable area. Time is always integer ms. */
export function snapPoint(at: number, pos: number, snap: SnapSettings, maxPos: number, minPos = 0): Action {
  const sAt = snap.enabled ? snapValue(at, snap.xGridMs) : at;
  const sPos = snap.enabled ? snapValue(pos, snap.yGrid) : pos;
  return { at: Math.max(0, Math.round(sAt)), pos: clamp(Math.round(sPos), minPos, maxPos) };
}

/**
 * Compute the drag delta so that the `master` point lands on the (snapped) target.
 * All other selected points move by the same delta.
 */
export function masterDelta(
  master: Action,
  targetAt: number,
  targetPos: number,
  snap: SnapSettings,
  maxPos: number,
  minPos = 0,
): { dAt: number; dPos: number } {
  const p = snapPoint(targetAt, targetPos, snap, maxPos, minPos);
  return { dAt: p.at - master.at, dPos: p.pos - master.pos };
}

/** A funscript that dragged points can align to; `skip` holds times of points that move themselves. */
export interface AlignTrack {
  id: string;
  actions: readonly Action[];
  skip?: ReadonlySet<number>;
}

/**
 * Align a drag in time to points of other funscripts. `moving` maps track id → times of the
 * dragged points, `rawDAt` is the unsnapped drag delta. Each moving point is compared against
 * the nearest non-moving point of every *other* track; the closest match within `thresholdMs`
 * wins and yields the delta that puts the moving point exactly on it.
 */
export function alignDelta(
  moving: ReadonlyMap<string, readonly number[]>,
  tracks: readonly AlignTrack[],
  rawDAt: number,
  thresholdMs: number,
): { dAt: number; alignAt: number } | null {
  let best: { dAt: number; alignAt: number } | null = null;
  let bestDist = thresholdMs;
  for (const [movingId, ats] of moving) {
    for (const track of tracks) {
      if (track.id === movingId || track.actions.length === 0) continue;
      const { actions, skip } = track;
      for (const at of ats) {
        const t = at + rawDAt;
        const i = lowerBound(actions, t);
        let r = i;
        while (r < actions.length && skip?.has(actions[r]!.at)) r++;
        let l = i - 1;
        while (l >= 0 && skip?.has(actions[l]!.at)) l--;
        for (const k of [l, r]) {
          const c = actions[k];
          if (!c) continue;
          const dist = Math.abs(c.at - t);
          if (dist <= bestDist) {
            bestDist = dist;
            best = { dAt: c.at - at, alignAt: c.at };
          }
        }
      }
    }
  }
  return best;
}
