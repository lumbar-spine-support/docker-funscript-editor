/** A single funscript point. `at` in milliseconds, `pos` in script units (0..range). */
export interface Action {
  at: number;
  pos: number;
}

/** A chapter in project time (milliseconds). Serialized OFS-style as HH:MM:SS.mmm strings. */
export interface Chapter {
  name: string;
  startMs: number;
  endMs: number;
}

/** Well-known funscript metadata fields (OFS / funscript.io conventions). Unknown keys are kept as-is. */
export interface FunscriptMetadata {
  title?: string;
  creator?: string;
  description?: string;
  duration?: number;
  license?: string;
  notes?: string;
  performers?: string[];
  script_url?: string;
  video_url?: string;
  tags?: string[];
  type?: string;
  chapters?: { name: string; startTime: string; endTime: string }[];
  [key: string]: unknown;
}

export const DEFAULT_MAX_POS = 100;
