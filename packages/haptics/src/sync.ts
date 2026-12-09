import type { Action } from '@fse/funscript-core';
import { intensityAt, LinearScheduler } from './scheduler.ts';

export interface SyncTrack {
  suffix: string;
  actions: readonly Action[];
  maxPos: number;
  /** Bottom of the script range (default 0). */
  minPos?: number;
}

/** Output side of the sync: implemented by ButtplugManager (or a test double). */
export interface HapticOutput {
  sendContinuous(suffix: string, intensity: number): void;
  sendLinear(suffix: string, position: number, durationMs: number): void;
  stopAll(): Promise<void>;
}

/**
 * Drives haptic outputs from the editor's tracks while media plays.
 * Call `tick()` every animation frame; `seek()` on jumps; `pause()` when playback stops.
 */
export class HapticSync {
  private schedulers = new Map<string, LinearScheduler>();
  private playing = false;
  enabled = true;

  constructor(private readonly output: HapticOutput, private readonly tracks: () => readonly SyncTrack[]) {}

  tick(timeMs: number, playing: boolean): void {
    if (!this.enabled) return;
    if (!playing) {
      if (this.playing) this.pause();
      return;
    }
    this.playing = true;
    for (const track of this.tracks()) {
      let sched = this.schedulers.get(track.suffix);
      if (!sched) {
        sched = new LinearScheduler();
        this.schedulers.set(track.suffix, sched);
      }
      const move = sched.update(track.actions, timeMs, track.maxPos, track.minPos ?? 0);
      if (move) this.output.sendLinear(track.suffix, move.position, move.durationMs);
      this.output.sendContinuous(track.suffix, intensityAt(track.actions, timeMs, track.maxPos, track.minPos ?? 0));
    }
  }

  /** Forget segment state so the next tick re-sends moves (after seek or edits). */
  seek(): void {
    for (const s of this.schedulers.values()) s.reset();
  }

  pause(): void {
    this.playing = false;
    this.seek();
    void this.output.stopAll();
  }
}
