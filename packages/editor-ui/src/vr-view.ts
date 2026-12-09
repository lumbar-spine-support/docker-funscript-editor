import {
  DEFAULT_VR_CAMERA,
  leftEyeRect,
  vrApplyDrag,
  vrApplyWheel,
  vrClampView,
  vrPerspective,
  vrRotation,
  type VrCamera,
  type VrFormat,
} from '@fse/funscript-core';

const MAX_DPR = 2;
/** Pointer travel after which a press counts as a drag, not a tap. */
const DRAG_THRESHOLD_PX = 6;

const VERTEX = `#version 300 es
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vNdc;
void main() {
  vNdc = POS[gl_VertexID];
  gl_Position = vec4(vNdc, 0.0, 1.0);
}`;

// Ray per pixel from inverse(projection) and the camera rotation, mapped to the 180° equirect half of one eye.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uProjection;
uniform mat4 uRotation;
uniform vec4 uEyeRect;
uniform sampler2D uTexture;
out vec4 outColor;
const float PI = 3.141592653589793;
void main() {
  vec4 p = inverse(uProjection) * vec4(vNdc, -1.0, 1.0);
  vec3 dir = normalize((uRotation * vec4(normalize(p.xyz / p.w), 0.0)).xyz);
  float lon = atan(dir.x, -dir.z);
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  if (abs(lon) > PI * 0.5) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec2 uv = vec2(lon / PI + 0.5, lat / PI + 0.5);
  outColor = texture(uTexture, uEyeRect.xy + uv * uEyeRect.zw);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('VR: createShader failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`VR: shader compile failed: ${log}`);
  }
  return shader;
}

/**
 * Mono view of a VR180 video (left eye), drawn with WebGL2 on a canvas laid over the
 * (invisible) `<video>`, navigated by mouse drag, wheel zoom and touch pinch — ported from
 * HAPPY's inline view, without its gyroscope mode and without any extra player controls.
 *
 * The camera object is shared with the owner so the view survives player rebuilds.
 */
export class VrView {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private uniforms: Record<'projection' | 'rotation' | 'eyeRect' | 'texture', WebGLUniformLocation | null> | null = null;
  private abort: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private vfc = 0;
  private frameDirty = true;
  private readonly pointers = new Map<number, { x: number; y: number }>();

  constructor(
    private readonly container: HTMLElement,
    private readonly video: HTMLVideoElement,
    private readonly format: VrFormat,
    /** Mutable camera state, owned by the caller. */
    private readonly camera: { value: VrCamera },
  ) {}

  /** Returns false when WebGL2 is unavailable (the flat video stays visible then). */
  start(): boolean {
    if (this.canvas) return true;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) {
      console.warn('VR180: WebGL2 is not available, showing the flat video');
      return false;
    }
    canvas.className = 'fse-vr-canvas';
    this.container.insertBefore(canvas, this.video.nextSibling);
    this.video.classList.add('fse-vr-source');
    this.canvas = canvas;
    this.gl = gl;
    this.initGl(gl);
    this.abort = new AbortController();
    this.frameDirty = true;
    this.bindInput(canvas, this.abort.signal);
    this.bindVideo(this.abort.signal);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
    return true;
  }

  stop(): void {
    if (!this.canvas) return;
    this.abort?.abort();
    this.abort = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    const gl = this.gl;
    if (gl) {
      gl.deleteTexture(this.texture);
      gl.deleteVertexArray(this.vao);
      gl.deleteProgram(this.program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.gl = null;
    this.program = null;
    this.texture = null;
    this.vao = null;
    this.uniforms = null;
    this.canvas.remove();
    this.canvas = null;
    this.pointers.clear();
    this.video.classList.remove('fse-vr-source');
  }

  private initGl(gl: WebGL2RenderingContext): void {
    const program = gl.createProgram();
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`VR: program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    this.uniforms = {
      projection: gl.getUniformLocation(program, 'uProjection'),
      rotation: gl.getUniformLocation(program, 'uRotation'),
      eyeRect: gl.getUniformLocation(program, 'uEyeRect'),
      texture: gl.getUniformLocation(program, 'uTexture'),
    };
    this.vao = gl.createVertexArray();
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.texture = texture;
  }

  private get aspect(): number {
    const c = this.canvas;
    return c && c.height > 0 ? c.width / c.height : 16 / 9;
  }

  private setCamera(next: VrCamera): void {
    this.camera.value = vrClampView(next, this.aspect);
    this.requestDraw();
  }

  private resize(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    this.setCamera(this.camera.value);
  }

  private requestDraw(): void {
    if (this.raf || !this.canvas) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  private render(): void {
    const { canvas, gl, uniforms } = this;
    if (!canvas || !gl || !uniforms) return;
    if (this.frameDirty && this.video.readyState >= 2) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
      this.frameDirty = false;
    }
    const cam = this.camera.value;
    // texture v = 1 is the top of the frame because of UNPACK_FLIP_Y
    const [ex, ey, ew, eh] = leftEyeRect(this.format);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(uniforms.texture, 0);
    gl.uniformMatrix4fv(uniforms.projection, false, vrPerspective(cam.fovY, this.aspect));
    gl.uniformMatrix4fv(uniforms.rotation, false, vrRotation(cam.yaw, cam.pitch));
    gl.uniform4f(uniforms.eyeRect, ex, 1 - ey - eh, ew, eh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bindVideo(signal: AbortSignal): void {
    const video = this.video;
    const markFrame = () => {
      this.frameDirty = true;
      this.requestDraw();
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        markFrame();
        this.vfc = video.requestVideoFrameCallback(onFrame);
      };
      this.vfc = video.requestVideoFrameCallback(onFrame);
      signal.addEventListener('abort', () => {
        if (this.vfc) video.cancelVideoFrameCallback(this.vfc);
        this.vfc = 0;
      });
    } else {
      const tick = () => {
        if (signal.aborted || video.paused) return;
        markFrame();
        requestAnimationFrame(tick);
      };
      video.addEventListener('play', tick, { signal });
      if (!video.paused) tick();
    }
    for (const type of ['loadeddata', 'seeked', 'emptied']) video.addEventListener(type, markFrame, { signal });
  }

  private bindInput(canvas: HTMLCanvasElement, signal: AbortSignal): void {
    const pinchDistance = () => {
      const [a, b] = [...this.pointers.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const release = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) canvas.classList.remove('fse-vr-grabbing');
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('fse-vr-grabbing');
    }, { signal });
    canvas.addEventListener('pointermove', (e) => {
      const last = this.pointers.get(e.pointerId);
      if (!last) return;
      const cam = this.camera.value;
      if (this.pointers.size >= 2) {
        const before = pinchDistance();
        last.x = e.clientX;
        last.y = e.clientY;
        const after = pinchDistance();
        if (before > 0 && after > 0) this.setCamera({ ...cam, fovY: cam.fovY * (before / after) });
        return;
      }
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      last.x = e.clientX;
      last.y = e.clientY;
      this.setCamera(vrApplyDrag(cam, dx, dy, canvas.clientHeight));
    }, { signal });
    // the drag guard stops `pointerup` after a drag; capture loss always follows it
    canvas.addEventListener('lostpointercapture', release, { signal });
    canvas.addEventListener('pointercancel', release, { signal });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setCamera(vrApplyWheel(this.camera.value, e.deltaY));
    }, { passive: false, signal });
    this.installDragGuard(signal);
  }

  /**
   * Swallows the `pointerup` ending a drag on the canvas, so the skin's tap gestures
   * (play/pause on click, listening on the container) only see real taps.
   */
  private installDragGuard(signal: AbortSignal): void {
    const starts = new Map<number, { x: number; y: number; dragged: boolean }>();
    const onCanvas = (e: Event) => e.target === this.canvas;
    this.container.addEventListener('pointerdown', (e) => {
      if (!onCanvas(e)) return;
      const multi = starts.size > 0;
      starts.set(e.pointerId, { x: e.clientX, y: e.clientY, dragged: multi });
      // a second finger turns every active pointer into a pinch, never a tap
      if (multi) for (const s of starts.values()) s.dragged = true;
    }, { capture: true, signal });
    this.container.addEventListener('pointermove', (e) => {
      const s = starts.get(e.pointerId);
      if (!s || s.dragged) return;
      s.dragged = Math.hypot(e.clientX - s.x, e.clientY - s.y) > DRAG_THRESHOLD_PX;
    }, { capture: true, signal });
    const end = (e: PointerEvent) => {
      const s = starts.get(e.pointerId);
      starts.delete(e.pointerId);
      if (s?.dragged && e.type === 'pointerup') e.stopPropagation();
    };
    this.container.addEventListener('pointerup', end, { capture: true, signal });
    this.container.addEventListener('pointercancel', end, { capture: true, signal });
  }
}

export function defaultVrCamera(): { value: VrCamera } {
  return { value: { ...DEFAULT_VR_CAMERA } };
}
