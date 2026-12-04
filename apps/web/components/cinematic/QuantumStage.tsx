"use client";

import { useEffect, useRef } from "react";
import { createGLRenderer, type ParticleRenderer } from "./gl";
import { create2DRenderer, createOverlay } from "./stage";
import { T } from "./timeline";

const MAX_DPR = 1.5;

/**
 * Full-screen cinematic stage: a WebGL particle layer (2D-canvas fallback) + a 2D overlay for glyphs, light and
 * the shockwave. `startAt` is the performance.now() timestamp playback started at (shared with the DOM timeline).
 * `staticAt` renders a single still frame at that time instead (reduced motion).
 */
export function QuantumStage({ startAt, staticAt }: { startAt: number; staticAt?: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const over = overRef.current;
    if (!host || !over) return;
    // The particle canvas is created per effect run: a canvas whose WebGL context was released (strict-mode
    // remount, unmount) can never hand out a fresh context again.
    const makeCanvas = () => {
      const c = document.createElement("canvas");
      c.className = "absolute inset-0 h-full w-full";
      host.prepend(c);
      return c;
    };
    let base = makeCanvas();

    const mobile = window.matchMedia("(max-width: 767px)").matches;
    const cores = navigator.hardwareConcurrency || 4;
    const weak = cores <= 4 ? 0.6 : 1;
    const still = staticAt !== undefined;

    let w = 0, h = 0, dpr = 1;
    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      w = window.innerWidth;
      h = window.innerHeight;
      for (const c of [base, over]) {
        c.width = Math.max(1, Math.round(w * dpr));
        c.height = Math.max(1, Math.round(h * dpr));
      }
    };
    size();

    let renderer: ParticleRenderer | null = null;
    if (!still) renderer = createGLRenderer(base, Math.round((mobile ? 6000 : 18000) * weak));
    if (!renderer) {
      // a canvas that ever held a (failed) WebGL context can't give a 2D one — start from a clean canvas
      base.remove();
      base = makeCanvas();
      size();
      renderer = create2DRenderer(base, Math.round((mobile ? 550 : 1500) * (still ? 1 : weak)));
    }
    const overlay = createOverlay(over, mobile);

    let raf = 0;
    const frame = (now: number) => {
      const t = (now - startAt) / 1000;
      renderer?.draw(t, w, h, dpr);
      overlay?.draw(t, w, h, dpr);
      if (t < T.NAV + 1) raf = requestAnimationFrame(frame);
    };

    const onResize = () => {
      size();
      if (still && staticAt !== undefined) { renderer?.draw(staticAt, w, h, dpr); overlay?.draw(staticAt, w, h, dpr); }
    };
    window.addEventListener("resize", onResize);

    if (still && staticAt !== undefined) {
      renderer?.draw(staticAt, w, h, dpr);
      overlay?.draw(staticAt, w, h, dpr);
    } else {
      raf = requestAnimationFrame(frame);
    }

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer?.dispose();
      base.remove();
    };
  }, [startAt, staticAt]);

  return (
    <div ref={hostRef} aria-hidden className="absolute inset-0">
      <canvas ref={overRef} className="absolute inset-0 h-full w-full font-mono" />
    </div>
  );
}
