import type { Command } from './history.ts';
import type { Action } from './types.ts';

/**
 * Replace a set of actions in an action list: remove by `at`, then insert `added`.
 * Mutates `actions` in place, keeping it sorted with unique `at`.
 */
export function patchActions(actions: Action[], removed: readonly Action[], added: readonly Action[]): void {
  if (removed.length === 0 && added.length === 0) return;
  const removeAt = new Set(removed.map((a) => a.at));
  const addAt = new Set(added.map((a) => a.at));
  const kept = actions.filter((a) => !removeAt.has(a.at) && !addAt.has(a.at));
  const merged = mergeSorted(kept, [...added].sort((a, b) => a.at - b.at).map((a) => ({ ...a })));
  actions.length = 0;
  for (const a of merged) actions.push(a);
}

function mergeSorted(a: Action[], b: Action[]): Action[] {
  const out: Action[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) out.push(a[i]!.at <= b[j]!.at ? a[i++]! : b[j++]!);
  while (i < a.length) out.push(a[i++]!);
  while (j < b.length) out.push(b[j++]!);
  return out;
}

/** Undoable diff on a track's action list. */
export class ActionsPatchCommand implements Command {
  private readonly removed: Action[];
  private readonly added: Action[];

  constructor(
    readonly label: string,
    private readonly getActions: () => Action[],
    removed: readonly Action[],
    added: readonly Action[],
  ) {
    this.removed = removed.map((a) => ({ ...a }));
    this.added = added.map((a) => ({ ...a }));
  }

  apply(): void {
    patchActions(this.getActions(), this.removed, this.added);
  }

  revert(): void {
    patchActions(this.getActions(), this.added, this.removed);
  }

  get isEmpty(): boolean {
    return this.removed.length === 0 && this.added.length === 0;
  }
}

/** Generic before/after value swap, used for small state (metadata, chapters, track list). */
export class SetValueCommand<T> implements Command {
  constructor(
    readonly label: string,
    private readonly set: (value: T) => void,
    private readonly before: T,
    private readonly after: T,
  ) {}
  apply(): void {
    this.set(this.after);
  }
  revert(): void {
    this.set(this.before);
  }
}
