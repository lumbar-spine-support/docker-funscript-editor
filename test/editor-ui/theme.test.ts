import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { THEMES, isThemeId } from '../../packages/editor-ui/src/theme.ts';
import { COLORS, canvasColorVar, type CanvasColor } from '../../packages/editor-ui/src/timeline/theme.ts';

const root = new URL('../../', import.meta.url);
const themeScss = readFileSync(new URL('packages/editor-ui/scss/_theme.scss', root), 'utf8');
const indexHtml = readFileSync(new URL('apps/web/public/index.html', root), 'utf8');

/** Body of `$fse-theme-<name>: ( ... );` in _theme.scss. */
function palette(name: string): string {
  const m = new RegExp(`\\$fse-theme-${name}: \\(([\\s\\S]*?)\\n\\);`).exec(themeScss);
  assert.ok(m, `palette $fse-theme-${name} exists`);
  return m[1]!;
}

describe('themes', () => {
  it('every theme has a palette registered in $fse-themes with a matching mode', () => {
    const registry = /\$fse-themes: \(([\s\S]*?)\);/.exec(themeScss)?.[1] ?? '';
    for (const t of THEMES) {
      assert.match(registry, new RegExp(`\\b${t.id}: \\$fse-theme-${t.id}\\b`));
      assert.match(palette(t.id), new RegExp(`\\bmode: ${t.mode},`));
    }
  });

  it('the OLED palette defines every canvas colour (other palettes fall back to it)', () => {
    const oled = palette('oled');
    for (const key of Object.keys(COLORS) as CanvasColor[]) {
      const token = canvasColorVar(key).replace(/^--fse-/, '');
      assert.match(oled, new RegExp(`\\n  ${token}: `), `${token} in OLED palette`);
    }
  });

  it('maps canvas colour keys to kebab-case tokens', () => {
    assert.equal(canvasColorVar('pointSelected'), '--fse-canvas-point-selected');
    assert.equal(canvasColorVar('bg'), '--fse-canvas-bg');
  });

  it('the pre-paint script in index.html knows every theme and its mode', () => {
    const modes = /var modes = (\{[^}]*\});/.exec(indexHtml)?.[1];
    assert.ok(modes, 'modes map in index.html');
    const parsed = JSON.parse(modes.replace(/(\w+):/g, '"$1":').replace(/'/g, '"')) as Record<string, string>;
    assert.deepEqual(parsed, Object.fromEntries(THEMES.map((t) => [t.id, t.mode])));
  });

  it('validates theme ids', () => {
    assert.ok(isThemeId('light'));
    assert.ok(!isThemeId('solarized'));
    assert.ok(!isThemeId(undefined));
  });
});
