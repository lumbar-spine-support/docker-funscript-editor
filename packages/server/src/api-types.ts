/** JSON shapes of the REST API (shared with apps/web). */

export interface BrowseEntryScript {
  fileName: string;
  suffix: string;
}

export interface BrowseMedia {
  /** Media file name, or null for funscripts without media. */
  media: string | null;
  kind: 'video' | 'audio' | null;
  base: string;
  size: number | null;
  scripts: BrowseEntryScript[];
  /** Folder of this entry relative to the media root; only set by recursive browsing. */
  dir?: string;
}

export interface BrowseResponse {
  /** Directory path relative to the media root ('' = root). */
  path: string;
  dirs: string[];
  media: BrowseMedia[];
  /** Recursive browsing stopped early (too many folders). */
  truncated?: boolean;
}

/** Tags and duration of a media file (`/api/mediainfo`), read with ffmpeg and cached. */
export interface MediaInfoResponse {
  title: string | null;
  artist: string | null;
  /** Seconds, or null when unknown. */
  duration: number | null;
  /** Version of the cover thumbnail (`/api/cover?path=…&v=<cover>`), or null when there is none. */
  cover: string | null;
}

/** One trickplay resolution: `<media>.trickplay/<width> - <tileWidth>x<tileHeight>/<n>.jpg`. */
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

/** Jellyfin trickplay images stored next to the media ("save trickplay with media"). */
export interface TrickplayResponse {
  resolutions: TrickplayResolution[];
}

/** A user-defined motion pattern: points relative to the first one (first `at` = 0). */
export interface SavedPattern {
  name: string;
  points: { at: number; pos: number }[];
}

/** Custom pattern catalogue, shared by all clients (`CACHE_DIR/patterns.json`). */
export interface PatternsResponse {
  patterns: SavedPattern[];
}

export interface ErrorResponse {
  error: string;
}
