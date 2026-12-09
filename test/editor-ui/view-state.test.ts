import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DirListing, FileProvider, MediaEntry } from '../../packages/editor-ui/src/file-provider.ts';
import { MAX_VIEW_STATES, ViewStateStore, fileId, fileKey } from '../../packages/editor-ui/src/view-state.ts';

class MemStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

const media = (name: string): MediaEntry => ({ media: name, kind: 'video', base: name.replace(/\.[^.]+$/, ''), size: 1, scripts: [] });

function provider(dirs: Record<string, MediaEntry[] | number>): FileProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async listDir(dir: string): Promise<DirListing> {
      calls.push(dir);
      const d = dirs[dir];
      if (d === undefined) throw Object.assign(new Error('not found'), { status: 404 });
      if (typeof d === 'number') throw Object.assign(new Error('boom'), { status: d });
      return { path: dir, dirs: [], media: d };
    },
    mediaUrl: () => '',
    loadPeaks: async () => null,
    readText: async () => '',
    writeText: async () => {},
    deleteFile: async () => {},
  };
}

const view = (path: string) => ({ path, msPerPx: 5, startMs: 1000, timeMs: 2000, durationMs: 60_000 });

describe('fileId', () => {
  it('is a deterministic 11-char base64url id', () => {
    const id = fileId('a/b/video.mp4');
    assert.match(id, /^[A-Za-z0-9_-]{11}$/);
    assert.equal(fileId('a/b/video.mp4'), id);
  });

  it('changes when the file moves', () => {
    assert.notEqual(fileId('a/video.mp4'), fileId('b/video.mp4'));
    assert.notEqual(fileId('video.mp4'), fileId('video.mp5'));
  });

  it('keys scripts-only entries by their funscript base', () => {
    assert.equal(fileKey('x', { media: 'v.mp4', base: 'v' }), 'x/v.mp4');
    assert.equal(fileKey('', { media: null, base: 'v' }), 'v.funscript');
    assert.notEqual(fileId(fileKey('', { media: null, base: 'v' })), fileId(fileKey('', { media: 'v.mp4', base: 'v' })));
  });
});

describe('ViewStateStore', () => {
  it('stores and reads view states', () => {
    const store = new ViewStateStore(new MemStorage());
    assert.equal(store.get('nope'), null);
    store.put('id1', view('a.mp4'), 5);
    assert.deepEqual(store.get('id1'), { ...view('a.mp4'), used: 5 });
    store.delete(['id1']);
    assert.equal(store.get('id1'), null);
  });

  it('survives corrupt storage', () => {
    const s = new MemStorage();
    s.setItem('fse-views', '{not json');
    const store = new ViewStateStore(s);
    assert.deepEqual(store.all(), {});
    store.put('x', view('a.mp4'));
    assert.ok(store.get('x'));
  });

  it('evicts the least recently used beyond the cap', () => {
    const store = new ViewStateStore(new MemStorage());
    for (let i = 0; i <= MAX_VIEW_STATES; i++) store.put(`id${i}`, view(`${i}.mp4`), i);
    assert.equal(Object.keys(store.all()).length, MAX_VIEW_STATES);
    assert.equal(store.get('id0'), null);
    assert.ok(store.get(`id${MAX_VIEW_STATES}`));
  });

  it('prunes files that are gone, listing each folder once', async () => {
    const store = new ViewStateStore(new MemStorage());
    const keep = fileKey('d', media('a.mp4'));
    const moved = fileKey('d', media('b.mp4'));
    const keepRoot = fileKey('', media('r.mp4'));
    store.put(fileId(keep), view(keep));
    store.put(fileId(moved), view(moved));
    store.put(fileId(keepRoot), view(keepRoot));
    const p = provider({ d: [media('a.mp4')], '': [media('r.mp4')] });
    const removed = await store.prune(p);
    assert.deepEqual(removed, [fileId(moved)]);
    assert.deepEqual(Object.keys(store.all()).sort(), [fileId(keep), fileId(keepRoot)].sort());
    assert.deepEqual(p.calls.sort(), ['', 'd']);
  });

  it('drops all states of a removed folder but keeps them when the server fails', async () => {
    const store = new ViewStateStore(new MemStorage());
    const gone = fileKey('gone', media('a.mp4'));
    const down = fileKey('down', media('a.mp4'));
    store.put(fileId(gone), view(gone));
    store.put(fileId(down), view(down));
    await store.prune(provider({ down: 500 }));
    assert.deepEqual(Object.keys(store.all()), [fileId(down)]);
  });
});
