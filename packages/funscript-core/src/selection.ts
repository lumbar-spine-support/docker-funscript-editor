import type { Action } from './types.ts';
import { lowerBound, upperBound } from './search.ts';

/**
 * Point selection across tracks. Points are identified by their `at` time, which
 * is unique within a track.
 */
export class Selection {
  private readonly map = new Map<string, Set<number>>();
  private listeners = new Set<() => void>();

  get(trackId: string): ReadonlySet<number> {
    return this.map.get(trackId) ?? EMPTY;
  }

  has(trackId: string, at: number): boolean {
    return this.map.get(trackId)?.has(at) ?? false;
  }

  /** Track ids that have at least one selected point. */
  tracks(): string[] {
    return [...this.map.entries()].filter(([, s]) => s.size > 0).map(([id]) => id);
  }

  get size(): number {
    let n = 0;
    for (const s of this.map.values()) n += s.size;
    return n;
  }

  isEmpty(): boolean {
    return this.size === 0;
  }

  /** Click-select. With `additive` (shift) toggles the point instead of replacing the selection. */
  click(trackId: string, at: number, additive: boolean): void {
    if (!additive) {
      this.map.clear();
      this.map.set(trackId, new Set([at]));
    } else {
      const set = this.ensure(trackId);
      if (set.has(at)) set.delete(at);
      else set.add(at);
    }
    this.emit();
  }

  /** Select all points of `actions` within the given time/pos box. */
  box(
    trackId: string,
    actions: readonly Action[],
    fromAt: number,
    toAt: number,
    minPos: number,
    maxPos: number,
    additive: boolean,
  ): void {
    if (!additive) this.map.clear();
    const set = this.ensure(trackId);
    for (const at of Selection.inBox(actions, fromAt, toAt, minPos, maxPos)) set.add(at);
    this.emit();
  }

  /** Deselect the given points, keeping the rest of the selection (Ctrl+click / Ctrl+drag). */
  remove(trackId: string, ats: Iterable<number>): void {
    const set = this.map.get(trackId);
    if (!set) return;
    let changed = false;
    for (const at of ats) changed = set.delete(at) || changed;
    if (changed) this.emit();
  }

  /** Points of `actions` within the given time/pos box (same bounds as `box`). */
  static inBox(
    actions: readonly Action[],
    fromAt: number,
    toAt: number,
    minPos: number,
    maxPos: number,
  ): number[] {
    const lo = lowerBound(actions, Math.min(fromAt, toAt));
    const hi = upperBound(actions, Math.max(fromAt, toAt));
    const pMin = Math.min(minPos, maxPos);
    const pMax = Math.max(minPos, maxPos);
    const out: number[] = [];
    for (let i = lo; i < hi; i++) {
      const a = actions[i]!;
      if (a.pos >= pMin && a.pos <= pMax) out.push(a.at);
    }
    return out;
  }

  set(trackId: string, ats: Iterable<number>, additive = false): void {
    if (!additive) this.map.clear();
    const set = this.ensure(trackId);
    for (const at of ats) set.add(at);
    this.emit();
  }

  clear(trackId?: string): void {
    if (trackId === undefined) this.map.clear();
    else this.map.delete(trackId);
    this.emit();
  }

  /** Drop selected times that no longer exist in the given actions (e.g. after undo). */
  prune(trackId: string, actions: readonly Action[]): void {
    const set = this.map.get(trackId);
    if (!set || set.size === 0) return;
    const existing = new Set(actions.map((a) => a.at));
    let changed = false;
    for (const at of set) {
      if (!existing.has(at)) {
        set.delete(at);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private ensure(trackId: string): Set<number> {
    let set = this.map.get(trackId);
    if (!set) {
      set = new Set();
      this.map.set(trackId, set);
    }
    return set;
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

const EMPTY: ReadonlySet<number> = new Set();
