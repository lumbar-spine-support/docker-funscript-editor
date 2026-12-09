import { formatShort } from '@fse/funscript-core';
import type { FunscriptEditor } from '../editor.ts';
import { h } from '../util/dom.ts';
import { CanvasRow } from './row.ts';
import { COLORS, FONT } from './theme.ts';

const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000];

/** Pick a "nice" tick step so labels are at least `minPx` apart. */
export function tickStep(msPerPx: number, minPx = 90): number {
  for (const s of STEPS) if (s / msPerPx >= minPx) return s;
  return STEPS[STEPS.length - 1]!;
}

/** Time ruler with tick labels; click/drag seeks. */
export class RulerRow extends CanvasRow {
  private readonly timeLabel: HTMLElement;
  private scrubbing = false;

  constructor(editor: FunscriptEditor) {
    super(editor, 'fse-row-ruler');
    this.timeLabel = h('span.fse-time-readout', null, '0.000');
    this.label.append(this.timeLabel);
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.canvas.setPointerCapture(e.pointerId);
      this.scrubbing = true;
      this.seekTo(e);
    });
    this.canvas.addEventListener('pointermove', (e) => this.scrubbing && this.seekTo(e));
    this.canvas.addEventListener('pointerup', () => (this.scrubbing = false));
    // lost capture (touch gesture, window switch): stop, or hovering would keep seeking
    this.canvas.addEventListener('pointercancel', () => (this.scrubbing = false));
  }

  private seekTo(e: PointerEvent): void {
    this.editor.seek(this.editor.viewport.xToTime(this.local(e).x), false);
  }

  draw(): void {
    const ctx = this.begin();
    const vp = this.editor.viewport;
    const major = tickStep(vp.msPerPx);
    const minor = major / 5;
    ctx.font = FONT;
    ctx.textBaseline = 'top';
    ctx.lineWidth = 1;
    const first = Math.floor(vp.startMs / minor) * minor;
    ctx.beginPath();
    ctx.strokeStyle = COLORS.gridStrong;
    for (let t = first; t <= vp.endMs; t += minor) {
      if (t < 0) continue;
      const x = Math.round(vp.timeToX(t)) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.moveTo(x, this.height);
      ctx.lineTo(x, this.height - (isMajor ? 10 : 4));
      if (isMajor) {
        ctx.fillStyle = COLORS.text;
        ctx.fillText(formatShort(t), x + 3, 3);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = COLORS.rowBorder;
    ctx.beginPath();
    ctx.moveTo(0, this.height - 0.5);
    ctx.lineTo(this.width, this.height - 0.5);
    ctx.stroke();
    this.drawPlayhead(ctx);
    this.timeLabel.textContent = formatShort(this.editor.timeMs);
  }
}
