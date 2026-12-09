import { Emitter } from './util/emitter.ts';

export const MIN_MS_PER_PX = 0.25;
export const MAX_MS_PER_PX = 2000;

/** Shared horizontal time window of all timeline rows. */
export class Viewport {
  /** Time at the left edge of the canvas area. */
  startMs = 0;
  /** Zoom: milliseconds per CSS pixel. */
  msPerPx = 10;
  /** Canvas area width in CSS pixels. */
  widthPx = 800;
  /** Total timeline length. */
  durationMs = 60_000;
  readonly events = new Emitter<{ change: void }>();

  get endMs(): number {
    return this.startMs + this.widthPx * this.msPerPx;
  }

  timeToX(t: number): number {
    return (t - this.startMs) / this.msPerPx;
  }

  xToTime(x: number): number {
    return this.startMs + x * this.msPerPx;
  }

  setWidth(px: number): void {
    if (px <= 0 || px === this.widthPx) return;
    this.widthPx = px;
    this.clamp();
    this.emit();
  }

  setDuration(ms: number): void {
    this.durationMs = Math.max(1000, ms);
    this.clamp();
    this.emit();
  }

  scrollTo(startMs: number): void {
    const before = this.startMs;
    this.startMs = startMs;
    this.clamp();
    if (this.startMs !== before) this.emit();
  }

  scrollBy(px: number): void {
    this.scrollTo(this.startMs + px * this.msPerPx);
  }

  /** Keep `t` centered (used by follow mode). */
  centerOn(t: number): void {
    this.scrollTo(t - (this.widthPx * this.msPerPx) / 2);
  }

  /** Ensure `t` is visible, scrolling minimally. */
  reveal(t: number, marginPx = 40): void {
    const margin = marginPx * this.msPerPx;
    if (t < this.startMs + margin) this.scrollTo(t - margin);
    else if (t > this.endMs - margin) this.scrollTo(t - this.widthPx * this.msPerPx + margin);
  }

  /** Zoom by `factor` (>1 zooms out) keeping the time under `anchorX` fixed. */
  zoom(factor: number, anchorX = this.widthPx / 2): void {
    const anchorT = this.xToTime(anchorX);
    const next = Math.min(MAX_MS_PER_PX, Math.max(MIN_MS_PER_PX, this.msPerPx * factor));
    if (next === this.msPerPx) return;
    this.msPerPx = next;
    this.startMs = anchorT - anchorX * next;
    this.clamp();
    this.emit();
  }

  /** Set zoom and scroll position at once (restoring a saved view). */
  setView(msPerPx: number, startMs: number): void {
    if (Number.isFinite(msPerPx)) this.msPerPx = Math.min(MAX_MS_PER_PX, Math.max(MIN_MS_PER_PX, msPerPx));
    if (Number.isFinite(startMs)) this.startMs = startMs;
    this.clamp();
    this.emit();
  }

  /** Fit the whole duration in view. */
  fit(): void {
    this.msPerPx = Math.min(MAX_MS_PER_PX, Math.max(MIN_MS_PER_PX, this.durationMs / Math.max(1, this.widthPx)));
    this.startMs = 0;
    this.emit();
  }

  private clamp(): void {
    const span = this.widthPx * this.msPerPx;
    const maxStart = Math.max(0, this.durationMs - span * 0.5);
    this.startMs = Math.min(Math.max(this.startMs, -span * 0.1), maxStart);
  }

  private emit(): void {
    this.events.emit('change');
  }
}
