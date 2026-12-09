import { ColumnAggregate, Selection, formatShort, isValidSuffix, segmentSpeed, speedColor, visibleRange, type Action, type Track } from '@fse/funscript-core';
import type { FunscriptEditor } from '../editor.ts';
import { showContextMenu } from '../ui/context-menu.ts';
import { h, icon } from '../util/dom.ts';
import { CanvasRow } from './row.ts';
import { COLORS, FONT } from './theme.ts';

const PAD = 8;
const HIT_PX = 7;
const DRAG_THRESHOLD = 3;
const COLOR_BUCKETS = 24;
/** De-duplication cell (px) for dense point markers: about the marker radius. */
const MARKER_CELL = 4;
/** Minimum px gap to both neighbours for an unselected point to get a handle. */
const MIN_HANDLE_GAP = 5;

type DragState =
  | { kind: 'pending-point'; x: number; y: number; master: Action }
  | { kind: 'pending-empty'; x: number; y: number; mode: BoxMode; insert: boolean }
  | { kind: 'move'; master: Action; at: number; pos: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; mode: BoxMode };

/** Plain: replace the selection; Shift: add to it; Ctrl: remove from it. */
type BoxMode = 'replace' | 'add' | 'remove';

/** Shared drag-preview delta so every row can draw ghosts for its selected points. */
export interface MovePreview {
  dAt: number;
  dPos: number;
  /** Time the drag is aligned to (a point of another funscript), drawn as a guide in every row. */
  alignAt: number | null;
}

/**
 * One funscript track. LMB inserts / selects / box-selects / drags, RMB opens the
 * editing context menu. All edits go through `FunscriptEditor` → `FunscriptProject`.
 */
export class TrackRow extends CanvasRow {
  private drag: DragState | null = null;
  private hover: { x: number; y: number; point: Action | null } | null = null;
  readonly nameInput: HTMLInputElement;
  private readonly info: HTMLElement;
  private readonly devices: HTMLElement;
  private readonly foldBtn: HTMLButtonElement;
  private folded = false;
  /** Reused per-column summary for zoomed-out drawing. */
  private readonly agg = new ColumnAggregate();
  /** Draw call counter: area and line of one draw share a single column aggregate. */
  private drawId = 0;
  private aggCache: { drawId: number; s: number; e: number; result: ReturnType<TrackRow['aggregate']> } | null = null;
  /** Reused marker de-duplication grid. */
  private grid = new Uint8Array(0);

  constructor(
    editor: FunscriptEditor,
    public track: Track,
    private readonly preview: { value: MovePreview | null },
    onToggleFold: (trackId: string) => void = () => {},
  ) {
    super(editor, 'fse-row-track');
    this.foldBtn = h('button.btn.btn-link.btn-sm.fse-fold-btn', {
      type: 'button',
      title: 'Fold / unfold funscript',
      'aria-label': 'Fold funscript',
      'aria-expanded': 'true',
      onclick: () => onToggleFold(this.track.id),
    }, icon('chevron-down'));
    this.nameInput = h('input.form-control.form-control-sm.fse-track-name', {
      type: 'text',
      placeholder: '(main)',
      title: 'Funscript name (suffix). Saved as <media>.<name>.funscript',
      spellcheck: false,
      'aria-label': 'Funscript name',
    });
    this.info = h('div.fse-track-info');
    this.devices = h('div.fse-track-devices');
    this.label.append(
      h('div.d-flex.align-items-center.gap-1', null, this.foldBtn, this.nameInput),
      h('div.d-flex.align-items-center.gap-1.fse-track-meta', null, this.info, this.devices));
    this.label.addEventListener('pointerdown', (e) => {
      if (e.target === this.nameInput || this.foldBtn.contains(e.target as Node)) return;
      editor.setActiveTrack(track.id, e.ctrlKey || e.metaKey || e.shiftKey ? 'toggle' : 'replace');
    });
    this.nameInput.addEventListener('focus', () => editor.setActiveTrack(track.id));
    this.nameInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.nameInput.blur();
      if (e.key === 'Escape') {
        this.nameInput.value = this.track.suffix;
        this.nameInput.blur();
      }
    });
    this.nameInput.addEventListener('input', () => this.validateName());
    this.nameInput.addEventListener('change', () => this.commitName());

    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointercancel', () => this.cancelDrag());
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      editor.redraw();
    });
    c.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.refreshLabel();
  }

  refreshLabel(): void {
    this.syncNameEditable();
    if (document.activeElement !== this.nameInput) this.nameInput.value = this.track.suffix;
    this.validateName();
    const n = this.track.script.actions.length;
    this.info.textContent = `${n} pt${n === 1 ? '' : 's'}`;
    this.info.title = this.editor.project ? this.editor.project.fileNameOf(this.track) : '';
    const active = this.editor.activeTrackId === this.track.id;
    this.element.classList.toggle('fse-active', active);
    this.element.classList.toggle('fse-selected', this.editor.selectedTrackIds.has(this.track.id));
    // devices assigned to this track's suffix
    this.devices.replaceChildren();
    const connected = new Map(this.editor.haptics.devices.flatMap((d) => d.features.map((f) => [f.id, f] as const)));
    for (const id of this.editor.haptics.assignedFeatures(this.track.suffix)) {
      const f = connected.get(id);
      const name = f ? `${f.deviceName} – ${f.label}` : `${id.split('#')[0]} (not connected)`;
      this.devices.append(h('span.fse-device-chip', { title: name, class: f ? '' : 'opacity-50' }, icon(f?.icon ?? 'cpu')));
    }
  }

  setFolded(folded: boolean): void {
    // folded rows show the name as plain text: commit any edit in progress, then lock it
    if (folded && document.activeElement === this.nameInput) this.nameInput.blur();
    this.folded = folded;
    this.syncNameEditable();
    this.element.classList.toggle('fse-folded', folded);
    this.foldBtn.setAttribute('aria-expanded', String(!folded));
    this.foldBtn.replaceChildren(icon(folded ? 'chevron-right' : 'chevron-down'));
  }

  /** The name is plain text while folded and not editable while editing is locked. */
  private syncNameEditable(): void {
    const ro = this.folded || this.editor.locked;
    if (ro && document.activeElement === this.nameInput) this.nameInput.blur();
    this.nameInput.readOnly = ro;
    this.nameInput.tabIndex = this.folded ? -1 : 0;
  }

  get isFolded(): boolean {
    return this.folded;
  }

  focusName(): void {
    this.nameInput.focus();
    this.nameInput.select();
  }

  private validateName(): void {
    const v = this.nameInput.value.trim();
    const ok = this.editor.project?.isSuffixAvailable(v, this.track.id) !== false && (v === '' || isValidSuffix(v));
    this.nameInput.classList.toggle('is-invalid', !ok);
  }

  private commitName(): void {
    const err = this.editor.renameTrack(this.track.id, this.nameInput.value);
    if (err) {
      this.nameInput.classList.add('is-invalid');
      this.nameInput.title = err;
      this.nameInput.value = this.track.suffix;
    } else {
      this.nameInput.title = 'Funscript name (suffix). Saved as <media>.<name>.funscript';
    }
    this.refreshLabel();
  }

  // ------------------------------------------------------------ geometry

  private get maxPos(): number {
    return this.editor.maxPos;
  }

  private get minPos(): number {
    return this.editor.minPos;
  }

  /** Vertical padding; shrinks for folded (short) rows. */
  private get pad(): number {
    return Math.min(PAD, Math.floor(this.height / 6));
  }

  private posToY(pos: number): number {
    const range = Math.max(1e-9, this.maxPos - this.minPos);
    return this.pad + (1 - (pos - this.minPos) / range) * (this.height - 2 * this.pad);
  }

  private yToPos(y: number): number {
    return this.minPos + (1 - (y - this.pad) / Math.max(1, this.height - 2 * this.pad)) * (this.maxPos - this.minPos);
  }

  private hitPoint(x: number, y: number): Action | null {
    const vp = this.editor.viewport;
    const a = this.track.script.actions;
    const [s, e] = visibleRange(a, vp.xToTime(x - HIT_PX), vp.xToTime(x + HIT_PX));
    let best: Action | null = null;
    let bestD = HIT_PX * HIT_PX;
    for (let i = s; i < e; i++) {
      const p = a[i]!;
      const dx = vp.timeToX(p.at) - x;
      const dy = this.posToY(p.pos) - y;
      const d = dx * dx + dy * dy;
      if (d <= bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  // ------------------------------------------------------------ pointer

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    const ed = this.editor;
    // a click into a funscript that is not selected yet only selects it (no point inserted)
    const wasSelected = ed.selectedTrackIds.has(this.track.id);
    if (ed.activeTrackId !== this.track.id || !wasSelected) ed.setActiveTrack(this.track.id);
    if (ed.locked) {
      // locked: the track is a navigation surface only
      ed.seek(Math.max(0, ed.viewport.xToTime(x)), false);
      return;
    }
    const hit = this.hitPoint(x, y);
    this.canvas.setPointerCapture(e.pointerId);
    if (hit) {
      if (e.ctrlKey || e.metaKey) {
        // Ctrl+click: deselect just this point, keep the rest
        ed.selection.remove(this.track.id, [hit.at]);
        this.drag = null;
        return;
      }
      if (e.shiftKey) {
        ed.selection.click(this.track.id, hit.at, true);
        this.drag = null;
        return;
      }
      if (!ed.selection.has(this.track.id, hit.at)) ed.selection.click(this.track.id, hit.at, false);
      this.drag = { kind: 'pending-point', x, y, master: { ...hit } };
    } else {
      const mode: BoxMode = e.ctrlKey || e.metaKey ? 'remove' : e.shiftKey ? 'add' : 'replace';
      this.drag = { kind: 'pending-empty', x, y, mode, insert: wasSelected };
    }
  }

  private onMove(e: PointerEvent): void {
    const { x, y } = this.local(e);
    const d = this.drag;
    if (d?.kind === 'pending-point' && Math.hypot(x - d.x, y - d.y) > DRAG_THRESHOLD) {
      this.drag = { kind: 'move', master: d.master, at: d.master.at, pos: d.master.pos };
    } else if (d?.kind === 'pending-empty' && Math.hypot(x - d.x, y - d.y) > DRAG_THRESHOLD) {
      this.drag = { kind: 'box', x0: d.x, y0: d.y, x1: x, y1: y, mode: d.mode };
    }
    const cur = this.drag;
    if (cur?.kind === 'move') {
      cur.at = this.editor.viewport.xToTime(x);
      cur.pos = this.yToPos(y);
      this.preview.value = this.editor.dragDelta(cur.master, cur.at, cur.pos);
    } else if (cur?.kind === 'box') {
      cur.x1 = x;
      cur.y1 = y;
    }
    const locked = this.editor.locked;
    const point = cur || locked ? null : this.hitPoint(x, y);
    this.hover = { x, y, point };
    // while moving points hide the cursor: the dragged point itself is the feedback
    this.canvas.style.cursor = locked ? 'pointer' : cur?.kind === 'move' ? 'none' : point ? 'pointer' : 'crosshair';
    this.editor.redraw();
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    this.preview.value = null;
    this.canvas.style.cursor = 'crosshair';
    if (!d) return;
    const ed = this.editor;
    const vp = ed.viewport;
    if (d.kind === 'pending-empty' && d.mode === 'replace' && !d.insert) {
      // first click into this funscript: selecting it was all
    } else if (d.kind === 'pending-empty' && d.mode === 'replace') {
      const at = vp.xToTime(d.x);
      const pos = this.yToPos(d.y);
      if (!ed.insertPoint(this.track.id, at, pos)) {
        // occupied after snapping: select the existing point instead
        const snapped = ed.settings.snap.enabled ? Math.round(at / ed.settings.snap.xGridMs) * ed.settings.snap.xGridMs : Math.round(at);
        ed.selection.click(this.track.id, snapped, false);
      }
    } else if (d.kind === 'pending-empty') {
      // shift/ctrl-click on empty space: keep selection
    } else if (d.kind === 'pending-point') {
      // plain click on a point: make it the only selection (already selected in onDown unless multi)
      if (!e.shiftKey && ed.selection.size > 1) ed.selection.click(this.track.id, d.master.at, false);
    } else if (d.kind === 'box') {
      const box = [vp.xToTime(d.x0), vp.xToTime(d.x1), this.yToPos(d.y0), this.yToPos(d.y1)] as const;
      if (d.mode === 'remove') ed.selection.remove(this.track.id, Selection.inBox(this.track.script.actions, ...box));
      else ed.selection.box(this.track.id, this.track.script.actions, ...box, d.mode === 'add');
    } else if (d.kind === 'move') {
      ed.moveSelectionTo(d.master, d.at, d.pos);
    }
    ed.redraw();
  }

  /** Abort an in-progress drag (Escape). */
  cancelDrag(): boolean {
    if (!this.drag) return false;
    this.drag = null;
    this.preview.value = null;
    this.canvas.style.cursor = 'crosshair';
    this.editor.redraw();
    return true;
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const ed = this.editor;
    if (ed.locked) return;
    const { x, y } = this.local(e);
    const hit = this.hitPoint(x, y);
    if (hit && !ed.selection.has(this.track.id, hit.at)) ed.selection.click(this.track.id, hit.at, false);
    ed.setActiveTrack(this.track.id);
    const count = ed.selection.size;
    const inTrack = ed.selection.get(this.track.id).size;
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Insert pattern', icon: 'activity', shortcut: 'Ctrl+Shift+V', action: () => ed.insertPattern() },
      { label: 'Save as pattern', icon: 'bookmark-plus', disabled: inTrack < 2, action: () => void ed.savePatternFromSelection() },
      'divider',
      { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', disabled: count === 0, action: () => ed.copySelection() },
      { label: 'Paste', icon: 'clipboard', shortcut: 'Ctrl+V', action: () => ed.paste() },
      'divider',
      { label: 'Clean selection (PCHIP)', icon: 'bezier2', disabled: inTrack < 2, action: () => ed.cleanSelection() },
      ...(ed.canFill ? [{ label: 'Fill between points (X grid)', icon: 'three-dots', shortcut: 'Ctrl+Shift+F', action: () => ed.fillSelection() }] : []),
      { label: 'Snap to grid', icon: 'grid-3x3', disabled: count === 0, action: () => ed.snapSelection() },
      { label: 'Invert', icon: 'symmetry-horizontal', shortcut: 'I', disabled: count === 0, action: () => ed.invertSelection() },
      { label: `Delete ${count > 1 ? `${count} points` : 'point'}`, icon: 'trash', shortcut: 'Del', danger: true, disabled: count === 0, action: () => ed.deleteSelection() },
      'divider',
      { label: 'Insert point here', icon: 'plus-circle', disabled: !!hit, action: () => ed.insertPoint(this.track.id, ed.viewport.xToTime(x), this.yToPos(y)) },
      { label: 'Select all in track', icon: 'check2-all', shortcut: 'Ctrl+A', action: () => ed.selectAllInActive() },
      { label: 'Clear selection', icon: 'x-circle', shortcut: 'Esc', disabled: count === 0, action: () => ed.selection.clear() },
    ]);
  }

  // ------------------------------------------------------------ drawing

  draw(): void {
    if (this.folded) return; // folded tracks show only their label
    this.drawId++;
    const ctx = this.begin();
    const ed = this.editor;
    const vp = ed.viewport;
    const actions = this.track.script.actions;
    const active = ed.activeTrackId === this.track.id;
    if (active) {
      ctx.fillStyle = COLORS.activeRow;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    this.drawGrid(ctx);
    this.drawChapterLines(ctx);

    const [s, e] = visibleRange(actions, vp.startMs, vp.endMs);
    const velocity = ed.settings.get('velocityColor');
    const vmax = ed.settings.get('velocityMax');
    const bottom = this.height - this.pad;

    if (e - s >= 1) {
      const fill = ed.settings.get('areaFill') && e - s >= 2;
      // Zoomed out (more than one point per pixel): draw a per-column summary instead of
      // every segment, which keeps the canvas work proportional to the width.
      const lod = e - s > this.width;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      if (velocity) {
        const buckets = lod ? this.lodBuckets(actions, s, e, vmax) : this.segmentBuckets(actions, s, e, vmax);
        if (fill) {
          for (const [bucket, path] of buckets) {
            ctx.fillStyle = bucketColor(bucket, vmax, 0.2);
            ctx.fill(path.fill);
          }
        }
        for (const [bucket, path] of buckets) {
          ctx.strokeStyle = bucketColor(bucket, vmax, 1);
          ctx.stroke(path.line);
        }
      } else {
        if (fill) {
          const grad = ctx.createLinearGradient(0, this.pad, 0, bottom);
          grad.addColorStop(0, COLORS.fillTop);
          grad.addColorStop(1, COLORS.fillBottom);
          ctx.fillStyle = grad;
          ctx.fill(lod ? this.lodArea(actions, s, e) : this.area(actions, s, e));
        }
        ctx.strokeStyle = active ? COLORS.line : COLORS.lineInactive;
        ctx.stroke(lod ? this.lodLine(actions, s, e) : this.line(actions, s, e));
      }
      // points: unselected only where they have room (decided per point, so handles do not
      // flicker as a whole while scrolling); selected always, de-duplicated when many
      const sel = ed.selection.get(this.track.id);
      if (!lod || sel.size) this.drawPoints(ctx, actions, s, e, sel, !lod, (e - s) > this.width / MIN_HANDLE_GAP);
      // drag preview ghosts
      const pv = this.preview.value;
      if (pv && sel.size) this.drawGhosts(ctx, actions, sel, pv);
    }

    // alignment guide: the dragged points snapped onto a point of another funscript
    const alignAt = this.preview.value?.alignAt;
    if (alignAt != null) {
      const x = Math.round(vp.timeToX(alignAt)) + 0.5;
      ctx.strokeStyle = COLORS.align;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // pattern preview: where the configured pattern would go from the selected point
    const pattern = this.drag ? null : ed.patternPreview(this.track.id);
    if (pattern && pattern.length > 1) {
      const [ps, pe] = visibleRange(pattern, vp.startMs, vp.endMs);
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = COLORS.ghost;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      for (let i = ps; i < pe; i++) {
        const g = pattern[i]!;
        if (i === ps) ctx.moveTo(vp.timeToX(g.at), this.posToY(g.pos));
        else ctx.lineTo(vp.timeToX(g.at), this.posToY(g.pos));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // box selection
    const d = this.drag;
    if (d?.kind === 'box') {
      ctx.fillStyle = COLORS.box;
      ctx.strokeStyle = COLORS.boxBorder;
      const bx = Math.min(d.x0, d.x1);
      const by = Math.min(d.y0, d.y1);
      ctx.fillRect(bx, by, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.strokeRect(bx + 0.5, by + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }

    // readout: hover time / position and how many points of this track are selected
    // (dense selections are not visible when zoomed out)
    const parts: string[] = [];
    if (this.hover) {
      const p = this.hover.point;
      const t = p ? p.at : Math.max(0, vp.xToTime(this.hover.x));
      const pos = p ? p.pos : Math.min(this.maxPos, Math.max(this.minPos, this.yToPos(this.hover.y)));
      parts.push(`${formatShort(t)}  ·  ${Math.round(pos)}`);
    }
    const selected = ed.selection.get(this.track.id).size;
    if (selected > 0) parts.push(`${selected} selected`);
    if (parts.length) {
      ctx.font = FONT;
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(parts.join('  ·  '), this.width - 6, 4);
      ctx.textAlign = 'left';
    }

    this.drawPlayhead(ctx);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const ed = this.editor;
    const vp = ed.viewport;
    const snap = ed.settings.snap;
    ctx.lineWidth = 1;
    // horizontal: 0 / 50% / 100% always, plus Y grid when snapping and dense enough
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    const yStepPx = (snap.yGrid / Math.max(1, this.maxPos - this.minPos)) * (this.height - 2 * this.pad);
    if (snap.enabled && yStepPx >= 6) {
      for (let p = Math.ceil(this.minPos / snap.yGrid) * snap.yGrid; p <= this.maxPos; p += snap.yGrid) {
        const y = Math.round(this.posToY(p)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(this.width, y);
      }
    }
    const xStepPx = snap.xGridMs / vp.msPerPx;
    if (snap.enabled && xStepPx >= 8) {
      const first = Math.ceil(vp.startMs / snap.xGridMs) * snap.xGridMs;
      for (let t = first; t <= vp.endMs; t += snap.xGridMs) {
        const x = Math.round(vp.timeToX(t)) + 0.5;
        ctx.moveTo(x, this.pad);
        ctx.lineTo(x, this.height - this.pad);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = COLORS.gridStrong;
    ctx.beginPath();
    for (const p of [this.minPos, (this.minPos + this.maxPos) / 2, this.maxPos]) {
      const y = Math.round(this.posToY(p)) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(this.width, y);
    }
    ctx.stroke();
  }

  // ------------------------------------------------------------ paths

  /** Polyline through `points[s..e)`. */
  private line(points: readonly Action[], s: number, e: number): Path2D {
    const vp = this.editor.viewport;
    const path = new Path2D();
    for (let i = s; i < e; i++) {
      const a = points[i]!;
      if (i === s) path.moveTo(vp.timeToX(a.at), this.posToY(a.pos));
      else path.lineTo(vp.timeToX(a.at), this.posToY(a.pos));
    }
    return path;
  }

  /** Area between the polyline through `points[s..e)` and the bottom. */
  private area(points: readonly Action[], s: number, e: number): Path2D {
    const vp = this.editor.viewport;
    const bottom = this.height - this.pad;
    const path = new Path2D();
    path.moveTo(vp.timeToX(points[s]!.at), bottom);
    for (let i = s; i < e; i++) path.lineTo(vp.timeToX(points[i]!.at), this.posToY(points[i]!.pos));
    path.lineTo(vp.timeToX(points[e - 1]!.at), bottom);
    path.closePath();
    return path;
  }

  /**
   * Aggregate `points[s..e)` per pixel column. Also returns the neighbours just outside
   * the canvas (visible range includes one point on each side), which are not part of
   * any column but must still be connected to.
   */
  private aggregate(points: readonly Action[], s: number, e: number): { agg: ColumnAggregate; pre: Action | null; post: Action | null } {
    const c = this.aggCache;
    if (c && c.drawId === this.drawId && c.s === s && c.e === e) return c.result;
    const result = this.computeAggregate(points, s, e);
    this.aggCache = { drawId: this.drawId, s, e, result };
    return result;
  }

  private computeAggregate(points: readonly Action[], s: number, e: number): { agg: ColumnAggregate; pre: Action | null; post: Action | null } {
    const vp = this.editor.viewport;
    const agg = this.agg.update(points, s, e, vp.startMs, vp.msPerPx, this.width);
    const first = points[s]!;
    const last = points[e - 1]!;
    const pre = Math.floor(vp.timeToX(first.at)) < 0 ? first : null;
    const post = Math.floor(vp.timeToX(last.at)) >= agg.columns ? last : null;
    return { agg, pre, post };
  }

  /** Pixel-exact polyline from per-column first/min/max/last. */
  private lodLine(points: readonly Action[], s: number, e: number): Path2D {
    const vp = this.editor.viewport;
    const { agg, pre, post } = this.aggregate(points, s, e);
    const path = new Path2D();
    let started = false;
    const to = (x: number, y: number) => {
      if (started) path.lineTo(x, y);
      else path.moveTo(x, y);
      started = true;
    };
    if (pre) to(vp.timeToX(pre.at), this.posToY(pre.pos));
    for (let c = 0; c < agg.columns; c++) {
      const n = agg.count[c]!;
      if (n === 0) continue;
      const x = c + 0.5;
      to(x, this.posToY(agg.first[c]!));
      if (n > 1) {
        path.lineTo(x, this.posToY(agg.min[c]!));
        path.lineTo(x, this.posToY(agg.max[c]!));
        path.lineTo(x, this.posToY(agg.last[c]!));
      }
    }
    if (post) to(vp.timeToX(post.at), this.posToY(post.pos));
    return path;
  }

  /** Area under the per-column envelope (each column filled up to its maximum). */
  private lodArea(points: readonly Action[], s: number, e: number): Path2D {
    const vp = this.editor.viewport;
    const bottom = this.height - this.pad;
    const { agg, pre, post } = this.aggregate(points, s, e);
    const path = new Path2D();
    let endX = Number.NaN;
    if (pre) {
      endX = vp.timeToX(pre.at);
      path.moveTo(endX, bottom);
      path.lineTo(endX, this.posToY(pre.pos));
    }
    for (let c = 0; c < agg.columns; c++) {
      if (agg.count[c] === 0) continue;
      const top = this.posToY(agg.max[c]!);
      if (Number.isNaN(endX)) path.moveTo(c, bottom);
      path.lineTo(c, this.posToY(agg.first[c]!));
      path.lineTo(c, top);
      path.lineTo(c + 1, top);
      path.lineTo(c + 1, this.posToY(agg.last[c]!));
      endX = c + 1;
    }
    if (post) {
      endX = vp.timeToX(post.at);
      path.lineTo(endX, this.posToY(post.pos));
    }
    if (!Number.isNaN(endX)) {
      path.lineTo(endX, bottom);
      path.closePath();
    }
    return path;
  }

  /** Group visible segments by velocity colour bucket into Path2Ds (few draw calls). */
  private segmentBuckets(actions: readonly Action[], s: number, e: number, vmax: number): Map<number, BucketPaths> {
    const vp = this.editor.viewport;
    const bottom = this.height - this.pad;
    const buckets = new Map<number, BucketPaths>();
    for (let i = s + 1; i < e; i++) {
      const a = actions[i - 1]!;
      const b = actions[i]!;
      const p = bucketPaths(buckets, speedBucket(segmentSpeed(a, b), vmax));
      const ax = vp.timeToX(a.at);
      const ay = this.posToY(a.pos);
      const bx = vp.timeToX(b.at);
      const by = this.posToY(b.pos);
      p.line.moveTo(ax, ay);
      p.line.lineTo(bx, by);
      p.fill.moveTo(ax, bottom);
      p.fill.lineTo(ax, ay);
      p.fill.lineTo(bx, by);
      p.fill.lineTo(bx, bottom);
      p.fill.closePath();
    }
    return buckets;
  }

  /** Velocity buckets from the per-column summary; a column takes the colour of its mean segment speed. */
  private lodBuckets(actions: readonly Action[], s: number, e: number, vmax: number): Map<number, BucketPaths> {
    const vp = this.editor.viewport;
    const bottom = this.height - this.pad;
    const { agg, pre, post } = this.aggregate(actions, s, e);
    const buckets = new Map<number, BucketPaths>();
    let px = Number.NaN;
    let py = Number.NaN;
    if (pre) {
      px = vp.timeToX(pre.at);
      py = this.posToY(pre.pos);
    }
    const connect = (p: BucketPaths, x: number, y: number) => {
      p.line.moveTo(px, py);
      p.line.lineTo(x, y);
      if (x - px <= 1) return; // neighbouring columns: their rects already cover the gap
      p.fill.moveTo(px, bottom);
      p.fill.lineTo(px, py);
      p.fill.lineTo(x, y);
      p.fill.lineTo(x, bottom);
      p.fill.closePath();
    };
    for (let c = 0; c < agg.columns; c++) {
      if (agg.count[c] === 0) continue;
      const p = bucketPaths(buckets, speedBucket(agg.speed[c]!, vmax));
      const x = c + 0.5;
      const yFirst = this.posToY(agg.first[c]!);
      if (Number.isNaN(px)) p.line.moveTo(x, yFirst);
      else connect(p, x, yFirst);
      const top = this.posToY(agg.max[c]!);
      p.line.lineTo(x, this.posToY(agg.min[c]!));
      p.line.lineTo(x, top);
      p.line.lineTo(x, this.posToY(agg.last[c]!));
      p.fill.rect(c, top, 1, bottom - top);
      px = x;
      py = this.posToY(agg.last[c]!);
    }
    if (post && !Number.isNaN(px) && e - 2 >= s) {
      connect(bucketPaths(buckets, speedBucket(segmentSpeed(actions[e - 2]!, post), vmax)), vp.timeToX(post.at), this.posToY(post.pos));
    }
    return buckets;
  }

  // ------------------------------------------------------------ points

  /**
   * Point markers, batched into one path per colour. Unselected markers (only when `plain`)
   * are drawn where both neighbours are at least MIN_HANDLE_GAP px away, so the decision is
   * local and stable while scrolling. With `dedupe` selected markers are limited to one per
   * MARKER_CELL px cell (thousands of overlapping arcs otherwise).
   */
  private drawPoints(ctx: CanvasRenderingContext2D, points: readonly Action[], s: number, e: number, sel: ReadonlySet<number>, plain: boolean, dedupe: boolean, ghost = false): void {
    const vp = this.editor.viewport;
    const unselected = new Path2D();
    const selected = new Path2D();
    const grid = dedupe ? this.occupancy() : null;
    const gw = Math.ceil(this.width / MARKER_CELL) + 1;
    for (let i = s; i < e; i++) {
      const a = points[i]!;
      const isSel = ghost || sel.has(a.at);
      if (!isSel && !plain) continue;
      const x = vp.timeToX(a.at);
      const y = this.posToY(a.pos);
      if (!isSel) {
        const prev = points[i - 1];
        const next = points[i + 1];
        if (prev && x - vp.timeToX(prev.at) < MIN_HANDLE_GAP) continue;
        if (next && vp.timeToX(next.at) - x < MIN_HANDLE_GAP) continue;
      } else if (grid) {
        if (x < -4 || x > this.width + 4) continue;
        const cell = Math.max(0, Math.min(gw - 1, Math.round(x / MARKER_CELL))) + gw * Math.max(0, Math.round(y / MARKER_CELL));
        if (grid[cell]) continue;
        grid[cell] = 1;
      }
      const r = isSel ? 4 : 3;
      const path = isSel ? selected : unselected;
      path.moveTo(x + r, y);
      path.arc(x, y, r, 0, Math.PI * 2);
    }
    if (plain) {
      ctx.fillStyle = COLORS.point;
      ctx.fill(unselected);
    }
    ctx.fillStyle = COLORS.pointSelected;
    ctx.fill(selected);
  }

  /** Cleared occupancy grid of MARKER_CELL px cells for de-duplicating markers. */
  private occupancy(): Uint8Array {
    const n = (Math.ceil(this.width / MARKER_CELL) + 1) * (Math.ceil(this.height / MARKER_CELL) + 2);
    if (this.grid.length < n) this.grid = new Uint8Array(n);
    else this.grid.fill(0, 0, n);
    return this.grid;
  }

  /** Where the selected points of this track would land while being dragged. */
  private drawGhosts(ctx: CanvasRenderingContext2D, actions: readonly Action[], sel: ReadonlySet<number>, pv: MovePreview): void {
    const ed = this.editor;
    const vp = ed.viewport;
    let minAt = Infinity;
    for (const id of ed.selection.tracks()) for (const at of ed.selection.get(id)) if (at < minAt) minAt = at;
    const dAt = Math.max(pv.dAt, -minAt);
    // only the ghosts that can be on screen (plus one neighbour per side for the line)
    const [gs, ge] = visibleRange(actions, vp.startMs - dAt, vp.endMs - dAt);
    const ghosts: Action[] = [];
    for (let i = gs; i < ge; i++) {
      const a = actions[i]!;
      if (sel.has(a.at)) ghosts.push({ at: a.at + dAt, pos: Math.min(this.maxPos, Math.max(this.minPos, a.pos + pv.dPos)) });
    }
    if (!ghosts.length) return;
    const dense = ghosts.length > this.width / MIN_HANDLE_GAP;
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = COLORS.ghost;
    if (ghosts.length > this.width) {
      // dense: solid, a dash pattern over thousands of column spikes is very costly to raster
      ctx.stroke(this.lodLine(ghosts, 0, ghosts.length));
    } else {
      ctx.setLineDash([4, 3]);
      ctx.stroke(this.line(ghosts, 0, ghosts.length));
      ctx.setLineDash([]);
    }
    this.drawPoints(ctx, ghosts, 0, ghosts.length, sel, false, dense, true);
    ctx.globalAlpha = 1;
  }
}

interface BucketPaths {
  line: Path2D;
  fill: Path2D;
}

function speedBucket(speed: number, vmax: number): number {
  return Math.min(COLOR_BUCKETS - 1, Math.floor((speed / vmax) * COLOR_BUCKETS));
}

function bucketPaths(buckets: Map<number, BucketPaths>, bucket: number): BucketPaths {
  let p = buckets.get(bucket);
  if (!p) {
    p = { line: new Path2D(), fill: new Path2D() };
    buckets.set(bucket, p);
  }
  return p;
}

function bucketColor(bucket: number, vmax: number, alpha: number): string {
  const c = speedColor(((bucket + 0.5) / COLOR_BUCKETS) * vmax, vmax);
  return alpha >= 1 ? c : c.replace(')', ` / ${alpha})`);
}
