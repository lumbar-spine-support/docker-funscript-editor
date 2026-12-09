import fs from 'node:fs/promises';
import path from 'node:path';

export class PathError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'PathError';
  }
}

/** Normalize a client-supplied relative path (`a/b/c.mp4`) — never absolute, no `..`. */
export function normalizeRel(rel: unknown): string {
  if (rel === undefined || rel === null || rel === '') return '';
  if (typeof rel !== 'string') throw new PathError('path must be a string');
  if (rel.includes('\0')) throw new PathError('invalid path');
  const parts = rel.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new PathError('path traversal is not allowed', 403);
  return parts.join('/');
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve a relative path inside `root`, following symlinks, and verify the real
 * location stays inside the (real) root. For paths that don't exist yet (new files)
 * the parent directory is checked instead.
 */
export async function resolveInside(root: string, rel: unknown, opts: { mustExist?: boolean } = {}): Promise<string> {
  const clean = normalizeRel(rel);
  const realRoot = await fs.realpath(root);
  const target = path.join(realRoot, clean);
  try {
    const real = await fs.realpath(target);
    if (!isInside(realRoot, real)) throw new PathError('path escapes media root', 403);
    return real;
  } catch (err) {
    if (err instanceof PathError) throw err;
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || opts.mustExist !== false) {
      throw new PathError('not found', 404);
    }
    const parent = await fs.realpath(path.dirname(target)).catch(() => {
      throw new PathError('parent directory not found', 404);
    });
    if (!isInside(realRoot, parent)) throw new PathError('path escapes media root', 403);
    return path.join(parent, path.basename(target));
  }
}

/** Relative (posix) path of `abs` below `root`. */
export function toRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}
