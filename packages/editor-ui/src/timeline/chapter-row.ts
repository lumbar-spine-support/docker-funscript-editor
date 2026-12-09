import { formatShort, type Chapter } from '@fse/funscript-core';
import type { FunscriptEditor } from '../editor.ts';
import { showContextMenu } from '../ui/context-menu.ts';
import { toast } from '../ui/dialogs.ts';
import { h, icon } from '../util/dom.ts';
import { CanvasRow } from './row.ts';
import { COLORS, FONT } from './theme.ts';

const EDGE_PX = 5;
const MIN_PLACEHOLDER_PX = 14;
/** Chapters whose boundaries are this close (ms) count as adjacent and resize together. */
const ADJACENT_MS = 100;

type Hit =
  | { kind: 'edge'; index: number; side: 'start' | 'end' }
  | { kind: 'chapter'; index: number }
  | { kind: 'placeholder' }
  | null;

/**
 * Chapter bar below the waveform.
 * - "+" placeholder spans from the end of the previous chapter (or 0) to the playhead when
 *   the playhead is outside every chapter; click to add.
 * - Drag chapter edges to resize; double-click to rename; right-click for more.
 */
export class ChapterRow extends CanvasRow {
  private hover: Hit = null;
  /** Edge drag; `linked` is the adjacent chapter whose touching edge moves along. */
  private drag: { index: number; side: 'start' | 'end'; ms: number; linked: number | null } | null = null;
  private input: HTMLInputElement | null = null;

  constructor(editor: FunscriptEditor) {
    super(editor, 'fse-row-chapters');
    this.label.append(h('div.fse-row-title', null, icon('bookmarks'), ' Chapters'));
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointerleave', () => {
      if (!this.drag) {
        this.hover = null;
        this.editor.redraw();
      }
    });
    c.addEventListener('dblclick', (e) => {
      if (this.editor.locked) return;
      const hit = this.hitTest(this.local(e).x);
      if (hit && (hit.kind === 'chapter' || hit.kind === 'edge')) this.rename(hit.index);
    });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.editor.locked) return;
      const hit = this.hitTest(this.local(e).x);
      if (!hit || hit.kind === 'placeholder') return;
      const ch = this.chapters[hit.index]!;
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Rename', icon: 'pencil', action: () => this.rename(hit.index) },
        { label: 'Go to start', icon: 'skip-start', action: () => this.editor.seek(ch.startMs) },
        { label: 'Select points in chapter', icon: 'bounding-box', action: () => this.selectPoints(ch) },
        { label: 'Split chapter at current time', icon: 'scissors', action: () => this.split(hit.index) },
        'divider',
        { label: 'Delete chapter', icon: 'trash', danger: true, action: () => this.editor.project?.removeChapter(hit.index) },
      ]);
    });
  }

  private get chapters(): Chapter[] {
    return this.editor.project?.chapters ?? [];
  }

  /** [start, end] of the "+" placeholder, or null when not shown. */
  private placeholder(): [number, number] | null {
    const p = this.editor.project;
    if (!p || this.editor.locked) return null;
    // from the end of the previous chapter (or 0) to the playhead, in whichever gap it is
    const end = this.editor.timeMs;
    const start = p.chapterGapStart(end);
    if (start === null || (end - start) / this.editor.viewport.msPerPx < MIN_PLACEHOLDER_PX) return null;
    return [start, end];
  }

  private hitTest(x: number): Hit {
    const vp = this.editor.viewport;
    const list = this.chapters;
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      const x0 = vp.timeToX(c.startMs);
      const x1 = vp.timeToX(c.endMs);
      if (Math.abs(x - x0) <= EDGE_PX) return { kind: 'edge', index: i, side: 'start' };
      if (Math.abs(x - x1) <= EDGE_PX) return { kind: 'edge', index: i, side: 'end' };
      if (x > x0 && x < x1) return { kind: 'chapter', index: i };
    }
    const ph = this.placeholder();
    if (ph && x >= vp.timeToX(ph[0]) && x <= vp.timeToX(ph[1])) return { kind: 'placeholder' };
    return null;
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    if (this.editor.locked) {
      this.editor.seek(Math.max(0, this.editor.viewport.xToTime(this.local(e).x)), false);
      return;
    }
    const hit = this.hitTest(this.local(e).x);
    if (!hit) return;
    if (hit.kind === 'placeholder') {
      const ph = this.placeholder();
      if (ph) {
        const added = this.editor.project!.addChapter(ph[0], ph[1]);
        this.rename(this.chapters.findIndex((c) => c.startMs === added.startMs && c.endMs === added.endMs));
      }
      return;
    }
    if (hit.kind === 'edge') {
      const list = this.chapters;
      const c = list[hit.index]!;
      const ms = hit.side === 'start' ? c.startMs : c.endMs;
      const tol = Math.max(ADJACENT_MS, EDGE_PX * this.editor.viewport.msPerPx);
      const ni = hit.side === 'start' ? hit.index - 1 : hit.index + 1;
      const n = list[ni];
      const linked = n && Math.abs((hit.side === 'start' ? n.endMs : n.startMs) - ms) <= tol ? ni : null;
      this.drag = { index: hit.index, side: hit.side, ms, linked };
      this.canvas.setPointerCapture(e.pointerId);
    }
  }

  private onMove(e: PointerEvent): void {
    const x = this.local(e).x;
    if (this.drag) {
      const { index, side, linked } = this.drag;
      const list = this.chapters;
      const c = list[index]!;
      const n = linked !== null ? list[linked]! : null;
      let t = this.snapTime(this.editor.viewport.xToTime(x));
      // keep chapters non-empty and avoid overlapping neighbours
      if (side === 'start') {
        const min = n ? n.startMs + 1 : list[index - 1]?.endMs ?? 0;
        t = Math.min(Math.max(t, min, 0), c.endMs - 1);
      } else {
        const max = n ? n.endMs - 1 : list[index + 1]?.startMs ?? Infinity;
        t = Math.max(Math.min(t, max), c.startMs + 1);
      }
      this.drag.ms = Math.round(t);
      this.editor.redraw();
      return;
    }
    const hit = this.editor.locked ? null : this.hitTest(x);
    this.hover = hit;
    this.canvas.style.cursor = this.editor.locked ? 'pointer' : hit?.kind === 'edge' ? 'ew-resize' : hit ? 'pointer' : 'default';
    this.editor.redraw();
  }

  private onUp(_e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const changes = [{ index: d.index, patch: d.side === 'start' ? { startMs: d.ms } : { endMs: d.ms } }];
    if (d.linked !== null) changes.push({ index: d.linked, patch: d.side === 'start' ? { endMs: d.ms } : { startMs: d.ms } });
    this.editor.project?.updateChapters(changes);
  }

  private snapTime(t: number): number {
    const s = this.editor.settings.snap;
    return s.enabled ? Math.round(t / s.xGridMs) * s.xGridMs : t;
  }

  /** Split at the playhead; each part keeps at least one X grid step. */
  private split(index: number): void {
    const p = this.editor.project;
    if (!p) return;
    const r = p.splitChapter(index, this.editor.timeMs, this.editor.settings.snap.xGridMs);
    if ('error' in r) toast(r.error, 'warning');
  }

  private selectPoints(c: Chapter): void {
    const ids = this.editor.project?.tracks.map((t) => t.id) ?? [];
    this.editor.selection.clear();
    for (const id of ids) this.editor.selectRange(id, c.startMs, c.endMs, true);
  }

  /** Inline text input over the chapter for renaming. */
  rename(index: number): void {
    const c = this.chapters[index];
    if (!c || index < 0) return;
    this.input?.remove();
    const vp = this.editor.viewport;
    const x0 = Math.max(0, vp.timeToX(c.startMs));
    const x1 = Math.min(this.width, vp.timeToX(c.endMs));
    const input = h('input.fse-chapter-input.form-control.form-control-sm', { value: c.name, type: 'text', 'aria-label': 'Chapter name' });
    input.style.left = `${x0}px`;
    input.style.width = `${Math.max(120, x1 - x0)}px`;
    this.canvas.parentElement!.append(input);
    this.input = input;
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      input.remove();
      this.input = null;
      if (save && name && name !== c.name) this.editor.project?.updateChapter(index, { name });
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') commit(true);
      if (e.key === 'Escape') commit(false);
    });
    input.addEventListener('blur', () => commit(true));
  }

  draw(): void {
    const ctx = this.begin();
    const vp = this.editor.viewport;
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    const top = 3;
    const hgt = this.height - 6;
    this.chapters.forEach((c0, i) => {
      let c = c0;
      const d = this.drag;
      if (d?.index === i) c = d.side === 'start' ? { ...c, startMs: d.ms } : { ...c, endMs: d.ms };
      else if (d && d.linked === i) c = d.side === 'start' ? { ...c, endMs: d.ms } : { ...c, startMs: d.ms };
      const x0 = vp.timeToX(c.startMs);
      const x1 = vp.timeToX(c.endMs);
      if (x1 < 0 || x0 > this.width) return;
      const hovered = this.hover && this.hover.kind !== 'placeholder' && this.hover.index === i;
      ctx.fillStyle = hovered ? COLORS.chapterFillHover : COLORS.chapterFill;
      ctx.fillRect(x0, top, x1 - x0, hgt);
      ctx.strokeStyle = COLORS.chapterBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(x0) + 0.5, top + 0.5, Math.max(0, Math.round(x1 - x0) - 1), hgt - 1);
      // edge handles
      if (hovered && this.hover?.kind === 'edge') {
        const hx = this.hover.side === 'start' ? x0 : x1;
        ctx.fillStyle = COLORS.chapterBorder;
        ctx.fillRect(hx - 2, top, 4, hgt);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0 + 4, 0, Math.max(0, x1 - x0 - 8), this.height);
      ctx.clip();
      ctx.fillStyle = COLORS.chapterText;
      const label = this.drag?.index === i ? `${c.name}  ${formatShort(c.startMs)} – ${formatShort(c.endMs)}` : c.name;
      ctx.fillText(label, Math.max(x0, 0) + 6, this.height / 2);
      ctx.restore();
    });
    const ph = this.placeholder();
    if (ph) {
      const x0 = vp.timeToX(ph[0]);
      const x1 = vp.timeToX(ph[1]);
      const hovered = this.hover?.kind === 'placeholder';
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = hovered ? COLORS.textStrong : COLORS.placeholder;
      ctx.strokeRect(Math.round(x0) + 0.5, top + 0.5, Math.max(0, Math.round(x1 - x0) - 1), hgt - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = hovered ? COLORS.textStrong : COLORS.placeholder;
      ctx.textAlign = 'center';
      const cx = (Math.max(x0, 0) + Math.min(x1, this.width)) / 2;
      ctx.fillText(x1 - x0 > 90 ? '+ Add chapter' : '+', cx, this.height / 2);
      ctx.textAlign = 'left';
    }
    this.drawPlayhead(ctx);
  }
}
