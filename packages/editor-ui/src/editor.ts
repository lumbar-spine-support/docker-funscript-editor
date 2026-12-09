import {
  FunscriptProject,
  ProjectError,
  Selection,
  X_GRID_OPTIONS,
  Y_GRID_OPTIONS,
  clamp,
  generatePattern,
  indexAt,
  positionAt,
  toRelativePattern,
  type Command,
  type PatternSpec,
  lowerBound,
  alignDelta,
  masterDelta,
  upperBound,
  type Action,
  type LoadedScript,
  type Track,
} from '@fse/funscript-core';
import { ButtplugManager, HapticSync } from '@fse/haptics';
import { joinPath, type FileProvider, type MediaEntry, type SavedPattern, type TrickplayInfo } from './file-provider.ts';
import { MediaController } from './media.ts';
import { parseAudioPeaks, type AudioPeaks } from './peaks.ts';
import { EditorSettings, type PatternConfig } from './settings.ts';
import { RecoveryStore } from './recovery.ts';
import { applyTheme } from './theme.ts';
import { confirmDialog, recoveryDialog, toast, unsavedChangesDialog } from './ui/dialogs.ts';
import { Emitter } from './util/emitter.ts';
import { ViewStateStore, fileId, fileKey } from './view-state.ts';
import { Viewport } from './viewport.ts';

/** Unsaved work is snapshotted for crash recovery this long after the last edit. */
const RECOVERY_DELAY_MS = 2000;

/** Haptics tick interval while the tab is hidden (no animation frames). */
const HIDDEN_TICK_MS = 50;
/** A longer gap between hidden ticks means the browser throttles timers: stop the devices. */
const HIDDEN_MAX_GAP_MS = 500;
/** Pixel distance for aligning dragged points to other funscripts while grid snapping is off. */
const ALIGN_PX = 8;

export interface OpenTarget {
  dir: string;
  entry: MediaEntry;
}

export type PeaksState = 'none' | 'loading' | 'ready' | 'error';

/** Selectable playback speeds (multipliers). */
export const PLAYBACK_RATES = [0.5, 1, 2, 5, 10] as const;

/** A pattern insert whose points are still selected and follow the pattern settings. */
interface PatternSession {
  trackId: string;
  anchor: Action;
  /** Number of inserts chained into this session (each adds `loops` repetitions). */
  blocks: number;
  /** History entry of the current insert (live only while it is on top of the undo stack). */
  cmd: Command | null;
  ats: number[];
}

/** Copied points: relative to the first point, plus where the next paste goes by default. */
interface Clipboard {
  pattern: Action[];
  /** Time where the next paste lands (end of the last copied / pasted block). */
  nextAt: number;
  /** Selection signature right after the copy / last paste, to detect re-selection. */
  signature: string;
}

export interface EditorEvents {
  /** A different project was opened / closed. */
  project: void;
  /** Project content changed (edit, undo, save). */
  change: void;
  /** Track list or names changed. */
  tracks: void;
  /** Active/selected tracks changed. */
  trackSelection: void;
  /** Waveform state changed. */
  peaks: PeaksState;
  /** Dirty flag changed. */
  dirty: boolean;
  /** Ask the timeline to focus the name input of a track. */
  editTrackName: string;
  /** Request a redraw. */
  redraw: void;
  /** Playback speed changed (by the user). */
  playbackRate: number;
  /** Briefly show a value to the user (new speed, grid size). */
  flash: string;
  /** Pattern settings, draft or catalogue changed. */
  patternConfig: void;
  /** Custom pattern catalogue changed. */
  patterns: void;
  /** Ask the layout to show and focus the pattern tile. */
  patternPanel: void;
  /** Trickplay images for the current video became available / went away. */
  trickplay: TrickplayInfo | null;
  [key: string]: unknown;
}

/**
 * The editor's state hub: owns project, selection, media clock, viewport, settings and
 * haptics. UI widgets are thin views that call into this class; all editing logic lives
 * in `@fse/funscript-core`.
 */
export class FunscriptEditor {
  readonly events = new Emitter<EditorEvents>();
  readonly selection = new Selection();
  readonly media = new MediaController();
  readonly viewport = new Viewport();
  readonly haptics = new ButtplugManager();
  readonly sync: HapticSync;
  /** Remembered zoom / scroll / playhead per file (localStorage). */
  readonly views = new ViewStateStore();

  project: FunscriptProject | null = null;
  target: OpenTarget | null = null;
  peaks: AudioPeaks | null = null;
  peaksState: PeaksState = 'none';
  /** Why the waveform is unavailable (peaksState 'error'), when known. */
  peaksError = '';
  /** Jellyfin trickplay thumbnails of the current video (null when none). */
  trickplay: TrickplayInfo | null = null;
  private trickplayAbort: AbortController | null = null;
  /** Track receiving keyboard ops (select all, insert at playhead, …). */
  activeTrackId: string | null = null;
  /** Tracks selected via their labels (for "Delete funscript"). */
  readonly selectedTrackIds = new Set<string>();

  private unsubProject: (() => void) | null = null;
  private peaksAbort: AbortController | null = null;
  private lastDirty = false;
  /** Snapshots of unsaved work (crash / closed-tab recovery). */
  readonly recovery = new RecoveryStore();
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /** False while a file is being opened, so its transient view is not remembered. */
  private viewReady = false;
  private viewSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private saving = false;
  private clipboard: Clipboard | null = null;
  /** Custom pattern catalogue (shared via the file provider). */
  patterns: SavedPattern[] = [];
  /** Unsaved canvas edits of the selected custom pattern. */
  customDraft: { name: string; points: Action[] } | null = null;
  private patternSession: PatternSession | null = null;
  /** Bumped whenever anything that shapes the generated pattern changes (preview cache key). */
  private patternVersion = 0;
  private previewCache: { key: string; points: Action[] | null } | null = null;

  constructor(readonly provider: FileProvider, readonly settings = new EditorSettings()) {
    this.sync = new HapticSync(this.haptics, () =>
      (this.project?.tracks ?? []).map((t) => ({ suffix: t.suffix, actions: t.script.actions, maxPos: this.maxPos, minPos: this.minPos })));
    this.media.events.on('loaded', (d) => {
      if (d > 0) this.viewport.setDuration(Math.max(d, this.contentEndMs()));
      this.redraw();
    });
    this.media.events.on('seek', () => {
      this.sync.seek();
      this.scheduleViewSave();
    });
    this.media.events.on('pause', () => {
      this.sync.pause();
      this.scheduleViewSave();
    });
    this.viewport.events.on('change', () => this.scheduleViewSave());
    this.driveHapticsWhileHidden();
    if (typeof document !== 'undefined') {
      applyTheme(this.settings.get('theme'));
      // the page may be closed or killed while in the background: snapshot pending work now
      const flush = () => this.recoveryTimer && this.writeRecovery();
      document.addEventListener('visibilitychange', () => document.hidden && flush());
      window.addEventListener('pagehide', flush);
    }
    this.media.events.on('error', (msg) => toast(`Media: ${msg}`, 'danger'));
    this.settings.events.on('change', (key) => {
      // before the redraw below, so canvases pick up the new colours
      if (key === 'theme') applyTheme(this.settings.get('theme'));
      // generated patterns follow the grid and range: re-shape a live insert
      if (key === 'snap' || key === 'xGridMs' || key === 'yGrid' || key === 'minPos' || key === 'maxPos') this.refreshPatternSession();
      if ((key === 'maxPos' || key === 'minPos') && this.project) {
        this.project.maxPos = this.maxPos;
        this.project.minPos = this.minPos;
      }
      if (key === 'editLocked' && this.locked) this.selection.clear();
      if (key === 'playbackRate') this.media.rate = this.settings.get('playbackRate');
      if (key === 'seekSeconds') this.media.seekSeconds = this.settings.get('seekSeconds');
      if (key === 'hapticsEnabled') {
        this.sync.enabled = this.settings.get('hapticsEnabled');
        if (!this.sync.enabled) void this.haptics.stopAll();
      }
      this.redraw();
    });
    this.sync.enabled = this.settings.get('hapticsEnabled');
    this.media.rate = this.settings.get('playbackRate');
    this.media.seekSeconds = this.settings.get('seekSeconds');
    void this.loadPatterns();
    this.selection.subscribe(() => this.redraw());
  }

  // ---------------------------------------------------------------- edit lock

  /** True while editing is locked: the timeline only navigates. */
  get locked(): boolean {
    return this.settings.get('editLocked');
  }

  toggleLock(): void {
    this.settings.toggle('editLocked');
  }

  private lockToastAt = 0;

  /** Guard for edit operations: false (with a hint, at most every few seconds) when locked. */
  private canEdit(): boolean {
    if (!this.locked) return true;
    const now = Date.now();
    if (now - this.lockToastAt > 3000) {
      this.lockToastAt = now;
      toast('Editing is locked — press Ctrl+L or the lock button to edit', 'warning', 2500);
    }
    return false;
  }

  get maxPos(): number {
    return this.settings.get('maxPos');
  }

  get minPos(): number {
    return Math.min(this.settings.get('minPos'), this.maxPos - 1);
  }

  // ---------------------------------------------------------------- playback speed

  get playbackRate(): number {
    return this.settings.get('playbackRate');
  }

  setPlaybackRate(rate: number): void {
    this.settings.set('playbackRate', rate);
    this.events.emit('playbackRate', rate);
    this.events.emit('flash', `${rate}x`);
  }

  /**
   * Step the X or Y grid to the next larger (+1) / smaller (−1) size of the toolbar list.
   * Stops at either end (no wrap-around) and flashes the new size.
   */
  stepGrid(axis: 'x' | 'y', dir: -1 | 1): void {
    const opts = axis === 'x' ? X_GRID_OPTIONS : Y_GRID_OPTIONS;
    const key = axis === 'x' ? 'xGridMs' : 'yGrid';
    const cur = this.settings.get(key);
    let i = opts.findIndex((o) => o.value === cur);
    // custom value not in the list: step to the neighbour in that direction
    if (i < 0) i = dir > 0 ? opts.findIndex((o) => o.value > cur) - 1 : opts.findIndex((o) => o.value >= cur);
    const next = opts[i + dir];
    if (!next || i < -1) return;
    this.settings.set(key, next.value);
    this.events.emit('flash', `${axis.toUpperCase()} grid ${next.label}`);
  }

  /** Step to the next slower / faster speed. Does nothing at either end. */
  stepPlaybackRate(dir: -1 | 1): void {
    const rates: readonly number[] = PLAYBACK_RATES;
    const cur = this.playbackRate;
    let i = rates.indexOf(cur);
    if (i < 0) i = rates.findIndex((r) => r > cur) - (dir > 0 ? 1 : 0);
    const next = rates[i + dir];
    if (next === undefined) return;
    this.setPlaybackRate(next);
  }

  get isDirty(): boolean {
    return !!this.project?.isDirty;
  }

  redraw(): void {
    this.events.emit('redraw');
  }

  /** End of the furthest action / chapter, for timeline length when media is short or absent. */
  contentEndMs(): number {
    let end = 0;
    for (const t of this.project?.tracks ?? []) end = Math.max(end, t.script.actions.at(-1)?.at ?? 0);
    end = Math.max(end, this.project?.chaptersEnd ?? 0);
    return end + 5000;
  }

  // ---------------------------------------------------------------- open / save

  /** Ask to save/discard pending changes. Returns false if the user cancelled. */
  async confirmLeave(what: string): Promise<boolean> {
    if (!this.isDirty) return true;
    const choice = await unsavedChangesDialog(what);
    if (choice === 'cancel') return false;
    if (choice === 'save') return this.save();
    this.dropRecovery(); // discarded on purpose
    return true;
  }

  async open(target: OpenTarget): Promise<boolean> {
    if (this.target && this.target.dir === target.dir && this.target.entry.base === target.entry.base && this.target.entry.media === target.entry.media) {
      return true;
    }
    if (!(await this.confirmLeave('opening another file'))) return false;
    this.rememberView();
    const { dir, entry } = target;
    let scripts: LoadedScript[];
    try {
      scripts = await Promise.all(entry.scripts.map(async (s) => ({
        fileName: s.fileName,
        suffix: s.suffix,
        text: await this.provider.readText(joinPath(dir, s.fileName)),
      })));
    } catch (err) {
      toast(`Could not read funscripts: ${(err as Error).message}`, 'danger');
      return false;
    }
    let project: FunscriptProject;
    const mediaName = entry.media ?? `${entry.base}.media`;
    const delimiter = this.settings.get('suffixDelimiter');
    try {
      project = FunscriptProject.load(mediaName, scripts, delimiter);
    } catch (err) {
      toast(`Could not parse funscript: ${(err as Error).message}`, 'danger');
      return false;
    }
    project = await this.offerRecovery(fileKey(dir, entry), mediaName, scripts, delimiter) ?? project;
    project.maxPos = this.maxPos;
    project.minPos = this.minPos;
    this.setProject(project, target);
    this.setTrickplay(null);
    if (entry.media && entry.kind) {
      await this.media.load(this.provider.mediaUrl(joinPath(dir, entry.media)), entry.kind, entry.media);
      void this.loadPeaks(joinPath(dir, entry.media));
      if (entry.kind === 'video') void this.loadTrickplay(joinPath(dir, entry.media));
    } else {
      this.media.unload();
      this.setPeaks(null, 'none');
    }
    this.restoreView();
    this.events.emit('project');
    return true;
  }

  /** Unsaved work of an earlier session for this file: ask to restore it. Returns the restored project. */
  private async offerRecovery(path: string, mediaName: string, disk: LoadedScript[], delimiter: string): Promise<FunscriptProject | null> {
    const id = fileId(path);
    const rec = await this.recovery.get(id);
    if (!rec) return null;
    let recovered: FunscriptProject | null = null;
    try {
      recovered = FunscriptProject.recover(mediaName, rec.scripts, disk, delimiter);
    } catch {
      /* unreadable snapshot */
    }
    const plan = recovered?.savePlan();
    if (!recovered || !plan || plan.writes.length + plan.deletes.length === 0) {
      void this.recovery.delete(id); // nothing left that differs from the files on disk
      return null;
    }
    const choice = await recoveryDialog(rec.path, rec.time);
    if (choice === 'restore') return recovered;
    if (choice === 'discard') void this.recovery.delete(id);
    return null;
  }

  /** Snapshot (dirty) or forget (clean) the open file's unsaved work now. */
  private writeRecovery(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    const p = this.project;
    const t = this.target;
    if (!p || !t) return;
    const path = fileKey(t.dir, t.entry);
    if (p.isDirty) void this.recovery.put(fileId(path), { path, time: Date.now(), scripts: p.snapshot() });
    else void this.recovery.delete(fileId(path));
  }

  private scheduleRecovery(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => this.writeRecovery(), RECOVERY_DELAY_MS);
  }

  /** Forget the open file's snapshot (its changes were discarded). */
  private dropRecovery(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    const id = this.currentFileId;
    if (id) void this.recovery.delete(id);
  }

  close(): void {
    this.rememberView();
    this.setProject(null, null);
    this.media.unload();
    this.setPeaks(null, 'none');
    this.setTrickplay(null);
    this.events.emit('project');
  }

  // ---------------------------------------------------------------- view memory

  /** Id of the open file (hash of its path), used in the URL and as view-state key. */
  get currentFileId(): string | null {
    return this.target ? fileId(fileKey(this.target.dir, this.target.entry)) : null;
  }

  /** Store zoom, scroll and playhead of the open file. */
  rememberView(): void {
    if (this.viewSaveTimer) {
      clearTimeout(this.viewSaveTimer);
      this.viewSaveTimer = null;
    }
    const t = this.target;
    if (!t || !this.viewReady) return;
    const path = fileKey(t.dir, t.entry);
    const v = this.viewport;
    this.views.put(fileId(path), { path, msPerPx: v.msPerPx, startMs: v.startMs, timeMs: this.timeMs, durationMs: v.durationMs });
  }

  private scheduleViewSave(): void {
    if (!this.viewReady || this.viewSaveTimer) return;
    this.viewSaveTimer = setTimeout(() => this.rememberView(), 1000);
  }

  /** Apply the remembered view of the just opened file (or start at 0). */
  private restoreView(): void {
    const id = this.currentFileId;
    const saved = id ? this.views.get(id) : null;
    const duration = Math.max(this.media.durationMs, this.contentEndMs());
    if (saved) {
      this.viewport.setDuration(Math.max(duration, saved.durationMs || 0));
      this.viewport.setView(saved.msPerPx, saved.startMs);
      this.seek(Math.max(0, saved.timeMs || 0), false);
    } else {
      this.viewport.setDuration(duration);
      this.viewport.scrollTo(0);
      this.seek(0, false);
    }
    this.viewReady = true;
  }

  private setProject(project: FunscriptProject | null, target: OpenTarget | null): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    this.unsubProject?.();
    this.patternSession = null;
    this.selection.clear();
    this.selectedTrackIds.clear();
    this.project = project;
    this.target = target;
    this.viewReady = false;
    this.activeTrackId = project?.tracks[0]?.id ?? null;
    this.lastDirty = project?.isDirty ?? false; // restored work is unsaved
    this.unsubProject = project?.subscribe(() => this.onProjectChange()) ?? null;
    this.sync.seek();
    this.events.emit('tracks');
    this.events.emit('dirty', this.lastDirty);
    this.updateTitle();
  }

  private onProjectChange(): void {
    const p = this.project;
    if (!p) return;
    // drop selections that no longer exist (undo, delete, track removal)
    for (const id of this.selection.tracks()) {
      const t = p.tracks.find((x) => x.id === id);
      if (t) this.selection.prune(id, t.script.actions);
      else this.selection.clear(id);
    }
    for (const id of [...this.selectedTrackIds]) if (!p.tracks.some((t) => t.id === id)) this.selectedTrackIds.delete(id);
    if (this.activeTrackId && !p.tracks.some((t) => t.id === this.activeTrackId)) this.activeTrackId = p.tracks[0]?.id ?? null;
    this.sync.seek();
    if (!this.media.loaded) this.viewport.setDuration(this.contentEndMs());
    this.events.emit('change');
    this.scheduleRecovery();
    const dirty = p.isDirty;
    if (dirty !== this.lastDirty) {
      this.lastDirty = dirty;
      this.events.emit('dirty', dirty);
      this.updateTitle();
    }
    this.redraw();
  }

  private async loadPeaks(path: string): Promise<void> {
    this.peaksAbort?.abort();
    const ctrl = new AbortController();
    this.peaksAbort = ctrl;
    this.setPeaks(null, 'loading');
    try {
      const buf = await this.provider.loadPeaks(path, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (!buf) return this.setPeaks(null, 'error', 'no waveform for this file');
      const peaks = parseAudioPeaks(buf);
      this.setPeaks(peaks, 'ready');
      if (!this.media.durationMs) this.viewport.setDuration(Math.max(peaks.mix.durationMs, this.contentEndMs()));
    } catch (err) {
      if (!ctrl.signal.aborted) {
        console.warn('peaks failed', err);
        this.setPeaks(null, 'error', (err as Error).message);
      }
    }
  }

  private async loadTrickplay(path: string): Promise<void> {
    if (!this.provider.loadTrickplay) return;
    const ctrl = new AbortController();
    this.trickplayAbort = ctrl;
    try {
      const info = await this.provider.loadTrickplay(path, ctrl.signal);
      if (!ctrl.signal.aborted && info?.resolutions.length) this.setTrickplay(info);
    } catch (err) {
      if (!ctrl.signal.aborted) console.warn('trickplay failed', err);
    }
  }

  private setTrickplay(info: TrickplayInfo | null): void {
    if (!info) {
      this.trickplayAbort?.abort();
      this.trickplayAbort = null;
    }
    if (this.trickplay === info) return;
    this.trickplay = info;
    this.events.emit('trickplay', info);
    this.redraw();
  }

  private setPeaks(peaks: AudioPeaks | null, state: PeaksState, error = ''): void {
    this.peaks = peaks;
    this.peaksState = state;
    this.peaksError = error;
    this.events.emit('peaks', state);
    this.redraw();
  }

  /** Persist all changes. Returns true on success. */
  async save(): Promise<boolean> {
    const p = this.project;
    const target = this.target;
    if (!p || !target || this.saving) return !p;
    this.saving = true;
    try {
      // chapters / metadata without any funscript would be lost: store them in the default one
      const created = p.ensureTrackForUnsavedData();
      if (created) {
        this.setActiveTrack(created.id);
        toast(`Created ${p.fileNameOf(created)} to store chapters and metadata`, 'info');
      }
      const plan = p.savePlan();
      for (const w of plan.writes) await this.provider.writeText(joinPath(target.dir, w.fileName), w.text);
      for (const d of plan.deletes) await this.provider.deleteFile(joinPath(target.dir, d));
      p.markSaved(plan);
      this.writeRecovery(); // saved: forget the snapshot (edits made meanwhile are kept)
      // keep the browser entry in sync with what is on disk now
      target.entry = {
        ...target.entry,
        scripts: p.tracks.map((t) => ({ fileName: p.fileNameOf(t), suffix: t.suffix })),
      };
      const n = plan.writes.length + plan.deletes.length;
      toast(n === 0 ? 'Nothing to save' : `Saved ${plan.writes.length} file(s)${plan.deletes.length ? `, deleted ${plan.deletes.length}` : ''}`, 'success');
      this.events.emit('tracks');
      return true;
    } catch (err) {
      toast(`Save failed: ${(err as Error).message}`, 'danger', 6000);
      return false;
    } finally {
      this.saving = false;
    }
  }

  private updateTitle(): void {
    const name = this.target?.entry.media ?? this.target?.entry.base;
    document.title = `${this.isDirty ? '• ' : ''}${name ? `${name} – ` : ''}Funscript Editor`;
  }

  // ---------------------------------------------------------------- tracks

  setActiveTrack(id: string, mode: 'replace' | 'toggle' = 'replace'): void {
    this.activeTrackId = id;
    if (mode === 'replace') {
      this.selectedTrackIds.clear();
      this.selectedTrackIds.add(id);
    } else if (this.selectedTrackIds.has(id)) {
      this.selectedTrackIds.delete(id);
    } else {
      this.selectedTrackIds.add(id);
    }
    this.events.emit('trackSelection');
    this.redraw();
  }

  /** Select the previous / next funscript (keyboard track navigation); first selects the active one. */
  stepTrack(dir: -1 | 1): void {
    const tracks = this.project?.tracks ?? [];
    if (tracks.length === 0) return;
    const i = tracks.findIndex((t) => t.id === this.activeTrackId);
    const explicit = i >= 0 && this.selectedTrackIds.has(this.activeTrackId!);
    const next = i < 0 ? 0 : explicit ? Math.min(tracks.length - 1, Math.max(0, i + dir)) : i;
    this.setActiveTrack(tracks[next]!.id);
  }

  activeTrack(): Track | null {
    return this.project?.tracks.find((t) => t.id === this.activeTrackId) ?? null;
  }

  /** Add a new track with a unique placeholder name and request name editing. */
  addTrack(): Track | null {
    if (!this.canEdit()) return null;
    const p = this.project;
    if (!p) {
      toast('Open a media file first', 'warning');
      return null;
    }
    let name = p.isSuffixAvailable('') ? '' : 'new';
    for (let i = 2; !p.isSuffixAvailable(name); i++) name = `new${i}`;
    const track = p.addTrack(name);
    this.setActiveTrack(track.id);
    this.events.emit('tracks');
    this.events.emit('editTrackName', track.id);
    return track;
  }

  /** Copy the active funscript into a new track (suffix `<suffix>.copy`, then `.copy2` …) and start renaming it. */
  cloneTrack(): Track | null {
    if (!this.canEdit()) return null;
    const p = this.project;
    const id = this.activeTrackId ?? (this.selectedTrackIds.size === 1 ? [...this.selectedTrackIds][0]! : null);
    if (!p || !id) {
      toast('Select a funscript to copy first (click its name)', 'warning');
      return null;
    }
    const src = p.track(id).suffix;
    const base = src ? `${src}.copy` : 'copy';
    let name = base;
    for (let i = 2; !p.isSuffixAvailable(name); i++) name = `${base}${i}`;
    const track = p.cloneTrack(id, name);
    this.setActiveTrack(track.id);
    this.events.emit('tracks');
    this.events.emit('editTrackName', track.id);
    return track;
  }

  renameTrack(id: string, suffix: string): string | null {
    if (this.locked) return 'Editing is locked';
    try {
      this.project?.renameTrack(id, suffix.trim());
      this.events.emit('tracks');
      return null;
    } catch (err) {
      return err instanceof ProjectError ? err.message : String(err);
    }
  }

  /** Delete the selected tracks (or the active one) after confirmation. */
  async deleteSelectedTracks(): Promise<void> {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p) return;
    const ids = this.selectedTrackIds.size ? [...this.selectedTrackIds] : this.activeTrackId ? [this.activeTrackId] : [];
    if (ids.length === 0) {
      toast('Select a funscript first (click its name)', 'warning');
      return;
    }
    const names = ids.map((id) => p.fileNameOf(p.track(id)));
    const ok = await confirmDialog(
      ids.length > 1 ? `Delete ${ids.length} funscripts?` : 'Delete funscript?',
      `${names.join(', ')} will be removed. The file${names.length > 1 ? 's are' : ' is'} deleted from disk when you save.`,
      'Delete',
    );
    if (!ok) return;
    p.removeTracks(ids);
    this.events.emit('tracks');
  }

  // ---------------------------------------------------------------- points

  private selectionMap(): Map<string, number[]> {
    const m = new Map<string, number[]>();
    for (const id of this.selection.tracks()) m.set(id, [...this.selection.get(id)]);
    return m;
  }

  /** Insert a point (snapped), select it. Returns false if a point already exists there. */
  insertPoint(trackId: string, at: number, pos: number): boolean {
    if (!this.canEdit()) return false;
    const p = this.project;
    if (!p) return false;
    const inserted = p.insertPoint(trackId, at, pos, this.settings.snap);
    if (!inserted) return false;
    this.selection.click(trackId, inserted.at, false);
    return true;
  }

  /** Insert at the playhead in the active track. */
  insertAtPlayhead(pos: number): void {
    if (!this.canEdit()) return;
    const t = this.activeTrack();
    if (!t) return;
    const snap = this.settings.snap;
    // keep time exact at the playhead; only snap the position
    const p = this.project!.insertPoint(t.id, this.media.currentMs, pos, { ...snap, xGridMs: snap.enabled ? 1 : snap.xGridMs });
    if (p) this.selection.click(t.id, p.at, false);
  }

  deleteSelection(): void {
    if (!this.canEdit()) return;
    if (!this.project || this.selection.isEmpty()) return;
    this.project.deletePoints(this.selectionMap());
    this.selection.clear();
  }

  /** Move the selection so that `master` lands on the snapped target. */
  moveSelectionTo(master: Action, targetAt: number, targetPos: number): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p || this.selection.isEmpty()) return;
    const { dAt, dPos } = this.dragDelta(master, targetAt, targetPos);
    const moved = p.movePoints(this.selectionMap(), dAt, dPos);
    this.reselect(moved);
  }

  /**
   * Delta for dragging the selection so `master` lands on the target: grid-snapped, and with
   * `alignPoints` on, in time onto the dragged point's own original time (purely vertical moves)
   * or a nearby point of another funscript (`alignAt`, else null); the closer one wins, the own
   * time on a tie. Near = half the X grid when snapping, else a few pixels.
   */
  dragDelta(master: Action, targetAt: number, targetPos: number): { dAt: number; dPos: number; alignAt: number | null } {
    const snap = this.settings.snap;
    const d = masterDelta(master, targetAt, targetPos, snap, this.maxPos, this.minPos);
    const p = this.project;
    if (!p || !this.settings.get('alignPoints') || this.selection.isEmpty()) return { ...d, alignAt: null };
    const threshold = snap.enabled ? snap.xGridMs / 2 : ALIGN_PX * this.viewport.msPerPx;
    const tracks = p.tracks.map((t) => ({ id: t.id, actions: t.script.actions, skip: this.selection.get(t.id) }));
    const rawDAt = targetAt - master.at;
    const own = Math.abs(rawDAt);
    const a = alignDelta(this.selectionMap(), tracks, rawDAt, threshold);
    // distance of the match to where its moving point would be without aligning
    if (a && Math.abs(a.dAt - rawDAt) < own) return { dAt: a.dAt, dPos: d.dPos, alignAt: a.alignAt };
    if (own <= threshold) return { dAt: 0, dPos: d.dPos, alignAt: master.at };
    return { ...d, alignAt: null };
  }

  /** Move by a raw delta (keyboard nudging). */
  nudgeSelection(dAt: number, dPos: number): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p || this.selection.isEmpty()) return;
    this.reselect(p.movePoints(this.selectionMap(), dAt, dPos));
  }

  snapSelection(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p || this.selection.isEmpty()) return;
    const s = this.settings.snap;
    this.reselect(p.snapPoints(this.selectionMap(), { ...s, enabled: true }));
  }

  /** Mirror the selected points vertically (one undo step across tracks). */
  invertSelection(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p || this.selection.isEmpty()) return;
    p.invertPoints(this.selectionMap());
  }

  /** True when exactly two points of one funscript are selected (the precondition of `fillSelection`). */
  get canFill(): boolean {
    const ids = this.selection.tracks();
    return this.selection.size === 2 && ids.length === 1;
  }

  /** Fill the gap between the two selected points with interpolated points on the X grid. */
  fillSelection(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p) return;
    if (!this.canFill) {
      toast('Select exactly two points in one funscript to fill between them', 'warning');
      return;
    }
    const id = this.selection.tracks()[0]!;
    const [from, to] = [...this.selection.get(id)] as [number, number];
    const ats = p.fillPoints(id, from, to, this.settings.snap.xGridMs);
    if (ats.length === 0) {
      toast('No X grid step between the two points', 'info');
      return;
    }
    this.reselect(new Map([[id, ats]]));
  }

  cleanSelection(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p) return;
    const map = this.selectionMap();
    if (![...map.values()].some((a) => a.length >= 2)) {
      toast('Select at least two points in a track to clean', 'warning');
      return;
    }
    const s = this.settings.snap;
    this.reselect(p.cleanPoints(map, { epsilon: this.settings.get('cleanEpsilon'), resampleGridMs: s.enabled ? s.xGridMs : undefined }));
  }

  selectAllInActive(): void {
    if (this.locked) return;
    const t = this.activeTrack();
    if (t) this.selection.set(t.id, t.script.actions.map((a) => a.at));
  }

  /** Select all points of a track inside the time range. */
  selectRange(trackId: string, fromMs: number, toMs: number, additive: boolean): void {
    if (this.locked) return;
    const t = this.project?.track(trackId);
    if (!t) return;
    const a = t.script.actions;
    this.selection.set(trackId, a.slice(lowerBound(a, fromMs), upperBound(a, toMs)).map((x) => x.at), additive);
  }

  private reselect(moved: Map<string, number[]>): void {
    this.selection.clear();
    for (const [id, ats] of moved) this.selection.set(id, ats, true);
  }

  // ---------------------------------------------------------------- clipboard

  private selectionSignature(): string {
    return this.selection.tracks().map((id) => `${id}:${[...this.selection.get(id)].sort((a, b) => a - b).join(',')}`).join('|');
  }

  /** Track whose selection is copied: the active one if it has a selection, else the first with one. */
  private copySourceTrack(): Track | null {
    const p = this.project;
    if (!p) return null;
    const active = this.activeTrack();
    if (active && this.selection.get(active.id).size) return active;
    const id = this.selection.tracks().find((t) => this.selection.get(t).size);
    return id ? p.tracks.find((t) => t.id === id) ?? null : null;
  }

  /** Copy the selected points (of one track). Returns false when nothing is selected. */
  copySelection(): boolean {
    if (this.locked) return false;
    const t = this.copySourceTrack();
    if (!t) return false;
    const sel = this.selection.get(t.id);
    const pts = t.script.actions.filter((a) => sel.has(a.at));
    if (pts.length === 0) return false;
    const first = pts[0]!.at;
    this.clipboard = {
      pattern: pts.map((a) => ({ at: a.at - first, pos: a.pos })),
      nextAt: pts[pts.length - 1]!.at,
      signature: this.selectionSignature(),
    };
    toast(`Copied ${pts.length} point${pts.length === 1 ? '' : 's'}`, 'info', 1200);
    return true;
  }

  cutSelection(): void {
    if (!this.canEdit()) return;
    if (this.copySelection()) this.deleteSelection();
  }

  /**
   * Paste into the active track. By default the pattern's first point lands on the last
   * point of the previously copied / pasted block (so repeated pastes build a loop).
   * If the user selected something else since, it lands on the earliest selected point
   * of the active track instead, replacing it.
   */
  paste(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    const t = this.activeTrack();
    const cb = this.clipboard;
    if (!p || !t) return;
    if (!cb) {
      toast('Nothing to paste — copy points with Ctrl+C first', 'warning');
      return;
    }
    let anchor = cb.nextAt;
    if (this.selectionSignature() !== cb.signature) {
      const sel = [...this.selection.get(t.id)];
      if (sel.length) anchor = Math.min(...sel);
    }
    const ats = p.pastePoints(t.id, cb.pattern, anchor);
    if (ats.length === 0) return;
    this.selection.clear();
    this.selection.set(t.id, ats);
    cb.nextAt = ats[ats.length - 1]!;
    cb.signature = this.selectionSignature();
    if (!this.media.playing) this.viewport.reveal(cb.nextAt);
  }

  // ---------------------------------------------------------------- patterns

  get patternConfig(): PatternConfig {
    return this.settings.get('patternConfig');
  }

  /** Change pattern settings; a live insert (still selected) is re-generated immediately. */
  setPatternConfig(patch: Partial<PatternConfig>): void {
    const cur = this.patternConfig;
    if (patch.custom && patch.custom.name !== cur.custom.name) this.customDraft = null;
    this.settings.set('patternConfig', { ...cur, ...patch });
    this.patternChanged();
  }

  /** Unsaved point edits of the selected custom pattern (null discards them). */
  setCustomDraft(points: readonly Action[] | null): void {
    const name = this.patternConfig.custom.name;
    this.customDraft = points && name !== null ? { name, points: toRelativePattern(points) } : null;
    this.patternChanged();
  }

  /** Points of the selected custom pattern: the draft if edited, else the saved version. */
  customPatternPoints(): Action[] | null {
    const name = this.patternConfig.custom.name;
    if (name === null) return null;
    if (this.customDraft?.name === name) return this.customDraft.points;
    return this.patterns.find((p) => p.name === name)?.points.map((a) => ({ ...a })) ?? null;
  }

  private patternChanged(): void {
    this.patternVersion++;
    this.refreshPatternSession();
    this.events.emit('patternConfig');
    this.redraw();
  }

  /** The configured pattern, or null when it cannot be generated (no custom pattern). */
  patternSpec(): PatternSpec | null {
    const c = this.patternConfig;
    switch (c.type) {
      case 'sine':
        return { type: 'sine', ...c.sine };
      case 'rectangle':
        return { type: 'rectangle', ...c.rectangle };
      case 'sawtooth':
        return { type: 'sawtooth', ...c.sawtooth };
      case 'custom': {
        const points = this.customPatternPoints();
        return points && points.length > 0 ? { type: 'custom', points } : null;
      }
    }
  }

  private generate(spec: PatternSpec, anchor: Action, loops: number): Action[] {
    return generatePattern(spec, { anchor, minPos: this.minPos, maxPos: this.maxPos, snap: this.settings.snap, loops });
  }

  /** The last insert is live while it is the newest edit and exactly its points are selected. */
  private patternSessionLive(): boolean {
    const s = this.patternSession;
    const p = this.project;
    if (!s || !p || this.locked || !s.cmd || p.history.peek() !== s.cmd) return false;
    const tracks = this.selection.tracks();
    if (tracks.length !== 1 || tracks[0] !== s.trackId) return false;
    const sel = this.selection.get(s.trackId);
    return sel.size === s.ats.length && s.ats.every((at) => sel.has(at));
  }

  private refreshPatternSession(): void {
    if (this.patternSessionLive()) this.rebuildPatternSession();
    else this.patternSession = null;
  }

  /** (Re-)insert the whole session as one undo step and select its points. */
  private rebuildPatternSession(): void {
    const s = this.patternSession;
    const p = this.project;
    const spec = this.patternSpec();
    if (!s || !p || !spec) return;
    if (s.cmd && p.history.peek() === s.cmd) p.history.undo();
    const points = this.generate(spec, s.anchor, this.patternConfig.loops * s.blocks);
    s.ats = p.pastePoints(s.trackId, points, s.anchor.at, `Insert pattern (${points.length} points)`);
    s.cmd = p.history.peek() ?? null;
    this.selection.clear();
    this.selection.set(s.trackId, s.ats);
  }

  /**
   * Insert the configured pattern (Ctrl+Shift+V): at the latest selected point of the
   * active track (or the playhead), or — while the previous insert is still selected —
   * chained after it. The inserted points stay selected and follow setting changes.
   */
  insertPattern(): void {
    if (!this.canEdit()) return;
    const p = this.project;
    if (!p) {
      toast('Open a media file first', 'warning');
      return;
    }
    this.events.emit('patternPanel');
    if (!this.patternSpec()) {
      toast('Select a custom pattern first (right-click selected points → Save as pattern)', 'warning');
      return;
    }
    if (this.patternSessionLive()) {
      this.patternSession!.blocks++;
      this.rebuildPatternSession();
    } else {
      let track = this.activeTrack();
      let anchor = track ? this.lastSelectedPoint(track) : null;
      if (!anchor) {
        const other = p.tracks.find((t) => this.selection.get(t.id).size > 0);
        if (other) {
          track = other;
          anchor = this.lastSelectedPoint(other);
        }
      }
      if (!track) {
        toast('Add a funscript first', 'warning');
        return;
      }
      if (!anchor) {
        const at = Math.max(0, Math.round(this.timeMs));
        const pos = positionAt(track.script.actions, at);
        anchor = { at, pos: Number.isNaN(pos) ? this.minPos : clamp(Math.round(pos), this.minPos, this.maxPos) };
      }
      if (this.activeTrackId !== track.id) this.setActiveTrack(track.id);
      this.patternSession = { trackId: track.id, anchor, blocks: 1, cmd: null, ats: [] };
      this.rebuildPatternSession();
    }
    const end = this.patternSession?.ats.at(-1);
    if (end !== undefined && !this.media.playing) this.viewport.reveal(end);
  }

  /** Latest selected point of a track: patterns continue after a selected group. */
  private lastSelectedPoint(track: Track): Action | null {
    const sel = this.selection.get(track.id);
    if (sel.size === 0) return null;
    let max = -Infinity;
    for (const at of sel) if (at > max) max = at;
    const a = track.script.actions[indexAt(track.script.actions, max)];
    return a ? { ...a } : null;
  }

  /**
   * Ghost of the pattern as it would be inserted at the latest selected point of a track
   * (only with "Preview in editor" on; not for a live insert, while locked or with the
   * pattern tile hidden).
   */
  patternPreview(trackId: string): Action[] | null {
    const p = this.project;
    if (!p || this.locked || !this.settings.get('patternPreview') || !this.settings.get('panels').patterns || this.patternSessionLive()) return null;
    const track = p.tracks.find((t) => t.id === trackId);
    const anchor = track ? this.lastSelectedPoint(track) : null;
    if (!anchor) return null;
    const s = this.settings.snap;
    const key = `${trackId}|${anchor.at}|${anchor.pos}|${this.patternVersion}|${s.enabled}|${s.xGridMs}|${s.yGrid}|${this.minPos}|${this.maxPos}`;
    if (this.previewCache?.key !== key) {
      const spec = this.patternSpec();
      this.previewCache = { key, points: spec ? this.generate(spec, anchor, this.patternConfig.loops) : null };
    }
    return this.previewCache.points;
  }

  /** Warn and return false when a custom pattern is longer than the configured maximum. */
  checkPatternLength(points: readonly Action[]): boolean {
    const dur = points.length ? points[points.length - 1]!.at - points[0]!.at : 0;
    const max = this.settings.get('patternMaxSeconds') * 1000;
    if (dur <= max) return true;
    toast(`Pattern is ${(dur / 1000).toFixed(1)} s long — patterns can be at most ${max / 1000} s (Settings → Max pattern length).`, 'warning', 6000);
    return false;
  }

  async loadPatterns(): Promise<void> {
    if (!this.provider.loadPatterns) return;
    try {
      this.patterns = await this.provider.loadPatterns();
      this.patternVersion++;
      this.events.emit('patterns');
      this.events.emit('patternConfig');
    } catch (err) {
      console.warn('loading patterns failed', err);
    }
  }

  private async storePatterns(list: SavedPattern[]): Promise<boolean> {
    try {
      await this.provider.savePatterns?.(list);
    } catch (err) {
      toast(`Could not save patterns: ${(err as Error).message}`, 'danger', 6000);
      return false;
    }
    this.patterns = list;
    this.patternVersion++;
    this.events.emit('patterns');
    return true;
  }

  /** "Save as pattern": store the selected points of one track as `pattern-<n>`. */
  async savePatternFromSelection(): Promise<void> {
    if (this.locked) return;
    const t = this.copySourceTrack();
    const sel = t ? this.selection.get(t.id) : null;
    const pts = t && sel ? t.script.actions.filter((a) => sel.has(a.at)) : [];
    if (pts.length < 2) {
      toast('Select at least two points in one funscript to save a pattern', 'warning');
      return;
    }
    const points = toRelativePattern(pts);
    if (!this.checkPatternLength(points)) return;
    let n = 1;
    while (this.patterns.some((p) => p.name === `pattern-${n}`)) n++;
    const name = `pattern-${n}`;
    if (!(await this.storePatterns([...this.patterns, { name, points }]))) return;
    this.setPatternConfig({ type: 'custom', custom: { name } });
    this.events.emit('patternPanel');
    toast(`Saved as "${name}"`, 'success', 2000);
  }

  /** Save (create / rename / update) a custom pattern in the catalogue. */
  async saveCustomPattern(oldName: string | null, newName: string, points: readonly Action[]): Promise<boolean> {
    const name = newName.trim();
    if (!name || name.length > 100) {
      toast('Pattern name must be 1–100 characters', 'warning');
      return false;
    }
    const rel = toRelativePattern(points);
    if (rel.length === 0) {
      toast('A pattern needs at least one point', 'warning');
      return false;
    }
    if (!this.checkPatternLength(rel)) return false;
    if (name !== oldName && this.patterns.some((p) => p.name === name)) {
      toast(`A pattern named "${name}" already exists`, 'warning');
      return false;
    }
    const exists = oldName !== null && this.patterns.some((p) => p.name === oldName);
    const list = exists
      ? this.patterns.map((p) => (p.name === oldName ? { name, points: rel } : p))
      : [...this.patterns, { name, points: rel }];
    if (!(await this.storePatterns(list))) return false;
    this.customDraft = null;
    this.setPatternConfig({ type: 'custom', custom: { name } });
    return true;
  }

  async deleteCustomPattern(name: string): Promise<void> {
    if (!(await confirmDialog('Delete pattern?', `"${name}" will be removed from the pattern catalogue.`, 'Delete'))) return;
    if (!(await this.storePatterns(this.patterns.filter((p) => p.name !== name)))) return;
    if (this.patternConfig.custom.name === name) {
      this.customDraft = null;
      this.setPatternConfig({ custom: { name: this.patterns[0]?.name ?? null } });
    }
  }

  undo(): void {
    if (!this.canEdit()) return;
    this.project?.undo();
  }

  redo(): void {
    if (!this.canEdit()) return;
    this.project?.redo();
  }

  // ---------------------------------------------------------------- navigation

  /** Seek to the previous/next action of the active track. */
  stepPoint(dir: -1 | 1): void {
    const t = this.activeTrack();
    if (!t) return;
    const a = t.script.actions;
    const now = Math.round(this.media.currentMs);
    let target: Action | undefined;
    if (dir > 0) target = a[upperBound(a, now)];
    else target = a[lowerBound(a, now) - 1];
    if (!target) return;
    this.seek(target.at);
    if (!this.locked && indexAt(a, target.at) >= 0) this.selection.click(t.id, target.at, false);
  }

  /** Jump back (-1) / forward (+1) by the configured seek distance. */
  jump(dir: -1 | 1): void {
    this.seek(this.timeMs + dir * this.settings.get('seekSeconds') * 1000);
  }

  /** Go to the end of the media (or the last point / chapter without media). */
  seekEnd(): void {
    const end = this.media.durationMs || Math.max(0, this.contentEndMs() - 5000);
    this.seek(end);
  }

  /**
   * Jump to the start of the previous (−1) / next (+1) chapter. Going back from inside a
   * chapter first goes to its own start (like "previous track" in a player).
   */
  stepChapter(dir: -1 | 1): void {
    const chapters = this.project?.chapters ?? [];
    if (chapters.length === 0) return;
    const now = Math.round(this.timeMs);
    const TOL = 250; // pressing "previous" right after a chapter start goes one further back
    const target = dir > 0
      ? chapters.find((c) => c.startMs > now + 1)
      : [...chapters].reverse().find((c) => c.startMs < now - TOL);
    if (target) this.seek(target.startMs);
    else if (dir < 0) this.seek(0);
  }

  /** Go to t = 0 and scroll the timeline to the start. */
  seekStart(): void {
    this.seek(0, false);
    this.viewport.scrollTo(0);
  }

  /** Seek the playhead. `reveal` scrolls minimally so the target is visible. */
  seek(ms: number, reveal = true): void {
    this.media.seek(ms);
    if (!this.media.loaded) this.fakeTime = Math.max(0, ms);
    if (reveal) this.viewport.reveal(ms);
    this.redraw();
  }

  /** Playhead for projects without media. */
  private fakeTime = 0;

  get timeMs(): number {
    return this.media.loaded ? this.media.currentMs : this.fakeTime;
  }

  // ---------------------------------------------------------------- haptics

  async connectIntiface(): Promise<void> {
    await this.haptics.connect(this.settings.get('intifaceUrl'));
    if (this.haptics.state === 'error') toast(`Intiface: ${this.haptics.lastError || 'connection failed'}`, 'danger');
  }

  /**
   * Background tabs get no animation frames (the timeline's `frame()` calls stop) while media
   * keeps playing, which would leave devices at their last intensity / mid-stroke. While hidden,
   * tick from a timer instead; if the browser throttles it too (muted tabs: ~1/s), stop the
   * devices rather than drive them with stale positions.
   */
  private driveHapticsWhileHidden(): void {
    if (typeof document === 'undefined') return;
    let timer: ReturnType<typeof setInterval> | undefined;
    document.addEventListener('visibilitychange', () => {
      clearInterval(timer);
      timer = undefined;
      if (!document.hidden) return;
      let last = performance.now();
      let starved = false;
      timer = setInterval(() => {
        const now = performance.now();
        const late = now - last > HIDDEN_MAX_GAP_MS;
        last = now;
        if (late && this.media.playing) {
          if (!starved) this.sync.pause();
          starved = true;
          return;
        }
        starved = false;
        this.frame();
      }, HIDDEN_TICK_MS);
    });
  }

  /** Called every animation frame by the timeline (and by a timer while the tab is hidden). */
  frame(): void {
    this.sync.tick(this.timeMs, this.media.playing);
  }
}
