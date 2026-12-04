import type { ParticleRenderer } from "./gl";
import {
  RGB, T, TAU, camera, clamp01, hash, makeSeeds, particle, project, smoothstep, trailFade,
  type Camera, type PState, type Proj,
} from "./timeline";

/** 2D-canvas fallback for the particle layer: same math as the shader, fewer particles. */
export function create2DRenderer(canvas: HTMLCanvasElement, count: number): ParticleRenderer | null {
  let ctx: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (!ctx) return null;
  const { s, q } = makeSeeds(count);
  const st: PState = { x: 0, y: 0, z: 0, c: 0, a: 0, size: 0, ang: 0 };
  const pr: Proj = { x: 0, y: 0, zc: 0, z: 0 };
  const cam: Camera = { tilt: 0, sway: 0, cam: 0 };
  ctx.fillStyle = `rgb(${RGB.BG})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  return {
    draw(t, w, h, dpr) {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = `rgba(${RGB.BG},${trailFade(t)})`;
      ctx.fillRect(0, 0, w, h);
      camera(t, cam);
      const S = Math.min(w, h) / 2, cx = w / 2, cy = h / 2;
      const px = Math.max(0.8, S / 420) * 2.2;
      for (let i = 0; i < count; i++) {
        particle(s, q, i, t, st);
        if (st.a <= 0.004) continue;
        project(st.x, st.y, st.z, cam, pr);
        if (pr.zc <= 0.05) continue;
        const size = Math.min(14, st.size * px * (1.3 / pr.zc));
        const l = Math.round(st.c * 255);
        ctx.fillStyle = `rgba(${l},${l},${l},${st.a.toFixed(3)})`;
        ctx.fillRect(cx + pr.x * S - size / 2, cy + pr.y * S - size / 2, size, size);
      }
    },
    dispose() { ctx = null; },
  };
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Overlay: the qubit flicker, cipher glyph streams around the rings, the point of light, shockwave + flash.           */
/* ------------------------------------------------------------------------------------------------------------------ */

const STREAMS = [
  { r: 0.48, dir: -1, speed: 0.5, text: "ENC(amount) ▸ 0x7f3a9c1e ▸ ring#1 ▸ commit ▸ " },
  { r: 0.72, dir: 1, speed: 0.34, text: "helius.privacy.ring :: amount=███████ :: nullifier 9f2e…b41a :: " },
  { r: 0.99, dir: -1, speed: 0.22, text: "solana ⟷ entangle ◈ seal vault ◈ zk-proof ◈ 4Kq9…Zp2 ◈ scan clones ◈ " },
];
const CIPHER = "0123456789abcdef#$%&*+=<>/\\|ABCDEFXZ";

export type Overlay = { draw: (t: number, w: number, h: number, dpr: number) => void };

export function createOverlay(canvas: HTMLCanvasElement, mobile: boolean): Overlay | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const family = getComputedStyle(canvas).fontFamily || "ui-monospace, monospace";
  const cam: Camera = { tilt: 0, sway: 0, cam: 0 };
  const a: Proj = { x: 0, y: 0, zc: 0, z: 0 };
  const b: Proj = { x: 0, y: 0, zc: 0, z: 0 };
  const glyphCounts = STREAMS.map((st) => Math.round(st.r * (mobile ? 56 : 100)));

  const glow = (x: number, y: number, r: number, alpha: number) => {
    if (alpha <= 0.002 || r <= 0) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${RGB.FG},${clamp01(alpha).toFixed(3)})`);
    g.addColorStop(0.18, `rgba(${RGB.FG},${clamp01(alpha * 0.45).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(${RGB.SILVER},${clamp01(alpha * 0.1).toFixed(3)})`);
    g.addColorStop(1, `rgba(${RGB.ASH},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  };

  const ring = (x: number, y: number, r: number, width: number, alpha: number) => {
    if (alpha <= 0.002 || r <= 0) return;
    ctx.strokeStyle = `rgba(${RGB.FG},${clamp01(alpha).toFixed(3)})`;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  };

  return {
    draw(t, w, h, dpr) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      camera(t, cam);
      const S = Math.min(w, h) / 2, cx = w / 2, cy = h / 2;
      const diag = Math.hypot(w, h);

      // 1. darkness → one qubit flickers
      if (t < T.BURST + 0.15) {
        const on = hash(Math.floor(t * 18) * 1.37) > 0.42 || t > T.BURST - 0.18;
        const ramp = smoothstep(0.05, T.BURST, t);
        if (on) glow(cx, cy, 6 + 34 * ramp, 0.35 + 0.65 * ramp);
        if (on) { ctx.fillStyle = `rgba(${RGB.FG},${(0.6 + 0.4 * ramp).toFixed(3)})`; ctx.fillRect(cx - 1.5, cy - 1.5, 3, 3); }
      }
      // burst ring
      if (t >= T.BURST && t < T.BURST + 0.7) {
        const p = (t - T.BURST) / 0.7;
        const e = 1 - Math.pow(1 - p, 3);
        ring(cx, cy, e * S * 1.1, 1 + 6 * (1 - p), 0.7 * (1 - p));
        glow(cx, cy, 40 + 120 * e, 0.8 * (1 - p));
      }

      // 2. cipher-text streams scrolling around the rings
      const k = clamp01((t - T.IMP0) / (T.IMP1 - T.IMP0));
      const shrink = 1 - k * k * k;
      const show = smoothstep(T.GLYPH, T.GLYPH + 0.5, t) * (1 - smoothstep(T.IMP0, T.IMP0 + 0.3, t));
      if (show > 0.01) {
        const scramble = 0.15 + 0.7 * smoothstep(T.GLYPH + 0.3, T.IMP0 - 0.2, t); // amounts get encrypted
        const fs = Math.max(9, Math.min(13, S / 30));
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        STREAMS.forEach((stream, si) => {
          const n = glyphCounts[si] ?? 0;
          const r = stream.r * shrink;
          const base = stream.dir * t * stream.speed + si * 1.3;
          const scroll = Math.floor(t * 14);
          const reveal = smoothstep(T.GLYPH + si * 0.15, T.GLYPH + 0.6 + si * 0.15, t);
          for (let i = 0; i < n; i++) {
            if (i / n > reveal) break;
            const th = base + (i / n) * TAU;
            project(Math.cos(th) * r, 0, Math.sin(th) * r, cam, a);
            project(Math.cos(th + 0.01) * r, 0, Math.sin(th + 0.01) * r, cam, b);
            if (a.zc <= 0.05) continue;
            const depth = clamp01((a.z / (r || 1) + 1) / 2); // 0 back → 1 front
            const ti = (i + scroll) % stream.text.length;
            let ch = stream.text[ti] ?? " ";
            const hv = hash(i * 7.13 + si * 31.7 + Math.floor(t * 12 + i * 0.37));
            if (ch !== " " && hv < scramble) ch = CIPHER[Math.floor(hash(hv * 91.3 + i) * CIPHER.length)] ?? "#";
            const lit = hash(i * 3.1 + si + Math.floor(t * 6)) > 0.93;
            const alpha = show * (0.18 + 0.6 * depth) * (lit ? 1.4 : 1);
            const x = cx + a.x * S, y = cy + a.y * S;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(Math.atan2((b.y - a.y), (b.x - a.x)));
            ctx.font = `${(fs * (0.75 + 0.4 * depth)).toFixed(1)}px ${family}`;
            ctx.fillStyle = `rgba(${lit ? RGB.FG : RGB.SILVER},${clamp01(alpha).toFixed(3)})`;
            ctx.fillText(ch, 0, 0);
            ctx.restore();
          }
        });
      }

      // soft core glow while rings spin
      if (t >= T.BURST && t < T.IMP0) glow(cx, cy, S * 0.35, 0.06 + 0.05 * Math.sin(t * 3));

      // 4a. implosion: everything pours into one point of light
      if (t >= T.IMP0 && t < T.FLASH) {
        const kk = clamp01((t - T.IMP0) / (T.IMP1 - T.IMP0));
        if (t < T.IMP1) {
          glow(cx, cy, 10 + S * 0.5 * (1 - kk * kk), 0.15 + 0.8 * kk);
        } else {
          // beat of silence: a single steady pinpoint, faintly breathing
          const b2 = (t - T.IMP1) / (T.FLASH - T.IMP1);
          glow(cx, cy, 10 + 8 * b2, 0.7 + 0.3 * b2);
          ctx.fillStyle = `rgba(${RGB.FG},1)`;
          ctx.fillRect(cx - 1, cy - 1, 2, 2);
        }
      }

      // 4b. shockwave + flash, the camera flies through
      if (t >= T.FLASH) {
        const wv = t - T.FLASH;
        const flash = 0.92 * Math.exp(-wv * 7);
        if (flash > 0.005) { ctx.fillStyle = `rgba(${RGB.FG},${flash.toFixed(3)})`; ctx.fillRect(0, 0, w, h); }
        for (let i = 0; i < 3; i++) {
          const p = clamp01((wv - i * 0.07) / 0.75);
          if (p <= 0 || p >= 1) continue;
          const e = 1 - Math.pow(1 - p, 3);
          ring(cx, cy, e * diag * 0.65, 1 + 18 * (1 - p) / (i + 1), (0.9 - i * 0.25) * (1 - p));
        }
        // residual light at the centre the app condenses out of
        glow(cx, cy, 30 + 220 * clamp01(wv / 0.6), 0.9 * (1 - clamp01(wv / 0.6)) + 0.12);
      }
    },
  };
}
