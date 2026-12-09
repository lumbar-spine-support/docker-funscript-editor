import type { FunscriptEditor } from '../editor.ts';
import { h } from '../util/dom.ts';
import { COLORS } from './theme.ts';

/**
 * A timeline row: a fixed-width label cell plus a canvas sharing the editor viewport.
 * Subclasses implement `draw()` and pointer interaction.
 */
export abstract class CanvasRow {
  readonly element: HTMLElement;
  readonly label: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  protected readonly ctx: CanvasRenderingContext2D;
  /** CSS pixel size of the canvas. */
  width = 0;
  height = 0;
  private dpr = 1;
  private readonly ro: ResizeObserver;

  constructor(protected readonly editor: FunscriptEditor, className: string) {
    this.label = h('div.fse-row-label');
    this.canvas = h('canvas.fse-row-canvas');
    this.element = h('div.fse-row', { class: className }, this.label, h('div.fse-row-canvas-wrap', null, this.canvas));
    this.ctx = this.canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas.parentElement!);
  }

  dispose(): void {
    this.ro.disconnect();
    this.element.remove();
  }

  private resize(): void {
    const wrap = this.canvas.parentElement!;
    const w = wrap.clientWidth;
    const hgt = wrap.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (w === this.width && hgt === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = hgt;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(hgt * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${hgt}px`;
    this.onResize();
    this.editor.redraw();
  }

  protected onResize(): void {}

  /** Reset transform and clear. */
  protected begin(): CanvasRenderingContext2D {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    return ctx;
  }

  protected drawPlayhead(ctx: CanvasRenderingContext2D): void {
    const x = Math.round(this.editor.viewport.timeToX(this.editor.timeMs)) + 0.5;
    if (x < 0 || x > this.width) return;
    ctx.strokeStyle = COLORS.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.height);
    ctx.stroke();
  }

  /** Faint vertical lines at chapter boundaries. */
  protected drawChapterLines(ctx: CanvasRenderingContext2D): void {
    const chapters = this.editor.project?.chapters;
    if (!chapters?.length) return;
    const vp = this.editor.viewport;
    ctx.strokeStyle = COLORS.chapterLine;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    for (const c of chapters) {
      for (const t of [c.startMs, c.endMs]) {
        const x = Math.round(vp.timeToX(t)) + 0.5;
        if (x < 0 || x > this.width) continue;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, this.height);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Pointer position relative to the canvas in CSS pixels. */
  protected local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  abstract draw(): void;
}
