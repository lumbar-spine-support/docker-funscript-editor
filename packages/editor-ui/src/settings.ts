import { type PatternType, DEFAULT_MAX_POS, DEFAULT_SNAP, DEFAULT_SUFFIX_DELIMITER, DEFAULT_VELOCITY_MAX, DEFAULT_CLEAN } from '@fse/funscript-core';
import { DEFAULT_THEME, isThemeId, type ThemeId } from './theme.ts';
import { Emitter } from './util/emitter.ts';

export type PanelId = 'files' | 'video' | 'editor' | 'metadata' | 'patterns';

/** Last configured pattern (all types keep their own parameters). */
export interface PatternConfig {
  type: PatternType;
  /** Repetitions per insert. */
  loops: number;
  sine: { frequencyHz: number; amplitude: number };
  rectangle: { amplitude: number; rampUpMs: number; rampDownMs: number; holdMs: number; gapMs: number };
  sawtooth: { amplitude: number; rampInMs: number; rampOutMs: number };
  /** Selected custom pattern (catalogue name). */
  custom: { name: string | null };
}

export const DEFAULT_PATTERN_CONFIG: PatternConfig = {
  type: 'sine',
  loops: 1,
  sine: { frequencyHz: 1, amplitude: 80 },
  rectangle: { amplitude: 80, rampUpMs: 100, rampDownMs: 100, holdMs: 300, gapMs: 500 },
  sawtooth: { amplitude: 80, rampInMs: 600, rampOutMs: 200 },
  custom: { name: null },
};

/** Merge a stored rectangle config; older versions stored a frequency, whose leftover rest becomes the gap. */
function migrateRectangle(stored: Partial<PatternConfig['rectangle']> & { frequencyHz?: number } = {}): PatternConfig['rectangle'] {
  const { frequencyHz, ...rest } = stored;
  const r = { ...DEFAULT_PATTERN_CONFIG.rectangle, ...rest };
  if (stored.gapMs === undefined && typeof frequencyHz === 'number' && frequencyHz > 0) {
    r.gapMs = Math.max(0, Math.round(1000 / frequencyHz - r.rampUpMs - r.holdMs - r.rampDownMs));
  }
  return r;
}

export type WaveformChannel = 'mix' | 'left' | 'right';
export type WaveformChannels = Record<WaveformChannel, boolean>;

export interface EditorSettingsData {
  // view
  /** UI colour theme (palettes in scss/_theme.scss). */
  theme: ThemeId;
  follow: boolean;
  areaFill: boolean;
  velocityColor: boolean;
  velocityMax: number;
  // edit
  snap: boolean;
  /** While dragging, snap points in time to their own original time or to points of other funscripts. */
  alignPoints: boolean;
  xGridMs: number;
  yGrid: number;
  cleanEpsilon: number;
  maxPos: number;
  minPos: number;
  /** Separator between media base name and track suffix in funscript file names. */
  suffixDelimiter: string;
  /** Playback speed multiplier. */
  playbackRate: number;
  /** Seconds jumped by J / L and the player's seek buttons. */
  seekSeconds: number;
  /** Width of the timeline label column in px. */
  labelWidth: number;
  /** Height of the timeline waveform row in px. */
  waveformHeight: number;
  /** Waveform lanes shown: the mix and, for stereo media, the left / right channel. */
  waveformChannels: WaveformChannels;
  /** Seconds between Jellyfin trickplay thumbnails (Jellyfin's default is 10). */
  trickplayInterval: number;
  /** Longest custom pattern that can be saved, in seconds. */
  patternMaxSeconds: number;
  patternConfig: PatternConfig;
  /** Show a ghost of the configured pattern at the selected point. */
  patternPreview: boolean;
  /** File browser shows folders (true) or all media below the current folder, flattened (false). */
  fileTree: boolean;
  /** File browser shows cover, title, artist and duration of media (read with ffmpeg) instead of file names. */
  fileDetails: boolean;
  /** Editing locked: the timeline only navigates (no point/chapter/track edits). */
  editLocked: boolean;
  // haptics
  intifaceUrl: string;
  hapticsEnabled: boolean;
  // panels
  panels: Record<PanelId, boolean>;
}

/** Default height of the timeline waveform row in px. */
export const DEFAULT_WAVEFORM_HEIGHT = 84;

export const DEFAULT_SETTINGS: EditorSettingsData = {
  theme: DEFAULT_THEME,
  follow: true,
  areaFill: true,
  velocityColor: false,
  velocityMax: DEFAULT_VELOCITY_MAX,
  snap: DEFAULT_SNAP.enabled,
  alignPoints: false,
  xGridMs: DEFAULT_SNAP.xGridMs,
  yGrid: DEFAULT_SNAP.yGrid,
  cleanEpsilon: DEFAULT_CLEAN.epsilon,
  maxPos: DEFAULT_MAX_POS,
  minPos: 0,
  suffixDelimiter: DEFAULT_SUFFIX_DELIMITER,
  playbackRate: 1,
  seekSeconds: 10,
  labelWidth: 170,
  waveformHeight: DEFAULT_WAVEFORM_HEIGHT,
  waveformChannels: { mix: true, left: false, right: false },
  fileTree: true,
  fileDetails: false,
  trickplayInterval: 10,
  patternMaxSeconds: 10,
  patternConfig: DEFAULT_PATTERN_CONFIG,
  patternPreview: false,
  editLocked: false,
  intifaceUrl: 'ws://localhost:12345',
  hapticsEnabled: true,
  panels: { files: true, video: true, editor: true, metadata: true, patterns: true },
};

const STORAGE_KEY = 'fse-settings';

/** Editor preferences persisted in localStorage. */
export class EditorSettings {
  private data: EditorSettingsData;
  readonly events = new Emitter<{ change: keyof EditorSettingsData }>();

  constructor(private readonly storageKey = STORAGE_KEY) {
    this.data = { ...DEFAULT_SETTINGS, panels: { ...DEFAULT_SETTINGS.panels }, waveformChannels: { ...DEFAULT_SETTINGS.waveformChannels } };
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<EditorSettingsData>;
        this.data = {
          ...this.data,
          ...parsed,
          panels: { ...this.data.panels, ...(parsed.panels ?? {}) },
          waveformChannels: { ...this.data.waveformChannels, ...(parsed.waveformChannels ?? {}) },
        };
        // deep-merge so parameters added in newer versions get their defaults
        const pc = (parsed.patternConfig ?? {}) as Partial<PatternConfig>;
        const d = DEFAULT_PATTERN_CONFIG;
        this.data.patternConfig = {
          ...d,
          ...pc,
          sine: { ...d.sine, ...pc.sine },
          rectangle: migrateRectangle(pc.rectangle),
          sawtooth: { ...d.sawtooth, ...pc.sawtooth },
          custom: { ...d.custom, ...pc.custom },
        };
        // a theme removed in a newer version falls back to the default
        if (!isThemeId(this.data.theme)) this.data.theme = DEFAULT_THEME;
      }
    } catch {
      /* ignore corrupt or unavailable storage */
    }
  }

  get<K extends keyof EditorSettingsData>(key: K): EditorSettingsData[K] {
    return this.data[key];
  }

  set<K extends keyof EditorSettingsData>(key: K, value: EditorSettingsData[K]): void {
    if (this.data[key] === value) return;
    this.data[key] = value;
    this.persist();
    this.events.emit('change', key);
  }

  toggle(key: 'follow' | 'areaFill' | 'velocityColor' | 'snap' | 'alignPoints' | 'hapticsEnabled' | 'fileTree' | 'fileDetails' | 'editLocked' | 'patternPreview'): void {
    this.set(key, !this.data[key]);
  }

  setPanel(id: PanelId, visible: boolean): void {
    if (this.data.panels[id] === visible) return;
    this.data.panels = { ...this.data.panels, [id]: visible };
    this.persist();
    this.events.emit('change', 'panels');
  }

  get snap(): { enabled: boolean; xGridMs: number; yGrid: number } {
    return { enabled: this.data.snap, xGridMs: this.data.xGridMs, yGrid: this.data.yGrid };
  }

  private persist(): void {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.data));
    } catch {
      /* ignore */
    }
  }
}
