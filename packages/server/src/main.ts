import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { buildApp } from './app.ts';
import { configFromEnv } from './config.ts';
import { ffmpegVersion, permissionHint } from './peaks.ts';

const config = configFromEnv();
await fs.mkdir(config.cacheDir, { recursive: true }).catch(() => {});
const app = await buildApp(config, { logger: true });

// fail loudly but keep running: browsing and playback still work on read-only volumes
for (const [what, dir] of [['media root', config.mediaRoot], ['cache', config.cacheDir]] as const) {
  try {
    await fs.access(dir, constants.W_OK);
  } catch {
    app.log.warn(`${what} ${dir} is not writable${what === 'media root' ? ' (saving funscripts will fail)' : ''}. ${permissionHint()}`);
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

const ffmpeg = await ffmpegVersion(config.ffmpegPath);
if (ffmpeg) app.log.info(`waveforms: ${ffmpeg}`);
else app.log.warn(`ffmpeg not found or not runnable (FFMPEG_PATH=${config.ffmpegPath}): waveforms will be unavailable`);

await app.listen({ host: config.host, port: config.port });
app.log.info(`media root: ${config.mediaRoot}, cache: ${config.cacheDir}, auth: ${config.auth ? 'on' : 'off'}, backups: ${config.backups ? 'on' : 'off'}, log level: ${config.logLevel}`);
