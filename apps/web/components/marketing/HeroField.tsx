"use client";

import { useEffect, useRef } from "react";

// Palette only (see tailwind.config.ts): ash #8A8A8A, soft white #EDEDED.
const ASH = "138,138,138";
const WHITE = "237,237,237";

interface P {
  x: number; y: number; z: number; // unit sphere position
  s: 0 | 1;                        // qubit state: 0 = ash, 1 = soft white
  flip: number;                    // seconds until next flip
  ox: number; oy: number;          // cursor displacement (screen px)
}

/**
 * Canvas-2D Bloch-sphere particle field. Rotates slowly, tilts toward the cursor,
 * pushes particles away from the pointer, and flickers each particle between two states.
 * Pauses when offscreen or tab hidden; static frame under prefers-reduced-motion.
 */
export default function HeroField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 767px)").matches;
    const count = mobile ? 280 : 720;

    // Fibonacci sphere (randomness only inside effects).
    const parts: P[] = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const t = golden * i;
      parts.push({ x: Math.cos(t) * r, y, z: Math.sin(t) * r, s: Math.random() < 0.5 ? 0 : 1, flip: Math.random() * 4, ox: 0, oy: 0 });
    }

    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = rect.width; h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const pointer = { x: -9999, y: -9999, tx: 0, ty: 0, active: false };
    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.tx = (pointer.x / Math.max(w, 1) - 0.5) * 2;
      pointer.ty = (pointer.y / Math.max(h, 1) - 0.5) * 2;
      pointer.active = pointer.y >= 0 && pointer.y <= h;
    };
    const onLeave = () => { pointer.active = false; pointer.x = pointer.y = -9999; };

    let rotY = 0.6, tiltX = 0, tiltY = 0;
    const draw = (dt: number, animate: boolean) => {
      ctx.clearRect(0, 0, w, h);
      const cx = w * (mobile ? 0.5 : 0.62);
      const cy = h * 0.5;
      const R = Math.min(w, h) * (mobile ? 0.42 : 0.38);
      if (animate) {
        rotY += dt * 0.12;
        tiltX += ((pointer.active ? pointer.ty * 0.5 : 0) - tiltX) * Math.min(1, dt * 2);
        tiltY += ((pointer.active ? pointer.tx * 0.6 : 0) - tiltY) * Math.min(1, dt * 2);
      }
      const ay = rotY + tiltY;
      const cyA = Math.cos(ay), syA = Math.sin(ay);
      const cxA = Math.cos(0.35 + tiltX), sxA = Math.sin(0.35 + tiltX);

      // faint equator + meridian guides
      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(${ASH},0.12)`;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(cx, cy, R, R * Math.abs(sxA) , 0, 0, Math.PI * 2); ctx.stroke();

      for (const p of parts) {
        if (animate) {
          p.flip -= dt;
          if (p.flip <= 0) { p.s = p.s ? 0 : 1; p.flip = 0.6 + Math.random() * 4; }
        }
        // rotate around Y then X
        const x1 = p.x * cyA + p.z * syA;
        const z1 = -p.x * syA + p.z * cyA;
        const y2 = p.y * cxA - z1 * sxA;
        const z2 = p.y * sxA + z1 * cxA;
        const persp = 1 / (1.9 - z2 * 0.6);
        let sx = cx + x1 * R * persp * 1.3;
        let sy = cy + y2 * R * persp * 1.3;

        if (animate) {
          const dx = sx - pointer.x, dy = sy - pointer.y;
          const d2 = dx * dx + dy * dy;
          const rad = 110;
          let txo = 0, tyo = 0;
          if (d2 < rad * rad && d2 > 0.01) {
            const d = Math.sqrt(d2);
            const f = (1 - d / rad) * 28;
            txo = (dx / d) * f; tyo = (dy / d) * f;
          }
          p.ox += (txo - p.ox) * Math.min(1, dt * 6);
          p.oy += (tyo - p.oy) * Math.min(1, dt * 6);
        }
        sx += p.ox; sy += p.oy;

        const depth = (z2 + 1) / 2; // 0 back .. 1 front
        const alpha = 0.15 + depth * 0.75;
        const size = (0.6 + depth * 1.5) * (p.s ? 1.15 : 0.9);
        ctx.fillStyle = `rgba(${p.s ? WHITE : ASH},${alpha.toFixed(3)})`;
        ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
      }
    };

    if (reduced) {
      draw(0, false);
      const onResize = () => { resize(); draw(0, false); };
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }

    let raf = 0, last = 0, visible = true, onscreen = true;
    const loop = (t: number) => {
      const dt = last ? Math.min((t - last) / 1000, 0.05) : 0.016;
      last = t;
      draw(dt, true);
      raf = requestAnimationFrame(loop);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (visible && onscreen) { last = 0; raf = requestAnimationFrame(loop); }
    };
    const io = new IntersectionObserver(([e]) => { onscreen = !!e?.isIntersecting; sync(); });
    io.observe(canvas);
    const onVis = () => { visible = document.visibilityState === "visible"; sync(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    window.addEventListener("resize", resize);
    sync();

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" />;
}
