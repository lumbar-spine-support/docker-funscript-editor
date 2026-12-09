import { X_GRID_OPTIONS, Y_GRID_OPTIONS } from '@fse/funscript-core';
import { PLAYBACK_RATES, type FunscriptEditor } from './editor.ts';
import type { EditorSettingsData } from './settings.ts';
import { h, icon } from './util/dom.ts';

type ToggleKey = 'follow' | 'areaFill' | 'velocityColor' | 'snap' | 'alignPoints';

export interface ActionBarHooks {
  openSettings(): void;
  openShortcuts(): void;
}

const rateLabel = (r: number) => `${r}x`;

/** The single toolbar (no menu bar): file / view / edit groups, transport, and right-side buttons. */
export class ActionBar {
  readonly element: HTMLElement;
  private readonly toggles = new Map<ToggleKey, HTMLButtonElement>();
  private readonly saveBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly lockBtn: HTMLButtonElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly cloneBtn: HTMLButtonElement;
  private readonly delBtn: HTMLButtonElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly rateSel: HTMLSelectElement;
  private readonly rateFlash: HTMLElement;
  private flashTimer = 0;
  private readonly xGrid: HTMLSelectElement;
  private readonly yGrid: HTMLSelectElement;

  constructor(private readonly editor: FunscriptEditor, hooks: ActionBarHooks) {
    const btn = (iconName: string, title: string, onclick: () => void, extra = '') =>
      h('button.btn.btn-sm.btn-outline-secondary.fse-tb-btn', { type: 'button', title, 'aria-label': title, onclick, class: extra }, icon(iconName));

    const toggle = (key: ToggleKey, iconName: string, title: string) => {
      const b = btn(iconName, title, () => editor.settings.toggle(key));
      b.setAttribute('aria-pressed', 'false');
      this.toggles.set(key, b);
      return b;
    };

    this.saveBtn = btn('floppy', 'Save (Ctrl+S)', () => void editor.save());
    this.undoBtn = btn('arrow-counterclockwise', 'Undo (Ctrl+Z)', () => editor.undo());
    this.redoBtn = btn('arrow-clockwise', 'Redo (Ctrl+Y)', () => editor.redo());
    this.lockBtn = btn('unlock', 'Lock editing (Ctrl+L)', () => editor.toggleLock(), 'fse-lock-btn');
    this.lockBtn.setAttribute('aria-pressed', 'false');
    this.addBtn = btn('file-earmark-plus', 'Add funscript (Ctrl+Alt+N)', () => editor.addTrack());
    this.cloneBtn = btn('files', 'Copy funscript (Ctrl+Alt+D)', () => editor.cloneTrack());
    this.delBtn = btn('file-earmark-x', 'Delete selected funscript(s)', () => void editor.deleteSelectedTracks());
    this.playBtn = btn('play-fill', 'Play / pause (Space)', () => editor.media.toggle());
    this.rateSel = h('select.form-select.form-select-sm.fse-tb-select.fse-tb-rate', { title: 'Playback speed (Shift+J / Shift+L)', 'aria-label': 'Playback speed' },
      ...PLAYBACK_RATES.map((r) => h('option', { value: String(r) }, rateLabel(r))));
    this.rateSel.addEventListener('change', () => {
      editor.setPlaybackRate(Number(this.rateSel.value));
      this.rateSel.blur();
    });
    this.rateFlash = h('div.fse-rate-flash', { 'aria-live': 'polite' });
    document.body.append(this.rateFlash);
    editor.events.on('flash', (text) => this.flash(text));

    this.xGrid = h('select.form-select.form-select-sm.fse-tb-select', { title: 'X grid size', 'aria-label': 'X grid size' },
      ...X_GRID_OPTIONS.map((o) => h('option', { value: String(o.value) }, o.label)));
    this.xGrid.addEventListener('change', () => editor.settings.set('xGridMs', Number(this.xGrid.value)));
    this.yGrid = h('select.form-select.form-select-sm.fse-tb-select', { title: 'Y grid size', 'aria-label': 'Y grid size' },
      ...Y_GRID_OPTIONS.map((o) => h('option', { value: String(o.value) }, o.label)));
    this.yGrid.addEventListener('change', () => editor.settings.set('yGrid', Number(this.yGrid.value)));

    const group = (label: string, ...children: HTMLElement[]) =>
      h('div.fse-tb-group', { role: 'group', 'aria-label': label }, h('span.fse-tb-group-label', null, label), h('div.btn-group.btn-group-sm', null, ...children));

    this.element = h('div.fse-actionbar', { role: 'toolbar', 'aria-label': 'Editor actions' },
      group('File',
        this.saveBtn,
        this.addBtn,
        this.cloneBtn,
        this.delBtn),
      group('Edit', this.lockBtn, this.undoBtn, this.redoBtn,
        toggle('alignPoints', 'align-center', 'Align in time while dragging: to the point\'s own original time or to points of other funscripts (A)')),
      group('View',
        toggle('follow', 'crosshair', 'Follow media while playing (F)'),
        toggle('areaFill', 'square-half', 'Fill area below funscript'),
        toggle('velocityColor', 'speedometer2', 'Colour by velocity (blue = slow, red = fast)')),
      group('Grid',
        toggle('snap', 'magnet', 'Snap to grid (S)'),
        h('span.input-group-text.fse-tb-addon', { title: 'X grid' }, 'X'),
        this.xGrid,
        h('span.input-group-text.fse-tb-addon', { title: 'Y grid' }, 'Y'),
        this.yGrid),
      h('div.fse-tb-transport', null,
        h('div.btn-group.btn-group-sm', { role: 'group', 'aria-label': 'Playback' }, this.playBtn),
        this.rateSel),
      h('div.fse-tb-spacer'),
      h('div.btn-group.btn-group-sm', null,
        btn('keyboard', 'Keyboard shortcuts (?)', () => hooks.openShortcuts()),
        btn('gear', 'Settings & Intiface', () => hooks.openSettings())));

    editor.settings.events.on('change', (k) => this.syncSettings(k));
    editor.events.on('dirty', () => this.syncState());
    editor.events.on('change', () => this.syncState());
    editor.events.on('project', () => this.syncState());
    editor.media.events.on('play', () => this.syncPlay());
    editor.media.events.on('pause', () => this.syncPlay());
    editor.media.events.on('unload', () => this.syncPlay());
    this.syncSettings();
    this.syncState();
  }

  private syncSettings(key?: keyof EditorSettingsData): void {
    const s = this.editor.settings;
    if (!key || key === 'editLocked') {
      const locked = s.get('editLocked');
      this.lockBtn.classList.toggle('active', locked);
      this.lockBtn.setAttribute('aria-pressed', String(locked));
      this.lockBtn.replaceChildren(icon(locked ? 'lock-fill' : 'unlock'));
      this.lockBtn.title = locked ? 'Editing locked — click to edit (Ctrl+L)' : 'Lock editing (Ctrl+L)';
      this.lockBtn.setAttribute('aria-label', this.lockBtn.title);
      this.syncState();
    }
    for (const [k, b] of this.toggles) {
      if (key && key !== k) continue;
      const on = s.get(k);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    this.xGrid.value = String(s.get('xGridMs'));
    this.yGrid.value = String(s.get('yGrid'));
    this.rateSel.value = String(s.get('playbackRate'));
    if (this.rateSel.selectedIndex < 0) this.rateSel.value = '1';
    this.xGrid.disabled = this.yGrid.disabled = !s.get('snap');
  }

  private syncState(): void {
    const ed = this.editor;
    const dirty = ed.isDirty;
    this.saveBtn.classList.toggle('fse-dirty', dirty);
    this.saveBtn.disabled = !ed.project;
    const h = ed.project?.history;
    const locked = ed.locked;
    this.undoBtn.disabled = locked || !h?.canUndo;
    this.redoBtn.disabled = locked || !h?.canRedo;
    this.addBtn.disabled = locked || !ed.project;
    this.cloneBtn.disabled = locked || !ed.project?.tracks.length;
    this.delBtn.disabled = locked || !ed.project;
    this.undoBtn.title = h?.undoLabel ? `Undo ${h.undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
    this.redoBtn.title = h?.redoLabel ? `Redo ${h.redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)';
    this.syncPlay();
  }

  private syncPlay(): void {
    const playing = this.editor.media.playing;
    this.playBtn.replaceChildren(icon(playing ? 'pause-fill' : 'play-fill'));
    this.playBtn.disabled = !this.editor.media.loaded;
  }

  /** Briefly show a value (speed, grid size) in the middle of the screen. */
  private flash(text: string): void {
    this.rateFlash.textContent = text;
    this.rateFlash.classList.remove('fse-show');
    void this.rateFlash.offsetWidth; // restart the transition
    this.rateFlash.classList.add('fse-show');
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => this.rateFlash.classList.remove('fse-show'), 700);
  }
}
