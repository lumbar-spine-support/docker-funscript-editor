/**
 * Storage abstraction the editor talks to. The standalone app implements it against
 * the REST server; a host like HAPPY can provide its own implementation.
 * All paths are relative, forward-slash separated.
 */
export interface FileProvider {
  /**
   * List a directory, grouping funscripts with their media. `suffixDelimiter` separates
   * the media base name from the track suffix (`video.roll.funscript` for '.').
   * Rejects with an Error carrying `status: 404` when the folder does not exist.
   */
  listDir(dir: string, opts?: ListDirOptions): Promise<DirListing>;
  /** URL the browser can stream the media from (must support Range requests). */
  mediaUrl(path: string): string;
  /**
   * Raw peaks file (see server peaks format), or null if unavailable. Rejects with an Error
   * whose message says why generation failed (shown in the waveform row).
   */
  loadPeaks(path: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
  /**
   * Jellyfin trickplay images of a video (`<name>.trickplay/` next to it), or null.
   * Tile images are loaded through `mediaUrl('<resolution.dir>/<n>.jpg')`. Optional.
   */
  loadTrickplay?(mediaPath: string, signal?: AbortSignal): Promise<TrickplayInfo | null>;
  /** Title / artist / duration / cover of a media file (file browser details). Optional. */
  loadMediaInfo?(mediaPath: string, signal?: AbortSignal): Promise<MediaInfo | null>;
  /** URL of the cover thumbnail of a media file; `version` is `MediaInfo.cover`. */
  coverUrl?(mediaPath: string, version: string): string;
  /** Custom pattern catalogue shared by all clients. Optional. */
  loadPatterns?(): Promise<SavedPattern[]>;
  savePatterns?(patterns: SavedPattern[]): Promise<void>;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
}

/** A user-defined motion pattern: points relative to the first one (first `at` = 0). */
export interface SavedPattern {
  name: string;
  points: { at: number; pos: number }[];
}

export interface TrickplayResolution {
  /** Folder of the tile images, relative to the media root. */
  dir: string;
  /** Thumbnail width in px. */
  width: number;
  /** Thumbnails per tile image, horizontally / vertically. */
  tileWidth: number;
  tileHeight: number;
  /** Number of tile images (`0.jpg` … `<tiles-1>.jpg`). */
  tiles: number;
}

export interface TrickplayInfo {
  resolutions: TrickplayResolution[];
}

export interface MediaInfo {
  title: string | null;
  artist: string | null;
  /** Seconds, or null when unknown. */
  duration: number | null;
  /** Cover thumbnail version for `coverUrl`, or null when there is none. */
  cover: string | null;
}

export interface ListDirOptions {
  suffixDelimiter?: string;
  /** Return all media below `dir` (no sub-folders); each entry then carries its `dir`. */
  recursive?: boolean;
}

export interface MediaEntry {
  /** Media file name, or null for funscripts without media. */
  media: string | null;
  kind: 'video' | 'audio' | null;
  base: string;
  size: number | null;
  scripts: { fileName: string; suffix: string }[];
  /** Folder relative to the media root (recursive listings only). */
  dir?: string;
}

export interface DirListing {
  path: string;
  dirs: string[];
  media: MediaEntry[];
  /** Recursive listing stopped early. */
  truncated?: boolean;
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function parentDir(dir: string): string {
  const i = dir.lastIndexOf('/');
  return i < 0 ? '' : dir.slice(0, i);
}
