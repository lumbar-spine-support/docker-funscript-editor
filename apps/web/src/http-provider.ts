import type { DirListing, FileProvider, ListDirOptions, MediaInfo, SavedPattern, TrickplayInfo } from '@fse/editor-ui';
import type { BrowseResponse } from '@fse/server';

async function check(res: Response): Promise<Response> {
  if (res.ok) return res;
  let msg = `${res.status} ${res.statusText}`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) msg = body.error;
  } catch {
    /* not json */
  }
  throw Object.assign(new Error(msg), { status: res.status });
}

/** The client is newer than the server process (e.g. a dev server not restarted after an update). */
const OUTDATED_SERVER = 'the server does not support custom patterns yet; restart or update the server';

const q = (path: string) => `path=${encodeURIComponent(path)}`;

/** FileProvider backed by the bundled REST server. */
export class HttpFileProvider implements FileProvider {
  constructor(private readonly base = 'api') {}

  async listDir(dir: string, opts: ListDirOptions = {}): Promise<DirListing> {
    const delim = opts.suffixDelimiter !== undefined ? `&delimiter=${encodeURIComponent(opts.suffixDelimiter)}` : '';
    const rec = opts.recursive ? '&recursive=1' : '';
    const res = await check(await fetch(`${this.base}/browse?${q(dir)}${delim}${rec}`));
    return (await res.json()) as BrowseResponse;
  }

  mediaUrl(path: string): string {
    return `${this.base}/media?${q(path)}`;
  }

  async loadPeaks(path: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    // long extractions (large files) run in the background: the server answers 202 until done
    for (;;) {
      const res = await fetch(`${this.base}/peaks?${q(path)}`, { signal: signal ?? null });
      if (res.status === 404) return null;
      if (res.status !== 202) return (await check(res)).arrayBuffer(); // 422 throws with the reason
      const retry = Math.min(10, Math.max(1, Number(res.headers.get('Retry-After')) || 2));
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, retry * 1000);
        signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
      });
    }
  }

  async loadTrickplay(path: string, signal?: AbortSignal): Promise<TrickplayInfo | null> {
    const res = await fetch(`${this.base}/trickplay?${q(path)}`, { signal: signal ?? null });
    if (res.status === 404) return null;
    await check(res);
    return (await res.json()) as TrickplayInfo;
  }

  async loadMediaInfo(path: string, signal?: AbortSignal): Promise<MediaInfo | null> {
    const res = await fetch(`${this.base}/mediainfo?${q(path)}`, { signal: signal ?? null });
    if (res.status === 404 || res.status === 422) return null;
    await check(res);
    return (await res.json()) as MediaInfo;
  }

  coverUrl(path: string, version: string): string {
    return `${this.base}/cover?${q(path)}&v=${encodeURIComponent(version)}`;
  }

  async loadPatterns(): Promise<SavedPattern[]> {
    const res = await fetch(`${this.base}/patterns`, { cache: 'no-store' });
    if (res.status === 404) throw new Error(OUTDATED_SERVER);
    await check(res);
    return ((await res.json()) as { patterns: SavedPattern[] }).patterns;
  }

  async savePatterns(patterns: SavedPattern[]): Promise<void> {
    const res = await fetch(`${this.base}/patterns`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patterns }),
    });
    if (res.status === 404) throw new Error(OUTDATED_SERVER);
    await check(res);
  }

  async readText(path: string): Promise<string> {
    const res = await check(await fetch(`${this.base}/funscript?${q(path)}`, { cache: 'no-store' }));
    return res.text();
  }

  async writeText(path: string, text: string): Promise<void> {
    await check(await fetch(`${this.base}/funscript?${q(path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    }));
  }

  async deleteFile(path: string): Promise<void> {
    await check(await fetch(`${this.base}/funscript?${q(path)}`, { method: 'DELETE' }));
  }
}
