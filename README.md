# docker-funscript-editor

Self-hosted, web-based multi-track **funscript editor**. Point it at a media folder on your NAS, open a video or audio file and edit all of its funscripts side by side above the audio waveform — with live testing on your toys through **Intiface Central**.

- One shared timeline: waveform, chapters and any number of funscript tracks, one playhead (drag the waveform row's bottom edge to resize it, double-click to reset)
- Waveform of the audio mix; for stereo media the legend in the waveform row's label adds the left (blue) and right (red) channel as separate lanes
- Files are attributed by name: `movie.mp4` ↔ `movie.funscript`, `movie.roll.funscript`, `movie.vibrator.cock.funscript`, … — no project files, everything lives in the funscripts
- File browser with folders, or flattened to list all media in sub-folders; optional details view with cover thumbnail, title, artist, media type and duration (read with ffmpeg and cached)
- The open file is kept in the URL (`#f=<id>`, a hash of its path): a page reload reopens it with the same zoom, scroll position and playhead, and switching between files restores each file's view. Views are remembered per browser (localStorage) and forgotten once the file is moved or deleted
- Unsaved work is snapshotted in the browser (IndexedDB) a moment after each edit: if the tab is closed or crashes before saving, opening the file again offers to restore it
- Insert / box-select / drag points with grid snapping (KiCad-style X grid, Y grid 1/5/10/25), undo/redo
- Pattern tile: insert sine/cosine, rectangle, sawtooth or saved custom patterns at the selected point (<kbd>Ctrl+Shift+V</kbd> or right-click), repeated N times; while the inserted points stay selected, changing the settings re-shapes them live. Save any selection as a custom pattern (shared via the server, `CACHE_DIR/patterns.json`)
- PCHIP "clean" of a selection that keeps slopes consistent with neighbouring sections
- Chapters stored in `metadata.chapters` (OFS format) of every funscript
- Metadata editor, velocity colouring, area fill, follow-playback
- Video via Video.js 10 in a dockable tile; all panels can be docked, tabbed or hidden
- Jellyfin trickplay thumbnails (`<video>.trickplay/` saved next to the media) above the waveform, clickable to seek; set the interval in Settings if it differs from Jellyfin's 10 s
- VR180 video (detected from the file name like HAPPY: `_180_LR` / `_180_SBS` / `_180_3DH` / `VR180` side-by-side, `_180_TB` / `_180_OU` / `_180_3DV` top-bottom) is shown as a flat view of the left eye: drag to look around, mouse wheel to zoom. Trickplay thumbnails of VR180 video get the same projection
- Assign each feature of each Intiface device to a track and test while playing
- Themes: OLED black (default) or Light, switchable in Settings; desktop first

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

## Keyboard

Press <kbd>?</kbd> (or the keyboard icon) in the app for the full list. Highlights: <kbd>Space</kbd>/<kbd>K</kbd> play/pause, <kbd>J</kbd>/<kbd>L</kbd> jump back/forward (distance set in Settings), <kbd>Home</kbd>/<kbd>End</kbd> go to start/end, <kbd>Shift+Home</kbd>/<kbd>Shift+End</kbd> previous/next chapter, <kbd>PgUp</kbd>/<kbd>PgDn</kbd> Y grid (with <kbd>Shift</kbd>: X grid), <kbd>Ctrl+S</kbd> save, <kbd>Ctrl+Z</kbd>/<kbd>Ctrl+Y</kbd> undo/redo, <kbd>Del</kbd> delete points, <kbd>Ctrl+Click</kbd> remove a point from the selection (<kbd>Ctrl</kbd>+drag: a box), <kbd>↑</kbd>/<kbd>↓</kbd> select previous/next funscript (the first click into a funscript only selects it), <kbd>0</kbd>–<kbd>9</kbd> insert a point at the playhead at 0–90 % (<kbd>Shift</kbd>: 100 %), <kbd>Ctrl+C</kbd>/<kbd>Ctrl+V</kbd> copy/paste (repeat paste to loop a pattern), <kbd>Ctrl+Shift+V</kbd> insert pattern, <kbd>Shift+J</kbd>/<kbd>Shift+L</kbd> slower/faster playback, <kbd>Ctrl+O</kbd> file browser, <kbd>Ctrl+Alt+N</kbd> new funscript, <kbd>Ctrl+Alt+D</kbd> copy funscript, <kbd>Ctrl+L</kbd> lock editing (clicks only seek), <kbd>Ctrl+Shift+F</kbd> fill between two selected points on the X grid, <kbd>C</kbd> clean, <kbd>I</kbd> invert, <kbd>S</kbd> snap, <kbd>A</kbd> time alignment while dragging (to the point's original time or to points of other funscripts), <kbd>F</kbd> follow, <kbd>Ctrl+Wheel</kbd> zoom.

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

The UI is intentionally thin: every edit is a call into `FunscriptProject` from `funscript-core`. `editor-ui` depends only on an injected `FileProvider`, so a host such as [HAPPY](https://github.com/lumbar-spine-support/jellyfin-haptic-player) can embed the editor with its own storage backend.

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

Commits follow [Conventional Commits](https://www.conventionalcommits.org/); release-please opens a release PR on `main`, and merging it publishes a multi-arch image to `ghcr.io`.

## License

GPL-3.0-or-later. The OLED Bootstrap theme and the Intiface client are adapted from HAPPY (jellyfin-haptic-player), also GPL-3.0-or-later.
