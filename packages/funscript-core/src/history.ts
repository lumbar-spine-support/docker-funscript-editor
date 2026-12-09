/** An undoable operation. `apply` and `revert` must be exact inverses. */
export interface Command {
  readonly label: string;
  apply(): void;
  revert(): void;
}

export type HistoryListener = () => void;

/** A state of the history, taken when a save starts (see `History.markSaved`). */
export interface HistoryMark {
  readonly depth: number;
  readonly revision: number;
}

/** Linear undo/redo stack with a "saved" marker for dirty tracking. */
export class History {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private listeners = new Set<HistoryListener>();
  /** Undo-stack depth at last save; -1 if the saved state is no longer reachable. */
  private savedDepth = 0;
  /** Bumped on every change of the stack (execute / undo / redo / clear). */
  private revision = 0;

  constructor(private readonly limit = 500) {}

  /** The current state, to pass to `markSaved` once a save of this state has finished. */
  get mark(): HistoryMark {
    return { depth: this.undoStack.length, revision: this.revision };
  }

  /** Apply a command and record it. */
  execute(cmd: Command): void {
    this.revision++;
    cmd.apply();
    this.undoStack.push(cmd);
    if (this.savedDepth > this.undoStack.length - 1) this.savedDepth = -1;
    this.redoStack = [];
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
      this.savedDepth = this.savedDepth > 0 ? this.savedDepth - 1 : -1;
    }
    this.emit();
  }

  undo(): Command | undefined {
    const cmd = this.undoStack.pop();
    if (!cmd) return undefined;
    this.revision++;
    cmd.revert();
    this.redoStack.push(cmd);
    this.emit();
    return cmd;
  }

  redo(): Command | undefined {
    const cmd = this.redoStack.pop();
    if (!cmd) return undefined;
    this.revision++;
    cmd.apply();
    this.undoStack.push(cmd);
    this.emit();
    return cmd;
  }

  /** The command `undo()` would revert next (identity check for "is this still mine?"). */
  peek(): Command | undefined {
    return this.undoStack.at(-1);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | undefined {
    return this.undoStack.at(-1)?.label;
  }

  get redoLabel(): string | undefined {
    return this.redoStack.at(-1)?.label;
  }

  /** True when the current state differs from the last `markSaved()` state. */
  get isDirty(): boolean {
    return this.savedDepth !== this.undoStack.length;
  }

  /**
   * Record that a state was saved: the current one, or `at` (taken when an async save
   * started). If anything changed since `at`, the saved state is treated as unreachable so
   * edits made during the save stay dirty.
   */
  markSaved(at?: HistoryMark): void {
    if (!at || at.revision === this.revision) this.savedDepth = at?.depth ?? this.undoStack.length;
    else this.savedDepth = -1;
    this.emit();
  }

  /** The saved state is unknown (e.g. recovered work): dirty until the next `markSaved`. */
  markUnsaved(): void {
    this.savedDepth = -1;
    this.emit();
  }

  clear(): void {
    this.revision++;
    this.undoStack = [];
    this.redoStack = [];
    this.savedDepth = 0;
    this.emit();
  }

  subscribe(fn: HistoryListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Groups several commands into one undo step. */
export class CompositeCommand implements Command {
  constructor(readonly label: string, private readonly commands: Command[]) {}
  apply(): void {
    for (const c of this.commands) c.apply();
  }
  revert(): void {
    for (let i = this.commands.length - 1; i >= 0; i--) this.commands[i]!.revert();
  }
}
