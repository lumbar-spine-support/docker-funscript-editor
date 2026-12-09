import type { Action } from './types.ts';

export const DEFAULT_VELOCITY_MAX = 400;

/** Speed of the segment from `a` to `b` in pos-units per second. */
export function segmentSpeed(a: Action, b: Action): number {
  const dt = b.at - a.at;
  if (dt <= 0) return 0;
  return (Math.abs(b.pos - a.pos) * 1000) / dt;
}

/**
 * Map a speed onto a blue (slow) → red (fast) colour on a fixed absolute scale.
 * `maxSpeed` and above is pure red. Returns a CSS `hsl()` string.
 */
export function speedColor(speed: number, maxSpeed = DEFAULT_VELOCITY_MAX): string {
  const t = Math.min(1, Math.max(0, speed / maxSpeed));
  // hue 240 (blue) → 0 (red), passing through cyan/green/yellow
  const hue = Math.round(240 * (1 - t));
  return `hsl(${hue} 95% 55%)`;
}
