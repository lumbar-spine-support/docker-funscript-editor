# Changelog

## 1.16.0 (2026-12-03)


### Features

* stereo waveform with mix / left / right lanes and a channel legend

## 1.15.2 (2026-12-02)


### Bug Fixes

* **deps:** Bump @fastify/static from 10.1.12 to 11.0.0

## 1.15.1 (2026-11-27)


### Bug Fixes

* **deps:** Bump the npm-minor-patch group with 3 updates

## 1.15.0 (2026-11-21)


### Features

* align dragged points to other funscripts
* copy funscript action; add funscript moves to Ctrl+Alt+N
* fill between two selected points on the X grid
* time alignment also snaps dragged points to their original time

## 1.14.0 (2026-11-20)


### Features

* resizable waveform widget

## 1.13.1 (2026-11-17)


### Bug Fixes

* **deps:** Bump @fastify/compress from 8.3.1 to 9.3.0
* **deps:** Bump the npm-minor-patch group across 1 directory with 5 updates

## 1.13.0 (2026-11-13)


### Features

* **file-browser:** drop the funscript badges under media tiles


### Bug Fixes

* **timeline:** decide point handle visibility per point, not per view

## 1.12.0 (2026-11-12)


### Features

* **layout:** dock the pattern panel in the files/metadata tab group by default
* **timeline:** pulsing placeholder while the waveform is generated

## 1.11.0 (2026-11-10)


### Features

* **ui:** add theming with a Light theme alongside OLED

## 1.10.0 (2026-11-10)


### Features

* **editor:** recover unsaved work after a crash or closed tab
* **timeline:** show how many points are selected per track


### Bug Fixes

* **timeline:** stop ruler scrubbing when the pointer is cancelled


### Performance Improvements

* **server:** scan folders in parallel for the flattened file list

## 1.9.0 (2026-11-10)


### Features

* **edit:** invert selected points
* **edit:** number keys insert a point at the playhead


### Bug Fixes

* **haptics:** keep devices in sync while the tab is hidden
* **save:** keep edits made while saving unsaved


### Performance Improvements

* **server:** gzip API responses

## 1.8.0 (2026-11-09)


### Features

* **timeline:** first click into a funscript only selects it

## 1.7.1 (2026-11-09)


### Bug Fixes

* **files:** load cover thumbnails without opening a file first

## 1.7.0 (2026-11-09)


### Features

* **files:** media details view with cover, title, artist and duration

## 1.6.0 (2026-11-08)


### Features

* remember open file and per-file view across reloads

## 1.5.4 (2026-11-08)


### Bug Fixes

* **timeline:** keep zoomed-out timeline smooth on large funscripts

## 1.5.3 (2026-11-08)


### Bug Fixes

* **docker:** stop re-downloading the ffmpeg layer on every update

## 1.5.2 (2026-11-08)


### Bug Fixes

* drop the redundant time readout next to the play button

## 1.5.1 (2026-11-08)


### Bug Fixes

* expressive server logs and reliable waveforms for large files

## 1.5.0 (2026-11-08)


### Features

* Ctrl+N adds a new funscript to the opened file

## 1.4.0 (2026-11-08)


### Features

* split chapter at current time from the chapter context menu


### Bug Fixes

* keep chapters and metadata when saving without a funscript
* offer "add chapter" in any gap before the playhead

## 1.3.0 (2026-11-08)


### Features

* gap duration for the rectangle pattern
* VR180 rendering for video and trickplay thumbnails

## 1.2.0 (2026-11-08)


### Features

* edit lock (Ctrl+L / lock button) that turns the timeline into navigation only
* hotkeys for grid size (PgUp/PgDn Y grid, Shift+PgUp/PgDn X grid, value flashed), End to go to the end, Shift+Home/Shift+End for previous/next chapter
* pattern insertion tool with live editing and custom patterns
* play button uses the regular toolbar style and forms one group with the playback time


### Bug Fixes

* clearer error when the server is older than the client and lacks /api/patterns

## 1.1.0 (2026-11-08)


### Features

* Jellyfin trickplay thumbnails, flat file browser, square video corners


### Bug Fixes

* video volume slider vanishing right after it opens

## 1.0.1 (2026-11-08)


### Bug Fixes

* allow dotted funscript names (sub-classes like vibrator.cock)
* support PUID/PGID so the container works on Unraid shares

## 1.0.0 (2026-11-08)


### Features

* editor usability round before first release
* J/K/L media navigation, Home to start, cleaner folded tracks
* scaffold monorepo with funscript-core, server, haptics and CI
* web editor UI with timeline, file browser, Intiface panel and dock layout
