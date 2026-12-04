"use client";

import { useEffect, useRef } from "react";

const ASH = "138,138,138";
const WHITE = "237,237,237";

/**
 * Particles swirl in superposition, then collapse into a single point at `collapseAt` ms
 * (over `collapseMs`). Timeline is driven by elapsed time from mount.
 */
export function SwirlCanvas({ collapseAt, collapseMs, staticFrame = false }: { collapseAt: number; collapseMs: number; staticFrame?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const mobile = window.matchMedia("(max-width: 767px)").matches;
    const N = mobile ? 380 : 900;
    const parts = Array.from({ length: N }, () => ({
      r: 0.15 + Math.random() * 0.85,
      a: Math.random() * Math.PI * 2,
      w: 0.4 + Math.random() * 1.2,
      tilt: (Math.random() - 0.5) * 0.9,
      s: Math.random() < 0.5 ? 0 : 1,
      flip: Math.random() * 1.5,
    }));

    let w = 0, h = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const start = performance.now();
    let last = start, raf = 0;
    const easeIn = (t: number) => t * t * t;

    const frame = (now: number) => {
      const t = now - start;
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const cx = w / 2, cy = h / 2;
      const R = Math.min(w, h) * 0.42;
      const k = staticFrame ? 0 : Math.min(1, Math.max(0, (t - collapseAt) / collapseMs));
      const shrink = 1 - easeIn(k);
      const spin = 1 + k * 6;

      ctx.fillStyle = "rgba(10,10,10,0.35)";
      ctx.fillRect(0, 0, w, h);

      for (const p of parts) {
        if (!staticFrame) {
          p.a += dt * p.w * spin * (0.6 + (1 - p.r) * 1.4);
          p.flip -= dt;
          if (p.flip <= 0) { p.s = p.s ? 0 : 1; p.flip = 0.15 + Math.random() * 1.2; }
        }
        const rr = p.r * R * shrink;
        const x = cx + Math.cos(p.a) * rr;
        const y = cy + Math.sin(p.a) * rr * (0.55 + p.tilt * 0.4);
        const size = p.s ? 1.6 : 1.1;
        ctx.fillStyle = `rgba(${p.s ? WHITE : ASH},${(0.35 + 0.6 * (1 - p.r)).toFixed(3)})`;
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
      }

      // point of light
      const glow = staticFrame ? 0.25 : 0.15 + k * 0.85;
      const gr = 6 + k * 26;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, gr * 3);
      g.addColorStop(0, `rgba(${WHITE},${glow.toFixed(3)})`);
      g.addColorStop(0.25, `rgba(${WHITE},${(glow * 0.4).toFixed(3)})`);
      g.addColorStop(1, `rgba(${WHITE},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, gr * 3, 0, Math.PI * 2); ctx.fill();

      if (!staticFrame) raf = requestAnimationFrame(frame);
    };
    if (staticFrame) {
      ctx.fillStyle = "#0A0A0A"; ctx.fillRect(0, 0, w, h);
      frame(start);
    } else {
      raf = requestAnimationFrame(frame);
    }
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); };
  }, [collapseAt, collapseMs, staticFrame]);

  return <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" />;
}
