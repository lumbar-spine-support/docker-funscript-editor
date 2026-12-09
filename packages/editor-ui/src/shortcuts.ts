import { Modal } from 'bootstrap';
import type { FunscriptEditor } from './editor.ts';
import { h } from './util/dom.ts';
import { isEditingText } from './util/dom.ts';

export interface Shortcut {
  keys: string[];
  description: string;
  group: 'File' | 'Playback' | 'Edit' | 'View';
}

/** Single source of truth for the shortcut reference dialog. */
export const SHORTCUTS: Shortcut[] = [
  { group: 'File', keys: ['Ctrl', 'S'], description: 'Save all funscripts' },
  { group: 'File', keys: ['Ctrl', 'O'], description: 'Focus file browser (opens it if closed)' },
  { group: 'File', keys: ['Ctrl', 'Alt', 'N'], description: 'Add a new funscript to the opened file' },
  { group: 'File', keys: ['Ctrl', 'Alt', 'D'], description: 'Copy the active funscript into a new one' },
  { group: 'Playback', keys: ['Space'], description: 'Play / pause (also K)' },
  { group: 'Playback', keys: ['J'], description: 'Jump back (seek distance in Settings, default 10 s)' },
  { group: 'Playback', keys: ['L'], description: 'Jump forward (seek distance in Settings, default 10 s)' },
  { group: 'Playback', keys: ['←', '→'], description: 'Jump to previous / next point of the active funscript' },
  { group: 'Playback', keys: ['Shift', '←/→'], description: 'Step back / forward by one X-grid step' },
  { group: 'Playback', keys: ['Home / Pos1'], description: 'Go to start (t = 0)' },
  { group: 'Playback', keys: ['End'], description: 'Go to end' },
  { group: 'Playback', keys: ['Shift', 'Home / End'], description: 'Previous / next chapter' },
  { group: 'Playback', keys: ['Shift', 'J'], description: 'Slower playback (0.5x … 10x)' },
  { group: 'Playback', keys: ['Shift', 'L'], description: 'Faster playback (0.5x … 10x)' },
  { group: 'Edit', keys: ['Ctrl', 'L'], description: 'Lock / unlock editing (locked: clicks in the timeline only seek)' },
  { group: 'Edit', keys: ['Click'], description: 'Insert point (snaps when snapping is on) / select point; the first click into a funscript only selects it' },
  { group: 'Edit', keys: ['↑', '↓'], description: 'Select previous / next funscript' },
  { group: 'Edit', keys: ['0 … 9'], description: 'Insert a point at the playhead in the active funscript: 0 %, 10 % … 90 % (also numpad; works while playing)' },
  { group: 'Edit', keys: ['Shift', '0 … 9'], description: 'Insert a point at the playhead at 100 %' },
  { group: 'Edit', keys: ['Shift', 'Click'], description: 'Add / remove point to selection' },
  { group: 'Edit', keys: ['Ctrl', 'Click'], description: 'Remove point from selection (Ctrl+drag: remove all points in the box)' },
  { group: 'Edit', keys: ['Drag'], description: 'Box-select (empty area) or move selection (on a point)' },
  { group: 'Edit', keys: ['Ctrl', 'Shift', 'F'], description: 'Fill between the two selected points with interpolated points on every X grid step' },
  { group: 'Edit', keys: ['Del'], description: 'Delete selected points' },
  { group: 'Edit', keys: ['Alt', '↑/↓'], description: 'Move selected points up / down by one Y-grid step' },
  { group: 'Edit', keys: ['Alt', '←/→'], description: 'Move selected points earlier / later by one X-grid step' },
  { group: 'Edit', keys: ['Ctrl', 'A'], description: 'Select all points in active funscript' },
  { group: 'Edit', keys: ['Ctrl', 'C'], description: 'Copy selected points' },
  { group: 'Edit', keys: ['Ctrl', 'X'], description: 'Cut selected points' },
  { group: 'Edit', keys: ['Ctrl', 'Shift', 'V'], description: 'Insert the configured pattern at the selected point (repeat to append more loops); opens the Patterns tile' },
  { group: 'Edit', keys: ['Ctrl', 'V'], description: 'Paste after the last copied/pasted block (repeat to loop), or onto a newly selected point' },
  { group: 'Edit', keys: ['Esc'], description: 'Clear selection / cancel drag' },
  { group: 'Edit', keys: ['Ctrl', 'Z'], description: 'Undo' },
  { group: 'Edit', keys: ['Ctrl', 'Y'], description: 'Redo (also Ctrl+Shift+Z)' },
  { group: 'Edit', keys: ['C'], description: 'Clean selection (PCHIP)' },
  { group: 'Edit', keys: ['I'], description: 'Invert selected points (mirror positions within the range)' },
  { group: 'Edit', keys: ['S'], description: 'Toggle snapping' },
  { group: 'Edit', keys: ['A'], description: 'Toggle time alignment while dragging: points snap to their own original time (vertical moves) or to points of other funscripts (dashed guide line)' },
  { group: 'Edit', keys: ['Right-click'], description: 'Editing context menu (clean, snap, delete …)' },
  { group: 'View', keys: ['F'], description: 'Toggle follow media' },
  { group: 'View', keys: ['Ctrl', 'Wheel'], description: 'Zoom timeline' },
  { group: 'View', keys: ['Wheel'], description: 'Scroll timeline (Shift+Wheel scrolls funscript list)' },
  { group: 'View', keys: ['+', '−'], description: 'Zoom in / out' },
  { group: 'View', keys: ['PgUp', 'PgDn'], description: 'Larger / smaller Y grid' },
  { group: 'View', keys: ['Shift', 'PgUp / PgDn'], description: 'Larger / smaller X grid' },
  { group: 'View', keys: ['?'], description: 'Show this reference' },
];

export interface ShortcutHooks {
  cancelDrag(): boolean;
  openShortcuts(): void;
  focusFiles(): void;
  /** Zoom the focused editor (timeline, or the pattern canvas while its tile is active). */
  zoom?(factor: number): void;
}

/** Install global keyboard handling. Returns an uninstall function. */
export function installShortcuts(editor: FunscriptEditor, hooks: ShortcutHooks): () => void {
  const zoom = (f: number) => (hooks.zoom ? hooks.zoom(f) : editor.viewport.zoom(f));
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isEditingText(e.target) || document.querySelector('.modal.show')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    // a focused button (also inside the video player's shadow DOM) would "click" on Space keyup
    const origin = e.composedPath()[0];
    if (key === ' ' && origin instanceof HTMLElement && (origin instanceof HTMLButtonElement || origin.getAttribute('role') === 'button')) origin.blur();
    if (key === ' ' && e.target instanceof HTMLElement && e.target !== document.body && e.target.closest('video-player')) e.target.blur();
    const snap = editor.settings.snap;
    const handled = (() => {
      if (ctrl && key.toLowerCase() === 's') return void editor.save(), true;
      if (ctrl && key.toLowerCase() === 'z' && !e.shiftKey) return editor.undo(), true;
      if (ctrl && (key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && e.shiftKey))) return editor.redo(), true;
      if (ctrl && key.toLowerCase() === 'a') return editor.selectAllInActive(), true;
      if (ctrl && key.toLowerCase() === 'o') return hooks.focusFiles(), true;
      // Ctrl+N alone is taken by the browser (new window); e.code so Alt-modified layouts still match
      if (ctrl && e.altKey && !e.shiftKey && e.code === 'KeyN') return editor.addTrack(), true;
      if (ctrl && e.altKey && !e.shiftKey && e.code === 'KeyD') return editor.cloneTrack(), true;
      if (ctrl && e.shiftKey && !e.altKey && key.toLowerCase() === 'f') return editor.fillSelection(), true;
      if (ctrl && key.toLowerCase() === 'l') return editor.toggleLock(), true;
      if (ctrl && !e.shiftKey && key.toLowerCase() === 'c') return editor.copySelection();
      if (ctrl && !e.shiftKey && key.toLowerCase() === 'x') return editor.cutSelection(), true;
      if (ctrl && !e.shiftKey && key.toLowerCase() === 'v') return editor.paste(), true;
      if (ctrl && e.shiftKey && key.toLowerCase() === 'v') return editor.insertPattern(), true;
      if (ctrl) return false;
      if (e.altKey) {
        switch (key) {
          case 'ArrowUp': return editor.nudgeSelection(0, snap.yGrid), true;
          case 'ArrowDown': return editor.nudgeSelection(0, -snap.yGrid), true;
          case 'ArrowLeft': return editor.nudgeSelection(-snap.xGridMs, 0), true;
          case 'ArrowRight': return editor.nudgeSelection(snap.xGridMs, 0), true;
        }
        return false;
      }
      // OFS-style live scripting: 0-9 insert 0 %, 10 % … 90 % at the playhead, Shift+digit 100 %
      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (digit && editor.project) {
        const f = e.shiftKey ? 1 : Number(digit[1]) / 10;
        return editor.insertAtPlayhead(editor.minPos + f * (editor.maxPos - editor.minPos)), true;
      }
      if (key === 'PageUp' || key === 'PageDown') return editor.stepGrid(e.shiftKey ? 'x' : 'y', key === 'PageUp' ? 1 : -1), true;
      if (e.shiftKey && key === 'Home') return editor.stepChapter(-1), true;
      if (e.shiftKey && key === 'End') return editor.stepChapter(1), true;
      if (e.shiftKey && (key === 'J' || key === 'j')) return editor.stepPlaybackRate(-1), true;
      if (e.shiftKey && (key === 'L' || key === 'l')) return editor.stepPlaybackRate(1), true;
      switch (key) {
        case ' ': return editor.media.toggle(), true;
        case 'Delete':
        case 'Backspace': return editor.deleteSelection(), true;
        case 'Escape': return hooks.cancelDrag() || editor.selection.clear(), true;
        case 'ArrowUp': return editor.project ? (editor.stepTrack(-1), true) : false;
        case 'ArrowDown': return editor.project ? (editor.stepTrack(1), true) : false;
        case 'ArrowLeft': return e.shiftKey ? editor.seek(editor.timeMs - snap.xGridMs) : editor.stepPoint(-1), true;
        case 'ArrowRight': return e.shiftKey ? editor.seek(editor.timeMs + snap.xGridMs) : editor.stepPoint(1), true;
        case 'Home': return editor.seekStart(), true;
        case 'End': return editor.seekEnd(), true;
        case 'k':
        case 'K': return editor.media.toggle(), true;
        case 'j':
        case 'J': return editor.jump(-1), true;
        case 'l':
        case 'L': return editor.jump(1), true;
        case 'f':
        case 'F': return editor.settings.toggle('follow'), true;
        case 's':
        case 'S': return editor.settings.toggle('snap'), true;
        case 'a':
        case 'A': return editor.settings.toggle('alignPoints'), true;
        case 'c':
        case 'C': return editor.cleanSelection(), true;
        case 'i':
        case 'I': return editor.invertSelection(), true;
        case '+':
        case '=': return zoom(1 / 1.5), true;
        case '-':
        case '_': return zoom(1.5), true;
        case '?': return hooks.openShortcuts(), true;
      }
      return false;
    })();
    if (handled) e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

/** Modal listing all shortcuts. */
export function showShortcutReference(): void {
  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  const body = h('div.fse-shortcuts',
    null,
    ...groups.map((g) => h('section', null,
      h('h6.text-uppercase.text-secondary.small.mt-2', null, g),
      h('table.table.table-sm.table-dark.table-borderless.mb-1', null,
        h('tbody', null, ...SHORTCUTS.filter((s) => s.group === g).map((s) => h('tr', null,
          h('td.text-nowrap.fse-shortcut-keys', null, ...s.keys.flatMap((k, i) => [i ? ' + ' : '', h('kbd', null, k)])),
          h('td', null, s.description))))))));
  const el = h('div.modal.fade', { tabindex: -1, role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
    h('div.modal-dialog.modal-lg.modal-dialog-scrollable', null,
      h('div.modal-content.border-secondary', null,
        h('div.modal-header.border-secondary', null,
          h('h5.modal-title', null, 'Keyboard shortcuts'),
          h('button.btn-close', { type: 'button', 'data-bs-dismiss': 'modal', 'aria-label': 'Close' })),
        h('div.modal-body', null, body))));
  document.body.append(el);
  const modal = new Modal(el);
  el.addEventListener('hidden.bs.modal', () => {
    modal.dispose();
    el.remove();
  });
  modal.show();
}
