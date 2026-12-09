# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Self-hosted, web-based multi-track funscript editor (TypeScript monorepo, npm workspaces) with live Intiface/Buttplug testing, shipped as a Docker image.

## Commands

Requires Node 22 and ffmpeg (waveforms). If the host has no Node, use the dev container (`.devcontainer/`) or a throwaway container, e.g.
`docker run --rm --user "$(id -u):$(id -g)" --security-opt label=disable -v "$PWD:/w" -w /w -e npm_config_cache=/tmp/npm node:22 npm test`.

```sh
npm ci
npm run dev          # watch client (esbuild) + SCSS, run server via tsx watch on :8080 with MEDIA_ROOT=./sample-media
npm run typecheck    # tsc --noEmit over packages, apps, test (strict, noUncheckedIndexedAccess)
npm test             # node:test via tsx, all test/**/*.test.ts
node --import tsx --test test/funscript-core/project.test.ts   # single file
node --import tsx --test --test-name-pattern="pastePoints" "test/**/*.test.ts"   # single test by name
npm run build && npm start   # dist/public (client) + dist/server.js
docker build -t fse .
```

Test fixtures live in `test/fixtures/media` and are tracked with Git LFS (`.gitattributes`); `test/fixtures/generate-vr180.sh` regenerates the VR180 ones. Point the dev server at them with `MEDIA_ROOT=test/fixtures/media npm run dev`.

There is no linter. CI (`.github/workflows/ci.yml`) runs typecheck, tests, build, and a Docker build + smoke test (`/api/health`, `/api/browse`).

Commits must follow Conventional Commits: release-please opens a release PR on `main`; merging it publishes a multi-arch image to ghcr.io. `feat:`/`fix:` drive the version bump and changelog.

## Architecture

Packages (imported as `@fse/*`, source-only, resolved by the bundler; `.ts` extensions in imports are required):

- **`packages/funscript-core`** — all editing logic, no DOM. `FunscriptProject` = one media file + all its attributed funscripts (tracks). Every mutation goes through an undoable `Command` in `History` (`ActionsPatchCommand`, `SetValueCommand`, `CompositeCommand`); multi-track ops are one undo step. Points are identified by their `at` (unique per track). `Selection` is track id → set of `at`. Also: attribution (file-name grouping), snapping/grid, PCHIP clean, velocity colours, chapters.
- **`packages/haptics`** — `ButtplugManager` (Intiface connection, devices, per-feature track assignment stored in localStorage by track *suffix*) and `HapticSync` (driven per animation frame from the editor clock).
- **`packages/editor-ui`** — framework-free DOM widgets (hyperscript `h()` in `util/dom.ts`, Bootstrap 5 + bootstrap-icons). `FunscriptEditor` (`editor.ts`) is the state hub: project, selection, media clock, viewport, settings, haptics, clipboard; widgets are thin views that call into it and listen to its `Emitter` events (`project`, `change`, `tracks`, `redraw`, …). Storage is abstracted by `FileProvider` so the UI can be embedded elsewhere (planned: the HAPPY jellyfin haptic player).
- **`packages/server`** — Fastify REST API (`/api/patterns` custom pattern catalogue, `/api/browse`, with `recursive=1` for the flattened file-browser view, `/api/trickplay` describing `<video>.trickplay/<width> - <cols>x<rows>/<n>.jpg` (images served by `/api/media`), `/api/media` with Range, `/api/peaks` (`FSE2` format: ffmpeg decodes as stereo, the file holds the mix plus left/right only when the channels differ; bump `PEAKS_CACHE_VERSION` on format changes; the client's `parseAudioPeaks` still reads the old mono `FSEP`), `/api/mediainfo` + `/api/cover` (title/artist/duration and a JPEG thumbnail from embedded art or a video frame, ffmpeg-extracted into `CACHE_DIR/mediainfo`, max 2 ffmpeg runs at once; the file browser's details toggle loads them lazily per visible tile), `GET/PUT/DELETE /api/funscript`), path sandboxing to `MEDIA_ROOT` (`paths.ts`), ffmpeg peaks cache in `CACHE_DIR`, optional basic auth, `.bak` backups.
- **`apps/web`** — the standalone app: wires widgets together (`main.ts`), dockview layout (`layout.ts`), `HttpFileProvider`.

Key cross-cutting behaviour:

- **No project file.** Everything round-trips through `<media base><delimiter><suffix>.funscript` files next to the media. The suffix is everything between the media base name and `.funscript` (dots allowed, e.g. `vibrator.cock`); the longest matching media base wins. Delimiter is a user setting (default `.`) passed to both `groupByMedia` (server, `?delimiter=`) and `FunscriptProject`. Chapters are merged across tracks on load and written into every track's metadata on save.
- **Saving** uses `FunscriptProject.savePlan()`: compares canonical serialization against the on-disk baseline captured at load, so untouched files are never rewritten; renamed/removed tracks become deletes. Chapters and metadata only live inside funscripts: metadata edited while a project has no track goes to `looseMetadata` (inherited by the first track), and `FunscriptEditor.save()` calls `ensureTrackForUnsavedData()` to auto-create the default (no-suffix) funscript so such edits are never dropped. New state of that kind must be included in `needsDefaultTrack`.
- **View memory** (`editor-ui/src/view-state.ts`): `fileId` hashes `fileKey` (media path, or `<base>.funscript` without media) to an 11-char base64url id (pure JS: `crypto.subtle` is missing on plain HTTP). `ViewStateStore` keeps zoom / scroll / playhead per id in localStorage (`fse-views`, value includes the path); `FunscriptEditor` saves on viewport/seek/pause changes and restores in `open()`. `apps/web/main.ts` mirrors the open file into `#f=<id>` and reopens it on load (unknown or moved → start page). `prune()` (app start, `FileBrowser.refresh()`, i.e. Refresh button and after saves) lists each remembered folder and drops ids no longer present; a 404 folder drops all of its ids, other errors keep them (`listDir` errors carry `status`).
- **Crash recovery** (`editor-ui/src/recovery.ts`): `FunscriptEditor` snapshots the dirty project (`FunscriptProject.snapshot()`, all tracks serialized) into IndexedDB per `fileId` 2 s after the last change, flushed when the page is hidden; clean state (after save) deletes it, and so does choosing Discard in the unsaved-changes dialog. `open()` offers a snapshot that still differs from disk; `FunscriptProject.recover()` loads it with the on-disk files as save baseline and marks it unsaved.
- **Timeline** (`editor-ui/src/timeline/`): one `CanvasRow` per row (ruler, Jellyfin trickplay thumbnails, waveform, chapters, one `TrackRow` per funscript) sharing the editor `Viewport`; `Timeline` runs a single rAF render loop that only redraws when invalidated or playing.
- **Media**: `MediaController` owns the single media element that is the editor clock. Video uses Video.js v10 custom elements (`video-player` + `video-compat-skin`). Never move/re-insert a Video.js element: on reconnect its popups get duplicate controllers that close each other (volume slider vanishes). Instead `mountVideo()` builds a fresh player around the same `<video>` on every mount; `VideoPanel` uses a tiny custom element (`fse-video-slot`) to detect when dockview re-parents the tile. While the tile is hidden the bare `<video>` lives in a hidden holder. The skin's shadow DOM is post-processed in `media.ts`: unwanted controls are removed, skin hotkeys that collide with editor shortcuts are deleted (keys behave the same whether the player or the page has focus), and seek-button seconds are synced from settings.
- **VR180**: detected from the media file name (`parseVrFormat` in `funscript-core/src/vr.ts`, same token rules as HAPPY). `MediaController.mountVideo()` then lays a WebGL2 `VrView` (`vr-view.ts`, mouse drag / wheel / pinch; no gyro, no extra controls) over the invisible `<video>` inside the skin, hides the skin's poster (it would catch the first drag as click-to-play), and swallows the `pointerup` of drags so the skin's tap gesture only sees taps. The camera survives player rebuilds and resets per media. `TrickplayRow` reprojects VR thumbnails on the CPU (`vrProjectionMap` + `vrReproject`) with the default camera.
- **Patterns**: generation is pure in `funscript-core/src/patterns.ts` (anchor = first point and an extreme; key points win grid collisions). `FunscriptEditor` keeps a *pattern session* for the last insert: while its command is on top of `History` (`peek()`) and exactly its points are selected, `setPatternConfig()` undoes and re-inserts it (one undo step). Custom patterns live server-side (`/api/patterns` → `CACHE_DIR/patterns.json`); the tile is `pattern-panel.ts` with its own point editor `pattern-canvas.ts`.
- **Edit lock** (`editLocked` setting, Ctrl+L): `FunscriptEditor` refuses every edit while locked (`canEdit()` guard on each mutating method), so new edit paths should go through the editor; rows that call `project` directly (chapters, metadata) check `editor.locked` themselves.
- **Keyboard**: one global `keydown` handler (`shortcuts.ts`); the `SHORTCUTS` table there is also the source of the in-app reference dialog, so update both together (and the README highlights).
- **Settings** (`settings.ts`) persist in localStorage (`fse-settings`); the dock layout persists separately (`fse-layout-v1`). Panel visibility is a setting; closing a dock tab by the user writes it back to settings via `Layout`'s `onUserClose`.
- **Styles / themes**: `packages/editor-ui/scss` imported by `apps/web/scss/app.scss`; compiled by sass, not esbuild. Same model as HAPPY: `_theme.scss` holds one palette map per theme, emitted as `--fse-*` custom properties on `:root[data-fse-theme=<id>]` (OLED is the `:root` default; missing keys fall back to it); `_bridge.scss` (after Bootstrap) points Bootstrap's root vars and the colours Sass baked in from `$primary` (btn-primary, focus rings, checks/switches, range) at the tokens. Never write literal colours in `_editor.scss`/`app.scss`: add a token. Canvas colours are `--fse-canvas-*` tokens read into `COLORS` (`timeline/theme.ts`) by `refreshCanvasColors()`. `applyTheme()` (`src/theme.ts`, `theme` setting, applied by `FunscriptEditor` before redraw) sets `data-fse-theme` + `data-bs-theme`; `index.html` applies the saved theme before first paint. A new theme = palette in `$fse-themes` + entry in `THEMES` + the `modes` map in `index.html` (`test/editor-ui/theme.test.ts` checks they agree).

## Docker / deployment

Runtime image starts as root only to chown `/cache`, then drops to `PUID:PGID` (default 1000:1000; Unraid needs 99:100) via `docker-entrypoint.sh` + `setpriv`. `/media` is never chowned and must be writable by that user. Env vars are documented in the README (`MEDIA_ROOT`, `CACHE_DIR`, `PORT`, `AUTH_USER`/`AUTH_PASS`, `BACKUPS`, `FFMPEG_PATH`, `LOG_LEVEL`, `PUID`/`PGID`).

Logging: Fastify's per-request logs are off (`LogController`); `app.ts` writes one line per request in an `onResponse` hook (4xx warn with the error message, media/static/health and routine 404s/202s at debug). Long-running work logs its own start/end (see `PeaksCache`). `/api/peaks` answers `202` + `Retry-After` while extraction continues in the background (the client polls) and remembers failures per file version, so a broken file is not re-extracted on every poll.
