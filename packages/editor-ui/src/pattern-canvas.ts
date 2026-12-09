import { clamp, masterDelta, snapPoint, toRelativePattern, type Action } from '@fse/funscript-core';
import type { FunscriptEditor } from './editor.ts';
import { COLORS, FONT } from './timeline/theme.ts';
import { h } from './util/dom.ts';

const PAD = 10;
const HIT_PX = 7;
const DRAG_THRESHOLD = 3;
const LABEL_STEPS = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 20000, 60000];

type Drag =
  | { kind: 'pending-point'; x: number; y: number; master: Action }
  | { kind: 'pending-empty'; x: number; y: number; additive: boolean }
  | { kind: 'move'; master: Action; dAt: number; dPos: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; additive: boolean };

/**
 * X/Y grid editor for a custom pattern (points relative to the first, first `at` = 0).
 * Click inserts (snapped to the editor grid), drag moves, drag on empty space box-selects,
 * Del / right-click deletes, Ctrl+Wheel zooms, Wheel scrolls. Has its own zoom.
 */
export class PatternCanvas {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private points: Action[] = [];
  private readonly sel = new Set<number>();
  private drag: Drag | null = null;
  private startMs = 0;
  private msPerPx = 10;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private needsFit = true;

  constructor(private readonly editor: FunscriptEditor, private readonly onChange: (points: Action[]) => void) {
    this.canvas = h('canvas.fse-pattern-canvas');
    this.element = h('div.fse-pattern-canvas-wrap', { tabindex: 0, 'aria-label': 'Pattern points (click to add, drag to move, Del to delete)' }, this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(this.element);
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', () => this.onUp());
    c.addEventListener('pointercancel', () => {
      this.drag = null;
      this.draw();
    });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const hit = this.hit(this.local(e));
      if (hit) this.commit(this.points.filter((p) => p.at !== hit.at));
    });
    this.element.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.element.addEventListener('keydown', (e) => this.onKey(e));
    editor.settings.events.on('change', (k) => (k === 'theme' || k === 'snap' || k === 'xGridMs' || k === 'yGrid' || k === 'minPos' || k === 'maxPos') && this.draw());
  }

  /** Replace the edited points (e.g. another pattern was selected); fits the view. */
  setPoints(points: readonly Action[]): void {
    this.points = toRelativePattern(points);
    this.sel.clear();
    this.needsFit = true;
    this.fit();
    this.draw();
  }

  getPoints(): Action[] {
    return this.points.map((p) => ({ ...p }));
  }

  /** Zoom around `x` (canvas px; default centre). factor > 1 zooms out. */
  zoom(factor: number, x = this.width / 2): void {
    const t = this.xToTime(x);
    this.msPerPx = clamp(this.msPerPx * factor, 0.05, 500);
    this.startMs = t - x * this.msPerPx;
    this.draw();
  }

  // ------------------------------------------------------------ geometry

  private get minPos(): number {
    return this.editor.minPos;
  }

  private get maxPos(): number {
    return this.editor.maxPos;
  }

  private timeToX(t: number): number {
    return (t - this.startMs) / this.msPerPx;
  }

  private xToTime(x: number): number {
    return this.startMs + x * this.msPerPx;
  }

  private posToY(pos: number): number {
    return PAD + (1 - (pos - this.minPos) / Math.max(1e-9, this.maxPos - this.minPos)) * (this.height - 2 * PAD);
  }

  private yToPos(y: number): number {
    return this.minPos + (1 - (y - PAD) / Math.max(1, this.height - 2 * PAD)) * (this.maxPos - this.minPos);
  }

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hit({ x, y }: { x: number; y: number }): Action | null {
    let best: Action | null = null;
    let bestD = HIT_PX * HIT_PX;
    for (const p of this.points) {
      const d = (this.timeToX(p.at) - x) ** 2 + (this.posToY(p.pos) - y) ** 2;
      if (d <= bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  private fit(): void {
    if (!this.needsFit || this.width === 0) return;
    this.needsFit = false;
    const dur = this.points.at(-1)?.at ?? 0;
    const span = Math.max(1000, dur * 1.15);
    this.msPerPx = span / Math.max(1, this.width - 2 * PAD);
    this.startMs = -PAD * this.msPerPx - span * 0.02;
  }

  private resize(): void {
    const w = this.element.clientWidth;
    const hgt = this.element.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (w === this.width && hgt === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = hgt;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(hgt * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${hgt}px`;
    this.fit();
    this.draw();
  }

  // ------------------------------------------------------------ editing

  /** Apply new points: normalize (sorted, first at = 0), keep selection by time, notify. */
  private commit(points: Action[], select?: number[]): void {
    const base = points.length ? Math.min(...points.map((p) => p.at)) : 0;
    this.points = toRelativePattern(points);
    this.sel.clear();
    for (const at of select ?? []) this.sel.add(Math.round(at - base));
    if (base !== 0) this.startMs -= base; // keep points visually in place after re-basing
    this.draw();
    this.onChange(this.getPoints());
  }

  private snapAt(at: number, pos: number): Action {
    return snapPoint(at, pos, this.editor.settings.snap, this.maxPos, this.minPos);
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.element.focus();
    const pt = this.local(e);
    const hit = this.hit(pt);
    this.canvas.setPointerCapture(e.pointerId);
    if (hit) {
      if (e.shiftKey) {
        if (this.sel.has(hit.at)) this.sel.delete(hit.at);
        else this.sel.add(hit.at);
        this.drag = null;
        this.draw();
        return;
      }
      if (!this.sel.has(hit.at)) {
        this.sel.clear();
        this.sel.add(hit.at);
      }
      this.drag = { kind: 'pending-point', x: pt.x, y: pt.y, master: { ...hit } };
    } else {
      this.drag = { kind: 'pending-empty', x: pt.x, y: pt.y, additive: e.shiftKey };
    }
    this.draw();
  }

  private onMove(e: PointerEvent): void {
    const { x, y } = this.local(e);
    const d = this.drag;
    if (d?.kind === 'pending-point' && Math.hypot(x - d.x, y - d.y) > DRAG_THRESHOLD) this.drag = { kind: 'move', master: d.master, dAt: 0, dPos: 0 };
    else if (d?.kind === 'pending-empty' && Math.hypot(x - d.x, y - d.y) > DRAG_THRESHOLD) this.drag = { kind: 'box', x0: d.x, y0: d.y, x1: x, y1: y, additive: d.additive };
    const cur = this.drag;
    if (cur?.kind === 'move') {
      const delta = masterDelta(cur.master, this.xToTime(x), this.yToPos(y), this.editor.settings.snap, this.maxPos, this.minPos);
      cur.dAt = delta.dAt;
      cur.dPos = delta.dPos;
    } else if (cur?.kind === 'box') {
      cur.x1 = x;
      cur.y1 = y;
    }
    this.canvas.style.cursor = cur?.kind === 'move' ? 'none' : this.hit({ x, y }) ? 'pointer' : 'crosshair';
    if (cur) this.draw();
  }

  private onUp(): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'pending-empty' && !d.additive) {
      const p = this.snapAt(this.xToTime(d.x), this.yToPos(d.y));
      if (this.points.some((q) => q.at === p.at)) {
        this.sel.clear();
        this.sel.add(p.at);
        this.draw();
      } else {
        this.commit([...this.points, p], [p.at]);
      }
    } else if (d.kind === 'pending-point') {
      this.sel.clear();
      this.sel.add(d.master.at);
      this.draw();
    } else if (d.kind === 'box') {
      if (!d.additive) this.sel.clear();
      const t0 = Math.min(this.xToTime(d.x0), this.xToTime(d.x1));
      const t1 = Math.max(this.xToTime(d.x0), this.xToTime(d.x1));
      const p0 = Math.min(this.yToPos(d.y0), this.yToPos(d.y1));
      const p1 = Math.max(this.yToPos(d.y0), this.yToPos(d.y1));
      for (const p of this.points) if (p.at >= t0 && p.at <= t1 && p.pos >= p0 && p.pos <= p1) this.sel.add(p.at);
      this.draw();
    } else if (d.kind === 'move' && (d.dAt !== 0 || d.dPos !== 0)) {
      this.moveSelection(d.dAt, d.dPos);
    } else {
      this.draw();
    }
  }

  private moveSelection(dAt: number, dPos: number): void {
    const moved = this.points.filter((p) => this.sel.has(p.at)).map((p) => ({ at: p.at + dAt, pos: clamp(p.pos + dPos, this.minPos, this.maxPos) }));
    const movedAt = new Set(moved.map((p) => p.at));
    const rest = this.points.filter((p) => !this.sel.has(p.at) && !movedAt.has(p.at));
    this.commit([...rest, ...moved], moved.map((p) => p.at));
  }

  private onKey(e: KeyboardEvent): void {
    const snap = this.editor.settings.snap;
    let handled = true;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.sel.size) this.commit(this.points.filter((p) => !this.sel.has(p.at)));
    } else if (e.key === 'Escape') {
      this.sel.clear();
      this.draw();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      for (const p of this.points) this.sel.add(p.at);
      this.draw();
    } else if (e.altKey && e.key === 'ArrowUp') this.moveSelection(0, snap.yGrid);
    else if (e.altKey && e.key === 'ArrowDown') this.moveSelection(0, -snap.yGrid);
    else if (e.altKey && e.key === 'ArrowLeft') this.moveSelection(-snap.xGridMs, 0);
    else if (e.altKey && e.key === 'ArrowRight') this.moveSelection(snap.xGridMs, 0);
    else handled = false;
    // keep these keys away from the timeline's global shortcuts
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const x = this.local(e).x;
    if (e.ctrlKey || e.metaKey) {
      this.zoom(Math.exp(e.deltaY * 0.0015), x);
    } else {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.startMs += delta * (e.deltaMode === 1 ? 20 : 1) * this.msPerPx;
      this.draw();
    }
  }

  // ------------------------------------------------------------ drawing

  draw(): void {
    const ctx = this.ctx;
    const w = this.width;
    const hgt = this.height;
    if (w === 0 || hgt === 0) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, hgt);
    const snap = this.editor.settings.snap;
    // grid (dense lines only when readable)
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    const xStepPx = snap.xGridMs / this.msPerPx;
    if (xStepPx >= 8) {
      for (let t = Math.ceil(this.startMs / snap.xGridMs) * snap.xGridMs; t <= this.xToTime(w); t += snap.xGridMs) {
        const x = Math.round(this.timeToX(t)) + 0.5;
        ctx.moveTo(x, PAD);
        ctx.lineTo(x, hgt - PAD);
      }
    }
    const yStepPx = (snap.yGrid / Math.max(1, this.maxPos - this.minPos)) * (hgt - 2 * PAD);
    if (yStepPx >= 6) {
      for (let p = Math.ceil(this.minPos / snap.yGrid) * snap.yGrid; p <= this.maxPos; p += snap.yGrid) {
        const y = Math.round(this.posToY(p)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = COLORS.gridStrong;
    ctx.beginPath();
    for (const p of [this.minPos, (this.minPos + this.maxPos) / 2, this.maxPos]) {
      const y = Math.round(this.posToY(p)) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    const x0 = Math.round(this.timeToX(0)) + 0.5;
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0, hgt);
    ctx.stroke();
    // time labels
    const step = LABEL_STEPS.find((s) => s / this.msPerPx >= 60) ?? 60000;
    ctx.font = FONT;
    ctx.fillStyle = COLORS.text;
    ctx.textBaseline = 'top';
    for (let t = Math.ceil(this.startMs / step) * step; t <= this.xToTime(w); t += step) {
      if (t < 0) continue;
      ctx.fillText(t >= 1000 ? `${t / 1000}s` : `${t}ms`, this.timeToX(t) + 3, 1);
    }
    // line + points (with the drag preview applied)
    const d = this.drag;
    const moving = d?.kind === 'move' ? d : null;
    const shown = this.points.map((p) => (moving && this.sel.has(p.at)
      ? { at: p.at + moving.dAt, pos: clamp(p.pos + moving.dPos, this.minPos, this.maxPos), selected: true }
      : { ...p, selected: this.sel.has(p.at) })).sort((a, b) => a.at - b.at);
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    shown.forEach((p, i) => (i ? ctx.lineTo(this.timeToX(p.at), this.posToY(p.pos)) : ctx.moveTo(this.timeToX(p.at), this.posToY(p.pos))));
    ctx.stroke();
    for (const p of shown) {
      ctx.fillStyle = p.selected ? COLORS.pointSelected : COLORS.point;
      ctx.beginPath();
      ctx.arc(this.timeToX(p.at), this.posToY(p.pos), p.selected ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (d?.kind === 'box') {
      ctx.fillStyle = COLORS.box;
      ctx.strokeStyle = COLORS.boxBorder;
      const bx = Math.min(d.x0, d.x1);
      const by = Math.min(d.y0, d.y1);
      ctx.fillRect(bx, by, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.strokeRect(bx + 0.5, by + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }
    if (this.points.length === 0) {
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Click to add points', w / 2, hgt / 2);
      ctx.textAlign = 'left';
    }
  }
}
