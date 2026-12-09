import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp, parseFfmetadata, parseProbe, PeakAccumulator, PEAKS_HEADER, type BrowseResponse, type MediaInfoResponse, type ServerConfig, type TrickplayResponse } from '@fse/server';

let tmp: string;
let media: string;
let app: FastifyInstance;

function config(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    mediaRoot: media,
    cacheDir: path.join(tmp, 'cache'),
    publicDir: null,
    host: '127.0.0.1',
    port: 0,
    ffmpegPath: path.join(tmp, 'fake-ffmpeg.sh'),
    auth: null,
    backups: true,
    ...overrides,
  };
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fse-'));
  media = path.join(tmp, 'media');
  await fs.mkdir(path.join(media, 'sub'), { recursive: true });
  await fs.writeFile(path.join(media, 'clip.mp4'), Buffer.alloc(1000, 7));
  await fs.writeFile(path.join(media, 'clip.funscript'), '{"actions":[{"at":0,"pos":0}]}');
  await fs.writeFile(path.join(media, 'clip.roll.funscript'), '{"actions":[]}');
  await fs.writeFile(path.join(media, '.hidden.mp4'), '');
  await fs.writeFile(path.join(tmp, 'secret.funscript'), '{"actions":[]}');
  await fs.symlink(tmp, path.join(media, 'escape'));
  // fake ffmpeg: emit 64 stereo frames of s16le PCM: 32 × (L +256, R +256), 32 × (L -512, R +512)
  await fs.writeFile(
    path.join(tmp, 'fake-ffmpeg.sh'),
    `#!/bin/sh\ni=0; while [ $i -lt 32 ]; do printf '\\000\\001\\000\\001'; i=$((i+1)); done; i=0; while [ $i -lt 32 ]; do printf '\\000\\376\\000\\002'; i=$((i+1)); done\n`,
    { mode: 0o755 },
  );
  app = await buildApp(config());
});

after(async () => {
  // `before` is skipped when running with --test-name-pattern that matches nothing here
  await app?.close();
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('server', () => {
  it('browses directories and groups funscripts', async () => {
    const res = await app.inject('/api/browse');
    assert.equal(res.statusCode, 200);
    const body = res.json<BrowseResponse>();
    assert.deepEqual(body.dirs, ['escape', 'sub']);
    assert.equal(body.media.length, 1);
    assert.equal(body.media[0]!.media, 'clip.mp4');
    assert.equal(body.media[0]!.size, 1000);
    assert.deepEqual(body.media[0]!.scripts.map((s) => s.suffix), ['', 'roll']);
  });

  it('browses recursively (flattened) without leaving the media root', async () => {
    await fs.mkdir(path.join(media, 'sub', 'deep', '.hidden'), { recursive: true });
    await fs.writeFile(path.join(media, 'sub', 'deep', 'other.mp4'), Buffer.alloc(10));
    await fs.writeFile(path.join(media, 'sub', 'deep', 'other.vibrator.cock.funscript'), '{"actions":[]}');
    await fs.writeFile(path.join(media, 'sub', 'deep', '.hidden', 'x.mp4'), '');
    await fs.symlink(path.join(media, 'sub'), path.join(media, 'sub', 'deep', 'loop'));
    const res = await app.inject('/api/browse?recursive=1');
    assert.equal(res.statusCode, 200);
    const body = res.json<BrowseResponse>();
    assert.deepEqual(body.dirs, []);
    assert.deepEqual(body.media.map((m) => [m.dir, m.media]), [['', 'clip.mp4'], ['sub/deep', 'other.mp4']]);
    assert.deepEqual(body.media[1]!.scripts.map((s) => s.suffix), ['vibrator.cock']);
    const sub = (await app.inject('/api/browse?path=sub&recursive=1')).json<BrowseResponse>();
    assert.deepEqual(sub.media.map((m) => m.dir), ['sub/deep']);
    await fs.rm(path.join(media, 'sub', 'deep'), { recursive: true, force: true });
  });

  it('describes Jellyfin trickplay folders and hides them from browsing', async () => {
    const tp = path.join(media, 'clip.trickplay');
    await fs.mkdir(path.join(tp, '320 - 10x10'), { recursive: true });
    await fs.mkdir(path.join(tp, '160 - 5x5'), { recursive: true });
    await fs.mkdir(path.join(tp, 'junk'), { recursive: true });
    for (const f of ['0.jpg', '1.jpg', '3.jpg']) await fs.writeFile(path.join(tp, '320 - 10x10', f), '');
    await fs.writeFile(path.join(tp, '160 - 5x5', '0.jpg'), '');
    const res = await app.inject('/api/trickplay?path=clip.mp4');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json<TrickplayResponse>().resolutions, [
      { dir: 'clip.trickplay/160 - 5x5', width: 160, tileWidth: 5, tileHeight: 5, tiles: 1 },
      // 3.jpg is not contiguous with 0..1, so only two tiles count
      { dir: 'clip.trickplay/320 - 10x10', width: 320, tileWidth: 10, tileHeight: 10, tiles: 2 },
    ]);
    const img = await app.inject(`/api/media?path=${encodeURIComponent('clip.trickplay/320 - 10x10/1.jpg')}`);
    assert.equal(img.statusCode, 200);
    assert.equal((await app.inject('/api/trickplay?path=sub%2Fnone.mp4')).statusCode, 404);
    assert.equal((await app.inject('/api/trickplay?path=..%2Fx.mp4')).statusCode, 403);
    assert.ok(!(await app.inject('/api/browse')).json<BrowseResponse>().dirs.includes('clip.trickplay'));
    await fs.rm(tp, { recursive: true, force: true });
  });

  it('stores the custom pattern catalogue in the cache dir and validates it', async () => {
    assert.deepEqual((await app.inject('/api/patterns')).json(), { patterns: [] });
    const patterns = [{ name: 'pattern-1', points: [{ at: 0, pos: 10 }, { at: 250, pos: 90 }] }];
    const put = await app.inject({ method: 'PUT', url: '/api/patterns', payload: JSON.stringify({ patterns }), headers: { 'content-type': 'application/json' } });
    assert.equal(put.statusCode, 204);
    assert.deepEqual((await app.inject('/api/patterns')).json(), { patterns });
    const bad = [
      { patterns: [{ name: '', points: [] }] },
      { patterns: [{ name: 'a', points: [] }, { name: 'a', points: [] }] },
      { patterns: [{ name: 'a', points: [{ at: 'x', pos: 1 }] }] },
      { nope: true },
    ];
    for (const b of bad) {
      const res = await app.inject({ method: 'PUT', url: '/api/patterns', payload: JSON.stringify(b), headers: { 'content-type': 'application/json' } });
      assert.equal(res.statusCode, 400, JSON.stringify(b));
    }
    assert.deepEqual((await app.inject('/api/patterns')).json(), { patterns }, 'unchanged after bad writes');
  });

  it('blocks path traversal and symlink escapes', async () => {
    for (const p of ['../secret.funscript', 'sub/../../secret.funscript', 'escape/secret.funscript']) {
      const res = await app.inject(`/api/funscript?path=${encodeURIComponent(p)}`);
      assert.equal(res.statusCode, 403, p);
    }
    assert.equal((await app.inject('/api/browse?path=escape')).statusCode, 403);
    assert.equal((await app.inject('/api/funscript?path=clip.mp4')).statusCode, 400);
    assert.equal((await app.inject('/api/funscript?path=missing.funscript')).statusCode, 404);
  });

  it('gzips funscripts but not media', async () => {
    const actions = Array.from({ length: 500 }, (_, i) => ({ at: i * 100, pos: i % 2 ? 100 : 0 }));
    await fs.writeFile(path.join(media, 'big.funscript'), JSON.stringify({ actions }));
    const res = await app.inject({ url: '/api/funscript?path=big.funscript', headers: { 'accept-encoding': 'gzip' } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    const { gunzipSync } = await import('node:zlib');
    assert.equal(JSON.parse(gunzipSync(res.rawPayload).toString()).actions.length, 500);
    const ranged = await app.inject({ url: '/api/media?path=clip.mp4', headers: { range: 'bytes=0-999', 'accept-encoding': 'gzip' } });
    assert.equal(ranged.statusCode, 206);
    assert.equal(ranged.headers['content-encoding'], undefined);
    await fs.rm(path.join(media, 'big.funscript'));
  });

  it('streams media with range requests', async () => {
    const res = await app.inject({ url: '/api/media?path=clip.mp4', headers: { range: 'bytes=10-19' } });
    assert.equal(res.statusCode, 206);
    assert.equal(res.headers['content-range'], 'bytes 10-19/1000');
    assert.equal(res.rawPayload.length, 10);
  });

  it('writes funscripts atomically with backup, and validates', async () => {
    const bad = await app.inject({ method: 'PUT', url: '/api/funscript?path=clip.funscript', payload: 'not json', headers: { 'content-type': 'text/plain' } });
    assert.equal(bad.statusCode, 422);
    const text = '{"actions":[{"at":5,"pos":50}]}\n';
    const res = await app.inject({ method: 'PUT', url: '/api/funscript?path=clip.funscript', payload: text, headers: { 'content-type': 'application/json' } });
    assert.equal(res.statusCode, 204);
    assert.equal(await fs.readFile(path.join(media, 'clip.funscript'), 'utf8'), text);
    assert.equal(await fs.readFile(path.join(media, 'clip.funscript.bak'), 'utf8'), '{"actions":[{"at":0,"pos":0}]}');
    const leftovers = (await fs.readdir(media)).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    // new file in subdirectory
    const created = await app.inject({ method: 'PUT', url: '/api/funscript?path=sub/new.funscript', payload: text, headers: { 'content-type': 'text/plain' } });
    assert.equal(created.statusCode, 204);
    assert.equal((await app.inject('/api/funscript?path=sub/new.funscript')).body, text);
  });

  it('deletes by moving to .bak', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/funscript?path=clip.roll.funscript' });
    assert.equal(res.statusCode, 204);
    await assert.rejects(fs.access(path.join(media, 'clip.roll.funscript')));
    await fs.access(path.join(media, 'clip.roll.funscript.bak'));
  });

  it('generates and caches peaks', async () => {
    const res = await app.inject('/api/peaks?path=clip.mp4');
    assert.equal(res.statusCode, 200);
    const buf = res.rawPayload;
    assert.equal(buf.toString('ascii', 0, 4), 'FSE2');
    assert.equal(buf.readUInt32LE(8), 2);
    assert.equal(buf.readUInt32LE(12), 3);
    // planar: mix, left, right
    assert.deepEqual([...new Int8Array(buf.buffer, buf.byteOffset + PEAKS_HEADER, 12)], [1, 1, 0, 0, 1, 1, -2, -2, 1, 1, 2, 2]);
    const cached = await fs.readdir(path.join(tmp, 'cache', 'peaks'));
    assert.equal(cached.length, 1);
  });

  it('answers 202 while a slow extraction runs in the background, then serves the peaks', async () => {
    // fake ffmpeg that takes a while: sleep, then emit 32 identical stereo frames (a mono source)
    const slow = path.join(tmp, 'slow-ffmpeg.sh');
    await fs.writeFile(slow, `#!/bin/sh\nsleep 1; i=0; while [ $i -lt 32 ]; do printf '\\000\\001\\000\\001'; i=$((i+1)); done\n`, { mode: 0o755 });
    await fs.writeFile(path.join(media, 'slow.mp4'), Buffer.alloc(10));
    const slowApp = await buildApp(config({ ffmpegPath: slow, cacheDir: path.join(tmp, 'cache-slow') }));
    try {
      const first = await slowApp.inject('/api/peaks?path=slow.mp4&wait=0');
      assert.equal(first.statusCode, 202);
      assert.equal(first.headers['retry-after'], '2');
      let res = first;
      for (let i = 0; i < 50 && res.statusCode === 202; i++) res = await slowApp.inject('/api/peaks?path=slow.mp4&wait=200');
      assert.equal(res.statusCode, 200);
      assert.equal(res.rawPayload.readUInt32LE(8), 1);
      // identical channels: only the mix is stored
      assert.equal(res.rawPayload.readUInt32LE(12), 1);
      assert.equal(res.rawPayload.length, PEAKS_HEADER + 2);
    } finally {
      await slowApp.close();
    }
  });

  it('reports why peaks failed and does not rerun ffmpeg for the same file', async () => {
    const counter = path.join(tmp, 'runs');
    const failing = path.join(tmp, 'failing-ffmpeg.sh');
    await fs.writeFile(failing, `#!/bin/sh\necho x >> '${counter}'\necho 'frame noise' >&2\necho "Stream map '0:a:0' matches no streams." >&2\nexit 1\n`, { mode: 0o755 });
    await fs.writeFile(path.join(media, 'silent.mp4'), Buffer.alloc(10));
    const failApp = await buildApp(config({ ffmpegPath: failing, cacheDir: path.join(tmp, 'cache-fail') }));
    try {
      for (let i = 0; i < 2; i++) {
        const res = await failApp.inject('/api/peaks?path=silent.mp4');
        assert.equal(res.statusCode, 422);
        assert.equal(res.json<{ error: string }>().error, 'the file has no audio track');
      }
      assert.equal((await fs.readFile(counter, 'utf8')).trim().split('\n').length, 1);
    } finally {
      await failApp.close();
    }
    const missing = await buildApp(config({ ffmpegPath: path.join(tmp, 'no-such-ffmpeg'), cacheDir: path.join(tmp, 'cache-missing') }));
    try {
      const res = await missing.inject('/api/peaks?path=silent.mp4');
      assert.equal(res.statusCode, 422);
      assert.match(res.json<{ error: string }>().error, /^ffmpeg not found/);
    } finally {
      await missing.close();
    }
  });

  it('reads media info and cover with ffmpeg and caches them', async () => {
    const counter = path.join(tmp, 'info-runs');
    const fake = path.join(tmp, 'info-ffmpeg.sh');
    await fs.writeFile(fake, [
      '#!/bin/sh',
      `echo x >> '${counter}'`,
      'case "$*" in',
      `  *ffmetadata*) printf ';FFMETADATA1\\ntitle=My \\\\= Title\\nartist=Band\\n'; printf 'Input #0\\n  Duration: 01:02:03.50, start: 0\\n  Stream #0:0: Video: h264, 1920x1080\\n' >&2 ;;`,
      '  *image2pipe*) printf JPEG ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    await fs.writeFile(path.join(media, 'tagged.mp4'), Buffer.alloc(10));
    const cacheDir = path.join(tmp, 'cache-info');
    const infoApp = await buildApp(config({ ffmpegPath: fake, cacheDir }));
    try {
      const res = await infoApp.inject('/api/mediainfo?path=tagged.mp4');
      assert.equal(res.statusCode, 200);
      const info = res.json<MediaInfoResponse>();
      assert.equal(info.title, 'My = Title');
      assert.equal(info.artist, 'Band');
      assert.equal(info.duration, 3723.5);
      assert.ok(info.cover);
      const cover = await infoApp.inject(`/api/cover?path=tagged.mp4&v=${info.cover}`);
      assert.equal(cover.statusCode, 200);
      assert.equal(cover.headers['content-type'], 'image/jpeg');
      assert.equal(cover.body, 'JPEG');
      assert.equal((await fs.readFile(counter, 'utf8')).trim().split('\n').length, 2);
    } finally {
      await infoApp.close();
    }
    // a new process reads the disk cache instead of running ffmpeg again
    const again = await buildApp(config({ ffmpegPath: fake, cacheDir }));
    try {
      assert.equal((await again.inject('/api/mediainfo?path=tagged.mp4')).json<MediaInfoResponse>().title, 'My = Title');
      assert.equal((await again.inject('/api/cover?path=tagged.mp4')).body, 'JPEG');
      assert.equal((await fs.readFile(counter, 'utf8')).trim().split('\n').length, 2);
      assert.equal((await again.inject('/api/mediainfo?path=../secret.funscript')).statusCode, 403);
    } finally {
      await again.close();
    }
  });

  it('requires basic auth when configured', async () => {
    const secured = await buildApp(config({ auth: { user: 'u', pass: 'p' } }));
    assert.equal((await secured.inject('/api/health')).statusCode, 401);
    const ok = await secured.inject({ url: '/api/health', headers: { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` } });
    assert.equal(ok.statusCode, 200);
    await secured.close();
  });
});

describe('PeakAccumulator', () => {
  it('handles odd chunk boundaries', () => {
    const acc = new PeakAccumulator(1);
    const pcm = Buffer.alloc(64 * 2);
    for (let i = 0; i < 64; i++) pcm.writeInt16LE(i < 32 ? 1000 : -30000, i * 2);
    acc.push(pcm.subarray(0, 3));
    acc.push(pcm.subarray(3, 101));
    acc.push(pcm.subarray(101));
    const out = acc.finish();
    assert.deepEqual([...new Int8Array(out.buffer, out.byteOffset + PEAKS_HEADER, 4)], [3, 3, -118, -118]);
  });

  it('splits interleaved stereo into mix, left and right across odd chunk boundaries', () => {
    const acc = new PeakAccumulator(2);
    const pcm = Buffer.alloc(32 * 4);
    for (let i = 0; i < 32; i++) {
      pcm.writeInt16LE(i === 5 ? 20000 : 1000, i * 4);
      pcm.writeInt16LE(i === 9 ? -30000 : -1000, i * 4 + 2);
    }
    for (const [a, b] of [[0, 3], [3, 7], [7, 70], [70, 128]] as const) acc.push(pcm.subarray(a, b));
    const out = acc.finish();
    assert.equal(out.readUInt32LE(8), 1);
    assert.equal(out.readUInt32LE(12), 3);
    // mix (L+R)/2: min (1000-30000)/2 = -14500, max (20000-1000)/2 = 9500
    assert.deepEqual([...new Int8Array(out.buffer, out.byteOffset + PEAKS_HEADER, 6)], [-14500 >> 8, 9500 >> 8, 1000 >> 8, 20000 >> 8, -30000 >> 8, -1000 >> 8]);
  });
});

describe('media info parsing', () => {
  it('parses ffmetadata escapes and stops at stream sections', () => {
    const tags = parseFfmetadata(';FFMETADATA1\nTITLE=a\\=b\\;c\nartist=line\\\nnext\n[CHAPTER]\ntitle=chapter\n');
    assert.equal(tags.get('title'), 'a=b;c');
    assert.equal(tags.get('artist'), 'line\nnext');
  });

  it('finds duration, embedded cover art and video streams', () => {
    const audio = parseProbe(';FFMETADATA1\nalbum_artist=AA\n', [
      '  Duration: 00:03:05.25, start: 0.025056, bitrate: 83 kb/s',
      '  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, mono',
      '  Stream #0:1: Video: mjpeg (Baseline), 320x240, 90k tbn (attached pic)',
    ].join('\n'));
    assert.deepEqual(audio, { title: null, artist: 'AA', duration: 185.25, attachedPic: 1, hasVideo: false });
    const video = parseProbe('', '  Duration: N/A\n  Stream #0:0[0x1](und): Video: h264, 1920x1080\n');
    assert.deepEqual(video, { title: null, artist: null, duration: null, attachedPic: null, hasVideo: true });
  });
});
