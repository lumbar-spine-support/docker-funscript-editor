/**
 * VR180 support, ported from HAPPY (jellyfin-haptic-player): format detection from file
 * names, the camera math of the mouse-navigated inline view, and a CPU reprojection used
 * for still images (Jellyfin trickplay thumbnails, which Jellyfin does not treat specially).
 *
 * Angles are in degrees, matrices are column-major. The projection is the same as the
 * WebGL fragment shader of the video view: one ray per output pixel, mapped onto the
 * 180° equirectangular half of the left eye.
 */

export type VrLayout = 'sbs' | 'tb';

export interface VrFormat {
  fov: 180;
  /** Side-by-side (left eye on the left) or top-bottom (left eye on top). */
  layout: VrLayout;
}

const SBS_TOKENS = new Set(['lr', 'sbs', '3dh']);
const TB_TOKENS = new Set(['tb', 'ou', '3dv']);

/** Detects VR180 media from file-name tokens such as `_180_LR`, `.180.TB` or `VR180` (same rules as HAPPY). */
export function parseVrFormat(fileName: string): VrFormat | null {
  const name = fileName.split(/[\\/]/).at(-1) ?? '';
  const tokens = name.toLowerCase().replace(/\.[^.]+$/, '').split(/[_.\-\s]+/);
  const has180 = tokens.includes('180');
  if (has180 && tokens.some((t) => SBS_TOKENS.has(t))) return { fov: 180, layout: 'sbs' };
  if (has180 && tokens.some((t) => TB_TOKENS.has(t))) return { fov: 180, layout: 'tb' };
  if (tokens.includes('vr180')) return { fov: 180, layout: 'sbs' };
  return null;
}

/**
 * Rect of the left eye inside a frame, as fractions of its size with y = 0 at the top
 * (x, y, width, height).
 */
export function leftEyeRect(format: VrFormat): [number, number, number, number] {
  return format.layout === 'sbs' ? [0, 0, 0.5, 1] : [0, 0, 1, 0.5];
}

// ---------------------------------------------------------------- camera

export interface VrCamera {
  yaw: number;
  pitch: number;
  /** Vertical field of view. */
  fovY: number;
}

export const DEFAULT_VR_CAMERA: Readonly<VrCamera> = { yaw: 0, pitch: 0, fovY: 75 };
export const VR_MIN_FOV_Y = 30;
export const VR_MAX_FOV_Y = 100;

const RAD = Math.PI / 180;

export function vrPerspective(fovYDeg: number, aspect: number, near = 0.1, far = 100): Float32Array {
  const f = 1 / Math.tan((fovYDeg * RAD) / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

/** Camera orientation (camera → world): yaw about +Y (positive looks left), then pitch about +X (positive looks up). */
export function vrRotation(yawDeg: number, pitchDeg: number): Float32Array {
  const cy = Math.cos(yawDeg * RAD), sy = Math.sin(yawDeg * RAD);
  const cp = Math.cos(pitchDeg * RAD), sp = Math.sin(pitchDeg * RAD);
  // Ry(yaw) * Rx(pitch)
  return new Float32Array([
    cy, 0, -sy, 0,
    sy * sp, cp, cy * sp, 0,
    sy * cp, -sp, cy * cp, 0,
    0, 0, 0, 1,
  ]);
}

export function vrHorizontalFov(fovYDeg: number, aspect: number): number {
  return (2 * Math.atan(Math.tan((fovYDeg * RAD) / 2) * aspect)) / RAD;
}

/** Content follows the pointer 1:1; dragging right looks left, dragging down looks up. */
export function vrApplyDrag(cam: VrCamera, dxPx: number, dyPx: number, viewportHeightPx: number): VrCamera {
  if (viewportHeightPx <= 0) return cam;
  const perPx = cam.fovY / viewportHeightPx;
  return { ...cam, yaw: cam.yaw + dxPx * perPx, pitch: cam.pitch + dyPx * perPx };
}

/** Mouse-wheel zoom: scroll down widens the view. */
export function vrApplyWheel(cam: VrCamera, deltaY: number): VrCamera {
  return { ...cam, fovY: cam.fovY * Math.exp(deltaY * 0.0015) };
}

/** Keeps the view inside the front hemisphere so the black back half never shows. */
export function vrClampView(cam: VrCamera, aspect: number): VrCamera {
  const fovY = Math.min(VR_MAX_FOV_Y, Math.max(VR_MIN_FOV_Y, cam.fovY));
  const maxYaw = Math.max(0, 90 - vrHorizontalFov(fovY, aspect) / 2);
  return {
    fovY,
    yaw: Math.min(maxYaw, Math.max(-maxYaw, cam.yaw)),
    pitch: Math.min(90, Math.max(-90, cam.pitch)),
  };
}

// ---------------------------------------------------------------- CPU reprojection

/**
 * For every pixel of a `outW`×`outH` view, the source position inside one eye as fractions
 * (u from the left, v from the top), or NaN where the ray leaves the 180° hemisphere.
 * Returns interleaved u, v pairs.
 */
export function vrProjectionMap(outW: number, outH: number, cam: VrCamera = DEFAULT_VR_CAMERA): Float32Array {
  const map = new Float32Array(outW * outH * 2);
  const aspect = outW / outH;
  const c = vrClampView(cam, aspect);
  const ty = Math.tan((c.fovY * RAD) / 2);
  const tx = ty * aspect;
  const r = vrRotation(c.yaw, c.pitch);
  let i = 0;
  for (let py = 0; py < outH; py++) {
    const y = (1 - (2 * (py + 0.5)) / outH) * ty;
    for (let px = 0; px < outW; px++) {
      const x = ((2 * (px + 0.5)) / outW - 1) * tx;
      // camera ray (x, y, -1) rotated to world space
      const wx = r[0]! * x + r[4]! * y - r[8]!;
      const wy = r[1]! * x + r[5]! * y - r[9]!;
      const wz = r[2]! * x + r[6]! * y - r[10]!;
      const len = Math.hypot(wx, wy, wz);
      const lon = Math.atan2(wx, -wz);
      const lat = Math.asin(Math.max(-1, Math.min(1, wy / len)));
      if (Math.abs(lon) > Math.PI / 2) {
        map[i++] = NaN;
        map[i++] = NaN;
      } else {
        map[i++] = lon / Math.PI + 0.5;
        map[i++] = 0.5 - lat / Math.PI;
      }
    }
  }
  return map;
}

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, row-major (e.g. `ImageData.data`). */
  data: Uint8ClampedArray;
}

/**
 * Bilinearly samples the source rect `sx, sy, sw, sh` of `src` (one eye of one frame) through
 * a `vrProjectionMap` into `out`; pixels outside the hemisphere become opaque black.
 */
export function vrReproject(src: RgbaImage, sx: number, sy: number, sw: number, sh: number, map: Float32Array, out: RgbaImage): void {
  const { data: s, width: W } = src;
  const d = out.data;
  const maxX = Math.min(src.width, sx + sw) - 1;
  const maxY = Math.min(src.height, sy + sh) - 1;
  const n = out.width * out.height;
  for (let p = 0; p < n; p++) {
    const u = map[2 * p]!;
    const o = 4 * p;
    if (Number.isNaN(u)) {
      d[o] = d[o + 1] = d[o + 2] = 0;
      d[o + 3] = 255;
      continue;
    }
    const fx = Math.min(maxX, Math.max(sx, sx + u * sw - 0.5));
    const fy = Math.min(maxY, Math.max(sy, sy + map[2 * p + 1]! * sh - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(maxX, x0 + 1), y1 = Math.min(maxY, y0 + 1);
    const ax = fx - x0, ay = fy - y0;
    const i00 = 4 * (y0 * W + x0), i10 = 4 * (y0 * W + x1), i01 = 4 * (y1 * W + x0), i11 = 4 * (y1 * W + x1);
    for (let k = 0; k < 3; k++) {
      const top = s[i00 + k]! + (s[i10 + k]! - s[i00 + k]!) * ax;
      const bottom = s[i01 + k]! + (s[i11 + k]! - s[i01 + k]!) * ax;
      d[o + k] = top + (bottom - top) * ay;
    }
    d[o + 3] = 255;
  }
}
