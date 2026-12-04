import { FOCAL, LUM, T, camera, makeSeeds, trailFade, type Camera } from "./timeline";

/** A renderer for the particle layer. `draw` takes playback time (s) and the canvas CSS size. */
export type ParticleRenderer = {
  draw: (t: number, w: number, h: number, dpr: number) => void;
  dispose: () => void;
};

const f = (n: number) => n.toFixed(4);

const VERT = `
precision highp float;
attribute vec4 a_s;
attribute vec4 a_q;
uniform float u_t;
uniform float u_cam;
uniform float u_tilt;
uniform float u_sway;
uniform float u_px;
uniform vec2 u_scale;
varying float v_c;
varying float v_a;
const float TAU = 6.2831853;
const float BURST = ${f(T.BURST)};
const float LOCK0 = ${f(T.LOCK0)};
const float IMP0 = ${f(T.IMP0)};
const float IMP1 = ${f(T.IMP1)};
const float FLASH = ${f(T.FLASH)};
const float FOCAL = ${f(FOCAL)};
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float t = u_t;
  vec4 s = a_s;
  vec4 q = a_q;

  // 1. superposition storm
  float bt = max(t - BURST, 0.0);
  float burst = 1.0 - exp(-bt * 5.0);
  float rad = (0.12 + s.x * 1.35) * burst * (1.0 + 0.15 * sin(t * 1.7 + s.y * 12.0));
  float a = s.y * TAU + bt * (0.5 + s.w * 1.4) * (0.7 + (1.0 - s.x) * 1.6);
  vec3 ps = vec3(cos(a) * rad, (s.z - 0.5) * 0.9 * rad, sin(a) * rad);
  ps += 0.07 * rad * vec3(sin(t * 2.3 + s.z * 17.0), cos(t * 1.9 + s.x * 23.0), sin(t * 2.9 + s.y * 29.0));

  // 2. privacy rings
  float dir = mod(q.x, 2.0) < 0.5 ? 1.0 : -1.0;
  float rr = 0.42 + q.x * 0.12 + (s.x - 0.5) * 0.014;
  float ang = q.y + dir * t * (0.6 - q.x * 0.07);
  vec3 pr0 = vec3(cos(ang) * rr, (s.z - 0.5) * 0.012, sin(ang) * rr);
  float rt = (q.x - 2.0) * 0.13;
  vec3 pr = vec3(pr0.x, pr0.y * cos(rt) - pr0.z * sin(rt), pr0.y * sin(rt) + pr0.z * cos(rt));
  float lock = smoothstep(LOCK0 + s.x * 0.5, LOCK0 + 0.7 + s.x * 0.5, t);
  vec3 p = mix(ps, pr, lock);

  // 4a. implosion
  float k = clamp((t - IMP0) / (IMP1 - IMP0), 0.0, 1.0);
  float e = k * k * k;
  float ca = cos(e * 5.0);
  float sa = sin(e * 5.0);
  p = vec3(p.x * ca + p.z * sa, p.y, -p.x * sa + p.z * ca) * (1.0 - e);

  // 4b. shockwave fly-through
  float warp = step(FLASH, t);
  float wv = max(t - FLASH, 0.0);
  vec3 wd = normalize(vec3(s.y - 0.5, s.z - 0.5, s.w - 0.5) + vec3(0.0001));
  p = mix(p, wd * (0.02 + wv * (1.2 + s.x * 2.5) + wv * wv * 5.0), warp);

  // camera
  float cs = cos(u_sway);
  float ss = sin(u_sway);
  float x1 = p.x * cs + p.z * ss;
  float z1 = -p.x * ss + p.z * cs;
  float ct = cos(u_tilt);
  float st = sin(u_tilt);
  float y2 = p.y * ct - z1 * st;
  float z2 = p.y * st + z1 * ct;
  float zc = u_cam - z2;
  float inv = FOCAL / max(zc, 0.05);
  gl_Position = vec4(x1 * inv * u_scale.x, y2 * inv * u_scale.y, 0.0, 1.0);

  // shading: superposition flicker, dashed ciphered rings, encryption sweep
  float h = hash(floor(t * (2.0 + q.z * 6.0)) + s.y * 97.0);
  float state = step(0.5, h);
  float alpha = 0.45 + 0.45 * (1.0 - s.x);
  float dash = step(0.3, fract(q.y / TAU * (28.0 + q.x * 6.0)));
  alpha *= mix(1.0, 0.2 + 0.8 * dash, lock);
  float sweep = pow(max(0.0, cos(ang - t * 2.4 * dir)), 24.0);
  v_c = mix(${f(LUM.ASH)}, ${f(LUM.FG)}, max(state * (1.0 - lock * 0.6), sweep * lock));
  alpha = min(1.0, alpha + sweep * lock * 0.5);
  alpha *= step(BURST, t);
  alpha *= 1.0 - step(IMP1, t) * (1.0 - warp);
  alpha *= mix(1.0, max(0.0, 1.0 - wv * 1.6), warp);
  alpha *= step(0.05, zc);
  v_a = alpha;
  float size = (1.1 + state * 0.9 + sweep * lock * 1.2) * u_px * inv;
  gl_PointSize = clamp(size, 0.0, 28.0);
}`;

const FRAG = `
precision mediump float;
varying float v_c;
varying float v_a;
void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  float a = smoothstep(0.5, 0.08, d) * v_a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(v_c), a);
}`;

const QUAD_VERT = `
attribute vec2 a_p;
void main() { gl_Position = vec4(a_p, 0.0, 1.0); }`;

const QUAD_FRAG = `
precision mediump float;
uniform float u_fade;
void main() { gl_FragColor = vec4(vec3(${f(LUM.BG)}), u_fade); }`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
  return sh;
}

function link(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram | null {
  const v = compile(gl, gl.VERTEX_SHADER, vs);
  const fr = compile(gl, gl.FRAGMENT_SHADER, fs);
  if (!v || !fr) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, v);
  gl.attachShader(p, fr);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(fr);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { gl.deleteProgram(p); return null; }
  return p;
}

/** Raw WebGL1 renderer. Returns null if WebGL (or shader compilation) is unavailable → caller uses the 2D fallback. */
export function createGLRenderer(canvas: HTMLCanvasElement, count: number): ParticleRenderer | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  } catch { gl = null; }
  if (!gl) return null;

  const prog = link(gl, VERT, FRAG);
  const quad = link(gl, QUAD_VERT, QUAD_FRAG);
  if (!prog || !quad) {
    if (prog) gl.deleteProgram(prog);
    if (quad) gl.deleteProgram(quad);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }

  const { s, q } = makeSeeds(count);
  const bufS = gl.createBuffer();
  const bufQ = gl.createBuffer();
  const bufQuad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bufS);
  gl.bufferData(gl.ARRAY_BUFFER, s, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufQ);
  gl.bufferData(gl.ARRAY_BUFFER, q, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufQuad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const aS = gl.getAttribLocation(prog, "a_s");
  const aQ = gl.getAttribLocation(prog, "a_q");
  const aP = gl.getAttribLocation(quad, "a_p");
  const u = {
    t: gl.getUniformLocation(prog, "u_t"),
    cam: gl.getUniformLocation(prog, "u_cam"),
    tilt: gl.getUniformLocation(prog, "u_tilt"),
    sway: gl.getUniformLocation(prog, "u_sway"),
    px: gl.getUniformLocation(prog, "u_px"),
    scale: gl.getUniformLocation(prog, "u_scale"),
    fade: gl.getUniformLocation(quad, "u_fade"),
  };

  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  // Straight alpha blending (not additive) so dense regions never exceed the palette's #EDEDED.
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(LUM.BG, LUM.BG, LUM.BG, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const cam: Camera = { tilt: 0, sway: 0, cam: 0 };
  let lost = false;
  const onLost = (e: Event) => { e.preventDefault(); lost = true; };
  canvas.addEventListener("webglcontextlost", onLost);

  return {
    draw(t, w, h, dpr) {
      if (!gl || lost) return;
      const W = canvas.width, H = canvas.height;
      gl.viewport(0, 0, W, H);
      camera(t, cam);
      const S = Math.min(w, h) / 2;

      // trail wash
      gl.useProgram(quad);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufQuad);
      gl.enableVertexAttribArray(aP);
      gl.vertexAttribPointer(aP, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(u.fade, trailFade(t));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(aP);

      // particles
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufS);
      gl.enableVertexAttribArray(aS);
      gl.vertexAttribPointer(aS, 4, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufQ);
      gl.enableVertexAttribArray(aQ);
      gl.vertexAttribPointer(aQ, 4, gl.FLOAT, false, 0, 0);
      gl.uniform1f(u.t, t);
      gl.uniform1f(u.cam, cam.cam);
      gl.uniform1f(u.tilt, cam.tilt);
      gl.uniform1f(u.sway, cam.sway);
      gl.uniform1f(u.px, dpr * Math.max(0.8, S / 420) * 2.2);
      gl.uniform2f(u.scale, S / (w / 2), S / (h / 2));
      gl.drawArrays(gl.POINTS, 0, count);
      gl.disableVertexAttribArray(aS);
      gl.disableVertexAttribArray(aQ);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost);
      if (!gl) return;
      if (!lost) {
        gl.deleteBuffer(bufS);
        gl.deleteBuffer(bufQ);
        gl.deleteBuffer(bufQuad);
        gl.deleteProgram(prog);
        gl.deleteProgram(quad);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
      gl = null;
    },
  };
}
