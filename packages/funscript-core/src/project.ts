import { DEFAULT_SUFFIX_DELIMITER, funscriptFileName, isValidSuffix } from './attribution.ts';
import { ActionsPatchCommand, SetValueCommand } from './commands.ts';
import { Funscript, parseFunscript, serializeFunscript } from './funscript.ts';
import { CompositeCommand, History, type Command, type HistoryMark } from './history.ts';
import { cleanSpan, DEFAULT_CLEAN } from './pchip.ts';
import { indexAt, lowerBound, upperBound } from './search.ts';
import { snapPoint, snapValue, clamp, type SnapSettings } from './snap.ts';
import { formatTimestamp, parseTimestamp } from './time.ts';
import { DEFAULT_MAX_POS, type Action, type Chapter, type FunscriptMetadata } from './types.ts';

export interface Track {
  readonly id: string;
  suffix: string;
  script: Funscript;
}

export interface LoadedScript {
  fileName: string;
  suffix: string;
  text: string;
}

export interface SavePlan {
  /** Files to (over)write, relative to the media directory. */
  writes: { fileName: string; text: string }[];
  /** Files to delete (removed or renamed tracks). */
  deletes: string[];
  /** History state the plan was computed from: edits made while saving stay dirty. */
  mark?: HistoryMark;
}

export class ProjectError extends Error {
  override name = 'ProjectError';
}

let nextTrackId = 1;
const newTrackId = (): string => `t${nextTrackId++}`;

/**
 * A media file plus all its attributed funscripts, edited together.
 * There is no project file: everything round-trips through the funscripts.
 *
 * All mutating methods go through the undo history and are safe to call from a "dumb" UI.
 */
export class FunscriptProject {
  readonly history = new History();
  tracks: Track[] = [];
  chapters: Chapter[] = [];
  /**
   * Metadata edited while the project has no funscript yet. It becomes the metadata of the
   * first funscript (added by the user, or auto-created on save so it is not lost).
   */
  looseMetadata: FunscriptMetadata = {};
  maxPos = DEFAULT_MAX_POS;
  minPos = 0;
  /** Funscript files as they are on disk (file name → text) since last load/save. */
  private disk = new Map<string, string>();
  private listeners = new Set<() => void>();

  /**
   * @param suffixDelimiter separator between media base name and track suffix in
   *   funscript file names (`video.roll.funscript` for '.').
   */
  constructor(readonly mediaFileName: string, readonly suffixDelimiter = DEFAULT_SUFFIX_DELIMITER) {
    this.history.subscribe(() => this.emit());
  }

  /** Build a project from the media file name and the texts of its attributed funscripts. */
  static load(mediaFileName: string, scripts: readonly LoadedScript[], suffixDelimiter = DEFAULT_SUFFIX_DELIMITER): FunscriptProject {
    const p = new FunscriptProject(mediaFileName, suffixDelimiter);
    const chapterKeys = new Set<string>();
    for (const s of scripts) {
      const script = parseFunscript(s.text);
      p.tracks.push({ id: newTrackId(), suffix: s.suffix, script });
      p.disk.set(s.fileName, s.text);
      for (const c of readChapters(script.metadata)) {
        const key = `${c.startMs}|${c.endMs}|${c.name}`;
        if (!chapterKeys.has(key)) {
          chapterKeys.add(key);
          p.chapters.push(c);
        }
      }
    }
    p.tracks.sort((a, b) => a.suffix.localeCompare(b.suffix));
    p.chapters.sort((a, b) => a.startMs - b.startMs);
    p.setBaseline(scripts);
    return p;
  }

  /**
   * Rebuild unsaved work (`snapshot()` of an earlier session) on top of the files that are on
   * disk now: the project shows the snapshot, saving writes its differences to `disk`.
   */
  static recover(mediaFileName: string, snapshot: readonly LoadedScript[], disk: readonly LoadedScript[], suffixDelimiter = DEFAULT_SUFFIX_DELIMITER): FunscriptProject {
    const p = FunscriptProject.load(mediaFileName, snapshot, suffixDelimiter);
    p.disk.clear();
    p.setBaseline(disk);
    p.history.markUnsaved();
    return p;
  }

  /** The current state as funscript files (for crash recovery; restore with `recover`). */
  snapshot(): LoadedScript[] {
    return this.tracks.map((t) => ({ fileName: this.fileNameOf(t), suffix: t.suffix, text: this.serializeTrack(t) }));
  }

  /**
   * Baseline = normalized serialization, so untouched files are never rewritten just because
   * of formatting. Scripts whose chapters differ from the merged set will be rewritten on the
   * next save, which is intended.
   */
  private setBaseline(scripts: readonly LoadedScript[]): void {
    const canonical = (text: string) => serializeFunscript(parseFunscript(text));
    for (const s of scripts) {
      const track = this.tracks.find((t) => this.fileNameOf(t) === s.fileName);
      const merged = track ? this.serializeTrack(track) : undefined;
      let same = false;
      try {
        same = merged !== undefined && merged === canonical(s.text);
      } catch {
        /* unparseable file on disk: keep its raw text as baseline */
      }
      this.disk.set(s.fileName, same ? merged! : s.text);
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  get isDirty(): boolean {
    return this.history.isDirty;
  }

  track(id: string): Track {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) throw new ProjectError(`Unknown track ${id}`);
    return t;
  }

  fileNameOf(track: Track): string {
    return funscriptFileName(this.mediaFileName, track.suffix, this.suffixDelimiter);
  }

  undo(): void {
    this.history.undo();
  }

  redo(): void {
    this.history.redo();
  }

  // ---------------------------------------------------------------- points

  /**
   * Insert a point (snapped if enabled). Returns the inserted action, or null when a
   * point already exists at that (snapped) time.
   */
  insertPoint(trackId: string, at: number, pos: number, snap: SnapSettings): Action | null {
    const track = this.track(trackId);
    const p = snapPoint(at, pos, snap, this.maxPos, this.minPos);
    if (indexAt(track.script.actions, p.at) >= 0) return null;
    this.exec(new ActionsPatchCommand('Insert point', () => track.script.actions, [], [p]));
    return p;
  }

  /** Delete points given as trackId → selected times. */
  deletePoints(selection: ReadonlyMap<string, Iterable<number>>): number {
    const cmds: Command[] = [];
    let count = 0;
    for (const [trackId, ats] of selection) {
      const track = this.track(trackId);
      const removed = pick(track.script.actions, ats);
      if (removed.length === 0) continue;
      count += removed.length;
      cmds.push(new ActionsPatchCommand('Delete points', () => track.script.actions, removed, []));
    }
    this.execAll(count === 1 ? 'Delete point' : `Delete ${count} points`, cmds);
    return count;
  }

  /**
   * Move selected points by (dAt, dPos). The delta is limited so the whole selection
   * stays within [0, ∞) × [0, maxPos] without deforming. Unselected points at a target
   * time are replaced. Returns the new times per track (for re-selection).
   */
  movePoints(selection: ReadonlyMap<string, Iterable<number>>, dAt: number, dPos: number): Map<string, number[]> {
    const picked = [...selection].map(([id, ats]) => ({ track: this.track(id), points: pick(this.track(id).script.actions, ats) }));
    const all = picked.flatMap((p) => p.points);
    const result = new Map<string, number[]>();
    if (all.length === 0) return result;
    // loops instead of Math.min(...spread): selections can hold 100k+ points
    let minAt = Infinity;
    let minPos = Infinity;
    let maxPos = -Infinity;
    for (const a of all) {
      if (a.at < minAt) minAt = a.at;
      if (a.pos < minPos) minPos = a.pos;
      if (a.pos > maxPos) maxPos = a.pos;
    }
    const da = Math.round(Math.max(dAt, -minAt));
    const dp = clamp(dPos, this.minPos - minPos, this.maxPos - maxPos);
    const cmds: Command[] = [];
    for (const { track, points } of picked) {
      if (points.length === 0) continue;
      const moved = points.map((a) => ({ at: a.at + da, pos: a.pos + dp }));
      result.set(track.id, moved.map((a) => a.at));
      if (da === 0 && dp === 0) continue;
      const movedFrom = new Set(points.map((a) => a.at));
      // unselected points that get overwritten at the destination
      const collisions = moved
        .map((m) => track.script.actions[indexAt(track.script.actions, m.at)])
        .filter((a): a is Action => a !== undefined && !movedFrom.has(a.at));
      cmds.push(new ActionsPatchCommand('Move points', () => track.script.actions, [...points, ...collisions], moved));
    }
    this.execAll(all.length === 1 ? 'Move point' : `Move ${all.length} points`, cmds);
    return result;
  }

  /** Snap selected points to the closest grid intersection. Returns new times per track. */
  snapPoints(selection: ReadonlyMap<string, Iterable<number>>, snap: SnapSettings): Map<string, number[]> {
    const cmds: Command[] = [];
    const result = new Map<string, number[]>();
    for (const [trackId, ats] of selection) {
      const track = this.track(trackId);
      const points = pick(track.script.actions, ats);
      const byAt = new Map<number, Action>();
      for (const a of points) {
        const s = { at: Math.max(0, snapValue(a.at, snap.xGridMs)), pos: clamp(snapValue(a.pos, snap.yGrid), this.minPos, this.maxPos) };
        byAt.set(s.at, s); // collapsing points onto the same grid time keeps the last one
      }
      const snapped = [...byAt.values()];
      const selectedAt = new Set(points.map((a) => a.at));
      const collisions = snapped
        .map((s) => track.script.actions[indexAt(track.script.actions, s.at)])
        .filter((a): a is Action => a !== undefined && !selectedAt.has(a.at));
      result.set(trackId, snapped.map((a) => a.at));
      cmds.push(new ActionsPatchCommand('Snap points', () => track.script.actions, [...points, ...collisions], snapped));
    }
    this.execAll('Snap to grid', cmds);
    return result;
  }

  /** Mirror selected points vertically within the position range (`pos → minPos + maxPos − pos`); times are kept. */
  invertPoints(selection: ReadonlyMap<string, Iterable<number>>): void {
    const cmds: Command[] = [];
    for (const [trackId, ats] of selection) {
      const track = this.track(trackId);
      const points = pick(track.script.actions, ats);
      const inverted = points.map((a) => ({ at: a.at, pos: clamp(this.minPos + this.maxPos - a.pos, this.minPos, this.maxPos) }));
      cmds.push(new ActionsPatchCommand('Invert points', () => track.script.actions, points, inverted));
    }
    this.execAll('Invert', cmds);
  }

  /**
   * Fill the gap between two points of a track with points on every X grid step strictly
   * between them, linearly interpolated. Points already in the gap are replaced.
   * Returns the times of the two end points and the inserted points (empty if nothing to do).
   */
  fillPoints(trackId: string, fromAt: number, toAt: number, gridMs: number): number[] {
    const track = this.track(trackId);
    const actions = track.script.actions;
    const [a0, b0] = fromAt <= toAt ? [fromAt, toAt] : [toAt, fromAt];
    const a = actions[indexAt(actions, a0)];
    const b = actions[indexAt(actions, b0)];
    if (!a || !b || a.at !== a0 || b.at !== b0 || !(gridMs > 0)) return [];
    const added: Action[] = [];
    for (let t = Math.floor(a.at / gridMs) * gridMs + gridMs; t < b.at; t += gridMs) {
      if (t <= a.at) continue;
      const pos = a.pos + ((b.pos - a.pos) * (t - a.at)) / (b.at - a.at);
      added.push({ at: t, pos: clamp(Math.round(pos), this.minPos, this.maxPos) });
    }
    if (added.length === 0) return [];
    const removed = actions.slice(upperBound(actions, a.at), lowerBound(actions, b.at)).map((p) => ({ ...p }));
    this.exec(new ActionsPatchCommand(`Fill ${added.length} points`, () => track.script.actions, removed, added));
    return [a.at, ...added.map((p) => p.at), b.at];
  }

  /**
   * PCHIP clean (see `cleanSpan`) of the span covered by the selection in each track.
   * Returns new times per track.
   */
  cleanPoints(
    selection: ReadonlyMap<string, Iterable<number>>,
    opts: { epsilon?: number; resampleGridMs?: number | undefined } = {},
  ): Map<string, number[]> {
    const cmds: Command[] = [];
    const result = new Map<string, number[]>();
    for (const [trackId, ats] of selection) {
      const track = this.track(trackId);
      const actions = track.script.actions;
      const times = [...ats].sort((a, b) => a - b);
      if (times.length < 2) continue;
      const startIdx = lowerBound(actions, times[0]!);
      const endIdx = lowerBound(actions, times[times.length - 1]!);
      const span = actions.slice(startIdx, endIdx + 1);
      if (span.length < 2) continue;
      const cleaned = cleanSpan(span, actions[startIdx - 1], actions[endIdx + 1], {
        epsilon: opts.epsilon ?? DEFAULT_CLEAN.epsilon,
        maxPos: this.maxPos,
        minPos: this.minPos,
        resampleGridMs: opts.resampleGridMs,
      });
      result.set(trackId, cleaned.map((a) => a.at));
      cmds.push(new ActionsPatchCommand('Clean points', () => track.script.actions, span, cleaned));
    }
    this.execAll('Clean (PCHIP)', cmds);
    return result;
  }

  /**
   * Paste a pattern into a track. `pattern` holds points relative to its first point
   * (first `at` is 0); it is placed so its first point lands on `anchorAt`. Existing
   * points inside the pasted time span (inclusive) are replaced. Positions are clamped.
   * Returns the times of the pasted points.
   */
  pastePoints(trackId: string, pattern: readonly Action[], anchorAt: number, label?: string): number[] {
    const track = this.track(trackId);
    if (pattern.length === 0) return [];
    const base = pattern[0]!.at;
    const byAt = new Map<number, Action>();
    for (const a of pattern) {
      const at = Math.max(0, Math.round(anchorAt + a.at - base));
      byAt.set(at, { at, pos: clamp(Math.round(a.pos), this.minPos, this.maxPos) });
    }
    const added = [...byAt.values()].sort((a, b) => a.at - b.at);
    const actions = track.script.actions;
    const replaced = actions.slice(lowerBound(actions, added[0]!.at), upperBound(actions, added[added.length - 1]!.at)).map((a) => ({ ...a }));
    this.exec(new ActionsPatchCommand(label ?? (added.length === 1 ? 'Paste point' : `Paste ${added.length} points`), () => track.script.actions, replaced, added));
    return added.map((a) => a.at);
  }

  // ---------------------------------------------------------------- tracks

  /** Create a new empty track. Throws on invalid or duplicate suffix. */
  addTrack(suffix: string): Track {
    this.assertSuffix(suffix);
    const track: Track = { id: newTrackId(), suffix, script: new Funscript({ extra: { version: '1.0', inverted: false, range: this.maxPos } }) };
    // the first funscript takes over metadata edited while there was none
    if (this.tracks.length === 0) track.script.metadata = { ...track.script.metadata, ...structuredClone(this.looseMetadata) };
    const before = [...this.tracks];
    this.exec(new SetValueCommand('Add funscript', (v: Track[]) => (this.tracks = v), before, [...before, track]));
    return track;
  }

  /** Duplicate a track (points, metadata, passthrough keys) under a new suffix, placed right after it. */
  cloneTrack(id: string, suffix: string): Track {
    const source = this.track(id);
    this.assertSuffix(suffix);
    const track: Track = { id: newTrackId(), suffix, script: source.script.clone() };
    const before = [...this.tracks];
    const after = [...before];
    after.splice(before.indexOf(source) + 1, 0, track);
    this.exec(new SetValueCommand('Copy funscript', (v: Track[]) => (this.tracks = v), before, after));
    return track;
  }

  /** Remove tracks. Files are deleted on save. */
  removeTracks(ids: readonly string[]): void {
    const before = [...this.tracks];
    const after = before.filter((t) => !ids.includes(t.id));
    if (after.length === before.length) return;
    this.exec(new SetValueCommand(ids.length > 1 ? 'Delete funscripts' : 'Delete funscript', (v: Track[]) => (this.tracks = v), before, after));
  }

  renameTrack(id: string, suffix: string): void {
    const track = this.track(id);
    if (track.suffix === suffix) return;
    this.assertSuffix(suffix, id);
    this.exec(new SetValueCommand('Rename funscript', (v: string) => (track.suffix = v), track.suffix, suffix));
  }

  /** Move a track to a new index in the list (visual order only). */
  reorderTrack(id: string, toIndex: number): void {
    const before = [...this.tracks];
    const from = before.findIndex((t) => t.id === id);
    if (from < 0 || from === toIndex) return;
    const after = [...before];
    const [t] = after.splice(from, 1);
    after.splice(clamp(toIndex, 0, after.length), 0, t!);
    this.exec(new SetValueCommand('Reorder funscripts', (v: Track[]) => (this.tracks = v), before, after));
  }

  isSuffixAvailable(suffix: string, exceptId?: string): boolean {
    return !this.tracks.some((t) => t.suffix === suffix && t.id !== exceptId);
  }

  private assertSuffix(suffix: string, exceptId?: string): void {
    if (suffix !== '' && !isValidSuffix(suffix)) throw new ProjectError(`Invalid funscript name "${suffix}"`);
    if (!this.isSuffixAvailable(suffix, exceptId)) throw new ProjectError(`A funscript named "${suffix || '(default)'}" already exists`);
  }

  // ---------------------------------------------------------------- metadata

  /**
   * Merge `patch` into a track's metadata; `undefined` values delete keys. With no tracks
   * in the project (and none given) it edits `looseMetadata` instead.
   */
  setMetadata(trackIds: readonly string[], patch: Partial<FunscriptMetadata>): void {
    if (trackIds.length === 0 && this.tracks.length === 0) {
      const before = structuredClone(this.looseMetadata);
      const after = mergeMetadata(before, patch);
      this.exec(new SetValueCommand('Edit metadata', (v: FunscriptMetadata) => (this.looseMetadata = structuredClone(v)), before, after));
      return;
    }
    const cmds = trackIds.map((id) => {
      const track = this.track(id);
      const before = structuredClone(track.script.metadata);
      const after = mergeMetadata(before, patch);
      return new SetValueCommand('Edit metadata', (v: FunscriptMetadata) => (track.script.metadata = structuredClone(v)), before, after);
    });
    this.execAll('Edit metadata', cmds);
  }

  // ---------------------------------------------------------------- chapters

  addChapter(startMs: number, endMs: number, name = `Chapter ${this.chapters.length + 1}`): Chapter {
    const c: Chapter = { name, startMs: Math.round(Math.min(startMs, endMs)), endMs: Math.round(Math.max(startMs, endMs)) };
    this.setChapters('Add chapter', [...this.chapters, c]);
    return c;
  }

  updateChapter(index: number, patch: Partial<Chapter>): void {
    this.updateChapters([{ index, patch }]);
  }

  /** Apply several chapter patches as one undo step (e.g. resizing adjacent chapters together). */
  updateChapters(changes: readonly { index: number; patch: Partial<Chapter> }[]): void {
    const list = [...this.chapters];
    let renameOnly = true;
    let any = false;
    for (const { index, patch } of changes) {
      const old = list[index];
      if (!old) continue;
      any = true;
      const next = { ...old, ...patch };
      if (next.endMs < next.startMs) [next.startMs, next.endMs] = [next.endMs, next.startMs];
      list[index] = next;
      if (!(patch.name !== undefined && Object.keys(patch).length === 1)) renameOnly = false;
    }
    if (!any) return;
    this.setChapters(renameOnly ? 'Rename chapter' : changes.length > 1 ? 'Resize chapters' : 'Resize chapter', list);
  }

  removeChapter(index: number): void {
    if (!this.chapters[index]) return;
    this.setChapters('Remove chapter', this.chapters.filter((_, i) => i !== index));
  }

  /** End of the last chapter (or 0). */
  get chaptersEnd(): number {
    return this.chapters.reduce((m, c) => Math.max(m, c.endMs), 0);
  }

  /**
   * Start of the free gap that `timeMs` lies in: the end of the latest chapter ending at or
   * before it (or 0 before the first chapter). Null when `timeMs` is inside a chapter.
   * Used for the "+" placeholder, which spans from there to the playhead.
   */
  chapterGapStart(timeMs: number): number | null {
    let start = 0;
    for (const c of this.chapters) {
      if (timeMs > c.startMs && timeMs < c.endMs) return null;
      if (c.endMs <= timeMs) start = Math.max(start, c.endMs);
    }
    return start;
  }

  /**
   * Split chapter `index` at `atMs` into two adjacent chapters (one undo step); the second
   * part is named "<name> (2)". Each part must be at least `minPartMs` long: the chapter
   * must span `2 × minPartMs`, and a split point too close to an edge is moved inwards.
   * Returns an error message instead of splitting when that is impossible.
   */
  splitChapter(index: number, atMs: number, minPartMs = 0): { error: string } | { parts: [Chapter, Chapter] } {
    const c = this.chapters[index];
    if (!c) return { error: 'No such chapter' };
    const min = Math.max(1, minPartMs);
    if (c.endMs - c.startMs < 2 * min) return { error: 'Chapter too short' };
    if (atMs <= c.startMs || atMs >= c.endMs) return { error: 'Current time is not inside the chapter' };
    const at = Math.round(Math.min(Math.max(atMs, c.startMs + min), c.endMs - min));
    const first: Chapter = { ...c, endMs: at };
    const second: Chapter = { ...c, name: `${c.name} (2)`, startMs: at };
    this.setChapters('Split chapter', [...this.chapters.filter((_, i) => i !== index), first, second]);
    return { parts: [first, second] };
  }

  private setChapters(label: string, list: Chapter[]): void {
    const sorted = [...list].sort((a, b) => a.startMs - b.startMs);
    this.exec(new SetValueCommand(label, (v: Chapter[]) => (this.chapters = v), this.chapters, sorted));
  }

  // ---------------------------------------------------------------- saving

  /** Serialize a track as it would be saved (chapters merged into metadata). */
  serializeTrack(track: Track): string {
    const script = track.script.clone();
    if (this.chapters.length > 0) {
      script.metadata.chapters = this.chapters.map((c) => ({
        name: c.name,
        startTime: formatTimestamp(c.startMs),
        endTime: formatTimestamp(c.endMs),
      }));
    } else {
      delete script.metadata.chapters;
    }
    return serializeFunscript(script);
  }

  /**
   * True when there is state that only funscript files can hold (chapters, metadata) but no
   * funscript to hold it, so saving would silently drop it.
   */
  get needsDefaultTrack(): boolean {
    return this.tracks.length === 0 && (this.chapters.length > 0 || Object.keys(this.looseMetadata).length > 0);
  }

  /**
   * Before saving: create the default funscript (no suffix) when `needsDefaultTrack`, so
   * chapters and metadata are written instead of lost. Returns the new track, if any.
   */
  ensureTrackForUnsavedData(): Track | null {
    return this.needsDefaultTrack ? this.addTrack('') : null;
  }

  /** Compute which files need writing/deleting to persist the current state. */
  savePlan(): SavePlan {
    const writes: SavePlan['writes'] = [];
    const current = new Set<string>();
    for (const t of this.tracks) {
      const fileName = this.fileNameOf(t);
      current.add(fileName);
      const text = this.serializeTrack(t);
      if (this.disk.get(fileName) !== text) writes.push({ fileName, text });
    }
    const deletes = [...this.disk.keys()].filter((f) => !current.has(f));
    return { writes, deletes, mark: this.history.mark };
  }

  /** Record that a save plan was persisted successfully. */
  markSaved(plan: SavePlan): void {
    for (const w of plan.writes) this.disk.set(w.fileName, w.text);
    for (const d of plan.deletes) this.disk.delete(d);
    this.history.markSaved(plan.mark);
  }

  /** File names currently on disk for this project. */
  get diskFiles(): string[] {
    return [...this.disk.keys()];
  }

  // ---------------------------------------------------------------- internals

  private exec(cmd: Command): void {
    if (cmd instanceof ActionsPatchCommand && cmd.isEmpty) return;
    this.history.execute(cmd);
  }

  private execAll(label: string, cmds: Command[]): void {
    const real = cmds.filter((c) => !(c instanceof ActionsPatchCommand && c.isEmpty));
    if (real.length === 0) return;
    this.history.execute(real.length === 1 ? relabel(real[0]!, label) : new CompositeCommand(label, real));
  }
}

function mergeMetadata(base: FunscriptMetadata, patch: Partial<FunscriptMetadata>): FunscriptMetadata {
  const out: FunscriptMetadata = { ...structuredClone(base) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete out[k];
    else out[k] = structuredClone(v);
  }
  return out;
}

function relabel(cmd: Command, label: string): Command {
  return { label, apply: () => cmd.apply(), revert: () => cmd.revert() };
}

function pick(actions: readonly Action[], ats: Iterable<number>): Action[] {
  const out: Action[] = [];
  for (const at of ats) {
    const i = indexAt(actions, at);
    if (i >= 0) out.push({ ...actions[i]! });
  }
  return out.sort((a, b) => a.at - b.at);
}

function readChapters(meta: FunscriptMetadata): Chapter[] {
  const raw = meta.chapters;
  if (!Array.isArray(raw)) return [];
  const out: Chapter[] = [];
  for (const c of raw as unknown[]) {
    if (!c || typeof c !== 'object') continue;
    const o = c as Record<string, unknown>;
    const start = parseTimestamp(String(o.startTime ?? ''));
    const end = parseTimestamp(String(o.endTime ?? ''));
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    out.push({ name: String(o.name ?? ''), startMs: Math.min(start, end), endMs: Math.max(start, end) });
  }
  return out;
}
