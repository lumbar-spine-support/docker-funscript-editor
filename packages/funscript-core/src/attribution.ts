/** File-name based association between media files and their funscripts. */

export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts', 'flv', 'ogv'] as const;
export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'wma'] as const;
export const FUNSCRIPT_EXTENSION = 'funscript';

export type MediaKind = 'video' | 'audio';

export function extensionOf(fileName: string): string {
  const i = fileName.lastIndexOf('.');
  return i <= 0 ? '' : fileName.slice(i + 1).toLowerCase();
}

export function stripExtension(fileName: string): string {
  const i = fileName.lastIndexOf('.');
  return i <= 0 ? fileName : fileName.slice(0, i);
}

export function mediaKind(fileName: string): MediaKind | null {
  const ext = extensionOf(fileName);
  if ((VIDEO_EXTENSIONS as readonly string[]).includes(ext)) return 'video';
  if ((AUDIO_EXTENSIONS as readonly string[]).includes(ext)) return 'audio';
  return null;
}

export function isFunscript(fileName: string): boolean {
  return extensionOf(fileName) === FUNSCRIPT_EXTENSION;
}

/** Default separator between media base name and track suffix (`video.roll.funscript`). */
export const DEFAULT_SUFFIX_DELIMITER = '.';

/** Valid suffix delimiter: 1–3 characters that are allowed in file names. */
export function isValidDelimiter(delimiter: string): boolean {
  return /^[^\\/:*?"<>|\n\r\t]{1,3}$/.test(delimiter) && delimiter.trim() !== '';
}

/**
 * Valid track suffix (the funscript "name"): non-empty, no slashes or characters invalid
 * in file names, no leading/trailing whitespace or dots. Dots inside are allowed, so a
 * name can carry sub-classes (`vibrator.cock`); they have no special meaning.
 */
export function isValidSuffix(suffix: string): boolean {
  return /^[^\\/:*?"<>|\x00-\x1f]+$/.test(suffix)
    && suffix.trim() === suffix
    && !suffix.startsWith('.')
    && !suffix.endsWith('.')
    && !suffix.includes('..');
}

/** `<mediaBase>.funscript` for empty suffix, otherwise `<mediaBase><delimiter><suffix>.funscript`. */
export function funscriptFileName(mediaFileName: string, suffix: string, delimiter = DEFAULT_SUFFIX_DELIMITER): string {
  const base = stripExtension(mediaFileName);
  return suffix ? `${base}${delimiter}${suffix}.${FUNSCRIPT_EXTENSION}` : `${base}.${FUNSCRIPT_EXTENSION}`;
}

export interface MediaGroup {
  /** Media file name, or null for funscripts without a matching media file. */
  media: string | null;
  kind: MediaKind | null;
  /** Base name shared by media and scripts (media name without extension). */
  base: string;
  scripts: { fileName: string; suffix: string }[];
}

/**
 * Group the file names of one directory into media files and their attributed funscripts.
 * A funscript `X.funscript` or `X<delimiter><suffix>.funscript` belongs to media `X.<ext>`.
 * The suffix is everything between the media base name and `.funscript`, dots included
 * (`X.vibrator.cock.funscript` → suffix `vibrator.cock`). The longest matching media base
 * name wins, so media names containing dots still match.
 * When several media share a base name the first (alphabetically) wins.
 * Funscripts without media are returned as orphan groups (media = null).
 */
export function groupByMedia(fileNames: readonly string[], delimiter = DEFAULT_SUFFIX_DELIMITER): MediaGroup[] {
  const media = fileNames.filter((f) => mediaKind(f) !== null).sort((a, b) => a.localeCompare(b));
  const scripts = fileNames.filter(isFunscript);
  const byBase = new Map<string, MediaGroup>();
  for (const m of media) {
    const base = stripExtension(m);
    if (!byBase.has(base)) byBase.set(base, { media: m, kind: mediaKind(m), base, scripts: [] });
  }
  const orphans = new Map<string, MediaGroup>();
  for (const s of scripts) {
    const match = attributeScript(s, byBase, delimiter);
    if (match) {
      match.group.scripts.push({ fileName: s, suffix: match.suffix });
    } else {
      const base = stripExtension(s);
      const g = orphans.get(base) ?? { media: null, kind: null, base, scripts: [] };
      g.scripts.push({ fileName: s, suffix: '' });
      orphans.set(base, g);
    }
  }
  const groups = [...byBase.values(), ...orphans.values()];
  for (const g of groups) g.scripts.sort((a, b) => a.suffix.localeCompare(b.suffix));
  return groups.sort((a, b) => a.base.localeCompare(b.base));
}

function attributeScript(
  scriptName: string,
  byBase: Map<string, MediaGroup>,
  delimiter: string,
): { group: MediaGroup; suffix: string } | null {
  const withoutExt = stripExtension(scriptName);
  const exact = byBase.get(withoutExt);
  if (exact) return { group: exact, suffix: '' };
  // Try progressively shorter bases: the longest media base name that matches wins.
  let idx = withoutExt.lastIndexOf(delimiter);
  while (idx > 0) {
    const group = byBase.get(withoutExt.slice(0, idx));
    const suffix = withoutExt.slice(idx + delimiter.length);
    if (group && isValidSuffix(suffix)) return { group, suffix };
    idx = withoutExt.lastIndexOf(delimiter, idx - 1);
  }
  return null;
}
