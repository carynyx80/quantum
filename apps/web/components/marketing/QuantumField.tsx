"use client";

import { useEffect, useRef } from "react";

/**
 * AGORAND hero: a raw-WebGL quantum simulation (no three.js, ~0 deps).
 *
 * Everything moves on the GPU. Each particle is one vertex carrying a random seed; the vertex shader derives
 * its position, smear and brightness every frame, so 10k+ particles cost almost nothing on the CPU.
 *
 *  - Cloud: particles in superposition morph Bloch sphere -> d-orbital probability cloud -> privacy ring, and back.
 *    They breathe, ripple with a travelling wave, and "decohere" (spray) mid-morph.
 *  - Observation: near the cursor/finger the wavefunction collapses: smeared soft blobs become sharp points
 *    and snap onto the pure-state shell.
 *  - Click/tap: collapse shockwave (ring pushes outward, everything inside collapses, then decoheres back),
 *    entanglement threads flare between antipodal pairs, the Bloch vector collapses to |0> or |1>.
 *  - Double slit: interference fringes sweep across the viewport; vacuum-foam particles pile up on the bright bands.
 *
 * Palette is strictly greys between #0A0A0A and #EDEDED (premultiplied "over" blending never exceeds #EDEDED).
 * Mobile: fewer particles, DPR <= 1.5. Pauses offscreen / hidden tab. prefers-reduced-motion: one still frame.
 */

const ASH = 0.541; // #8A8A8A
const ASH_LIGHT = 0.741; // #BDBDBD
const FG = 0.929; // #EDEDED

const COMMON = /* glsl */ `
precision highp float;
uniform float u_time;
uniform mat3 u_rot;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_radius;
uniform float u_breath;

vec2 project(vec3 p, out float depth) {
  vec3 r = u_rot * p;
  float persp = 2.6 / (3.2 - r.z);
  depth = clamp(r.z * 0.5 + 0.5, 0.0, 1.0);
  return u_center + vec2(r.x, -r.y) * u_radius * persp;
}
vec4 toClip(vec2 px) { return vec4(px.x / u_res.x * 2.0 - 1.0, 1.0 - px.y / u_res.y * 2.0, 0.0, 1.0); }
`;

const PARTICLE_VS = /* glsl */ `${COMMON}
attribute vec4 a_seed;   // xy: sphere params, z: phase, w: radial randomness
attribute float a_kind;  // 0 cloud, 1 vacuum foam, 2 entangled pair member
uniform vec2 u_mouse;
uniform float u_obs;
uniform float u_obsR;
uniform vec4 u_shock[4]; // x, y (px), age (s), strength
uniform float u_entangle;
uniform float u_dpr;
uniform float u_intensity;
varying float v_sharp;
varying float v_alpha;
varying float v_thread;

const float TAU = 6.2831853;

vec3 sphereDir(vec2 s) {
  float z = 1.0 - 2.0 * s.x;
  float r = sqrt(max(0.0, 1.0 - z * z));
  float ph = TAU * s.y;
  return vec3(r * cos(ph), z, r * sin(ph));
}

vec3 shapeAt(float i, vec4 s) {
  vec3 d = sphereDir(s.xy);
  if (i < 0.5) {
    // Bloch sphere shell
    return d * (0.97 + 0.07 * (s.w - 0.5));
  } else if (i < 1.5) {
    // d_z2 orbital probability cloud |3cos^2(theta) - 1|
    float a = abs(3.0 * d.y * d.y - 1.0) * 0.5;
    return d * (0.16 + 0.94 * a) * (0.42 + 0.58 * sqrt(s.w));
  }
  // privacy ring: tilted torus
  float th = TAU * s.y;
  float ph = TAU * s.x;
  float rr = 0.17 * sqrt(s.w);
  vec3 p = vec3((0.92 + rr * cos(ph)) * cos(th), rr * sin(ph), (0.92 + rr * cos(ph)) * sin(th));
  float c = cos(0.5), sn = sin(0.5);
  return vec3(p.x, p.y * c - p.z * sn, p.y * sn + p.z * c);
}

void main() {
  vec4 s = a_seed;
  float t = u_time;
  vec2 px;
  float depth;
  float sharp = 0.0;
  float alpha;
  float size;
  float obs;
  float foam = (a_kind > 0.5 && a_kind < 1.5) ? 1.0 : 0.0;
  vec3 jit = vec3(sin(t * 3.1 + s.z * 40.0), sin(t * 2.3 + s.z * 71.0 + 1.7), sin(t * 3.7 + s.z * 23.0 + 4.1));

  if (foam < 0.5) {
    float T = t * 0.075 + s.z * 0.05;
    float c = mod(T, 3.0);
    float i = floor(c);
    float f = smoothstep(0.68, 1.0, fract(c));
    vec3 A = shapeAt(i, s);
    vec3 B = shapeAt(mod(i + 1.0, 3.0), s);
    vec3 p = mix(A, B, f);
    p += normalize(A + vec3(0.0001)) * sin(f * 3.14159) * 0.42 * (s.w - 0.25); // decoherence spray
    float ang = atan(p.z, p.x);
    p *= u_breath * (1.0 + 0.035 * sin(6.0 * p.y - t * 1.8 + 2.0 * ang));

    float d0;
    vec2 px0 = project(p, d0);
    obs = u_obs * (1.0 - smoothstep(u_obsR * 0.15, u_obsR, distance(px0, u_mouse)));
    p = mix(p, normalize(p + vec3(0.0001)), obs * 0.55); // collapse onto the pure-state shell
    p += jit * 0.075 * (1.0 - obs) * (0.6 + s.w);      // otherwise: smeared
    px = project(p, depth);

    float ent = a_kind > 1.5 ? 1.0 : 0.0;
    float st = step(0.0, sin(t * 1.4 + s.z * 20.0) * sign(s.x - 0.5)); // partners are anti-correlated
    sharp = max(obs, ent * 0.6 * st);
    alpha = (0.09 + 0.22 * depth) * (1.0 + ent * 0.8 * st);
    size = mix((5.0 + 11.0 * s.w) * (0.55 + 0.8 * depth), 2.2 + 1.8 * depth, sharp);
  } else {
    vec2 uv = s.xy + 0.015 * vec2(sin(t * 0.21 + s.z * 30.0), cos(t * 0.17 + s.z * 17.0));
    px = uv * u_res + jit.xy * 3.0 * u_dpr;
    depth = s.w * 0.5;
    obs = u_obs * (1.0 - smoothstep(u_obsR * 0.15, u_obsR, distance(px, u_mouse)));
    sharp = obs;
    alpha = 0.03 + 0.05 * s.w;
    size = mix(4.0 + 7.0 * s.w, 1.8, sharp);
  }

  // double-slit interference front sweeping left -> right
  float xf = (-0.25 + 1.5 * fract(t / 13.0)) * u_res.x;
  float dx = xf - px.x;
  float band = smoothstep(0.0, 0.06 * u_res.x, dx) * (1.0 - smoothstep(0.12 * u_res.x, 0.6 * u_res.x, dx));
  float spacing = max(0.055 * u_res.y, 18.0 * u_dpr);
  float yy = px.y - u_res.y * 0.5;
  float ph = 3.14159 * yy / spacing;
  float ey = yy / (0.6 * u_res.y);
  float env = exp(-ey * ey);
  float I = cos(ph) * cos(ph) * env;
  px.y -= band * foam * sin(2.0 * ph) * spacing * 0.22;
  alpha *= mix(1.0, 0.3 + 2.2 * I, band * (0.45 + 0.55 * foam));
  sharp = max(sharp, band * foam * I * 0.75);
  float fx = dx / (0.012 * u_res.x);
  alpha += foam * exp(-fx * fx) * 0.08;

  // collapse shockwaves
  for (int k = 0; k < 4; k++) {
    vec4 sh = u_shock[k];
    if (sh.w > 0.0) {
      vec2 dv = px - sh.xy;
      float dd = length(dv) + 0.001;
      float rr = sh.z * u_res.y * 0.85;
      float w = (0.05 + sh.z * 0.05) * u_res.y;
      float fade = sh.w * max(0.0, 1.0 - sh.z / 2.6);
      float q = (dd - rr) / w;
      float ring = exp(-q * q) * fade;
      float inside = (1.0 - smoothstep(rr - w, rr, dd)) * fade * 0.8;
      px += dv / dd * ring * 0.05 * u_res.y;
      sharp = max(sharp, max(ring, inside));
      alpha += ring * 0.25;
      obs = max(obs, ring);
    }
  }

  v_sharp = clamp(sharp, 0.0, 1.0);
  float sk = smoothstep(0.15, 0.9, v_sharp);
  size = mix(size, (1.6 + 1.6 * depth), sk); // collapsed: a crisp point, whatever it was before
  v_alpha = clamp(alpha * u_intensity * mix(1.0, 2.4, sk), 0.0, 0.85);
  v_thread = (0.018 + u_entangle * 0.5 + obs * 0.35) * (0.3 + 0.7 * depth) * u_intensity;
  gl_PointSize = max(1.0, size * u_dpr);
  gl_Position = toClip(px);
}
`;

const PARTICLE_FS = /* glsl */ `
precision mediump float;
varying float v_sharp;
varying float v_alpha;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float soft = exp(-r2 * 3.5) * (1.0 - r2);
  float core = 1.0 - smoothstep(0.35, 1.0, r2);
  float a = mix(soft, core, v_sharp) * v_alpha;
  vec3 col = mix(vec3(${ASH}), vec3(${FG}), 0.35 + 0.65 * v_sharp);
  gl_FragColor = vec4(col * a, a);
}
`;

const THREAD_FS = /* glsl */ `
precision mediump float;
varying float v_thread;
void main() {
  float a = clamp(v_thread, 0.0, 1.0);
  gl_FragColor = vec4(vec3(${ASH_LIGHT}) * a, a);
}
`;

const GUIDE_VS = /* glsl */ `${COMMON}
attribute vec3 a_pos;
uniform float u_ptSize;
void main() {
  float d;
  vec2 px = project(a_pos * u_breath, d);
  gl_PointSize = u_ptSize;
  gl_Position = toClip(px);
}
`;

const GUIDE_FS = /* glsl */ `
precision mediump float;
uniform float u_alpha;
uniform float u_shade;
uniform float u_isPoint;
void main() {
  float a = u_alpha;
  if (u_isPoint > 0.5) {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(c, c);
    if (r2 > 1.0) discard;
    a *= 1.0 - smoothstep(0.4, 1.0, r2);
  }
  gl_FragColor = vec4(vec3(u_shade) * a, a);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function program(gl: WebGLRenderingContext, vs: string, fs: string, attribs: string[]): WebGLProgram | null {
  const v = compile(gl, gl.VERTEX_SHADER, vs);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs);
  const p = gl.createProgram();
  if (!v || !f || !p) return null;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

function dispatchIntensity(intensity: number) {
  window.dispatchEvent(new CustomEvent("agorand:quantum", { detail: { intensity } }));
}

/** Same cycle as the shader (without per-particle stagger): how much the cloud is currently a sphere. */
function sphereWeight(t: number) {
  const c = (t * 0.075) % 3;
  const i = Math.floor(c);
  const x = Math.min(1, Math.max(0, ((c - i) - 0.68) / 0.32));
  const f = x * x * (3 - 2 * x);
  return i === 0 ? 1 - f : i === 2 ? f : 0;
}

function initQuantum(canvas: HTMLCanvasElement): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mobile = window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 768;
  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });
  if (!gl) return () => {};

  const pPoints = program(gl, PARTICLE_VS, PARTICLE_FS, ["a_seed", "a_kind"]);
  const pThreads = program(gl, PARTICLE_VS, THREAD_FS, ["a_seed", "a_kind"]);
  const pGuide = program(gl, GUIDE_VS, GUIDE_FS, ["a_pos"]);
  if (!pPoints || !pThreads || !pGuide) return () => {};

  const locs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  const U = (p: WebGLProgram, name: string) => {
    let m = locs.get(p);
    if (!m) locs.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, gl.getUniformLocation(p, name));
    return m.get(name) ?? null;
  };

  // ---- particles (seeds generated once, client-side only) ----
  const area = window.innerWidth * window.innerHeight;
  const total = mobile ? 4200 : Math.round(Math.min(16000, Math.max(8000, area / 90)));
  const pairs = mobile ? 90 : 240;
  const foamN = Math.round(total * 0.22);
  const data = new Float32Array(total * 5);
  let o = 0;
  const put = (a: number, b: number, c: number, d: number, k: number) => {
    data[o++] = a; data[o++] = b; data[o++] = c; data[o++] = d; data[o++] = k;
  };
  for (let i = 0; i < pairs; i++) {
    const a = Math.random(), b = Math.random(), c = Math.random(), d = Math.random();
    put(a, b, c, d, 2);
    put(1 - a, (b + 0.5) % 1, c, d, 2); // antipodal partner
  }
  for (let i = pairs * 2; i < total - foamN; i++) put(Math.random(), Math.random(), Math.random(), Math.random(), 0);
  for (let i = 0; i < foamN; i++) put(Math.random(), Math.random(), Math.random(), Math.random(), 1);
  const seedBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);

  // ---- Bloch sphere guides: equator, two meridians, z-axis, |0> / |1> poles ----
  const guide: number[] = [];
  const SEG = 96;
  const circle = (fn: (a: number) => [number, number, number]) => {
    for (let i = 0; i < SEG; i++) guide.push(...fn((i / SEG) * Math.PI * 2), ...fn(((i + 1) / SEG) * Math.PI * 2));
  };
  circle((a) => [Math.cos(a), 0, Math.sin(a)]);
  circle((a) => [Math.cos(a), Math.sin(a), 0]);
  circle((a) => [0, Math.sin(a), Math.cos(a)]);
  guide.push(0, -1.18, 0, 0, 1.18, 0);
  const guideLineCount = guide.length / 3;
  guide.push(0, 1, 0, 0, -1, 0);
  const guideBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, guideBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(guide), gl.STATIC_DRAW);
  const stateBuf = gl.createBuffer();
  const stateArr = new Float32Array(6);

  // ---- state ----
  let w = 1, h = 1, dpr = 1;
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
    w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
  };
  resize();

  const ptr = { x: -1e5, y: -1e5, nx: 0, ny: 0, active: false, touchAt: 0, touch: false };
  let obs = 0;
  let t = 2;
  let intro = reduced ? 1 : 0;
  let entangle = 0;
  let yaw = 0.7, tiltX = 0, tiltY = 0;
  let stateCollapse = 0;
  let pole = 1;
  const shocks = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, age: 99 }));
  let shockIdx = 0;
  const shockU = new Float32Array(16);
  let visIntensity = 1;
  // adaptive quality: foam sits at the end of the buffer, so trimming the count drops foam first, then cloud
  let drawCount = total;
  let slowFor = 0;

  const setPtr = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    ptr.x = (e.clientX - r.left) * dpr;
    ptr.y = (e.clientY - r.top) * dpr;
    ptr.nx = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
    ptr.ny = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
    ptr.active = e.clientY >= r.top && e.clientY <= r.bottom;
    ptr.touch = e.pointerType !== "mouse";
    if (ptr.touch) ptr.touchAt = performance.now();
  };
  const onMove = (e: PointerEvent) => setPtr(e);
  const onOut = (e: PointerEvent) => {
    if (!e.relatedTarget) ptr.active = false;
  };
  const host = canvas.closest("section") ?? canvas.parentElement;
  let boostTimer = 0;
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    setPtr(e);
    const s = shocks[shockIdx];
    if (s) { s.x = ptr.x; s.y = ptr.y; s.age = 0; }
    shockIdx = (shockIdx + 1) % shocks.length;
    entangle = 1;
    stateCollapse = 1;
    dispatchIntensity(1);
    window.clearTimeout(boostTimer);
    boostTimer = window.setTimeout(() => dispatchIntensity(0.85), 900);
  };

  const draw = (dt: number) => {
    const ease = 1 - Math.pow(1 - intro, 3);
    const breath = 1 + 0.03 * Math.sin(t * 0.8);
    const cx = mobile ? w * 0.5 : w * 0.64;
    const cy = mobile ? h * 0.36 : h * 0.52;
    const radius = (mobile ? Math.min(w * 0.46, h * 0.3) : Math.min(w * 0.36, h * 0.44)) * (1 + 1.6 * (1 - ease));
    const intensity = ease * visIntensity;

    // rotation: slow precession + tilt toward the observer
    yaw += dt * 0.14;
    const k = Math.min(1, dt * 2);
    tiltY += ((ptr.active && !mobile ? ptr.nx * 0.5 : 0) - tiltY) * k;
    tiltX += ((ptr.active && !mobile ? ptr.ny * 0.35 : 0) - tiltX) * k;
    const ay = yaw + tiltY, ax = 0.32 + tiltX;
    const cY = Math.cos(ay), sY = Math.sin(ay), cX = Math.cos(ax), sX = Math.sin(ax);
    // column-major mat3 for rotX(ax) * rotY(ay)
    const rot = new Float32Array([cY, sX * sY, -cX * sY, 0, cX, sX, sY, -sX * cY, cX * cY]);

    for (let i = 0; i < shocks.length; i++) {
      const s = shocks[i]!;
      s.age += dt;
      shockU[i * 4] = s.x;
      shockU[i * 4 + 1] = s.y;
      shockU[i * 4 + 2] = s.age;
      shockU[i * 4 + 3] = s.age < 2.6 ? 1 : 0;
    }

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const common = (p: WebGLProgram) => {
      gl.useProgram(p);
      gl.uniform1f(U(p, "u_time"), t);
      gl.uniformMatrix3fv(U(p, "u_rot"), false, rot);
      gl.uniform2f(U(p, "u_res"), w, h);
      gl.uniform2f(U(p, "u_center"), cx, cy);
      gl.uniform1f(U(p, "u_radius"), radius);
      gl.uniform1f(U(p, "u_breath"), breath);
    };
    const particleUniforms = (p: WebGLProgram) => {
      common(p);
      gl.uniform2f(U(p, "u_mouse"), ptr.x, ptr.y);
      gl.uniform1f(U(p, "u_obs"), obs);
      gl.uniform1f(U(p, "u_obsR"), (mobile ? 130 : 200) * dpr);
      gl.uniform4fv(U(p, "u_shock[0]"), shockU);
      gl.uniform1f(U(p, "u_entangle"), entangle);
      gl.uniform1f(U(p, "u_dpr"), dpr);
      gl.uniform1f(U(p, "u_intensity"), intensity);
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
    };

    // Bloch guides + state vector
    const sw = sphereWeight(t);
    common(pGuide);
    gl.disableVertexAttribArray(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, guideBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.uniform1f(U(pGuide, "u_isPoint"), 0);
    gl.uniform1f(U(pGuide, "u_shade"), ASH);
    gl.uniform1f(U(pGuide, "u_alpha"), (0.05 + 0.13 * sw) * intensity);
    gl.uniform1f(U(pGuide, "u_ptSize"), 1);
    gl.drawArrays(gl.LINES, 0, guideLineCount);
    gl.uniform1f(U(pGuide, "u_isPoint"), 1);
    gl.uniform1f(U(pGuide, "u_ptSize"), 5 * dpr);
    gl.uniform1f(U(pGuide, "u_alpha"), (0.2 + 0.4 * sw) * intensity);
    gl.drawArrays(gl.POINTS, guideLineCount, 2);

    // Larmor-precessing Bloch vector; a click collapses it to the nearest pole
    const th = 1.05 + 0.45 * Math.sin(t * 0.31), phi = t * 0.9;
    let vx = Math.sin(th) * Math.cos(phi), vy = Math.cos(th), vz = Math.sin(th) * Math.sin(phi);
    if (stateCollapse > 0.98) pole = vy >= 0 ? 1 : -1;
    const c = stateCollapse * stateCollapse * (3 - 2 * stateCollapse);
    vx *= 1 - c; vz *= 1 - c; vy = vy * (1 - c) + pole * c;
    const len = Math.hypot(vx, vy, vz) || 1;
    stateArr.set([0, 0, 0, vx / len, vy / len, vz / len]);
    gl.bindBuffer(gl.ARRAY_BUFFER, stateBuf);
    gl.bufferData(gl.ARRAY_BUFFER, stateArr, gl.DYNAMIC_DRAW);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.uniform1f(U(pGuide, "u_isPoint"), 0);
    gl.uniform1f(U(pGuide, "u_shade"), FG);
    gl.uniform1f(U(pGuide, "u_alpha"), (0.18 + 0.45 * Math.max(sw, c)) * intensity);
    gl.drawArrays(gl.LINES, 0, 2);
    gl.uniform1f(U(pGuide, "u_isPoint"), 1);
    gl.uniform1f(U(pGuide, "u_ptSize"), 7 * dpr);
    gl.uniform1f(U(pGuide, "u_alpha"), (0.4 + 0.5 * Math.max(sw, c)) * intensity);
    gl.drawArrays(gl.POINTS, 1, 1);

    // entanglement threads (the first 2*pairs vertices form antipodal line pairs)
    particleUniforms(pThreads);
    gl.drawArrays(gl.LINES, 0, pairs * 2);

    // particles
    particleUniforms(pPoints);
    gl.drawArrays(gl.POINTS, 0, drawCount);
  };

  const step = (dt: number, wallDt: number) => {
    t += dt;
    intro = Math.min(1, intro + wallDt / 2.4); // wall clock: slow devices still finish the intro on time
    entangle *= Math.exp(-dt * 0.9);
    stateCollapse = Math.max(0, stateCollapse - dt / 3.2);
    if (ptr.touch && performance.now() - ptr.touchAt > 1400) ptr.active = false;
    obs += ((ptr.active ? 1 : 0) - obs) * Math.min(1, dt * 4);
  };

  const ro = new ResizeObserver(() => {
    resize();
    if (reduced) draw(0);
  });
  ro.observe(canvas);

  if (reduced) {
    t = 5;
    draw(0);
    canvas.style.opacity = "1";
    dispatchIntensity(0.6);
    return () => {
      ro.disconnect();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }

  let raf = 0, last = 0, visible = document.visibilityState === "visible", onscreen = true, lost = false, shown = false;
  const loop = (now: number) => {
    const wallDt = last ? Math.min((now - last) / 1000, 0.25) : 1 / 60;
    const dt = Math.min(wallDt, 0.05);
    last = now;
    slowFor = wallDt > 0.034 ? slowFor + wallDt : Math.max(0, slowFor - wallDt);
    if (slowFor > 1.5 && drawCount > total * 0.3) {
      drawCount = Math.round(drawCount * 0.75);
      slowFor = 0;
    }
    step(dt, wallDt);
    draw(dt);
    if (!shown) { shown = true; canvas.style.opacity = "1"; }
    raf = requestAnimationFrame(loop);
  };
  const sync = () => {
    cancelAnimationFrame(raf);
    if (visible && onscreen && !lost) { last = 0; raf = requestAnimationFrame(loop); }
  };
  const io = new IntersectionObserver(([e]) => {
    const now = !!e?.isIntersecting;
    if (now !== onscreen) dispatchIntensity(now ? 0.85 : 0.4);
    onscreen = now;
    visIntensity = 1;
    sync();
  });
  io.observe(canvas);
  const onVis = () => { visible = document.visibilityState === "visible"; sync(); };
  const onLost = (e: Event) => { e.preventDefault(); lost = true; sync(); };
  document.addEventListener("visibilitychange", onVis);
  canvas.addEventListener("webglcontextlost", onLost);
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerout", onOut, { passive: true });
  host?.addEventListener("pointerdown", onDown as EventListener, { passive: true });
  dispatchIntensity(0.85);
  sync();

  return () => {
    cancelAnimationFrame(raf);
    window.clearTimeout(boostTimer);
    io.disconnect();
    ro.disconnect();
    document.removeEventListener("visibilitychange", onVis);
    canvas.removeEventListener("webglcontextlost", onLost);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerout", onOut);
    host?.removeEventListener("pointerdown", onDown as EventListener);
    dispatchIntensity(0.5);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}

export default function QuantumField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cleanup: () => void = () => {};
    let disposed = false;
    // Lazy-init after first paint so the server-rendered headline stays the LCP element.
    const start = () => { if (!disposed) cleanup = initQuantum(canvas); };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    let idleId = 0, timeoutId = 0;
    const raf = requestAnimationFrame(() => {
      if (ric) idleId = ric(start, { timeout: 700 });
      else timeoutId = window.setTimeout(start, 120);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (idleId) (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleId);
      window.clearTimeout(timeoutId);
      cleanup();
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full opacity-0 transition-opacity duration-1000"
    />
  );
}
