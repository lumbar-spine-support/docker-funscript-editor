import { leftEyeRect, vrProjectionMap, vrReproject, type VrFormat } from '@fse/funscript-core';
import type { FunscriptEditor } from '../editor.ts';
import type { TrickplayResolution } from '../file-provider.ts';
import { h, icon } from '../util/dom.ts';
import { CanvasRow } from './row.ts';
import { COLORS } from './theme.ts';

const PAD = 2;
/** Minimum gap between two drawn thumbnails in px. */
const GAP = 2;
/** Aspect of reprojected VR180 thumbnails (Jellyfin delivers the raw side-by-side / top-bottom frames). */
const VR_ASPECT = 16 / 9;

interface Slot {
  x: number;
  w: number;
  /** Thumbnail time in ms. */
  at: number;
}

/**
 * Jellyfin trickplay thumbnails above the waveform. Each thumbnail is drawn at its time
 * position; when zoomed out so far that neighbours would overlap, only every n-th
 * thumbnail is shown, so every visible one is complete. Clicking a thumbnail seeks to it.
 *
 * Jellyfin layout: `<media>.trickplay/<width> - <cols>x<rows>/<n>.jpg`, each tile image a
 * grid of cols×rows thumbnails in reading order, one thumbnail per interval.
 *
 * For VR180 media the thumbnails get the same projection as the video view (left eye,
 * default camera), rendered once per thumbnail on the CPU and cached.
 */
export class TrickplayRow extends CanvasRow {
  private readonly images = new Map<string, HTMLImageElement | 'error'>();
  private slots: Slot[] = [];
  /** VR: reprojected thumbnails per `url#cell`. */
  private readonly vrThumbs = new Map<string, HTMLCanvasElement>();
  /** VR: projection map, keyed by output size. */
  private vrMap: { key: string; map: Float32Array } | null = null;

  constructor(editor: FunscriptEditor) {
    super(editor, 'fse-row-trickplay');
    this.label.append(h('div.fse-row-title', null, icon('images'), ' Trickplay'));
    this.element.hidden = true;
    editor.events.on('trickplay', (info) => {
      this.images.clear();
      this.vrThumbs.clear();
      this.slots = [];
      this.element.hidden = !info;
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const x = this.local(e).x;
      const slot = this.slotAt(x);
      this.editor.seek(slot ? slot.at : Math.max(0, this.editor.viewport.xToTime(x)), false);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const slot = this.slotAt(this.local(e).x);
      this.canvas.style.cursor = slot ? 'pointer' : 'default';
      this.canvas.title = slot ? formatClock(slot.at) : '';
    });
  }

  private slotAt(x: number): Slot | undefined {
    return this.slots.find((s) => x >= s.x && x <= s.x + s.w);
  }

  /** Smallest resolution that is still sharp at the row height, else the largest. */
  private pickResolution(thumbW: number): TrickplayResolution | null {
    const list = this.editor.trickplay?.resolutions ?? [];
    const need = thumbW * (window.devicePixelRatio || 1);
    return list.find((r) => r.width >= need) ?? list.at(-1) ?? null;
  }

  private image(res: TrickplayResolution, tile: number): HTMLImageElement | null {
    const url = this.editor.provider.mediaUrl(`${res.dir}/${tile}.jpg`);
    const cached = this.images.get(url);
    if (cached === 'error') return null;
    if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => this.editor.redraw();
    img.onerror = () => this.images.set(url, 'error');
    img.src = url;
    this.images.set(url, img);
    return null;
  }

  /** One thumbnail of a VR180 tile image, reprojected like the video view. */
  private vrThumb(img: HTMLImageElement, url: string, cell: number, res: TrickplayResolution, vr: VrFormat): HTMLCanvasElement | null {
    const key = `${url}#${cell}`;
    const cached = this.vrThumbs.get(key);
    if (cached) return cached;
    const cw = img.naturalWidth / res.tileWidth;
    const ch = img.naturalHeight / res.tileHeight;
    const [ex, ey, ew, eh] = leftEyeRect(vr);
    const sx = Math.round((cell % res.tileWidth) * cw + ex * cw);
    const sy = Math.round(Math.floor(cell / res.tileWidth) * ch + ey * ch);
    const sw = Math.round(ew * cw);
    const sh = Math.round(eh * ch);
    if (sw < 1 || sh < 1) return null;
    // decode only this eye of this cell
    const eye = document.createElement('canvas');
    eye.width = sw;
    eye.height = sh;
    const ec = eye.getContext('2d', { willReadFrequently: true });
    if (!ec) return null;
    ec.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    const src = ec.getImageData(0, 0, sw, sh);
    const outH = sh;
    const outW = Math.max(1, Math.round(outH * VR_ASPECT));
    const mapKey = `${outW}x${outH}`;
    if (this.vrMap?.key !== mapKey) this.vrMap = { key: mapKey, map: vrProjectionMap(outW, outH) };
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ox = out.getContext('2d');
    if (!ox) return null;
    const data = ox.createImageData(outW, outH);
    vrReproject(src, 0, 0, sw, sh, this.vrMap.map, data);
    ox.putImageData(data, 0, 0);
    this.vrThumbs.set(key, out);
    return out;
  }

  draw(): void {
    const ctx = this.begin();
    this.slots = [];
    const ed = this.editor;
    const info = ed.trickplay;
    if (!info || this.width === 0) return;
    const vp = ed.viewport;
    const interval = Math.max(1, ed.settings.get('trickplayInterval') * 1000);
    const dh = Math.max(1, this.height - 2 * PAD);
    // aspect from the actual thumbnails once one is loaded (assume 16:9 before)
    const vr = ed.media.vr;
    let aspect = 16 / 9;
    const probe = info.resolutions[0]!;
    const probeImg = vr ? null : this.image(probe, 0);
    if (probeImg) aspect = (probeImg.naturalWidth / probe.tileWidth) / (probeImg.naturalHeight / probe.tileHeight);
    const dw = dh * aspect;
    // a side-by-side frame is twice as wide as the eye a VR thumbnail shows
    const res = this.pickResolution(vr?.layout === 'sbs' ? 2 * dw : dw);
    if (!res) return;
    const perTile = res.tileWidth * res.tileHeight;
    let last = res.tiles * perTile - 1;
    if (ed.media.durationMs > 0) last = Math.min(last, Math.floor((ed.media.durationMs - 1) / interval));
    // show every n-th thumbnail so neighbours never overlap
    const n = Math.max(1, Math.ceil((dw + GAP) * vp.msPerPx / interval));
    const step = n * interval;
    const first = Math.max(0, Math.floor((vp.startMs - dw * vp.msPerPx) / step) * n);
    ctx.imageSmoothingQuality = 'medium';
    for (let k = first; k <= last; k += n) {
      const at = k * interval;
      const x = vp.timeToX(at);
      if (x > this.width) break;
      if (x + dw < 0) continue;
      this.slots.push({ x, w: dw, at });
      const tile = Math.floor(k / perTile);
      const img = this.image(res, tile);
      const cell = k % perTile;
      const thumb = img && vr ? this.vrThumb(img, img.src, cell, res, vr) : null;
      if (thumb) {
        ctx.drawImage(thumb, x, PAD, dw, dh);
      } else if (img && !vr) {
        const sw = img.naturalWidth / res.tileWidth;
        const sh = img.naturalHeight / res.tileHeight;
        ctx.drawImage(img, (cell % res.tileWidth) * sw, Math.floor(cell / res.tileWidth) * sh, sw, sh, x, PAD, dw, dh);
      } else {
        ctx.fillStyle = COLORS.grid;
        ctx.fillRect(x, PAD, dw, dh);
      }
    }
    // outline the thumbnail that covers the playhead
    const now = ed.timeMs;
    const cur = this.slots.find((s) => now >= s.at && now < s.at + step);
    if (cur) {
      ctx.strokeStyle = COLORS.textStrong;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(cur.x) + 0.5, PAD + 0.5, Math.round(cur.w) - 1, dh - 1);
    }
    this.drawChapterLines(ctx);
    this.drawPlayhead(ctx);
  }
}

function formatClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
