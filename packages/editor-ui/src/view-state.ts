import { joinPath, parentDir, type FileProvider, type MediaEntry } from './file-provider.ts';

const STORAGE_KEY = 'fse-views';
/** Most files remembered; the least recently used are dropped beyond this. */
export const MAX_VIEW_STATES = 500;

/** Path identifying a project: its media file, or `<base>.funscript` for scripts without media. */
export function fileKey(dir: string, entry: Pick<MediaEntry, 'media' | 'base'>): string {
  return joinPath(dir, entry.media ?? `${entry.base}.funscript`);
}

/**
 * Short URL-safe id of a path: a 64-bit hash (two independent 32-bit lanes) as
 * base64url (11 chars). Pure JS, because `crypto.subtle` is missing on plain-HTTP origins.
 */
export function fileId(path: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, h1 >>> 0);
  view.setUint32(4, h2 >>> 0);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Remembered view of one file. */
export interface ViewState {
  /** File path (see `fileKey`): the id is a hash and cannot be reversed. */
  path: string;
  msPerPx: number;
  startMs: number;
  /** Playhead. */
  timeMs: number;
  /** Timeline length when saved, so the scroll position survives until the media reports its duration. */
  durationMs: number;
  /** Last use (epoch ms), for evicting old entries. */
  used: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Per-file view states in localStorage (`fse-views`), keyed by `fileId`. */
export class ViewStateStore {
  constructor(private readonly storage: StorageLike | null = defaultStorage()) {}

  all(): Record<string, ViewState> {
    try {
      const raw = this.storage?.getItem(STORAGE_KEY);
      const data = raw ? (JSON.parse(raw) as unknown) : null;
      return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, ViewState>) : {};
    } catch {
      return {};
    }
  }

  private write(data: Record<string, ViewState>): void {
    try {
      if (Object.keys(data).length === 0) this.storage?.removeItem(STORAGE_KEY);
      else this.storage?.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* storage full or blocked */
    }
  }

  get(id: string): ViewState | null {
    const s = this.all()[id];
    return s && typeof s.path === 'string' ? s : null;
  }

  put(id: string, state: Omit<ViewState, 'used'>, now = Date.now()): void {
    const data = this.all();
    data[id] = { ...state, used: now };
    const ids = Object.keys(data);
    if (ids.length > MAX_VIEW_STATES) {
      ids.sort((a, b) => (data[a]?.used ?? 0) - (data[b]?.used ?? 0));
      for (const old of ids.slice(0, ids.length - MAX_VIEW_STATES)) delete data[old];
    }
    this.write(data);
  }

  delete(ids: Iterable<string>): void {
    const data = this.all();
    let changed = false;
    for (const id of ids) {
      if (id in data) {
        delete data[id];
        changed = true;
      }
    }
    if (changed) this.write(data);
  }

  /**
   * Drop states whose file no longer exists: lists every remembered folder once and keeps
   * only ids matching a listed entry. A folder that is gone (404) drops all its states;
   * other errors (server unreachable) keep them.
   */
  async prune(provider: FileProvider, suffixDelimiter?: string): Promise<string[]> {
    const byDir = new Map<string, string[]>();
    for (const [id, s] of Object.entries(this.all())) {
      if (!s || typeof s.path !== 'string') {
        byDir.set('\0invalid', [...(byDir.get('\0invalid') ?? []), id]);
        continue;
      }
      const dir = parentDir(s.path);
      byDir.set(dir, [...(byDir.get(dir) ?? []), id]);
    }
    const stale: string[] = [...(byDir.get('\0invalid') ?? [])];
    byDir.delete('\0invalid');
    await Promise.all([...byDir].map(async ([dir, ids]) => {
      try {
        const listing = await provider.listDir(dir, suffixDelimiter !== undefined ? { suffixDelimiter } : {});
        const present = new Set(listing.media.map((m) => fileId(fileKey(listing.path, m))));
        stale.push(...ids.filter((id) => !present.has(id)));
      } catch (err) {
        if ((err as { status?: number }).status === 404) stale.push(...ids);
      }
    }));
    this.delete(stale);
    return stale;
  }
}
