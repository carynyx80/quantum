/**
 * Shared timeline + scene math for the Enter App cinematic.
 * The WebGL vertex shader (gl.ts) and the 2D fallback (stage.ts) implement the exact same particle math, so both
 * renderers stay in sync with the DOM overlays driven by Cinematic.tsx.
 *
 * All times are seconds from the start of playback.
 */
export const T = {
  BURST: 0.6, // darkness + a single flickering qubit until here, then the burst into superposition
  LOCK0: 2.0, // particles begin locking into concentric privacy rings
  LOCK1: 3.2, // rings fully formed
  GLYPH: 2.5, // cipher-text streams start scrolling around the rings
  LOGO: 2.9, // logo + wordmark decrypt in
  IMP0: 4.35, // implosion begins
  IMP1: 4.95, // everything is one point of light; beat of silence
  FLASH: 5.35, // shockwave + flash, camera flies through
  NAV: 5.95, // router.replace("/app") — the app condenses out of the light
} as const;

export const TERMINAL_LINES = [
  "Initializing qubits…",
  "Encrypting with Helius Privacy Rings…",
  "Entangling Solana…",
  "Sealing vaults…",
  "Scanning for clones…",
  "Collapse.",
] as const;

export const TYPE_START = 0.5;
export const CHAR_S = 0.022;
export const LINE_GAP_S = 0.14;

/** Palette (black + ash only), as 0–1 luminance and as CSS rgb triplets. */
export const LUM = { BG: 10 / 255, ASH: 138 / 255, FG: 237 / 255 };
export const RGB = { BG: "10,10,10", PANEL: "17,17,17", LINE: "28,28,28", ASH: "138,138,138", SILVER: "189,189,189", FG: "237,237,237" };

export const RINGS = 5;
export const FOCAL = 1.3;
export const TAU = Math.PI * 2;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smoothstep = (a: number, b: number, x: number) => {
  const k = clamp01((x - a) / (b - a));
  return k * k * (3 - 2 * k);
};
export const fract = (x: number) => x - Math.floor(x);
export const hash = (n: number) => fract(Math.sin(n) * 43758.5453);

export type Camera = { tilt: number; sway: number; cam: number };

/** Global camera: tilts over the rings as they form, pushes in on implosion, flies through after the flash. */
export function camera(t: number, out: Camera = { tilt: 0, sway: 0, cam: 0 }): Camera {
  out.tilt = 0.5 + 0.55 * smoothstep(T.LOCK0, T.LOCK1, t);
  out.sway = Math.sin(t * 0.5) * 0.22;
  const wv = Math.max(0, t - T.FLASH);
  out.cam = 2.6 - 0.3 * smoothstep(T.IMP0, T.IMP1, t) - wv * 2.8;
  return out;
}

/** Background trail fade per frame (alpha of a #0A0A0A wash). Lower = longer trails. */
export function trailFade(t: number): number {
  if (t < T.BURST) return 0.6;
  if (t < T.LOCK0) return 0.2;
  if (t < T.IMP0) return 0.32;
  if (t < T.IMP1) return 0.16;
  if (t < T.FLASH) return 0.45;
  return 0.14;
}

/** Projected point: px/py relative to screen centre in units of S (min(w,h)/2), y down. */
export type Proj = { x: number; y: number; zc: number; z: number };

export function project(x: number, y: number, z: number, c: Camera, out: Proj): Proj {
  const cs = Math.cos(c.sway), ss = Math.sin(c.sway);
  const x1 = x * cs + z * ss;
  const z1 = -x * ss + z * cs;
  const ct = Math.cos(c.tilt), st = Math.sin(c.tilt);
  const y2 = y * ct - z1 * st;
  const z2 = y * st + z1 * ct;
  const zc = c.cam - z2;
  const inv = zc > 0.05 ? FOCAL / zc : 0;
  out.x = x1 * inv;
  out.y = -y2 * inv;
  out.zc = zc;
  out.z = z2;
  return out;
}

/** Per-particle seeds: s = 4 uniforms; q = [ring index, ring angle, flicker rate, unused]. */
export function makeSeeds(n: number): { s: Float32Array; q: Float32Array } {
  const s = new Float32Array(n * 4);
  const q = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    s[i * 4] = Math.random();
    s[i * 4 + 1] = Math.random();
    s[i * 4 + 2] = Math.random();
    s[i * 4 + 3] = Math.random();
    // more particles on the outer rings (longer circumference)
    const r = Math.random();
    q[i * 4] = Math.min(RINGS - 1, Math.floor(Math.sqrt(r) * RINGS));
    q[i * 4 + 1] = Math.random() * TAU;
    q[i * 4 + 2] = Math.random();
    q[i * 4 + 3] = Math.random();
  }
  return { s, q };
}

export type PState = { x: number; y: number; z: number; c: number; a: number; size: number; ang: number };

/** JS mirror of the vertex shader's world-space math (used by the 2D fallback). */
export function particle(s: Float32Array, q: Float32Array, i: number, t: number, out: PState): PState {
  const sx = s[i * 4] ?? 0, sy = s[i * 4 + 1] ?? 0, sz = s[i * 4 + 2] ?? 0, sw = s[i * 4 + 3] ?? 0;
  const qx = q[i * 4] ?? 0, qy = q[i * 4 + 1] ?? 0, qz = q[i * 4 + 2] ?? 0;

  const bt = Math.max(t - T.BURST, 0);
  const burst = 1 - Math.exp(-bt * 5);
  const rad = (0.12 + sx * 1.35) * burst * (1 + 0.15 * Math.sin(t * 1.7 + sy * 12));
  const a = sy * TAU + bt * (0.5 + sw * 1.4) * (0.7 + (1 - sx) * 1.6);
  let px = Math.cos(a) * rad + 0.07 * rad * Math.sin(t * 2.3 + sz * 17);
  let py = (sz - 0.5) * 0.9 * rad + 0.07 * rad * Math.cos(t * 1.9 + sx * 23);
  let pz = Math.sin(a) * rad + 0.07 * rad * Math.sin(t * 2.9 + sy * 29);

  const dir = qx % 2 < 0.5 ? 1 : -1;
  const rr = 0.42 + qx * 0.12 + (sx - 0.5) * 0.014;
  const ang = qy + dir * t * (0.6 - qx * 0.07);
  const rx = Math.cos(ang) * rr, ry0 = (sz - 0.5) * 0.012, rz0 = Math.sin(ang) * rr;
  const rt = (qx - 2) * 0.13;
  const ry = ry0 * Math.cos(rt) - rz0 * Math.sin(rt);
  const rz = ry0 * Math.sin(rt) + rz0 * Math.cos(rt);
  const lock = smoothstep(T.LOCK0 + sx * 0.5, T.LOCK0 + 0.7 + sx * 0.5, t);
  px += (rx - px) * lock;
  py += (ry - py) * lock;
  pz += (rz - pz) * lock;

  const k = clamp01((t - T.IMP0) / (T.IMP1 - T.IMP0));
  const e = k * k * k;
  const ca = Math.cos(e * 5), sa = Math.sin(e * 5);
  const ix = (px * ca + pz * sa) * (1 - e);
  const iz = (-px * sa + pz * ca) * (1 - e);
  px = ix; py *= 1 - e; pz = iz;

  const warp = t >= T.FLASH ? 1 : 0;
  const wv = Math.max(t - T.FLASH, 0);
  if (warp) {
    let dx = sy - 0.5, dy = sz - 0.5, dz = sw - 0.5;
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    const r = 0.02 + wv * (1.2 + sx * 2.5) + wv * wv * 5;
    px = dx * r; py = dy * r; pz = dz * r;
  }

  const h = hash(Math.floor(t * (2 + qz * 6)) + sy * 97);
  const state = h >= 0.5 ? 1 : 0;
  let alpha = 0.45 + 0.45 * (1 - sx);
  const dash = fract((qy / TAU) * (28 + qx * 6)) >= 0.3 ? 1 : 0;
  alpha *= 1 + (0.2 + 0.8 * dash - 1) * lock;
  const sweep = Math.pow(Math.max(0, Math.cos(ang - t * 2.4 * dir)), 24);
  const c = LUM.ASH + (LUM.FG - LUM.ASH) * Math.max(state * (1 - lock * 0.6), sweep * lock);
  alpha = Math.min(1, alpha + sweep * lock * 0.5);
  if (t < T.BURST) alpha = 0;
  if (t >= T.IMP1 && !warp) alpha = 0;
  if (warp) alpha *= Math.max(0, 1 - wv * 1.6);

  out.x = px; out.y = py; out.z = pz; out.c = c; out.a = alpha; out.ang = ang;
  out.size = 1.1 + state * 0.9 + sweep * lock * 1.2;
  return out;
}
