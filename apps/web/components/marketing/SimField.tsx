"use client";

import { useEffect, useRef } from "react";

/**
 * Lightweight Canvas-2D "living" field behind a homepage section. Each variant is a tiny simulation
 * so sections read as experiments rather than UI blocks. Black + ash only.
 * Runs only while in view and the tab is visible; DPR <= 1.5; prefers-reduced-motion renders one still frame.
 * The pointer acts as an observer: nearby particles sharpen (wavefunction collapse), like the hero.
 */
export type SimVariant = "superpose" | "seal" | "entangle" | "lattice" | "field" | "rings" | "interference" | "foam";

const ASH = "138,138,138";
const LIGHT = "189,189,189";
const FG = "237,237,237";

interface Frame {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  t: number;
  px: number;
  py: number;
  pin: number; // observer presence 0..1
}
type Sim = (f: Frame) => void;

const TAU = Math.PI * 2;
const near = (f: Frame, x: number, y: number, r: number) => {
  if (f.pin <= 0) return 0;
  const d = Math.hypot(x - f.px, y - f.py);
  return d < r ? (1 - d / r) * f.pin : 0;
};
const dot = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rgb: string, a: number) => {
  ctx.fillStyle = `rgba(${rgb},${a.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
};

function make(variant: SimVariant, R: () => number): Sim {
  switch (variant) {
    case "superpose": {
      // each particle exists at two places at once, then the window closes and it collapses to one
      const P = Array.from({ length: 110 }, () => ({ ax: R(), ay: R(), bx: R(), by: R(), ph: R() * TAU, pick: R() < 0.5 }));
      return (f) => {
        const { ctx, w, h, t } = f;
        const cyc = (t % 8) / 8;
        const collapsed = cyc > 0.72 ? Math.min(1, (cyc - 0.72) / 0.06) : 0;
        for (const p of P) {
          const ax = p.ax * w, ay = p.ay * h, bx = p.bx * w, by = p.by * h;
          const o = near(f, (ax + bx) / 2, (ay + by) / 2, 160);
          const c = Math.max(collapsed, o);
          const m = 0.5 + 0.5 * Math.sin(t * 2.2 + p.ph);
          const tx = p.pick ? ax : bx, ty = p.pick ? ay : by;
          if (c < 1) {
            dot(ctx, ax, ay, 6, ASH, 0.05 * (1 - c));
            dot(ctx, bx, by, 6, ASH, 0.05 * (1 - c));
            dot(ctx, ax + (bx - ax) * m, ay + (by - ay) * m, 3, LIGHT, 0.12 * (1 - c));
          }
          if (c > 0) dot(ctx, tx, ty, 1.6, FG, 0.75 * c);
        }
        if (collapsed > 0) {
          ctx.fillStyle = `rgba(${LIGHT},${(0.18 * collapsed).toFixed(3)})`;
          ctx.fillRect(0, h * 0.66, w, 1);
        }
      };
    }
    case "seal": {
      // rotating hash-chain rings and a slow timelock sweep
      return (f) => {
        const { ctx, w, h, t } = f;
        const cx = w * 0.72, cy = h * 0.5, base = Math.min(w, h) * 0.5;
        for (let k = 0; k < 6; k++) {
          const r = base * (0.28 + k * 0.13);
          const n = 18 + k * 8;
          const rot = t * (k % 2 ? -0.05 : 0.07) * (1 + k * 0.1);
          for (let i = 0; i < n; i++) {
            const a = rot + (i / n) * TAU;
            const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
            const o = near(f, x, y, 150);
            dot(ctx, x, y, 1 + o * 0.8, o > 0.05 ? FG : ASH, 0.14 + 0.6 * o);
          }
        }
        const sweep = ((t / 24) % 1) * TAU;
        ctx.strokeStyle = `rgba(${FG},0.22)`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, base * 0.54, -Math.PI / 2, -Math.PI / 2 + sweep);
        ctx.stroke();
      };
    }
    case "entangle": {
      // two clusters; whatever one does, its partner mirrors
      const P = Array.from({ length: 46 }, () => ({ r: 0.25 + R() * 0.75, a: R() * TAU, s: 0.25 + R() * 0.6, z: R() }));
      return (f) => {
        const { ctx, w, h, t } = f;
        const rad = Math.min(w, h) * 0.22;
        const A = { x: w * 0.3, y: h * 0.5 }, B = { x: w * 0.72, y: h * 0.5 };
        const flash = Math.max(0, Math.sin(t * 0.9)) ** 8;
        for (const p of P) {
          const a = p.a + t * p.s;
          const ax = A.x + Math.cos(a) * p.r * rad, ay = A.y + Math.sin(a) * p.r * rad * 0.6;
          const bx = B.x + Math.cos(-a) * p.r * rad, by = B.y + Math.sin(-a) * p.r * rad * 0.6;
          const o = Math.max(near(f, ax, ay, 140), near(f, bx, by, 140));
          ctx.strokeStyle = `rgba(${LIGHT},${(0.02 + 0.12 * flash * p.z + 0.25 * o).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
          dot(ctx, ax, ay, o > 0.1 ? 1.6 : 2.6, o > 0.1 ? FG : ASH, 0.25 + 0.6 * o);
          dot(ctx, bx, by, o > 0.1 ? 1.6 : 2.6, o > 0.1 ? FG : ASH, 0.25 + 0.6 * o);
        }
      };
    }
    case "lattice": {
      // a lattice of mints; the original holds steady, its copies drift and fade out
      return (f) => {
        const { ctx, w, h, t } = f;
        const gap = 30;
        const ox = w * 0.3, oy = h * 0.5;
        for (let y = gap / 2; y < h; y += gap) {
          for (let x = gap / 2; x < w; x += gap) {
            const d = Math.hypot(x - ox, y - oy);
            const wave = 0.5 + 0.5 * Math.sin(d * 0.03 - t * 1.4);
            const o = near(f, x, y, 140);
            dot(ctx, x, y, 1.1 + o, o > 0.1 ? FG : ASH, 0.06 + 0.12 * wave + 0.55 * o);
          }
        }
        // original (sharp) + echo copies (smeared, fading)
        dot(ctx, ox, oy, 5, FG, 0.85);
        for (let k = 1; k <= 3; k++) {
          const ph = (t * 0.25 + k / 3) % 1;
          dot(ctx, ox + k * w * 0.16, oy + Math.sin(t + k) * 12, 6 + ph * 10, ASH, 0.22 * (1 - ph));
        }
      };
    }
    case "field": {
      // equipotential contours: six factors bend one score field
      return (f) => {
        const { ctx, w, h, t } = f;
        const cx = w * 0.7, cy = h * 0.55, base = Math.min(w, h);
        ctx.lineWidth = 1;
        for (let k = 0; k < 9; k++) {
          const r = ((k / 9 + t * 0.03) % 1) * base * 0.7 + 12;
          ctx.strokeStyle = `rgba(${ASH},${(0.2 * (1 - r / (base * 0.75))).toFixed(3)})`;
          ctx.beginPath();
          for (let i = 0; i <= 120; i++) {
            const a = (i / 120) * TAU;
            const rr = r * (1 + 0.08 * Math.sin(a * 6 + t * 0.6) * Math.sin(t * 0.4 + k));
            const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * 0.7;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + t * 0.05;
          const L = base * (0.18 + 0.12 * (0.5 + 0.5 * Math.sin(t * 0.7 + i * 1.7)));
          const x = cx + Math.cos(a) * L, y = cy + Math.sin(a) * L * 0.7;
          const o = near(f, x, y, 140);
          dot(ctx, x, y, 2 + o, o > 0.1 ? FG : LIGHT, 0.35 + 0.5 * o);
        }
      };
    }
    case "rings": {
      // Privacy Rings: amounts orbit hidden inside tilted rings; addresses (the ring itself) stay visible
      const P = Array.from({ length: 140 }, () => ({ ring: Math.floor(R() * 4), a: R() * TAU, s: 0.15 + R() * 0.35 }));
      return (f) => {
        const { ctx, w, h, t } = f;
        const cx = w * 0.7, cy = h * 0.5, base = Math.min(w, h) * 0.46;
        for (let k = 0; k < 4; k++) {
          const r = base * (0.45 + k * 0.2);
          ctx.strokeStyle = `rgba(${ASH},0.16)`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(cx, cy, r, r * 0.32, -0.35 + k * 0.08, 0, TAU);
          ctx.stroke();
        }
        for (const p of P) {
          const r = base * (0.45 + p.ring * 0.2);
          const a = p.a + t * p.s * (p.ring % 2 ? -1 : 1);
          const tilt = -0.35 + p.ring * 0.08;
          const ex = Math.cos(a) * r, ey = Math.sin(a) * r * 0.32;
          const x = cx + ex * Math.cos(tilt) - ey * Math.sin(tilt);
          const y = cy + ex * Math.sin(tilt) + ey * Math.cos(tilt);
          const front = Math.sin(a) > 0 ? 1 : 0.45;
          const o = near(f, x, y, 130);
          // observing an encrypted amount reveals nothing: it only shimmers
          dot(ctx, x, y, 2.4 - o, o > 0.1 ? LIGHT : ASH, (0.26 + 0.3 * o) * front);
        }
      };
    }
    case "interference": {
      // double slit: two coherent sources, fringes build up hit by hit on the detector
      const hits: { y: number; xo: number }[] = [];
      return (f) => {
        const { ctx, w, h, t } = f;
        const sx = w * 0.18, s1 = h * 0.42, s2 = h * 0.58, scr = w * 0.9;
        ctx.lineWidth = 1;
        for (const sy of [s1, s2]) {
          for (let k = 0; k < 10; k++) {
            const r = ((t * 60 + k * 46) % 460) + 4;
            ctx.strokeStyle = `rgba(${ASH},${(0.14 * (1 - r / 464)).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(sx, sy, r, -1.1, 1.1);
            ctx.stroke();
          }
        }
        ctx.fillStyle = `rgba(${LIGHT},0.14)`;
        ctx.fillRect(sx - 1, 0, 2, s1 - 8);
        ctx.fillRect(sx - 1, s1 + 8, 2, s2 - s1 - 16);
        ctx.fillRect(sx - 1, s2 + 8, 2, h - s2 - 8);
        // sample hits from cos^2 * envelope via rejection
        for (let n = 0; n < 2; n++) {
          for (let tries = 0; tries < 8; tries++) {
            const y = R() * h;
            const yy = (y - h / 2) / h;
            const I = Math.cos(yy * 34) ** 2 * Math.exp(-yy * yy * 9);
            if (R() < I) { hits.push({ y, xo: R() * 40 }); break; }
          }
        }
        if (hits.length > 700) hits.splice(0, hits.length - 700);
        for (const hit of hits) {
          const x = scr - hit.xo;
          const o = near(f, x, hit.y, 120);
          dot(ctx, x, hit.y, 1.1, o > 0.1 ? FG : LIGHT, 0.32 + 0.5 * o);
        }
      };
    }
    case "foam":
    default: {
      const P = Array.from({ length: 160 }, () => ({ x: R(), y: R(), ph: R() * TAU, s: 0.4 + R() }));
      return (f) => {
        const { ctx, w, h, t } = f;
        for (const p of P) {
          const x = p.x * w + Math.sin(t * 0.3 + p.ph) * 10, y = p.y * h + Math.cos(t * 0.25 + p.ph) * 10;
          const life = 0.5 + 0.5 * Math.sin(t * p.s + p.ph);
          const o = near(f, x, y, 150);
          if (o > 0.08) dot(ctx, x, y, 1.4, FG, 0.7 * o);
          else dot(ctx, x, y, 5 * life + 1, ASH, 0.06 * life);
        }
      };
    }
  }
}

export function SimField({ variant, className = "" }: { variant: SimVariant; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // seeded PRNG (inside the effect only: never during render)
    let seed = (variant.length * 2654435761) >>> 0 || 1;
    const R = () => ((seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296);
    const sim = make(variant, R);

    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ptr = { x: -1e4, y: -1e4, active: false };
    let pin = 0;
    let t = 3;
    const frame = () => {
      ctx.clearRect(0, 0, w, h);
      sim({ ctx, w, h, t, px: ptr.x, py: ptr.y, pin });
    };

    const ro = new ResizeObserver(() => { resize(); if (reduced) frame(); });
    ro.observe(canvas);
    if (reduced) {
      frame();
      return () => ro.disconnect();
    }

    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      ptr.x = e.clientX - r.left;
      ptr.y = e.clientY - r.top;
      ptr.active = ptr.y >= 0 && ptr.y <= r.height && ptr.x >= 0 && ptr.x <= r.width;
    };

    let raf = 0, last = 0, onscreen = false, visible = document.visibilityState === "visible";
    const loop = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
      last = now;
      t += dt;
      pin += ((ptr.active ? 1 : 0) - pin) * Math.min(1, dt * 5);
      frame();
      raf = requestAnimationFrame(loop);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (onscreen && visible) { last = 0; raf = requestAnimationFrame(loop); }
    };
    const io = new IntersectionObserver(([e]) => { onscreen = !!e?.isIntersecting; sync(); }, { rootMargin: "80px" });
    io.observe(canvas);
    const onVis = () => { visible = document.visibilityState === "visible"; sync(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove);
    };
  }, [variant]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
      style={{
        maskImage: "radial-gradient(ellipse 70% 70% at 50% 50%, #000 45%, transparent 100%)",
        WebkitMaskImage: "radial-gradient(ellipse 70% 70% at 50% 50%, #000 45%, transparent 100%)",
      }}
    />
  );
}
