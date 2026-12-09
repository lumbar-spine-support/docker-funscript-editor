import type { FunscriptEditor } from '../editor.ts';
import { h } from '../util/dom.ts';
import { ChapterRow } from './chapter-row.ts';
import type { CanvasRow } from './row.ts';
import { RulerRow } from './ruler-row.ts';
import { TrackRow, type MovePreview } from './track-row.ts';
import { TrickplayRow } from './trickplay-row.ts';
import { WaveformRow } from './waveform-row.ts';

/**
 * The multi-track timeline: ruler, waveform, chapters and one row per funscript,
 * all sharing the editor viewport and one playhead. Runs the render loop.
 */
export class Timeline {
  readonly element: HTMLElement;
  private readonly fixedRows: CanvasRow[];
  private readonly tracksEl: HTMLElement;
  private readonly scrollbar: HTMLElement;
  private readonly thumb: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly labelResizer: HTMLElement;
  /** Folded (collapsed) tracks, by track id. */
  private readonly folded = new Set<string>();
  private trackRows = new Map<string, TrackRow>();
  private readonly preview: { value: MovePreview | null } = { value: null };
  private dirty = true;
  private raf = 0;
  private readonly widthRo: ResizeObserver;

  constructor(private readonly editor: FunscriptEditor) {
    const ruler = new RulerRow(editor);
    const trickplay = new TrickplayRow(editor);
    const wave = new WaveformRow(editor);
    const chapters = new ChapterRow(editor);
    this.fixedRows = [ruler, trickplay, wave, chapters];
    this.tracksEl = h('div.fse-tracks');
    this.emptyEl = h('div.fse-tracks-empty', null, 'No funscripts yet — use ', h('strong', null, 'Add Funscript'), ' in the toolbar.');
    this.thumb = h('div.fse-hscroll-thumb');
    this.scrollbar = h('div.fse-hscroll', null, h('div.fse-row-label'), h('div.fse-hscroll-track', null, this.thumb));
    this.labelResizer = h('div.fse-label-resizer', { title: 'Drag to resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize label column' });
    this.element = h('div.fse-timeline', { tabindex: -1 },
      ...this.fixedRows.map((r) => r.element),
      this.tracksEl,
      this.scrollbar,
      this.labelResizer);
    this.applyLabelWidth();
    editor.settings.events.on('change', (k) => {
      if (k === 'labelWidth') this.applyLabelWidth();
      if (k === 'editLocked') {
        this.cancelDrag();
        this.element.classList.toggle('fse-locked', editor.settings.get('editLocked'));
        this.refreshLabels();
      }
    });
    this.element.classList.toggle('fse-locked', editor.settings.get('editLocked'));
    this.setupLabelResizer();

    // viewport width follows the canvas area
    this.widthRo = new ResizeObserver(() => {
      const w = wave.canvas.parentElement!.clientWidth;
      if (w > 0) editor.viewport.setWidth(w);
    });
    this.widthRo.observe(wave.canvas.parentElement!);

    this.element.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.setupScrollbar();

    editor.events.on('redraw', () => this.invalidate());
    editor.viewport.events.on('change', () => this.invalidate());
    editor.events.on('tracks', () => this.syncTracks());
    editor.events.on('project', () => this.syncTracks());
    editor.events.on('change', () => this.refreshLabels());
    editor.events.on('trackSelection', () => this.refreshLabels());
    editor.events.on('editTrackName', (id) => requestAnimationFrame(() => this.trackRows.get(id)?.focusName()));
    editor.haptics.onAssignmentsChange(() => this.refreshLabels());
    editor.haptics.onDevicesChange(() => this.refreshLabels());
    this.syncTracks();
    this.loop();
  }

  invalidate(): void {
    this.dirty = true;
  }

  /** Cancel an in-progress drag in any row; returns true if one was cancelled. */
  cancelDrag(): boolean {
    let any = false;
    for (const r of this.trackRows.values()) any = r.cancelDrag() || any;
    return any;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.widthRo.disconnect();
    for (const r of [...this.fixedRows, ...this.trackRows.values()]) r.dispose();
  }

  private applyLabelWidth(): void {
    this.element.style.setProperty('--fse-label-width', `${this.editor.settings.get('labelWidth')}px`);
  }

  private setupLabelResizer(): void {
    const el = this.labelResizer;
    let drag: { x: number; w: number } | null = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, w: this.editor.settings.get('labelWidth') };
      el.classList.add('fse-dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const max = Math.max(120, this.element.clientWidth - 200);
      const w = Math.round(Math.min(max, Math.max(90, drag.w + e.clientX - drag.x)));
      this.editor.settings.set('labelWidth', w);
    });
    const end = () => {
      drag = null;
      el.classList.remove('fse-dragging');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => this.editor.settings.set('labelWidth', 170));
  }

  private toggleFold(id: string): void {
    if (this.folded.has(id)) this.folded.delete(id);
    else this.folded.add(id);
    this.trackRows.get(id)?.setFolded(this.folded.has(id));
    this.invalidate();
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const ed = this.editor;
    ed.frame();
    const playing = ed.media.playing;
    if (playing && ed.settings.get('follow')) ed.viewport.centerOn(ed.timeMs);
    if (!this.dirty && !playing) return;
    this.dirty = false;
    for (const r of this.fixedRows) r.draw();
    for (const r of this.trackRows.values()) r.draw();
    this.updateScrollbar();
  };

  private syncTracks(): void {
    const tracks = this.editor.project?.tracks ?? [];
    const keep = new Set(tracks.map((t) => t.id));
    for (const [id, row] of this.trackRows) {
      if (!keep.has(id)) {
        this.folded.delete(id);
        row.dispose();
        this.trackRows.delete(id);
      }
    }
    const ordered: HTMLElement[] = [];
    for (const t of tracks) {
      let row = this.trackRows.get(t.id);
      if (!row) {
        row = new TrackRow(this.editor, t, this.preview, (id) => this.toggleFold(id));
        row.setFolded(this.folded.has(t.id));
        this.trackRows.set(t.id, row);
      }
      row.track = t;
      ordered.push(row.element);
    }
    this.tracksEl.replaceChildren(...(ordered.length ? ordered : this.editor.project ? [this.emptyEl] : []));
    this.refreshLabels();
    this.invalidate();
  }

  private refreshLabels(): void {
    for (const r of this.trackRows.values()) r.refreshLabel();
    this.invalidate();
  }

  private onWheel(e: WheelEvent): void {
    const vp = this.editor.viewport;
    const canvas = (e.target as HTMLElement).closest('.fse-row-canvas-wrap');
    const x = canvas ? e.clientX - canvas.getBoundingClientRect().left : vp.widthPx / 2;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      vp.zoom(Math.exp(e.deltaY * 0.0015), x);
    } else if (e.shiftKey) {
      // let the browser scroll the track list vertically
    } else {
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      vp.scrollBy(delta * (e.deltaMode === 1 ? 20 : 1));
    }
  }

  private setupScrollbar(): void {
    let drag: { x: number; start: number } | null = null;
    const track = this.thumb.parentElement!;
    this.thumb.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.thumb.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, start: this.editor.viewport.startMs };
    });
    this.thumb.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const vp = this.editor.viewport;
      const msPerTrackPx = vp.durationMs / Math.max(1, track.clientWidth);
      vp.scrollTo(drag.start + (e.clientX - drag.x) * msPerTrackPx);
    });
    this.thumb.addEventListener('pointerup', () => (drag = null));
    track.addEventListener('pointerdown', (e) => {
      const vp = this.editor.viewport;
      const r = track.getBoundingClientRect();
      vp.centerOn(((e.clientX - r.left) / r.width) * vp.durationMs);
    });
  }

  private updateScrollbar(): void {
    const vp = this.editor.viewport;
    const total = Math.max(vp.durationMs, vp.endMs);
    const left = Math.max(0, vp.startMs / total);
    const width = Math.min(1, (vp.endMs - Math.max(0, vp.startMs)) / total);
    this.thumb.style.left = `${left * 100}%`;
    this.thumb.style.width = `${Math.max(2, width * 100)}%`;
  }
}
