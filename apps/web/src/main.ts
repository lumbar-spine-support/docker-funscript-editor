import {
  ActionBar,
  FileBrowser,
  FunscriptEditor,
  MetadataPanel,
  PatternPanel,
  SettingsPanel,
  Timeline,
  VideoPanel,
  fileId,
  fileKey,
  parentDir,
  installShortcuts,
  showShortcutReference,
} from '@fse/editor-ui';
import { HttpFileProvider } from './http-provider.ts';
import { Layout } from './layout.ts';

const editor = new FunscriptEditor(new HttpFileProvider());
const timeline = new Timeline(editor);
const files = new FileBrowser(editor);
const metadata = new MetadataPanel(editor);
const video = new VideoPanel(editor);
const patterns = new PatternPanel(editor);

let layout: Layout;
const settingsPanel = new SettingsPanel(editor, { resetLayout: () => layout.reset() });

const actionBar = new ActionBar(editor, {
  openSettings: () => settingsPanel.toggle(),
  openShortcuts: () => showShortcutReference(),
});

document.getElementById('actionbar')!.replaceWith(actionBar.element);

layout = new Layout(
  document.getElementById('dock')!,
  {
    files: { element: files.element },
    editor: { element: timeline.element, onShow: () => editor.redraw() },
    metadata: { element: metadata.element },
    patterns: { element: patterns.element },
    video: { element: video.element, onShow: () => video.attach(), onHide: () => video.detach() },
  },
  (id) => editor.settings.get('panels')[id],
  (id) => editor.settings.setPanel(id, false),
);

// panels closed in an older session may still be enabled in settings: show them
layout.applyVisibility();

editor.events.on('patternPanel', () => {
  editor.settings.setPanel('patterns', true);
  layout.focus('patterns');
});

editor.events.on('project', () => {
  layout.setVideoWanted(editor.media.kind === 'video');
  syncUrl();
});

// ---------------------------------------------------------------- open file in the URL

const URL_PARAM = 'f';

/** `#f=<id>` of the open file (id = hash of its path, see `fileId`). */
function syncUrl(): void {
  const id = editor.currentFileId;
  const hash = id ? `#${URL_PARAM}=${id}` : '';
  if (location.hash !== hash) history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`);
}

function urlFileId(): string | null {
  return new URLSearchParams(location.hash.slice(1)).get(URL_PARAM);
}

/** Reopen the file named in the URL; a moved or unknown file leaves the start page. */
async function restoreFromUrl(): Promise<void> {
  const id = urlFileId();
  if (!id) return;
  const saved = editor.views.get(id);
  let opened = false;
  let gone = !saved;
  if (saved) {
    try {
      const dir = parentDir(saved.path);
      const listing = await editor.provider.listDir(dir, { suffixDelimiter: editor.settings.get('suffixDelimiter') });
      const entry = listing.media.find((m) => fileId(fileKey(listing.path, m)) === id);
      if (entry) opened = await editor.open({ dir: listing.path, entry });
      else gone = true;
    } catch (err) {
      // folder removed; anything else (server unreachable) keeps the remembered view
      gone = (err as { status?: number }).status === 404;
    }
  }
  if (gone) editor.views.delete([id]);
  if (!opened && !editor.target) syncUrl();
}

void restoreFromUrl().finally(() => void editor.views.prune(editor.provider, editor.settings.get('suffixDelimiter')));
window.addEventListener('pagehide', () => editor.rememberView());
editor.settings.events.on('change', (k) => k === 'panels' && layout.applyVisibility());

installShortcuts(editor, {
  cancelDrag: () => timeline.cancelDrag(),
  openShortcuts: () => showShortcutReference(),
  // +/− zoom the pattern canvas while the Patterns tile is the active one
  zoom: (f) => {
    if (layout.api.activePanel?.id === 'patterns' && patterns.zoom(f)) return;
    editor.viewport.zoom(f);
  },
  focusFiles: () => {
    editor.settings.setPanel('files', true);
    layout.focus('files');
    requestAnimationFrame(() => files.focus());
  },
});

// refresh the file browser after saves so new/renamed/deleted files show up
editor.events.on('dirty', (dirty) => {
  if (!dirty) void files.refresh();
});

window.addEventListener('beforeunload', (e) => {
  if (editor.isDirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// expose for debugging in the browser console
(window as unknown as { fse: unknown }).fse = { editor, layout };
