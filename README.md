# docker-funscript-editor

Self-hosted, web-based multi-track **funscript editor**. Point it at a media folder on your NAS, open a video or audio file and edit all of its funscripts side by side above the audio waveform — with live testing on your toys through **Intiface Central**.

<img width="2560" height="1273" alt="Preview" src="https://github.com/user-attachments/assets/f64ccdd9-3d87-4ff0-a643-eeae74b09457" />

## Run with Docker

```sh
docker run -d --name funscript-editor \
  -p 8080:8080 \
  -v /path/to/media:/media \
  -v funscript-editor-cache:/cache \
  -e PUID=1000 -e PGID=1000 \
  ghcr.io/lumbar-spine-support/docker-funscript-editor:latest
```

Open <http://localhost:8080>. For Intiface Central running on another machine, enter its address (e.g. `ws://192.168.1.20:12345`) in **Settings → Intiface Central**. The browser connects directly to Intiface, so the address must be reachable from the browser, not the container.

| Variable | Default | Description |
| --- | --- | --- |
| `MEDIA_ROOT` | `/media` | Folder with media + funscripts (read/write) |
| `CACHE_DIR` | `/cache` | Waveform peak, media info and cover cache |
| `PORT` | `8080` | HTTP port |
| `AUTH_USER` / `AUTH_PASS` | – | Enable HTTP basic auth when both are set |
| `BACKUPS` | `true` | Keep `<file>.bak` before overwriting or deleting a funscript |
| `FFMPEG_PATH` | `ffmpeg` | ffmpeg binary used for waveform extraction, media info and cover thumbnails |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info` (API requests, waveform extraction, startup checks) or `debug` (also media streaming and cache hits) |
| `PUID` / `PGID` | `1000` / `1000` | User / group the server runs as. Must be able to write `/media`; `/cache` is chowned to it at start |

**Permissions:** the server needs write access to `/media` (saving funscripts) and `/cache` (waveforms). On **Unraid**, shares belong to `nobody:users`, so set `PUID=99` and `PGID=100`. The container starts as root only to fix `/cache` ownership and then drops to `PUID:PGID`; `/media` is never chowned. Alternatively run with `--user <uid>:<gid>` (then `/cache` must already be writable for that user).

## Keyboard Shortcuts

Press <kbd>?</kbd> (or the keyboard icon) in the app for the full list.

## Architecture

```
packages/
  funscript-core/  pure TS editing library (no DOM): parse/serialize, attribution, undo,
                   snapping, PCHIP clean, chapters, selection, save plans
  haptics/         buttplug v5 client (ported from HAPPY), feature→track assignment, playback sync
  editor-ui/       embeddable vanilla-TS widgets: timeline (canvas), file browser, metadata,
                   settings/Intiface panel, action bar; talks to storage via a FileProvider
  server/          Fastify: browse, Range media streaming, ffmpeg peaks, atomic funscript writes
apps/web/          standalone shell: dockview layout + HTTP FileProvider
```

## Development

Requires Node 22 and ffmpeg — or open the repo in the included **dev container** (VS Code: *Reopen in Container*), which has both and runs `npm ci` on creation. It uses the host's Docker daemon (docker-outside-of-docker), so `docker build .` works from inside; for bind mounts use host paths, e.g. `-v "$LOCAL_WORKSPACE_FOLDER/sample-media:/media"`.

```sh
npm ci
npm run dev        # watches client + scss, runs the server on :8080 with ./sample-media
npm test           # node:test + tsx
npm run typecheck
npm run build && npm start
MEDIA_ROOT=test/fixtures/media npm run dev   # try the VR180 fixtures
```

Test fixtures (`test/fixtures/media`) are stored in **Git LFS**: install `git-lfs` and run `git lfs install && git lfs pull` after cloning, otherwise the fixture test fails with a hint. Regenerate the VR180 fixtures with `test/fixtures/generate-vr180.sh`.

### Debugging in VS Code

`.vscode/launch.json` provides:

- **Full stack (server + Chrome)**: builds the client JS/SCSS once (no watchers), launches the server under the debugger with `./sample-media`, and opens a debuggable Chrome on <http://localhost:8080>. Breakpoints work in both `packages/server` and the browser-side TS (`editor-ui`, `funscript-core`, `haptics`, `apps/web`) via source maps. After editing code, restart the debug session (Ctrl+Shift+F5) to rebuild; for live rebuilds run the **watch: web** task separately.
- **Server (tsx)** / **Browser (Chrome)**: the two halves on their own.
- **Tests (all)** / **Tests (current file)**: node:test under the debugger.
- **Attach to Docker container (:9229)**: run the image with `-p 127.0.0.1:9229:9229` and the command `node --inspect=0.0.0.0:9229 dist/server.js`.

## License

GPL-3.0-or-later. The OLED Bootstrap theme and the Intiface client are adapted from HAPPY (jellyfin-haptic-player), also GPL-3.0-or-later.
