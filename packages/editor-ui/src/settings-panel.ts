import { Offcanvas } from 'bootstrap';
import { isValidDelimiter } from '@fse/funscript-core';
import type { ConnectionState, HapticDeviceInfo } from '@fse/haptics';
import type { FunscriptEditor } from './editor.ts';
import type { PanelId } from './settings.ts';
import { THEMES, isThemeId } from './theme.ts';
import { toast } from './ui/dialogs.ts';
import { h, icon } from './util/dom.ts';

const PANEL_LABELS: Record<PanelId, string> = {
  files: 'File browser',
  video: 'Video',
  editor: 'Funscript editor',
  metadata: 'Metadata',
  patterns: 'Patterns',
};

const STATE_BADGE: Record<ConnectionState, [string, string]> = {
  disconnected: ['Disconnected', 'text-bg-secondary'],
  connecting: ['Connecting…', 'text-bg-warning'],
  connected: ['Connected', 'text-bg-success'],
  error: ['Error', 'text-bg-danger'],
};

export interface SettingsPanelHooks {
  resetLayout(): void;
}

/**
 * Right-hand offcanvas sidebar: Intiface connection with per-feature track assignment
 * (layout follows HAPPY's device cards), editor settings and panel visibility.
 */
export class SettingsPanel {
  readonly element: HTMLElement;
  private readonly offcanvas: Offcanvas;
  private readonly badge: HTMLElement;
  private readonly connectBtn: HTMLButtonElement;
  private readonly url: HTMLInputElement;
  private readonly devicesEl: HTMLElement;

  constructor(private readonly editor: FunscriptEditor, hooks: SettingsPanelHooks) {
    const s = editor.settings;
    this.badge = h('span.badge');
    this.url = h('input.form-control.form-control-sm', { type: 'text', value: s.get('intifaceUrl'), 'aria-label': 'Intiface address', spellcheck: false });
    this.url.addEventListener('change', () => s.set('intifaceUrl', this.url.value.trim()));
    this.connectBtn = h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => void this.toggleConnection() });
    this.devicesEl = h('div.fse-devices');

    const number = (key: 'maxPos' | 'minPos' | 'velocityMax' | 'cleanEpsilon' | 'seekSeconds' | 'trickplayInterval' | 'patternMaxSeconds', label: string, help: string, min: number, max: number, step = 1, valid: (v: number) => boolean = () => true) => {
      const id = `fse-set-${key}`;
      const input = h('input.form-control.form-control-sm', { id, type: 'number', min, max, step, value: String(s.get(key)) });
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (Number.isFinite(v) && v >= min && v <= max && valid(v)) s.set(key, v);
        else input.value = String(s.get(key));
      });
      s.events.on('change', (k) => k === key && document.activeElement !== input && (input.value = String(s.get(key))));
      return h('div.mb-2', null, h('label.form-label.small.mb-0', { htmlFor: id }, label), input, h('div.form-text', null, help));
    };

    const delimId = 'fse-set-suffixDelimiter';
    const delim = h('input.form-control.form-control-sm', { id: delimId, type: 'text', maxLength: 3, value: s.get('suffixDelimiter'), spellcheck: false });
    delim.addEventListener('keydown', (e) => e.stopPropagation());
    delim.addEventListener('input', () => delim.classList.toggle('is-invalid', !isValidDelimiter(delim.value)));
    delim.addEventListener('change', () => {
      if (isValidDelimiter(delim.value)) {
        s.set('suffixDelimiter', delim.value);
        if (editor.project) toast('Re-open the media file to apply the new delimiter to it.', 'info');
      } else {
        delim.value = s.get('suffixDelimiter');
        delim.classList.remove('is-invalid');
      }
    });

    const panelChecks = (Object.keys(PANEL_LABELS) as PanelId[]).map((id) => {
      const cid = `fse-panel-${id}`;
      const cb = h('input.form-check-input', { type: 'checkbox', id: cid, checked: s.get('panels')[id] });
      cb.addEventListener('change', () => s.setPanel(id, cb.checked));
      s.events.on('change', (k) => k === 'panels' && (cb.checked = s.get('panels')[id]));
      return h('div.form-check', null, cb, h('label.form-check-label', { htmlFor: cid }, PANEL_LABELS[id]));
    });

    const themeSelect = h('select.form-select.form-select-sm', { id: 'fse-set-theme' },
      ...THEMES.map((t) => h('option', { value: t.id, selected: t.id === s.get('theme') }, t.label)));
    themeSelect.addEventListener('change', () => isThemeId(themeSelect.value) && s.set('theme', themeSelect.value));
    s.events.on('change', (k) => k === 'theme' && (themeSelect.value = s.get('theme')));

    const hapticsToggle =h('input.form-check-input', { type: 'checkbox', id: 'fse-haptics-on', role: 'switch', checked: s.get('hapticsEnabled') });
    hapticsToggle.addEventListener('change', () => s.set('hapticsEnabled', hapticsToggle.checked));

    this.element = h('div.offcanvas.offcanvas-end.fse-settings', { tabindex: -1, 'aria-labelledby': 'fse-settings-title' },
      h('div.offcanvas-header.border-bottom.border-secondary', null,
        h('h5.offcanvas-title', { id: 'fse-settings-title' }, icon('gear'), ' Settings'),
        h('button.btn-close', { type: 'button', 'data-bs-dismiss': 'offcanvas', 'aria-label': 'Close' })),
      h('div.offcanvas-body', null,
        h('section.mb-4', null,
          h('h6', null, 'Appearance'),
          h('label.form-label.small.mb-0', { htmlFor: 'fse-set-theme' }, 'Theme'),
          themeSelect),
        h('section.mb-4', null,
          h('h6', null, 'Panels'),
          ...panelChecks,
          h('button.btn.btn-sm.btn-outline-secondary.mt-2', { type: 'button', onclick: () => hooks.resetLayout() }, icon('layout-wtf'), ' Reset layout')),
        h('section.mb-4', null,
          h('div.d-flex.align-items-center.gap-2.mb-2', null,
            h('img.fse-intiface-logo', { src: 'img/icon-buttplug.svg', alt: '', width: 18, height: 18 }),
            h('h6.mb-0.flex-grow-1', null, 'Intiface Central'),
            this.badge),
          h('div.input-group.input-group-sm.mb-2', null, this.url, this.connectBtn),
          h('div.form-check.form-switch.small.mb-2', null, hapticsToggle,
            h('label.form-check-label', { htmlFor: 'fse-haptics-on' }, 'Drive devices during playback')),
          h('div.form-text.mb-2', null, 'Assign each device feature to a funscript track. Assignments are stored per track name in this browser.'),
          this.devicesEl),
        h('section.mb-4', null,
          h('h6', null, 'Editor'),
          number('maxPos', 'Maximum funscript position', 'Top of the Y axis and clamp for new points (default 100).', 1, 10000, 1, (v) => v > s.get('minPos')),
          number('minPos', 'Minimum funscript position', 'Bottom of the Y axis and clamp for new points (default 0).', 0, 9999, 1, (v) => v < s.get('maxPos')),
          h('div.mb-2', null,
            h('label.form-label.small.mb-0', { htmlFor: delimId }, 'Funscript suffix delimiter'),
            delim,
            h('div.form-text', null, 'Separates media name and funscript name: video', h('strong', null, '.'), 'roll.funscript with "." (default).')),
          number('velocityMax', 'Velocity colour scale (units/s)', 'Speed shown as full red; slower segments shade to blue.', 10, 5000, 10),
          number('seekSeconds', 'Seek distance (seconds)', 'Jump distance for J / L and the player\'s back / forward buttons (default 10).', 0.1, 600, 0.5),
          number('trickplayInterval', 'Trickplay interval (seconds)', 'Time between the thumbnails of Jellyfin trickplay images (Jellyfin default 10).', 0.1, 3600, 0.1),
          number('patternMaxSeconds', 'Max pattern length (seconds)', 'Longest custom pattern that can be saved (default 10).', 0.5, 600, 0.5),
          number('cleanEpsilon', 'Clean tolerance (units)', 'PCHIP clean keeps points deviating more than this from the simplified curve.', 0, 50, 0.5))));
    document.body.append(this.element);
    this.offcanvas = new Offcanvas(this.element);

    editor.haptics.onStateChange(() => this.renderState());
    editor.haptics.onDevicesChange(() => this.renderDevices());
    editor.haptics.onAssignmentsChange(() => this.renderDevices());
    editor.events.on('tracks', () => this.renderDevices());
    editor.events.on('project', () => this.renderDevices());
    this.renderState();
    this.renderDevices();
  }

  show(): void {
    this.offcanvas.show();
  }

  toggle(): void {
    this.offcanvas.toggle();
  }

  private async toggleConnection(): Promise<void> {
    const hp = this.editor.haptics;
    if (hp.state === 'connected' || hp.state === 'connecting') await hp.disconnect();
    else {
      this.editor.settings.set('intifaceUrl', this.url.value.trim());
      await this.editor.connectIntiface();
    }
  }

  private renderState(): void {
    const st = this.editor.haptics.state;
    const [text, cls] = STATE_BADGE[st];
    this.badge.className = `badge ${cls}`;
    this.badge.textContent = text;
    this.badge.title = st === 'error' ? this.editor.haptics.lastError : '';
    const connected = st === 'connected' || st === 'connecting';
    this.connectBtn.textContent = connected ? 'Disconnect' : 'Connect';
    this.connectBtn.className = `btn btn-sm ${connected ? 'btn-outline-danger' : 'btn-primary'}`;
    this.url.disabled = connected;
    this.renderDevices();
  }

  private renderDevices(): void {
    const hp = this.editor.haptics;
    if (hp.state !== 'connected') {
      this.devicesEl.replaceChildren(h('div.small.text-secondary', null, 'Connect to Intiface Central to see devices.'));
      return;
    }
    const devices = hp.devices;
    if (devices.length === 0) {
      this.devicesEl.replaceChildren(h('div.small.text-secondary.d-flex.align-items-center.gap-2', null,
        h('span.spinner-border.spinner-border-sm'), 'Scanning for devices…',
        h('button.btn.btn-link.btn-sm.p-0.ms-auto', { type: 'button', onclick: () => void hp.startScanning() }, 'Scan again')));
      return;
    }
    this.devicesEl.replaceChildren(...devices.map((d) => this.deviceCard(d)));
  }

  private trackOptions(current: string | null): HTMLOptionElement[] {
    const p = this.editor.project;
    const suffixes = p ? p.tracks.map((t) => t.suffix) : [];
    const opts = [h('option', { value: '' }, '— not assigned —')];
    for (const sfx of suffixes) opts.push(h('option', { value: `=${sfx}` }, sfx || '(main)'));
    if (current !== null && !suffixes.includes(current)) opts.push(h('option', { value: `=${current}` }, `${current || '(main)'} (not in this project)`));
    for (const o of opts) o.selected = current === null ? o.value === '' : o.value === `=${current}`;
    return opts;
  }

  private deviceCard(d: HapticDeviceInfo): HTMLElement {
    const hp = this.editor.haptics;
    const strength = h('input.form-range', { type: 'range', min: 0, max: 1, step: 0.05, value: String(hp.getStrength(d.name)), 'aria-label': `${d.displayName} strength` });
    strength.addEventListener('input', () => hp.setStrength(d.name, Number(strength.value)));
    const features = d.features.map((f) => {
      const select = h('select.form-select.form-select-sm.border-secondary', { disabled: f.unsupported, 'aria-label': `Assign funscript for ${d.displayName} ${f.label}` },
        ...this.trackOptions(hp.getAssignment(f.id)));
      select.addEventListener('change', () => hp.setAssignment(f.id, select.value === '' ? null : select.value.slice(1)));
      return h('div.fse-device-feature.d-flex.align-items-center.gap-2.mb-1', null,
        h('span.d-flex.align-items-center.gap-1.small.text-secondary.flex-shrink-0.fse-feature-label', { title: f.descriptor || f.label }, icon(f.icon), f.label),
        select);
    });
    const linear = d.features.some((f) => f.kind === 'linear');
    const range = hp.getStrokerRange(d.name);
    const rangeInputs = linear
      ? h('div.d-flex.align-items-center.gap-2.small.mb-1', null, h('span.text-secondary', null, 'Stroke'),
        this.rangeInput(range.min, (v) => hp.setStrokerRange(d.name, { ...hp.getStrokerRange(d.name), min: v }), 'min'),
        h('span.text-secondary', null, '–'),
        this.rangeInput(range.max, (v) => hp.setStrokerRange(d.name, { ...hp.getStrokerRange(d.name), max: v }), 'max'))
      : null;
    return h('div.device-card.mt-2.p-2.border.border-secondary.rounded',
      null,
      h('div.d-flex.align-items-center.gap-2.mb-2', null,
        h('span.fw-semibold.text-truncate.flex-grow-1.small', { title: d.displayName }, d.displayName)),
      h('div.d-flex.align-items-center.gap-2.small.mb-1', null, h('span.text-secondary', null, 'Strength'), strength),
      rangeInputs,
      ...features);
  }

  private rangeInput(value: number, set: (v: number) => void, label: string): HTMLInputElement {
    const input = h('input.form-control.form-control-sm.fse-range-num', { type: 'number', min: 0, max: 100, step: 1, value: String(Math.round(value * 100)), 'aria-label': `Stroke ${label} %` });
    input.addEventListener('change', () => set(Number(input.value) / 100));
    return input;
  }
}
