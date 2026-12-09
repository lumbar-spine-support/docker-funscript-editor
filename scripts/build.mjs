// Build the client bundle and/or the server bundle with esbuild.
// Usage: node scripts/build.mjs [client|server|all] [--watch] [--dev]
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--')) ?? 'all';
const watch = args.includes('--watch');
const dev = args.includes('--dev') || watch;

/** @type {esbuild.BuildOptions} */
const client = {
  entryPoints: { app: path.join(root, 'apps/web/src/main.ts') },
  outdir: path.join(out, 'public/js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022', 'chrome110', 'firefox115', 'safari16'],
  sourcemap: true,
  minify: !dev,
  splitting: false,
  conditions: dev ? ['development'] : [],
  define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
  logLevel: 'info',
  loader: { '.html': 'text', '.css': 'text' },
};

/** @type {esbuild.BuildOptions} */
const server = {
  entryPoints: [path.join(root, 'packages/server/src/main.ts')],
  outfile: path.join(out, 'server.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  // runtime deps installed in the image; workspace packages are bundled
  external: ['fastify', '@fastify/static'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
};

/**
 * dockview-core's ESM build ships without CSS; its stylesheet only exists as an injected
 * string inside the UMD bundle. Extract it once into dist/public/css/dockview.css.
 */
async function extractDockviewCss() {
  const umd = await readFile(path.join(root, 'node_modules/dockview-core/dist/dockview-core.js'), 'utf8');
  const m = umd.match(/s\.textContent = ("(?:[^"\\]|\\.)*");/);
  if (!m) throw new Error('Could not extract dockview CSS');
  await mkdir(path.join(out, 'public/css'), { recursive: true });
  await writeFile(path.join(out, 'public/css/dockview.css'), JSON.parse(m[1]));
}

async function copyStatic() {
  await mkdir(path.join(out, 'public/vendor'), { recursive: true });
  await extractDockviewCss();
  await cp(path.join(root, 'apps/web/public'), path.join(out, 'public'), { recursive: true });
  await cp(path.join(root, 'node_modules/bootstrap-icons/font'), path.join(out, 'public/vendor/bootstrap-icons'), { recursive: true });
}

async function run(opts) {
  if (watch) {
    const ctx = await esbuild.context(opts);
    await ctx.watch();
  } else {
    await esbuild.build(opts);
  }
}

if (target === 'client' || target === 'all') {
  await copyStatic();
  await run(client);
}
if (target === 'server' || target === 'all') await run(server);
