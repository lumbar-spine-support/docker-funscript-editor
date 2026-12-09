import { refreshCanvasColors } from './timeline/theme.ts';

/** UI colour themes. Each id has a palette in scss/_theme.scss (`$fse-themes`). */
export const THEMES = [
  { id: 'oled', label: 'OLED (black)', mode: 'dark' },
  { id: 'light', label: 'Light', mode: 'light' },
] as const satisfies readonly { id: string; label: string; mode: 'dark' | 'light' }[];

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'oled';

export function isThemeId(v: unknown): v is ThemeId {
  return THEMES.some((t) => t.id === v);
}

/**
 * Switch the page to a theme: the `--fse-*` tokens follow `data-fse-theme`, Bootstrap's
 * own colour mode (`data-bs-theme`: select chevrons, close buttons, switches) follows the
 * palette's mode, then the canvas colours are re-read. Callers redraw canvases afterwards.
 */
export function applyTheme(id: ThemeId, root: HTMLElement = document.documentElement): void {
  const theme = THEMES.find((t) => t.id === id) ?? THEMES[0];
  root.dataset.fseTheme = theme.id;
  root.dataset.bsTheme = theme.mode;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme.mode);
  refreshCanvasColors(root);
}
