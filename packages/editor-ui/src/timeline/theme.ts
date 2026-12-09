/**
 * Canvas colours (CSS can't style canvas drawings directly). The values below are the
 * OLED defaults; `refreshCanvasColors()` replaces them with the active theme's
 * `--fse-canvas-*` tokens (packages/editor-ui/scss/_theme.scss), e.g. `pointSelected`
 * ← `--fse-canvas-point-selected`. Readers use `COLORS.x` at draw time, so a redraw
 * after a refresh is enough.
 */
const DEFAULT_COLORS = {
  bg: '#000',
  rowBorder: '#1c1c1c',
  grid: '#151515',
  gridStrong: '#222',
  text: '#9a9a9a',
  textStrong: '#e6e6e6',
  line: '#e6e6e6',
  lineInactive: '#9a9a9a',
  fillTop: 'rgba(255,255,255,0.22)',
  fillBottom: 'rgba(255,255,255,0.02)',
  point: '#fff',
  pointSelected: '#ffc107',
  ghost: 'rgba(255,193,7,0.45)',
  box: 'rgba(13,110,253,0.18)',
  boxBorder: 'rgba(13,110,253,0.8)',
  align: 'rgba(13,202,240,0.9)',
  playhead: '#ff3b3b',
  waveform: '#6f7a85',
  waveformPlayed: '#a9b4bf',
  waveformLeft: '#2f63b0',
  waveformLeftPlayed: '#6ea8fe',
  waveformRight: '#a8323c',
  waveformRightPlayed: '#ff7b85',
  chapterFill: '#14263d',
  chapterFillHover: '#1c3657',
  chapterBorder: '#3d8bfd',
  chapterText: '#cfe2ff',
  chapterLine: 'rgba(61,139,253,0.35)',
  placeholder: 'rgba(255,255,255,0.35)',
  activeRow: 'rgba(255,255,255,0.03)',
};

export type CanvasColor = keyof typeof DEFAULT_COLORS;

export const COLORS: Record<CanvasColor, string> = { ...DEFAULT_COLORS };

/** `pointSelected` → `--fse-canvas-point-selected`. */
export function canvasColorVar(key: CanvasColor): string {
  return `--fse-canvas-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/**
 * Re-read the canvas colours from the theme tokens on `el` (default: the document root).
 * Tokens that are missing (stylesheet without the theme) keep the OLED defaults.
 */
export function refreshCanvasColors(el: Element = document.documentElement): void {
  const style = getComputedStyle(el);
  for (const key of Object.keys(DEFAULT_COLORS) as CanvasColor[]) {
    COLORS[key] = style.getPropertyValue(canvasColorVar(key)).trim() || DEFAULT_COLORS[key];
  }
}

export const FONT = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
