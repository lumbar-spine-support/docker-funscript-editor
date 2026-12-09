import type { FunscriptEditor } from './editor.ts';
import { joinPath, parentDir, type DirListing, type MediaEntry, type MediaInfo } from './file-provider.ts';
import { toast } from './ui/dialogs.ts';
import { formatBytes, formatDuration, h, icon } from './util/dom.ts';

const LAST_DIR_KEY = 'fse-last-dir';

/**
 * Browses the media root. Clicking a media file opens it with all of its attributed funscripts.
 */
export class FileBrowser {
  readonly element: HTMLElement;
  private readonly list: HTMLElement;
  private readonly crumbs: HTMLElement;
  private readonly filter: HTMLInputElement;
  private readonly treeBtn: HTMLButtonElement;
  private readonly detailsBtn: HTMLButtonElement;
  /** Media info per `path\0size` (resolved values, for synchronous rendering). */
  private readonly infos = new Map<string, MediaInfo | null>();
  private readonly pending = new Map<string, Promise<MediaInfo | null>>();
  /** Loads details of tiles as they scroll into view. */
  private readonly observer: IntersectionObserver | null;
  private readonly lazy = new WeakMap<Element, () => void>();
  private listing: DirListing | null = null;
  private dir = '';
  private loading = false;

  constructor(private readonly editor: FunscriptEditor) {
    this.crumbs = h('nav.fse-fb-crumbs', { 'aria-label': 'Current folder' });
    this.filter = h('input.form-control.form-control-sm', { type: 'search', placeholder: 'Filter…', 'aria-label': 'Filter files' });
    this.filter.addEventListener('input', () => this.render());
    this.list = h('div.fse-fb-list', { role: 'list' });
    this.treeBtn = h('button.btn.btn-sm.btn-outline-secondary.fse-fb-tree', {
      type: 'button',
      title: 'Show folders (off: list all media in sub-folders flat)',
      'aria-label': 'Show folders',
      onclick: () => editor.settings.toggle('fileTree'),
    }, icon('list-nested'));
    this.detailsBtn = h('button.btn.btn-sm.btn-outline-secondary.fse-fb-tree', {
      type: 'button',
      title: 'Show cover, title, artist and duration (off: file names)',
      'aria-label': 'Show media details',
      onclick: () => editor.settings.toggle('fileDetails'),
    }, icon('list-task'));
    this.observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          this.observer!.unobserve(e.target);
          this.lazy.get(e.target)?.();
        }
      }, { root: this.list, rootMargin: '200px 0px' })
      : null;
    this.syncTreeBtn();
    this.element = h('div.fse-filebrowser',
      null,
      h('div.fse-fb-toolbar', null,
        h('button.btn.btn-sm.btn-outline-secondary', { type: 'button', title: 'Up', 'aria-label': 'Parent folder', onclick: () => void this.navigate(parentDir(this.dir)) }, icon('arrow-up')),
        h('button.btn.btn-sm.btn-outline-secondary', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => void this.refresh() }, icon('arrow-clockwise')),
        this.treeBtn,
        this.detailsBtn,
        this.filter),
      this.crumbs,
      this.list);
    editor.events.on('project', () => this.render());
    editor.events.on('tracks', () => this.render());
    editor.settings.events.on('change', (k) => {
      if (k === 'fileTree' || k === 'fileDetails') this.syncTreeBtn();
      if (k === 'fileDetails') this.render();
      if (k === 'suffixDelimiter' || k === 'fileTree') void this.refresh();
    });
    let start = '';
    try {
      start = localStorage.getItem(LAST_DIR_KEY) ?? '';
    } catch {
      /* ignore */
    }
    void this.navigate(start).then((ok) => {
      if (!ok && start) void this.navigate('');
    });
  }

  async navigate(dir: string): Promise<boolean> {
    if (this.loading) return false;
    this.loading = true;
    this.list.classList.add('fse-loading');
    try {
      const s = this.editor.settings;
      this.listing = await this.editor.provider.listDir(dir, { suffixDelimiter: s.get('suffixDelimiter'), recursive: !s.get('fileTree') });
      this.dir = this.listing.path;
      try {
        localStorage.setItem(LAST_DIR_KEY, this.dir);
      } catch {
        /* ignore */
      }
      this.filter.value = '';
      this.render();
      return true;
    } catch (err) {
      toast(`Cannot open folder: ${(err as Error).message}`, 'danger');
      return false;
    } finally {
      this.loading = false;
      this.list.classList.remove('fse-loading');
    }
  }

  private get flat(): boolean {
    return !this.editor.settings.get('fileTree');
  }

  private syncTreeBtn(): void {
    for (const [btn, on] of [[this.treeBtn, this.editor.settings.get('fileTree')], [this.detailsBtn, this.details]] as const) {
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  /** Details mode is on and the provider can read media info. */
  private get details(): boolean {
    return this.editor.settings.get('fileDetails') && !!this.editor.provider.loadMediaInfo;
  }

  private mediaPath(m: MediaEntry): string | null {
    return m.media ? joinPath(this.dirOf(m), m.media) : null;
  }

  private infoKey(m: MediaEntry): string | null {
    const p = this.mediaPath(m);
    return p ? `${p}\0${m.size ?? ''}` : null;
  }

  private loadInfo(m: MediaEntry): Promise<MediaInfo | null> {
    const key = this.infoKey(m);
    const provider = this.editor.provider;
    if (!key || !provider.loadMediaInfo) return Promise.resolve(null);
    if (this.infos.has(key)) return Promise.resolve(this.infos.get(key)!);
    let p = this.pending.get(key);
    if (!p) {
      p = provider.loadMediaInfo(this.mediaPath(m)!).catch(() => null).then((info) => {
        this.infos.set(key, info);
        this.pending.delete(key);
        return info;
      });
      this.pending.set(key, p);
    }
    return p;
  }

  /** Folder of an entry: its own (flat listings) or the browsed one. */
  private dirOf(m: MediaEntry): string {
    return m.dir ?? this.dir;
  }

  /** Focus the filter box (keyboard entry point into the browser). */
  focus(): void {
    this.filter.focus();
    this.filter.select();
  }

  /** Re-read the current folder (e.g. after saving new files) and forget views of files that are gone. */
  refresh(): Promise<boolean> {
    void this.editor.views.prune(this.editor.provider, this.editor.settings.get('suffixDelimiter'));
    return this.navigate(this.dir);
  }

  private render(): void {
    this.renderCrumbs();
    const l = this.listing;
    if (!l) {
      this.list.replaceChildren(h('div.text-secondary.small.p-2', null, 'Loading…'));
      return;
    }
    this.observer?.disconnect(); // the old tiles are replaced below
    const q = this.filter.value.trim().toLowerCase();
    const match = (s: string) => !q || s.toLowerCase().includes(q);
    const items: HTMLElement[] = [];
    for (const d of l.dirs.filter(match)) {
      items.push(h('button.fse-fb-item.fse-fb-dir', { type: 'button', role: 'listitem', onclick: () => void this.navigate(joinPath(this.dir, d)) },
        icon('folder-fill', 'text-warning'), h('span.text-truncate', null, d)));
    }
    const target = this.editor.target;
    const details = this.details;
    for (const m of l.media) {
      const key = details ? this.infoKey(m) : null;
      const info = key ? this.infos.get(key) : undefined;
      if (!match(m.media ?? m.base) && !m.scripts.some((s) => match(s.fileName)) && !(info && [info.title, info.artist].some((t) => t && match(t)))) continue;
      const isCurrent = !!target && target.dir === this.dirOf(m) && target.entry.base === m.base && target.entry.media === m.media;
      const kindIcon = m.kind === 'video' ? 'film' : m.kind === 'audio' ? 'music-note-beamed' : 'file-earmark-code';
      const open = () => void this.open(m);
      const name = m.media ?? m.base;
      const title = `${m.dir !== undefined && m.dir !== this.dir ? `${m.dir}/` : ''}${m.media ?? `${m.base} (no media file)`}`;
      const button = details
        ? this.detailsItem(m, kindIcon, info, open, title)
        : h('button.fse-fb-item', { type: 'button', onclick: open, title },
          icon(kindIcon, m.media ? 'text-info' : 'text-secondary'),
          h('span.text-truncate.flex-grow-1', null, name),
          h('span.fse-fb-meta', null, m.size !== null ? formatBytes(m.size) : 'no media'));
      items.push(h('div.fse-fb-media', { role: 'listitem', class: isCurrent ? 'fse-current' : '' }, button));
    }
    if (items.length === 0) items.push(h('div.text-secondary.small.p-2', null, q ? 'No matches' : this.flat ? 'No media in this folder or its sub-folders' : 'Empty folder'));
    if (l.truncated) items.push(h('div.text-warning.small.p-2', null, icon('exclamation-triangle'), ' Too many sub-folders: list is incomplete. Open a sub-folder or show folders.'));
    this.list.replaceChildren(...items);
  }

  /** Three-row tile: cover, title (or file name) / artist / type icon + duration. Info loads when visible. */
  private detailsItem(m: MediaEntry, kindIcon: string, info: MediaInfo | null | undefined, open: () => void, title: string): HTMLElement {
    const name = m.media ?? m.base;
    const cover = h('span.fse-fb-cover', null, icon(kindIcon));
    const titleEl = h('span.fse-fb-title.text-truncate', null, name);
    const artistEl = h('span.fse-fb-artist.text-truncate', null);
    const durationEl = h('span', null);
    const fill = (i: MediaInfo | null) => {
      if (!i) return;
      if (i.title) titleEl.textContent = i.title;
      artistEl.textContent = i.artist ?? '';
      durationEl.textContent = i.duration !== null ? formatDuration(i.duration) : '';
      const url = i.cover && this.editor.provider.coverUrl?.(this.mediaPath(m)!, i.cover);
      if (url) {
        // not loading="lazy": the image is detached until it has loaded, and browsers never
        // load detached lazy images (tiles are already loaded lazily by the IntersectionObserver)
        const img = h('img', { src: url, alt: '', decoding: 'async' });
        img.addEventListener('load', () => cover.replaceChildren(img), { once: true });
      }
    };
    const el = h('button.fse-fb-item.fse-fb-details', { type: 'button', onclick: open, title },
      cover,
      h('span.fse-fb-rows', null,
        titleEl,
        artistEl,
        h('span.fse-fb-kind', null,
          icon(kindIcon, m.media ? 'text-info' : 'text-secondary'),
          durationEl,
          h('span.fse-fb-meta.ms-auto', null, m.size !== null ? formatBytes(m.size) : 'no media'))));
    if (info !== undefined) fill(info);
    else if (m.media) {
      const load = () => void this.loadInfo(m).then(fill);
      if (this.observer) {
        this.lazy.set(el, load);
        this.observer.observe(el);
      } else load();
    }
    return el;
  }

  private renderCrumbs(): void {
    const parts = this.dir ? this.dir.split('/') : [];
    const nodes: (HTMLElement | string)[] = [h('button.btn.btn-link.btn-sm.p-0', { type: 'button', onclick: () => void this.navigate('') }, icon('hdd-network'))];
    parts.forEach((p, i) => {
      nodes.push(h('span.text-secondary', null, ' / '));
      const path = parts.slice(0, i + 1).join('/');
      nodes.push(h('button.btn.btn-link.btn-sm.p-0', { type: 'button', onclick: () => void this.navigate(path) }, p));
    });
    this.crumbs.replaceChildren(...nodes);
  }

  private async open(entry: MediaEntry): Promise<void> {
    await this.editor.open({ dir: this.dirOf(entry), entry: structuredClone(entry) });
    this.render();
  }
}
