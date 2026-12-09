import { lowerBound, positionAt, type Action } from '@fse/funscript-core';

/** A move command for a linear (stroker) actuator. */
export interface LinearMove {
  /** Target position 0..1. */
  position: number;
  durationMs: number;
}

/**
 * Edge-triggered scheduling for linear actuators: whenever playback enters a new
 * segment, send one move towards the segment's end point with the remaining duration.
 * Pure logic (no I/O) so it can be unit tested.
 */
export class LinearScheduler {
  private segment = -1;

  reset(): void {
    this.segment = -1;
  }

  /**
   * @param actions sorted actions
   * @param t current media time in ms
   * @param maxPos top of the script range (for normalization)
   * @param minPos bottom of the script range (for normalization)
   * @returns a move to send, or null if the current segment was already sent
   */
  update(actions: readonly Action[], t: number, maxPos: number, minPos = 0): LinearMove | null {
    if (actions.length === 0) return null;
    const next = lowerBound(actions, t + 1); // first action strictly after t
    if (next === this.segment) return null;
    this.segment = next;
    if (next >= actions.length) return null; // past the end: hold position
    const target = actions[next]!;
    return { position: normalize(target.pos, minPos, maxPos), durationMs: Math.max(1, target.at - t) };
  }
}

/** Continuous (vibrate/rotate/oscillate) intensity 0..1 at time t. */
export function intensityAt(actions: readonly Action[], t: number, maxPos: number, minPos = 0): number {
  const p = positionAt(actions, t);
  return Number.isNaN(p) ? 0 : normalize(p, minPos, maxPos);
}

function normalize(pos: number, minPos: number, maxPos: number): number {
  return clamp((pos - minPos) / Math.max(1e-9, maxPos - minPos));
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
