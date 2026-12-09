// Development: watch client JS + SCSS and run the server with tsx in watch mode.
// MEDIA_ROOT defaults to ./sample-media, CACHE_DIR to ./.cache
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = {
  ...process.env,
  MEDIA_ROOT: process.env.MEDIA_ROOT ?? path.join(root, 'sample-media'),
  CACHE_DIR: process.env.CACHE_DIR ?? path.join(root, '.cache'),
  PUBLIC_DIR: path.join(root, 'dist/public'),
  PORT: process.env.PORT ?? '8080',
};
mkdirSync(env.MEDIA_ROOT, { recursive: true });

const procs = [
  ['node', ['scripts/build.mjs', 'client', '--watch']],
  ['npx', ['sass', '--watch', 'apps/web/scss/app.scss:dist/public/css/app.css', '--load-path=node_modules', '--quiet-deps', '--silence-deprecation=import,global-builtin,color-functions,if-function']],
  ['npx', ['tsx', 'watch', 'packages/server/src/main.ts']],
].map(([cmd, args]) => spawn(cmd, args, { cwd: root, env, stdio: 'inherit' }));

const stop = () => {
  for (const p of procs) p.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
