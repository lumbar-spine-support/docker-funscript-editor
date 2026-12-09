import type { FunscriptEditor } from './editor.ts';
import { h, icon } from './util/dom.ts';

/**
 * Host element that notices when it is (re)inserted into the document — dockview moves
 * panel content when tiles are dragged or re-docked — so the video panel can rebuild the
 * player (Video.js elements break when re-inserted, see `MediaController.mountVideo`).
 */
class VideoSlot extends HTMLElement {
  onConnect: (() => void) | null = null;
  connectedCallback(): void {
    // after the current DOM operation, so a moved old player is replaced, not reused
    queueMicrotask(() => this.isConnected && this.onConnect?.());
  }
}
if (!customElements.get('fse-video-slot')) customElements.define('fse-video-slot', VideoSlot);

/** Shows the Video.js player while the video panel is visible. */
export class VideoPanel {
  readonly element: HTMLElement;
  private readonly slot: VideoSlot;
  private readonly empty: HTMLElement;
  private attached = false;

  constructor(private readonly editor: FunscriptEditor) {
    this.empty = h('div.fse-video-empty', null, icon('film'), h('span', null, 'No video loaded'));
    this.slot = document.createElement('fse-video-slot') as VideoSlot;
    this.slot.className = 'fse-video-panel';
    this.slot.append(this.empty);
    this.slot.onConnect = () => this.mount(true);
    this.element = this.slot;
    editor.media.events.on('loaded', () => this.mount());
    editor.events.on('project', () => this.mount());
    editor.media.events.on('unload', () => this.mount());
  }

  /** Called when the panel becomes visible. */
  attach(): void {
    this.attached = true;
    this.mount();
  }

  /** Called when the panel is hidden/removed: keep media alive in the hidden holder. */
  detach(): void {
    this.attached = false;
    this.editor.media.park();
  }

  /** Show the player (rebuilt when `force`, e.g. after the slot was moved in the DOM). */
  private mount(force = false): void {
    const media = this.editor.media;
    if (!media.isVideo) {
      this.slot.replaceChildren(this.empty);
      return;
    }
    if (!this.attached || !this.slot.isConnected) return;
    if (force || !media.isMountedIn(this.slot)) media.mountVideo(this.slot);
  }
}
