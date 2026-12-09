import type { LoadedScript } from '@fse/funscript-core';

/** Unsaved work of one file, kept so a crash or closed tab does not lose it. */
export interface RecoveryRecord {
  /** `fileKey` of the file (media path), for messages. */
  path: string;
  /** When the snapshot was taken (ms since epoch). */
  time: number;
  /** All funscripts of the project as they would be saved. */
  scripts: LoadedScript[];
}

const DB_NAME = 'fse-recovery';
const STORE = 'projects';

/**
 * Snapshots of unsaved projects per file id, in IndexedDB (funscripts can be several MB,
 * too large for localStorage). Every call is best effort: without IndexedDB (private
 * windows, blocked storage) recovery is simply unavailable.
 */
export class RecoveryStore {
  private db: Promise<IDBDatabase | null> | null = null;

  private open(): Promise<IDBDatabase | null> {
    this.db ??= new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
    const db = await this.open();
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  async get(id: string): Promise<RecoveryRecord | null> {
    const rec = await this.run<RecoveryRecord | undefined>('readonly', (s) => s.get(id));
    return rec && Array.isArray(rec.scripts) ? rec : null;
  }

  async put(id: string, rec: RecoveryRecord): Promise<void> {
    await this.run('readwrite', (s) => s.put(rec, id));
  }

  async delete(id: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(id));
  }
}
