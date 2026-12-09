import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_VR_CAMERA,
  leftEyeRect,
  parseVrFormat,
  vrApplyDrag,
  vrApplyWheel,
  vrClampView,
  vrHorizontalFov,
  vrProjectionMap,
  vrReproject,
  VR_MAX_FOV_Y,
  VR_MIN_FOV_Y,
  type RgbaImage,
} from '@fse/funscript-core';

describe('parseVrFormat', () => {
  it('detects side-by-side VR180 like HAPPY', () => {
    for (const name of ['clip_180_LR.mp4', 'clip.180.sbs.mkv', 'Some Clip - 180 - 3dh.mp4', 'clip_VR180.mp4', 'dir/clip_180_lr.mp4']) {
      assert.deepEqual(parseVrFormat(name), { fov: 180, layout: 'sbs' }, name);
    }
  });

  it('detects top-bottom VR180', () => {
    for (const name of ['clip_180_TB.mp4', 'clip.180.OU.mp4', 'clip 180 3dv.webm']) {
      assert.deepEqual(parseVrFormat(name), { fov: 180, layout: 'tb' }, name);
    }
  });

  it('ignores flat media and partial tokens', () => {
    for (const name of ['clip.mp4', 'clip_LR.mp4', 'clip_180.mp4', 'clip1800_LR.mp4', 'track180_LR', 'tb_180x.mp4', 'audio.180.LR']) {
      // `audio.180.LR`: the last dot part is treated as the extension
      assert.equal(parseVrFormat(name), null, name);
    }
  });

  it('only looks at the file name, not the directories', () => {
    assert.equal(parseVrFormat('180_LR/clip.mp4'), null);
  });

  it('left eye is the left half (SBS) or the top half (TB)', () => {
    assert.deepEqual(leftEyeRect({ fov: 180, layout: 'sbs' }), [0, 0, 0.5, 1]);
    assert.deepEqual(leftEyeRect({ fov: 180, layout: 'tb' }), [0, 0, 1, 0.5]);
  });
});

describe('VR camera', () => {
  it('drag moves the content with the pointer', () => {
    const cam = vrApplyDrag(DEFAULT_VR_CAMERA, 100, -50, 750);
    assert.equal(cam.yaw, 10);
    assert.equal(cam.pitch, -5);
    assert.equal(cam.fovY, DEFAULT_VR_CAMERA.fovY);
    assert.equal(vrApplyDrag(DEFAULT_VR_CAMERA, 10, 10, 0), DEFAULT_VR_CAMERA);
  });

  it('wheel down zooms out, wheel up zooms in', () => {
    assert.ok(vrApplyWheel(DEFAULT_VR_CAMERA, 100).fovY > DEFAULT_VR_CAMERA.fovY);
    assert.ok(vrApplyWheel(DEFAULT_VR_CAMERA, -100).fovY < DEFAULT_VR_CAMERA.fovY);
  });

  it('clamps zoom and keeps the view inside the front hemisphere', () => {
    assert.equal(vrClampView({ yaw: 0, pitch: 0, fovY: 500 }, 1).fovY, VR_MAX_FOV_Y);
    assert.equal(vrClampView({ yaw: 0, pitch: 0, fovY: 1 }, 1).fovY, VR_MIN_FOV_Y);
    const aspect = 16 / 9;
    const c = vrClampView({ yaw: 200, pitch: -200, fovY: 75 }, aspect);
    assert.ok(Math.abs(c.yaw + vrHorizontalFov(75, aspect) / 2 - 90) < 1e-9);
    assert.equal(c.pitch, -90);
  });
});

describe('vrProjectionMap', () => {
  it('maps the view centre to the eye centre and stays symmetric', () => {
    const map = vrProjectionMap(3, 3);
    // centre pixel (1,1)
    assert.ok(Math.abs(map[8]! - 0.5) < 1e-6);
    assert.ok(Math.abs(map[9]! - 0.5) < 1e-6);
    // left/right columns mirror around u = 0.5, top row is above the equator (v < 0.5)
    assert.ok(Math.abs(map[6]! + map[10]! - 1) < 1e-6);
    assert.ok(map[3]! < 0.5);
  });

  it('a 90° horizontal view covers half of the eye width', () => {
    // fovY 90 at aspect 1 → horizontal half angle 45° → u = 0.25 … 0.75 at the equator
    const w = 1001;
    const map = vrProjectionMap(w, w, { yaw: 0, pitch: 0, fovY: 90 });
    const row = 2 * 500 * w;
    assert.ok(Math.abs(map[row]! - 0.25) < 1e-3);
    assert.ok(Math.abs(map[row + 2 * (w - 1)]! - 0.75) < 1e-3);
    assert.ok(Math.abs(map[row + 1]! - 0.5) < 1e-6);
  });

  it('yaw turns the view to the left', () => {
    const [u] = vrProjectionMap(1, 1, { yaw: 10, pitch: 0, fovY: 30 });
    assert.ok(u! < 0.5);
  });
});

describe('vrReproject', () => {
  it('samples only the given eye rect', () => {
    // 4×2 side-by-side image: left eye 2×2 red, right eye 2×2 blue
    const data = new Uint8ClampedArray(4 * 2 * 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) data.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], 4 * (y * 4 + x));
    const src: RgbaImage = { width: 4, height: 2, data };
    const out: RgbaImage = { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4) };
    vrReproject(src, 0, 0, 2, 2, vrProjectionMap(8, 6), out);
    for (let p = 0; p < 48; p++) assert.deepEqual([...out.data.subarray(4 * p, 4 * p + 4)], [255, 0, 0, 255]);
  });

  it('paints rays outside the hemisphere black', () => {
    const src: RgbaImage = { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) };
    const out: RgbaImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    const map = new Float32Array([NaN, NaN]);
    vrReproject(src, 0, 0, 1, 1, map, out);
    assert.deepEqual([...out.data], [0, 0, 0, 255]);
  });
});
