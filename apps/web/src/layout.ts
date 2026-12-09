import { createDockview, type DockviewApi, type IContentRenderer, type DockviewTheme } from 'dockview-core';
import type { PanelId } from '@fse/editor-ui';

const LAYOUT_KEY = 'fse-layout-v1';

const TITLES: Record<PanelId, string> = {
  files: 'Files',
  video: 'Video',
  editor: 'Funscripts',
  metadata: 'Metadata',
  patterns: 'Patterns',
};

export interface PanelContent {
  element: HTMLElement;
  onShow?(): void;
  onHide?(): void;
}

/** Colours come from the editor theme tokens (`.dockview-theme-fse` in app.scss). */
const dockTheme: DockviewTheme = {
  name: 'fse',
  className: 'dockview-theme-fse',
  gap: 0,
  dndOverlayMounting: 'absolute',
  dndPanelOverlay: 'group',
};

/**
 * Dockable panel layout (dockview). Default is a 2×3 grid: file browser 2×1 on the left,
 * editor 2×2 on the right. With a video, the left column splits into video (top) and
 * file browser (bottom). Metadata starts as a tab next to the file browser.
 */
export class Layout {
  readonly api: DockviewApi;
  private videoWanted = false;
  private restoring = false;
  /** Set while the layout itself removes panels (settings / media type), not the user. */
  private internalRemove = false;

  constructor(
    container: HTMLElement,
    private readonly contents: Record<PanelId, PanelContent>,
    private readonly isEnabled: (id: PanelId) => boolean,
    /** Called when the user closes a panel via its tab, so settings can follow. */
    private readonly onUserClose: (id: PanelId) => void = () => {},
  ) {
    this.api = createDockview(container, {
      theme: dockTheme,
      createComponent: ({ name }) => this.renderer(name as PanelId),
      disableFloatingGroups: false,
    });
    this.api.onDidLayoutChange(() => this.persist());
    this.api.onDidRemovePanel((p) => {
      if (this.restoring) return;
      this.contents[p.id as PanelId]?.onHide?.();
      if (!this.internalRemove) this.onUserClose(p.id as PanelId);
    });
    if (!this.restore()) this.buildDefault();
  }

  private renderer(id: PanelId): IContentRenderer {
    const content = this.contents[id];
    const wrapper = document.createElement('div');
    wrapper.className = `fse-panel fse-panel-${id}`;
    return {
      element: wrapper,
      init: () => {
        wrapper.append(content.element);
        content.onShow?.();
      },
      dispose: () => {
        content.onHide?.();
      },
    };
  }

  private add(id: PanelId): void {
    if (this.api.getPanel(id) || !this.isEnabled(id)) return;
    const base = { id, component: id, title: TITLES[id] };
    const has = (p: PanelId) => !!this.api.getPanel(p);
    switch (id) {
      case 'editor':
        this.api.addPanel(has('files') ? { ...base, position: { referencePanel: 'files', direction: 'right' } } : base);
        break;
      case 'files':
        if (has('video')) this.api.addPanel({ ...base, position: { referencePanel: 'video', direction: 'below' } });
        else if (has('editor')) this.api.addPanel({ ...base, position: { referencePanel: 'editor', direction: 'left' }, initialWidth: Math.round(this.api.width / 3) });
        else this.api.addPanel(base);
        break;
      case 'video':
        if (has('files')) {
          this.api.addPanel({ ...base, position: { referencePanel: 'files', direction: 'above' } });
          this.fitVideoHeight();
        } else if (has('editor')) this.api.addPanel({ ...base, position: { referencePanel: 'editor', direction: 'left' }, initialWidth: Math.round(this.api.width / 3) });
        else this.api.addPanel(base);
        break;
      case 'patterns':
        if (has('metadata')) this.api.addPanel({ ...base, position: { referencePanel: 'metadata', direction: 'within' }, inactive: true });
        else if (has('files')) this.api.addPanel({ ...base, position: { referencePanel: 'files', direction: 'within' }, inactive: true });
        else if (has('editor')) this.api.addPanel({ ...base, position: { referencePanel: 'editor', direction: 'right' }, initialWidth: 320 });
        else this.api.addPanel(base);
        break;
      case 'metadata':
        if (has('files')) this.api.addPanel({ ...base, position: { referencePanel: 'files', direction: 'within' }, inactive: true });
        else if (has('editor')) this.api.addPanel({ ...base, position: { referencePanel: 'editor', direction: 'right' }, initialWidth: 320 });
        else this.api.addPanel(base);
        break;
    }
  }

  /** Make the video tile just tall enough for a 16:9 picture at its current width. */
  private fitVideoHeight(): void {
    const panel = this.api.getPanel('video');
    if (!panel) return;
    const width = panel.api.width || panel.group.api.width;
    if (!width) return;
    const tabs = 28; // --dv-tabs-and-actions-container-height
    panel.group.api.setSize({ height: Math.round((width * 9) / 16) + tabs });
  }

  private remove(id: PanelId): void {
    const panel = this.api.getPanel(id);
    if (!panel) return;
    this.internalRemove = true;
    try {
      this.api.removePanel(panel);
    } finally {
      this.internalRemove = false;
    }
  }

  buildDefault(): void {
    this.restoring = true;
    this.api.clear();
    this.restoring = false;
    this.add('files');
    this.add('editor');
    // file browser takes a third of the width
    this.api.getPanel('files')?.group.api.setSize({ width: Math.round(this.api.width / 3) });
    this.add('metadata');
    this.add('patterns');
    if (this.videoWanted) this.add('video');
    this.api.getPanel('files')?.api.setActive();
    this.api.getPanel('editor')?.api.setActive();
  }

  /** Show/hide the video panel depending on the media type (and the user's setting). */
  setVideoWanted(wanted: boolean): void {
    this.videoWanted = wanted;
    const panel = this.api.getPanel('video');
    if (wanted && !panel) this.add('video');
    else if (!wanted && panel) this.remove('video');
  }

  /** Apply the panel visibility settings. */
  applyVisibility(): void {
    for (const id of ['editor', 'files', 'metadata', 'patterns', 'video'] as PanelId[]) {
      const panel = this.api.getPanel(id);
      const want = this.isEnabled(id) && (id !== 'video' || this.videoWanted);
      if (want && !panel) this.add(id);
      if (!want && panel) this.remove(id);
    }
  }

  /** Activate a panel (adding it first if it is closed). */
  focus(id: PanelId): void {
    if (!this.api.getPanel(id)) this.add(id);
    this.api.getPanel(id)?.api.setActive();
  }

  isOpen(id: PanelId): boolean {
    return !!this.api.getPanel(id);
  }

  reset(): void {
    try {
      localStorage.removeItem(LAYOUT_KEY);
    } catch {
      /* ignore */
    }
    this.buildDefault();
  }

  private persist(): void {
    if (this.restoring) return;
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.api.toJSON()));
    } catch {
      /* ignore */
    }
  }

  private restore(): boolean {
    try {
      const raw = localStorage.getItem(LAYOUT_KEY);
      if (!raw) return false;
      this.restoring = true;
      this.api.fromJSON(JSON.parse(raw));
      // video is re-added on demand when a video is opened
      const video = this.api.getPanel('video');
      if (video) this.api.removePanel(video);
      this.restoring = false;
      if (!this.api.getPanel('editor')) return false;
      return true;
    } catch {
      this.restoring = false;
      return false;
    }
  }
}
