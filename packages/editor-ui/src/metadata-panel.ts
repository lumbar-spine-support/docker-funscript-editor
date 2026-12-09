import { funscriptFileName, type FunscriptMetadata, type Track } from '@fse/funscript-core';
import type { FunscriptEditor } from './editor.ts';
import { h, icon } from './util/dom.ts';

interface Field {
  key: keyof FunscriptMetadata & string;
  label: string;
  type: 'text' | 'textarea' | 'list' | 'url';
}

const FIELDS: Field[] = [
  { key: 'title', label: 'Title', type: 'text' },
  { key: 'creator', label: 'Creator', type: 'text' },
  { key: 'description', label: 'Description', type: 'textarea' },
  { key: 'performers', label: 'Performers', type: 'list' },
  { key: 'tags', label: 'Tags', type: 'list' },
  { key: 'license', label: 'License', type: 'text' },
  { key: 'script_url', label: 'Script URL', type: 'url' },
  { key: 'video_url', label: 'Video URL', type: 'url' },
  { key: 'notes', label: 'Notes', type: 'textarea' },
];

/**
 * Edits the metadata of the active funscript (or all funscripts at once).
 * Unknown metadata keys are preserved and listed read-only.
 */
export class MetadataPanel {
  readonly element: HTMLElement;
  private readonly form: HTMLElement;
  private readonly header: HTMLElement;
  private readonly applyAll: HTMLInputElement;
  private readonly inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  private readonly extra: HTMLElement;

  constructor(private readonly editor: FunscriptEditor) {
    this.header = h('div.fse-md-header.small.text-secondary');
    this.applyAll = h('input.form-check-input', { type: 'checkbox', id: 'fse-md-all' });
    this.extra = h('div.fse-md-extra.small.text-secondary');
    this.form = h('form.fse-md-form', { onsubmit: (e: Event) => e.preventDefault() });
    for (const f of FIELDS) {
      const id = `fse-md-${f.key}`;
      const input = f.type === 'textarea'
        ? h('textarea.form-control.form-control-sm', { id, rows: 2 })
        : h('input.form-control.form-control-sm', { id, type: f.type === 'url' ? 'url' : 'text', placeholder: f.type === 'list' ? 'comma separated' : '' });
      input.addEventListener('change', () => this.commit(f, input.value));
      input.addEventListener('keydown', (e) => e.stopPropagation());
      this.inputs.set(f.key, input);
      this.form.append(h('div.mb-2', null, h('label.form-label.small.mb-0', { htmlFor: id }, f.label), input));
    }
    this.element = h('div.fse-metadata',
      null,
      this.header,
      h('div.form-check.form-switch.small.my-2', null, this.applyAll,
        h('label.form-check-label', { htmlFor: 'fse-md-all' }, 'Apply to all funscripts')),
      this.form,
      this.extra);
    editor.events.on('trackSelection', () => this.render());
    editor.events.on('project', () => this.render());
    editor.events.on('change', () => this.render());
    editor.events.on('tracks', () => this.render());
    editor.settings.events.on('change', (k) => k === 'editLocked' && this.render());
    this.render();
  }

  private get track(): Track | null {
    return this.editor.activeTrack();
  }

  /** Project without any funscript: edits go to its loose metadata, saved into a new default funscript. */
  private get loose(): boolean {
    const p = this.editor.project;
    return !!p && p.tracks.length === 0;
  }

  private render(): void {
    const t = this.track;
    const p = this.editor.project;
    const loose = this.loose;
    const editable = !!t || loose;
    const locked = this.editor.locked;
    this.form.toggleAttribute('inert', !editable || locked);
    this.applyAll.disabled = locked || loose;
    this.element.classList.toggle('opacity-50', !editable);
    this.header.replaceChildren(t && p
      ? h('span', null, icon('file-earmark-code'), ' ', h('strong', null, p.fileNameOf(t)))
      : loose && p
        ? h('span', null, icon('file-earmark-plus'), ' No funscript yet: saving creates ', h('strong', null, funscriptFileName(p.mediaFileName, '', p.suffixDelimiter)))
        : 'Select a funscript to edit its metadata');
    const md = t?.script.metadata ?? (loose ? p!.looseMetadata : {});
    for (const f of FIELDS) {
      const input = this.inputs.get(f.key)!;
      if (document.activeElement === input) continue;
      const v = md[f.key];
      input.value = Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v);
    }
    const known = new Set<string>([...FIELDS.map((f) => f.key), 'chapters', 'duration', 'type', 'bookmarks']);
    const unknown = Object.keys(md).filter((k) => !known.has(k));
    this.extra.replaceChildren(...(unknown.length
      ? [h('div', null, 'Other metadata (preserved): '), h('code', null, unknown.join(', '))]
      : []));
  }

  private commit(f: Field, raw: string): void {
    const t = this.track;
    const p = this.editor.project;
    if (!p || (!t && !this.loose) || this.editor.locked) return;
    const trimmed = raw.trim();
    let value: unknown;
    if (f.type === 'list') value = trimmed ? trimmed.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    else value = trimmed === '' ? undefined : trimmed;
    const ids = !t ? [] : this.applyAll.checked ? p.tracks.map((x) => x.id) : [t.id];
    p.setMetadata(ids, { [f.key]: value } as Partial<FunscriptMetadata>);
  }
}
