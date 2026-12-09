import { patternPeriodMs, type PatternType } from '@fse/funscript-core';
import type { FunscriptEditor } from './editor.ts';
import { PatternCanvas } from './pattern-canvas.ts';
import { patternIcon, patternLabel } from './pattern-icons.ts';
import type { PatternConfig } from './settings.ts';
import { h, icon } from './util/dom.ts';

const TYPES: PatternType[] = ['sine', 'rectangle', 'sawtooth', 'custom'];

/**
 * Pattern tile: choose a generated pattern (sine/cosine, rectangle, sawtooth) or a saved
 * custom one, set its parameters and insert it at the selected point (Ctrl+Shift+V).
 * While an inserted pattern is still selected, every change here re-shapes it live.
 */
export class PatternPanel {
  readonly element: HTMLElement;
  private readonly typeBtns = new Map<PatternType, HTMLButtonElement>();
  private readonly options: HTMLElement;
  private readonly footer: HTMLElement;
  private readonly canvas: PatternCanvas;
  /** Inputs to refresh from the config without rebuilding (keyed by param path). */
  private readonly bound: { el: HTMLInputElement; get: (c: PatternConfig) => number }[] = [];
  private warning: HTMLElement | null = null;
  private nameSelect: HTMLSelectElement | null = null;
  private nameInput: HTMLInputElement | null = null;
  private saveBtn: HTMLButtonElement | null = null;
  private renderedType: PatternType | null = null;
  private renderedCatalogue = '';

  constructor(private readonly editor: FunscriptEditor) {
    const group = h('div.btn-group.btn-group-sm.fse-pattern-types', { role: 'group', 'aria-label': 'Pattern type' });
    for (const t of TYPES) {
      const b = h('button.btn.btn-outline-secondary', {
        type: 'button',
        title: patternLabel(t),
        'aria-label': patternLabel(t),
        onclick: () => editor.setPatternConfig({ type: t }),
      }, patternIcon(t), h('span.fse-pattern-type-label', null, patternLabel(t)));
      this.typeBtns.set(t, b);
      group.append(b);
    }
    this.canvas = new PatternCanvas(editor, (points) => editor.setCustomDraft(points));
    const preview = h('input.form-check-input', { type: 'checkbox', id: 'fse-pattern-preview', checked: editor.settings.get('patternPreview') });
    preview.addEventListener('change', () => editor.settings.set('patternPreview', preview.checked));
    editor.settings.events.on('change', (k) => k === 'patternPreview' && (preview.checked = editor.settings.get('patternPreview')));
    const previewRow = h('div.form-check.form-switch.small.mb-0', null, preview,
      h('label.form-check-label', { htmlFor: 'fse-pattern-preview', title: 'Show a ghost of the pattern at the last selected point' }, 'Preview in editor'));
    this.options = h('div.fse-pattern-options');
    this.footer = h('div.fse-pattern-footer');
    this.element = h('div.fse-patterns', null,
      h('div.fse-pattern-section-label', null, 'Type'),
      group,
      previewRow,
      this.options,
      this.footer);
    editor.events.on('patternConfig', () => this.sync());
    editor.events.on('patterns', () => this.sync());
    editor.settings.events.on('change', (k) => {
      if (k === 'yGrid') this.snapAmplitudes();
      if (k === 'maxPos' || k === 'minPos' || k === 'yGrid') this.rebuild();
    });
    this.snapAmplitudes();
    this.sync();
  }

  /** Zoom request routed here while the tile is focused; true when handled. */
  zoom(factor: number): boolean {
    if (this.editor.patternConfig.type !== 'custom') return false;
    this.canvas.zoom(factor);
    return true;
  }

  private sync(): void {
    const c = this.editor.patternConfig;
    for (const [t, b] of this.typeBtns) {
      b.classList.toggle('active', t === c.type);
      b.setAttribute('aria-pressed', String(t === c.type));
    }
    const catalogue = JSON.stringify([this.editor.patterns.map((p) => p.name), c.custom.name]);
    if (c.type !== this.renderedType || (c.type === 'custom' && catalogue !== this.renderedCatalogue)) {
      this.rebuild();
      return;
    }
    for (const b of this.bound) if (document.activeElement !== b.el) b.el.value = String(b.get(c));
    this.updateWarning();
    this.saveBtn?.classList.toggle('fse-dirty', this.editor.customDraft !== null);
  }

  private rebuild(): void {
    const ed = this.editor;
    const c = ed.patternConfig;
    this.renderedType = c.type;
    this.renderedCatalogue = JSON.stringify([ed.patterns.map((p) => p.name), c.custom.name]);
    this.bound.length = 0;
    this.warning = null;
    this.nameSelect = this.nameInput = null;
    this.saveBtn = null;
    // amplitude steps in Y-grid units, so inserted patterns land on grid lines
    const yStep = this.yStep;
    const range = Math.max(yStep, Math.floor((ed.maxPos - ed.minPos) / yStep) * yStep);
    const amp = (get: (c: PatternConfig) => number, patch: (v: number) => Partial<PatternConfig>) =>
      this.param('Amplitude', '', get, yStep, range, yStep, patch);
    const rows: (HTMLElement | null)[] = [];
    switch (c.type) {
      case 'sine':
        rows.push(
          this.param('Frequency', 'Hz', (x) => x.sine.frequencyHz, 0.1, 10, 0.1, (v) => ({ sine: { ...ed.patternConfig.sine, frequencyHz: v } })),
          amp((x) => x.sine.amplitude, (v) => ({ sine: { ...ed.patternConfig.sine, amplitude: v } })),
          h('div.form-text', null, 'Starts at the selected point: cosine going down when it is in the upper half, up otherwise. Sampled at the X grid.'));
        break;
      case 'rectangle':
        rows.push(
          amp((x) => x.rectangle.amplitude, (v) => ({ rectangle: { ...ed.patternConfig.rectangle, amplitude: v } })),
          this.param('Ramp up', 'ms', (x) => x.rectangle.rampUpMs, 0, 5000, 10, (v) => ({ rectangle: { ...ed.patternConfig.rectangle, rampUpMs: v } })),
          this.param('Hold', 'ms', (x) => x.rectangle.holdMs, 0, 10000, 10, (v) => ({ rectangle: { ...ed.patternConfig.rectangle, holdMs: v } })),
          this.param('Ramp down', 'ms', (x) => x.rectangle.rampDownMs, 0, 5000, 10, (v) => ({ rectangle: { ...ed.patternConfig.rectangle, rampDownMs: v } })),
          this.param('Gap', 'ms', (x) => x.rectangle.gapMs, 0, 10000, 10, (v) => ({ rectangle: { ...ed.patternConfig.rectangle, gapMs: v } })));
        this.warning = h('div.form-text');
        rows.push(this.warning);
        break;
      case 'sawtooth':
        rows.push(
          amp((x) => x.sawtooth.amplitude, (v) => ({ sawtooth: { ...ed.patternConfig.sawtooth, amplitude: v } })),
          this.param('Ramp in', 'ms', (x) => x.sawtooth.rampInMs, 0, 5000, 10, (v) => ({ sawtooth: { ...ed.patternConfig.sawtooth, rampInMs: v } })),
          this.param('Ramp out', 'ms', (x) => x.sawtooth.rampOutMs, 0, 5000, 10, (v) => ({ sawtooth: { ...ed.patternConfig.sawtooth, rampOutMs: v } })),
          h('button.btn.btn-sm.btn-outline-secondary.mb-2', {
            type: 'button',
            title: 'Swap ramp in and ramp out',
            onclick: () => {
              const s = ed.patternConfig.sawtooth;
              ed.setPatternConfig({ sawtooth: { ...s, rampInMs: s.rampOutMs, rampOutMs: s.rampInMs } });
            },
          }, icon('arrow-left-right'), ' Invert'));
        break;
      case 'custom':
        rows.push(...this.customRows());
        break;
    }
    rows.push(this.param('Loops', '×', (x) => x.loops, 1, 50, 1, (v) => ({ loops: Math.round(v) })));
    this.options.replaceChildren(...rows.filter((r): r is HTMLElement => r !== null));

    const insert = h('button.btn.btn-sm.btn-success.fse-pattern-insert', {
      type: 'button',
      title: 'Insert at the selected point (Ctrl+Shift+V). Press again to append more loops.',
      onclick: () => ed.insertPattern(),
    }, icon('plus-lg'), ' Insert');
    const footer: HTMLElement[] = [insert];
    if (c.type === 'custom' && c.custom.name !== null) {
      const name = c.custom.name;
      this.saveBtn = h('button.btn.btn-sm.btn-outline-secondary', {
        type: 'button',
        title: 'Save the pattern (name and points)',
        onclick: () => void ed.saveCustomPattern(name, this.nameInput?.value ?? name, this.canvas.getPoints()),
      }, icon('floppy'), ' Save');
      this.saveBtn.classList.toggle('fse-dirty', ed.customDraft !== null);
      footer.push(this.saveBtn, h('button.btn.btn-sm.btn-outline-danger', {
        type: 'button',
        title: 'Delete the pattern from the catalogue',
        onclick: () => void ed.deleteCustomPattern(name),
      }, icon('trash'), ' Delete'));
    }
    this.footer.replaceChildren(...footer);
    this.updateWarning();
  }

  private customRows(): HTMLElement[] {
    const ed = this.editor;
    const c = ed.patternConfig;
    if (ed.patterns.length === 0) {
      return [h('div.form-text.mb-2', null, 'No custom patterns yet. Select points in a funscript, right-click and choose ', h('strong', null, 'Save as pattern'), '.')];
    }
    const sel = h('select.form-select.form-select-sm', { 'aria-label': 'Custom pattern' },
      ...ed.patterns.map((p) => h('option', { value: p.name, selected: p.name === c.custom.name }, p.name)));
    if (c.custom.name === null || !ed.patterns.some((p) => p.name === c.custom.name)) {
      sel.prepend(h('option', { value: '', selected: true, disabled: true }, 'Choose a pattern…'));
    }
    sel.addEventListener('change', () => ed.setPatternConfig({ custom: { name: sel.value } }));
    this.nameSelect = sel;
    const rows: HTMLElement[] = [this.labelled('Name', sel)];
    if (c.custom.name !== null && ed.patterns.some((p) => p.name === c.custom.name)) {
      const input = h('input.form-control.form-control-sm', { type: 'text', value: c.custom.name, maxLength: 100, spellcheck: false, 'aria-label': 'Pattern name' });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') this.saveBtn?.click();
      });
      this.nameInput = input;
      rows.push(this.labelled('Rename', input));
      this.canvas.setPoints(ed.customPatternPoints() ?? []);
      rows.push(this.canvas.element, h('div.form-text.mb-2', null, 'Click: add · drag: move / box-select · Del or right-click: delete · Ctrl+Wheel or +/−: zoom'));
    }
    return rows;
  }

  private labelled(label: string, control: HTMLElement): HTMLElement {
    return h('div.fse-pattern-row', null, h('span.fse-pattern-row-label', null, label), control);
  }

  /** Slider + number input bound to one numeric parameter. Changes apply live. */
  private param(label: string, unit: string, get: (c: PatternConfig) => number, min: number, max: number, step: number, patch: (v: number) => Partial<PatternConfig>): HTMLElement {
    const value = String(get(this.editor.patternConfig));
    const rangeEl = h('input.form-range', { type: 'range', min, max, step, value, 'aria-label': label });
    const num = h('input.form-control.form-control-sm.fse-pattern-num', { type: 'number', min, max, step, value, 'aria-label': `${label}${unit ? ` (${unit})` : ''}` });
    const apply = (raw: string, from: HTMLInputElement) => {
      const v = Number(raw);
      if (!Number.isFinite(v)) return;
      // snap to the step (e.g. typed amplitudes to the Y grid), then clamp
      const stepped = step >= 1 ? Math.round(v / step) * step : v;
      const clamped = Math.min(max, Math.max(min, stepped));
      if (from === num) num.value = String(clamped);
      (from === rangeEl ? num : rangeEl).value = String(clamped);
      this.editor.setPatternConfig(patch(clamped));
    };
    rangeEl.addEventListener('input', () => apply(rangeEl.value, rangeEl));
    // arrow keys adjust the slider, not the timeline
    rangeEl.addEventListener('keydown', (e) => e.stopPropagation());
    num.addEventListener('change', () => apply(num.value, num));
    this.bound.push({ el: rangeEl, get }, { el: num, get });
    return h('div.fse-pattern-row', null,
      h('span.fse-pattern-row-label', null, label, unit ? h('span.text-secondary', null, ` ${unit}`) : null),
      rangeEl,
      num);
  }

  private get yStep(): number {
    return Math.max(1, this.editor.settings.get('yGrid'));
  }

  /** Round the stored amplitudes to the current Y grid (re-shapes a live insert). */
  private snapAmplitudes(): void {
    const c = this.editor.patternConfig;
    const step = this.yStep;
    const max = Math.max(step, Math.floor((this.editor.maxPos - this.editor.minPos) / step) * step);
    const snap = (v: number) => Math.min(max, Math.max(step, Math.round(v / step) * step));
    if (snap(c.sine.amplitude) === c.sine.amplitude && snap(c.rectangle.amplitude) === c.rectangle.amplitude && snap(c.sawtooth.amplitude) === c.sawtooth.amplitude) return;
    this.editor.setPatternConfig({
      sine: { ...c.sine, amplitude: snap(c.sine.amplitude) },
      rectangle: { ...c.rectangle, amplitude: snap(c.rectangle.amplitude) },
      sawtooth: { ...c.sawtooth, amplitude: snap(c.sawtooth.amplitude) },
    });
  }

  private updateWarning(): void {
    if (!this.warning) return;
    const c = this.editor.patternConfig;
    const period = patternPeriodMs({ type: 'rectangle', ...c.rectangle });
    this.warning.textContent = period > 0
      ? `Period ${Math.round(period)} ms (${(1000 / period).toFixed(2)} Hz). The gap rests at the start level after ramp down, before the next loop (or the pattern end).`
      : '';
  }
}
