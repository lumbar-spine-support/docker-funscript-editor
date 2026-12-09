import path from 'node:path';

export interface ServerConfig {
  /** Directory with media + funscripts (NAS mount). */
  mediaRoot: string;
  /** Directory for generated waveform peaks. */
  cacheDir: string;
  /** Static client files; null disables static serving (dev uses esbuild serve). */
  publicDir: string | null;
  host: string;
  port: number;
  ffmpegPath: string;
  auth: { user: string; pass: string } | null;
  /** Keep `<file>.bak` before overwriting / deleting a funscript. */
  backups: boolean;
  /** Log level: fatal, error, warn, info (default), debug, trace. */
  logLevel?: string;
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const user = env.AUTH_USER ?? '';
  const pass = env.AUTH_PASS ?? '';
  return {
    mediaRoot: path.resolve(env.MEDIA_ROOT ?? '/media'),
    cacheDir: path.resolve(env.CACHE_DIR ?? '/cache'),
    publicDir: env.PUBLIC_DIR === '' ? null : path.resolve(env.PUBLIC_DIR ?? path.join(process.cwd(), 'dist/public')),
    host: env.HOST ?? '0.0.0.0',
    port: Number(env.PORT ?? 8080),
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
    auth: user && pass ? { user, pass } : null,
    backups: (env.BACKUPS ?? 'true') !== 'false',
    logLevel: LOG_LEVELS.includes(env.LOG_LEVEL?.toLowerCase() ?? '') ? env.LOG_LEVEL!.toLowerCase() : 'info',
  };
}
