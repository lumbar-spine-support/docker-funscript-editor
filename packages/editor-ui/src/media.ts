import { parseVrFormat, type VrFormat } from '@fse/funscript-core';
import { Emitter } from './util/emitter.ts';
import { defaultVrCamera, VrView } from './vr-view.ts';

export type MediaKind = 'video' | 'audio';

/** Skin controls we don't want: settings (gear) menu, casting, PiP, AirPlay, captions. */
const REMOVED_CONTROLS = ['.media-settings-button', 'media-cast-button', 'media-pip-button', 'media-airplay-button', 'media-captions-button'];

/**
 * Skin hotkeys that the editor's global shortcuts handle instead (same keys work whether
 * the player or the page has focus, and nothing fires twice).
 */
const EDITOR_KEYS = new Set(['Space', 'k', 'j', 'l', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', '0-9', '>', '<', 'f', 'c', 'i']);

/** Strip unwanted controls (and their tooltips / popups) and conflicting hotkeys from the skin's shadow DOM. */
function trimSkin(skin: HTMLElement): void {
  const root = skin.shadowRoot;
  if (!root) return;
  for (const hk of root.querySelectorAll('media-hotkey')) if (EDITOR_KEYS.has(hk.getAttribute('keys') ?? '')) hk.remove();
  for (const sel of REMOVED_CONTROLS) {
    for (const el of root.querySelectorAll<HTMLElement>(sel)) {
      const related = [
        el.id && root.querySelector(`media-tooltip[trigger="${el.id}"]`),
        el.getAttribute('commandfor') && root.getElementById(el.getAttribute('commandfor')!),
      ];
      for (const r of related) if (r) r.remove();
      el.remove();
    }
  }
}

/**
 * Owns the single media element that acts as the editor's clock. Video is rendered with
 * Video.js v10 custom elements (`<video-player><video-skin><video>`); audio uses a plain,
 * hidden `<audio>` element. The host element is kept in a hidden holder when the video
 * panel is closed, so playback keeps working.
 */
export class MediaController {
  readonly events = new Emitter<{ loaded: number; play: void; pause: void; seek: number; error: string; unload: void }>();
  private el: HTMLMediaElement | null = null;
  /** Current Video.js player wrapping the video element (null while parked / for audio). */
  private player: HTMLElement | null = null;
  private readonly holder: HTMLElement;
  private _kind: MediaKind | null = null;
  private _src = '';
  private _rate = 1;
  private _seekSeconds = 10;
  private _vr: VrFormat | null = null;
  /** VR180 view of the current player (null for flat media / while parked). */
  private vrView: VrView | null = null;
  /** VR camera, kept across player rebuilds; reset per media. */
  private vrCamera = defaultVrCamera();

  constructor() {
    this.holder = document.createElement('div');
    this.holder.className = 'fse-media-holder';
    this.holder.hidden = true;
    document.body.append(this.holder);
  }

  get kind(): MediaKind | null {
    return this._kind;
  }

  get src(): string {
    return this._src;
  }

  /** VR180 format detected from the media file name (null for flat video and audio). */
  get vr(): VrFormat | null {
    return this._vr;
  }

  get element(): HTMLMediaElement | null {
    return this.el;
  }

  get isVideo(): boolean {
    return this._kind === 'video' && this.el !== null;
  }

  /** True when the video is currently shown by a player inside `container`. */
  isMountedIn(container: HTMLElement): boolean {
    return !!this.player && this.player.parentElement === container && this.player.contains(this.el);
  }

  /**
   * Show the video in `container` inside a brand-new Video.js player + skin.
   *
   * Video.js 10 elements must never be re-inserted into the DOM: on reconnect its popups
   * register a second controller without tearing down the first (only destroy does), and
   * the duplicates close each other (e.g. the volume popover vanishes right after opening).
   * So instead of moving a player around, every mount builds a fresh one and moves only
   * the <video> element, which carries all playback state (time, paused, volume, rate).
   */
  mountVideo(container: HTMLElement): void {
    const video = this.el;
    if (this._kind !== 'video' || !video) return;
    const player = document.createElement('video-player');
    player.className = 'fse-video-player';
    const skin = document.createElement('video-compat-skin');
    skin.className = 'fse-video-skin';
    trimSkin(skin);
    skin.append(video); // moves it out of the previous player / the holder
    player.append(skin);
    this.stopVr();
    this.player?.remove();
    this.player = player;
    container.replaceChildren(player);
    this.applySeekSeconds();
    // VR180: a WebGL view over the (invisible) video, navigated with the mouse; no extra controls
    if (this._vr) {
      // the (empty) poster overlay covers the video until the first play and would catch
      // the first drag as a "click to play"
      for (const p of skin.shadowRoot?.querySelectorAll<HTMLElement>('media-poster') ?? []) p.style.display = 'none';
      const view = new VrView(skin, video as HTMLVideoElement, this._vr, this.vrCamera);
      if (view.start()) this.vrView = view;
    }
  }

  private stopVr(): void {
    this.vrView?.stop();
    this.vrView = null;
  }

  /** Playback speed multiplier, kept across media loads. */
  get rate(): number {
    return this._rate;
  }

  set rate(r: number) {
    this._rate = r;
    if (this.el) {
      this.el.defaultPlaybackRate = r;
      this.el.playbackRate = r;
    }
  }

  /** Seek distance of the player's seek buttons and double-tap gestures. */
  get seekSeconds(): number {
    return this._seekSeconds;
  }

  set seekSeconds(s: number) {
    this._seekSeconds = s;
    this.applySeekSeconds();
  }

  private applySeekSeconds(): void {
    const root = this.player?.querySelector('video-compat-skin')?.shadowRoot;
    if (!root) return;
    const s = this._seekSeconds;
    const label = String(Math.round(s * 10) / 10);
    for (const b of root.querySelectorAll('media-seek-button')) {
      const back = Number(b.getAttribute('seconds')) < 0;
      b.setAttribute('seconds', String(back ? -s : s));
      const l = b.querySelector('.media-seek-button-label');
      if (l) l.textContent = label;
    }
    for (const g of root.querySelectorAll('media-gesture[action="seekStep"]')) {
      g.setAttribute('value', String(g.getAttribute('region') === 'left' ? -s : s));
    }
  }

  /** Relative seek in milliseconds. */
  seekBy(ms: number): void {
    this.seek(this.currentMs + ms);
  }

  get loaded(): boolean {
    return this.el !== null;
  }

  get currentMs(): number {
    return this.el ? this.el.currentTime * 1000 : 0;
  }

  get durationMs(): number {
    const d = this.el?.duration;
    return d && Number.isFinite(d) ? d * 1000 : 0;
  }

  get playing(): boolean {
    return !!this.el && !this.el.paused && !this.el.ended;
  }

  /** `name` is the media file name, used to detect VR180 video (`_180_LR`, `_180_TB`, …). */
  async load(src: string, kind: MediaKind, name = src): Promise<void> {
    this.unload();
    this._kind = kind;
    this._src = src;
    this._vr = kind === 'video' ? parseVrFormat(name) : null;
    this.vrCamera = defaultVrCamera();
    let media: HTMLMediaElement;
    if (kind === 'video') {
      await import('./videojs.ts');
      const video = document.createElement('video');
      video.playsInline = true;
      video.preload = 'auto';
      media = video;
    } else {
      const audio = document.createElement('audio');
      audio.preload = 'auto';
      media = audio;
    }
    this.el = media;
    // the browser resets playbackRate to defaultPlaybackRate on load
    media.addEventListener('loadedmetadata', () => {
      media.playbackRate = this._rate;
      this.events.emit('loaded', this.durationMs);
    });
    media.addEventListener('durationchange', () => this.events.emit('loaded', this.durationMs));
    media.addEventListener('play', () => this.events.emit('play'));
    media.addEventListener('pause', () => this.events.emit('pause'));
    media.addEventListener('seeking', () => this.events.emit('seek', this.currentMs));
    media.addEventListener('error', () => this.events.emit('error', media.error?.message || 'Media could not be loaded'));
    media.defaultPlaybackRate = this._rate;
    media.playbackRate = this._rate;
    media.src = src;
    this.holder.append(media);
  }

  unload(): void {
    if (!this.el) return;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.el.remove();
    this.stopVr();
    this.player?.remove();
    this.el = null;
    this._vr = null;
    this.player = null;
    this._kind = null;
    this._src = '';
    this.events.emit('unload');
  }

  /** Keep the media element alive in the hidden holder (e.g. video panel closed); drops the player. */
  park(): void {
    this.stopVr();
    if (this.el && this.el.parentElement !== this.holder) this.holder.append(this.el);
    this.player?.remove();
    this.player = null;
  }

  play(): void {
    void this.el?.play().catch((err: unknown) => this.events.emit('error', String(err)));
  }

  pause(): void {
    this.el?.pause();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(ms: number): void {
    if (!this.el) return;
    const max = this.durationMs || Infinity;
    this.el.currentTime = Math.min(Math.max(0, ms), max) / 1000;
  }
}
