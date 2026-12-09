import type { FunscriptEditor } from '../editor.ts';
import type { Peaks } from '../peaks.ts';
import { DEFAULT_WAVEFORM_HEIGHT, type WaveformChannel } from '../settings.ts';
import { h, icon } from '../util/dom.ts';
import { CanvasRow } from './row.ts';
import { COLORS, FONT, type CanvasColor } from './theme.ts';

/** Legend entries / lanes, top to bottom, with their [unplayed, played] colours. */
const CHANNELS: { id: WaveformChannel; label: string; title: string; colors: [CanvasColor, CanvasColor] }[] = [
  { id: 'mix', label: 'Mix', title: 'Mix of both channels', colors: ['waveform', 'waveformPlayed'] },
  { id: 'left', label: 'L', title: 'Left channel', colors: ['waveformLeft', 'waveformLeftPlayed'] },
  { id: 'right', label: 'R', title: 'Right channel', colors: ['waveformRight', 'waveformRightPlayed'] },
];

const MIN_HEIGHT = 32;
const MAX_HEIGHT = 400;

/**
 * Audio waveform: the mix and, for stereo media, the left / right channel as separate
 * lanes, toggled by the legend in the label cell (`waveformChannels` setting; the legend is
 * hidden for mono media, which only has the mix). Clicking/dragging seeks the media. The
 * handle on the bottom edge resizes the row (`waveformHeight` setting); double-click resets it.
 */
export class WaveformRow extends CanvasRow {
  private buf = new Float32Array(0);
  private scrubbing = false;
  private readonly legend = h('div.fse-wave-legend', { role: 'group', 'aria-label': 'Waveform channels' });
  /** Pulsing placeholder shown while the server extracts peaks. */
  private readonly loading = h('div.fse-waveform-loading', { 'aria-label': 'Generating waveform', role: 'status' },
    h('span.placeholder'), h('span.placeholder'));

  constructor(editor: FunscriptEditor) {
    super(editor, 'fse-row-waveform');
    this.label.append(h('div.fse-row-title', null, icon('soundwave'), ' Audio'), this.legend);
    this.legend.append(...CHANNELS.map((c) => {
      const btn = h('button.fse-wave-chip', { type: 'button', title: c.title, 'data-channel': c.id },
        h('span.fse-wave-swatch'), c.label);
      btn.addEventListener('click', () => this.toggleChannel(c.id));
      return btn;
    }));
    this.refreshLegend();
    editor.events.on('peaks', () => this.refreshLegend());
    this.loading.hidden = true;
    this.canvas.after(this.loading);
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.canvas.setPointerCapture(e.pointerId);
      this.scrubbing = true;
      this.seekTo(e);
    });
    this.canvas.addEventListener('pointermove', (e) => this.scrubbing && this.seekTo(e));
    this.canvas.addEventListener('pointerup', () => (this.scrubbing = false));
    this.canvas.addEventListener('pointercancel', () => (this.scrubbing = false));
    this.setupResizer();
    this.applyHeight();
    editor.settings.events.on('change', (k) => {
      if (k === 'waveformHeight') this.applyHeight();
      if (k === 'waveformChannels') {
        this.refreshLegend();
        editor.redraw();
      }
    });
  }

  /** Toggle a lane; the last visible one stays on. */
  private toggleChannel(id: WaveformChannel): void {
    const cur = this.editor.settings.get('waveformChannels');
    const next = { ...cur, [id]: !cur[id] };
    if (!next.mix && !next.left && !next.right) return;
    this.editor.settings.set('waveformChannels', next);
  }

  private refreshLegend(): void {
    const peaks = this.editor.peaks;
    this.legend.hidden = !peaks?.left;
    const on = this.editor.settings.get('waveformChannels');
    for (const btn of this.legend.querySelectorAll<HTMLButtonElement>('.fse-wave-chip')) {
      btn.setAttribute('aria-pressed', String(on[btn.dataset.channel as WaveformChannel]));
    }
  }

  /** Lanes to draw, top to bottom; the mix when nothing else applies (mono media). */
  private lanes(): { peaks: Peaks; colors: [CanvasColor, CanvasColor] }[] {
    const peaks = this.editor.peaks!;
    const on = this.editor.settings.get('waveformChannels');
    const lanes = CHANNELS.flatMap((c) => {
      const p = c.id === 'mix' ? peaks.mix : peaks[c.id];
      return p && on[c.id] ? [{ peaks: p, colors: c.colors }] : [];
    });
    return lanes.length ? lanes : [{ peaks: peaks.mix, colors: CHANNELS[0]!.colors }];
  }

  private applyHeight(): void {
    this.element.style.height = `${this.editor.settings.get('waveformHeight')}px`;
  }

  private setupResizer(): void {
    const el = h('div.fse-row-resizer', { title: 'Drag to resize', role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize waveform row' });
    this.element.append(el);
    let drag: { y: number; h: number } | null = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, h: this.editor.settings.get('waveformHeight') };
      el.classList.add('fse-dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const hgt = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, drag.h + e.clientY - drag.y)));
      this.editor.settings.set('waveformHeight', hgt);
    });
    const end = () => {
      drag = null;
      el.classList.remove('fse-dragging');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => this.editor.settings.set('waveformHeight', DEFAULT_WAVEFORM_HEIGHT));
  }

  private seekTo(e: PointerEvent): void {
    this.editor.seek(this.editor.viewport.xToTime(this.local(e).x), false);
  }

  draw(): void {
    const ctx = this.begin();
    const { editor } = this;
    const vp = editor.viewport;
    const mid = this.height / 2;
    ctx.font = FONT;
    this.loading.hidden = !!editor.peaks || editor.peaksState !== 'loading';
    if (editor.peaks) {
      const cols = Math.ceil(this.width);
      if (this.buf.length < cols * 2) this.buf = new Float32Array(cols * 2);
      const playX = Math.min(cols, Math.max(0, Math.floor(vp.timeToX(editor.timeMs))));
      const lanes = this.lanes();
      const laneH = this.height / lanes.length;
      lanes.forEach((lane, i) => {
        const top = i * laneH;
        if (i > 0) {
          ctx.fillStyle = COLORS.rowBorder;
          ctx.fillRect(0, Math.round(top), this.width, 1);
        }
        lane.peaks.columns(vp.startMs, vp.msPerPx, cols, this.buf);
        const laneMid = top + laneH / 2;
        const amp = Math.max(1, laneH / 2 - 2);
        const [unplayed, played] = lane.colors;
        for (const [from, to, color] of [[0, playX, COLORS[played]], [playX, cols, COLORS[unplayed]]] as const) {
          ctx.fillStyle = color;
          for (let x = from; x < to; x++) {
            const lo = this.buf[x * 2]!;
            const hi = this.buf[x * 2 + 1]!;
            const y0 = laneMid - hi * amp;
            const y1 = laneMid - lo * amp;
            ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
          }
        }
      });
    } else {
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const msg = {
        none: editor.project ? 'No media file' : 'Open a media file or funscript from the file browser',
        loading: '',
        error: editor.peaksError ? `Waveform unavailable: ${shorten(editor.peaksError, 140)}` : 'Waveform unavailable',
        ready: '',
      }[editor.peaksState];
      ctx.fillText(msg, this.width / 2, mid);
      ctx.textAlign = 'left';
      ctx.strokeStyle = COLORS.gridStrong;
      ctx.beginPath();
      ctx.moveTo(0, mid + 0.5);
      ctx.lineTo(this.width, mid + 0.5);
      ctx.stroke();
    }
    this.drawChapterLines(ctx);
    this.drawPlayhead(ctx);
  }
}

function shorten(text: string, max: number): string {
  const line = text.split('\n')[0]!;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
