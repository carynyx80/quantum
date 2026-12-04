"use client";
/**
 * QuantumBackdrop — the single, global, living background of AGORAND.
 * Mounted ONCE in app/layout.tsx; every route (homepage, /enter cinematic, /app/**) shares it.
 * Do not mount it again in pages. To see it, page wrappers must not paint an opaque background
 * (use `.surface` / `.surface-quiet` panels instead of `bg-black` full-bleed sections).
 *
 * What it draws (Canvas 2D, no deps, BLACK + ASH palette only):
 *   - particles that drift and fade in/out of existence (and "tunnel" to a new spot when they vanish),
 *   - each particle flickers between two superposed states (two nearby positions),
 *   - a slow two-source interference field that modulates brightness + paints faint fringes,
 *   - occasional entanglement hairlines between anti-correlated pairs,
 *   - gentle depth parallax with pointer and scroll.
 *
 * INTENSITY API (0..1, default 0.35 = ambient, readable under text):
 *   import { setQuantumIntensity } from "@/components/quantum/api";
 *   setQuantumIntensity(0.9);      // boost, eased (~1.2s)      setQuantumIntensity(1, 300) // ease in 300ms
 *   setQuantumIntensity(null);     // reset to ambient — call this on unmount
 * or, with zero imports:
 *   window.dispatchEvent(new CustomEvent("agorand:quantum", { detail: { intensity: 0.9, ease: 600 } }));
 * Intensity scales particle count, brightness, speed, fringe contrast and entanglement frequency.
 *
 * Perf / a11y: lazy-init in requestIdleCallback after first paint (LCP untouched), DPR capped at 1.5,
 * fewer particles on touch / small / low-core / saveData devices, paused while the tab is hidden,
 * 60fps only while the user interacts or a boost is active, otherwise 30fps; prefers-reduced-motion
 * gets one static frame. The server renders an empty, invisible canvas (no randomness → no hydration mismatch).
 */
import { useEffect, useRef } from "react";
import { QUANTUM_DEFAULT_INTENSITY, QUANTUM_EVENT, type QuantumDetail } from "./api";

type Particle = {
  u: number; v: number; // normalized position 0..1
  z: number; // depth 0.25..1 (parallax + brightness)
  du: number; dv: number; // drift per second (normalized)
  ox: number; oy: number; // superposition offset in CSS px (state 1 = position + offset)
  life: number; rate: number; // existence phase (visible while sin(life) > 0)
  flip: number; state: number; mix: number; // two-state flicker
  r: number; // radius in CSS px
  tone: 0 | 1; // 0 = #EDEDED, 1 = #BDBDBD
  partner: number; // entangled partner index, -1 if none
  leader: boolean; // the pair member that drives shared state
  seed: number;
};

const TAU = Math.PI * 2;
const DPR_CAP = 1.5;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSprite(rgb: string): HTMLCanvasElement {
  const s = document.createElement("canvas");
  s.width = s.height = 32;
  const g = s.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, `rgba(${rgb},1)`);
    grad.addColorStop(0.18, `rgba(${rgb},0.85)`);
    grad.addColorStop(0.45, `rgba(${rgb},0.18)`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
  }
  return s;
}

export function QuantumBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // ---- intensity (listener attached immediately; the field itself starts lazily) ----
    let target = QUANTUM_DEFAULT_INTENSITY;
    let current = QUANTUM_DEFAULT_INTENSITY;
    let easeMs = 1200;
    const applyDetail = (d: QuantumDetail | undefined) => {
      if (!d) return;
      const i = d.intensity;
      target = i == null || !Number.isFinite(i) ? QUANTUM_DEFAULT_INTENSITY : Math.min(1, Math.max(0, i));
      easeMs = typeof d.ease === "number" && d.ease >= 0 ? d.ease : 1200;
      wake();
    };
    const onQuantum = (e: CustomEvent<QuantumDetail>) => applyDetail(e.detail);

    // ---- device budget ----
    const nav = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };
    const saveData = !!nav.connection?.saveData;
    const cores = nav.hardwareConcurrency || 4;
    const lowEnd = cores <= 4 || (nav.deviceMemory ?? 8) <= 4;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const reduceMq = window.matchMedia("(prefers-reduced-motion: reduce)");

    let ctx: CanvasRenderingContext2D | null = null;
    let W = 0, H = 0, dpr = 1;
    let particles: Particle[] = [];
    let sprites: HTMLCanvasElement[] = [];
    let fringe: HTMLCanvasElement | null = null;
    let fringeCtx: CanvasRenderingContext2D | null = null;
    let fringeImg: ImageData | null = null;
    let fringeCell = lowEnd || coarse ? 22 : 16;
    let t = 0;
    let frameNo = 0;
    let raf = 0;
    let lastDraw = 0;
    let lastActivity = 0;
    let started = false;
    let disposed = false;
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    let scrollSmooth = window.scrollY;
    const rand = mulberry32(0xa607a2d);

    window.addEventListener(QUANTUM_EVENT, onQuantum);
    applyDetail(window.__agorandQuantum); // a page may have asked before we mounted
    current = target;

    function budget(): number {
      let n = Math.min(320, Math.max(110, (W * H) / 4200));
      if (coarse || W < 768) n = Math.min(150, n * 0.8);
      if (lowEnd) n *= 0.7;
      if (saveData) n = Math.min(n, 60);
      return Math.round(n);
    }

    function spawn(p: Particle, near?: Particle) {
      if (near) {
        const a = rand() * TAU, d = 0.06 + rand() * 0.18;
        p.u = (near.u + Math.cos(a) * d + 1) % 1;
        p.v = (near.v + Math.sin(a) * d + 1) % 1;
      } else {
        p.u = rand();
        p.v = rand();
      }
      const a = rand() * TAU, d = 3 + rand() * 9;
      p.ox = Math.cos(a) * d;
      p.oy = Math.sin(a) * d;
      p.du = (rand() - 0.5) * 0.006;
      p.dv = (rand() - 0.5) * 0.006 - 0.0015; // faint upward bias
    }

    function build() {
      const n = budget();
      particles = [];
      for (let i = 0; i < n; i++) {
        const z = 0.25 + Math.pow(rand(), 1.6) * 0.75;
        const p: Particle = {
          u: 0, v: 0, z, du: 0, dv: 0, ox: 0, oy: 0,
          life: rand() * TAU, rate: 0.12 + rand() * 0.32,
          flip: rand() * 6, state: rand() < 0.5 ? 0 : 1, mix: 0,
          r: 0.6 + z * (0.75 + rand() * 1.3), tone: rand() < 0.65 ? 0 : 1,
          partner: -1, leader: false, seed: rand(),
        };
        p.mix = p.state;
        spawn(p);
        particles.push(p);
      }
      // ~1 in 7 particles is entangled with a partner: shared existence phase, anti-correlated state.
      const pairs = Math.floor(n / 14);
      for (let k = 0; k < pairs; k++) {
        const a = particles[2 * k * 7 % n], b = particles[(2 * k * 7 + 3) % n];
        if (!a || !b || a === b || a.partner >= 0 || b.partner >= 0) continue;
        const ia = particles.indexOf(a), ib = particles.indexOf(b);
        a.partner = ib; b.partner = ia; a.leader = true;
        b.life = a.life; b.rate = a.rate; b.state = 1 - a.state; b.mix = b.state;
        spawn(b, a);
      }
    }

    function resize() {
      if (!ctx) return;
      const w = window.innerWidth, h = window.innerHeight;
      const nd = Math.min(window.devicePixelRatio || 1, DPR_CAP);
      if (w === W && h === H && nd === dpr) return;
      const firstOrBig = particles.length === 0 || Math.abs(w * h - W * H) / Math.max(1, W * H) > 0.5;
      W = w; H = h; dpr = nd;
      canvas!.width = Math.round(W * dpr);
      canvas!.height = Math.round(H * dpr);
      if (firstOrBig) build(); // normalized coords: small resizes (mobile URL bar) never reshuffle the field
      if (!saveData) {
        fringeCell = lowEnd || coarse ? 22 : 16;
        fringe = fringe ?? document.createElement("canvas");
        fringe.width = Math.ceil(W / fringeCell);
        fringe.height = Math.ceil(H / fringeCell);
        fringeCtx = fringe.getContext("2d");
        fringeImg = fringeCtx ? fringeCtx.createImageData(fringe.width, fringe.height) : null;
      }
    }

    // Two slowly wandering coherent sources → double-slit style intensity ∈ [0, 1]:
    // cos²(kΔ/2) gives the stable hyperbolic fringes, a soft travelling ripple keeps them breathing.
    function sources(time: number) {
      return [
        0.28 + 0.14 * Math.sin(time * 0.043), 0.38 + 0.18 * Math.cos(time * 0.031),
        0.72 + 0.12 * Math.cos(time * 0.037), 0.62 + 0.16 * Math.sin(time * 0.027),
      ] as const;
    }
    const K = TAU / 190; // wavelength ~190 CSS px
    const OMEGA = 0.5;
    function wave(x: number, y: number, s: readonly number[], time: number) {
      const d1 = Math.hypot(x - s[0]! * W, y - s[1]! * H);
      const d2 = Math.hypot(x - s[2]! * W, y - s[3]! * H);
      const f = Math.cos(K * (d1 - d2) * 0.5);
      const r = Math.sin(K * (d1 + d2) * 0.25 - OMEGA * time);
      return f * f * (0.6 + 0.4 * r * r);
    }

    function step(dt: number) {
      const tau = Math.max(0.05, easeMs / 3000);
      current += (target - current) * (1 - Math.exp(-dt / tau));
      const speed = 0.6 + 0.9 * current;
      t += dt * speed;
      pointer.x += (pointer.tx - pointer.x) * (1 - Math.exp(-dt / 0.6));
      pointer.y += (pointer.ty - pointer.y) * (1 - Math.exp(-dt / 0.6));
      scrollSmooth += (window.scrollY - scrollSmooth) * (1 - Math.exp(-dt / 0.25));

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        p.u = (p.u + p.du * dt * speed + 1) % 1;
        p.v = (p.v + p.dv * dt * speed + 1) % 1;
        if (p.partner >= 0 && !p.leader) continue; // follower: phase/state driven by leader below
        p.life += p.rate * dt * speed;
        if (p.life >= TAU) {
          p.life -= TAU;
          spawn(p); // tunnel: re-appear elsewhere
          const q = p.partner >= 0 ? particles[p.partner] : undefined;
          if (q) { q.life = p.life; spawn(q, p); }
        }
        p.flip -= dt * speed * (0.6 + current);
        if (p.flip <= 0) {
          p.state = 1 - p.state;
          p.flip = 1.2 + rand() * 7;
        }
        const q = p.partner >= 0 ? particles[p.partner] : undefined;
        if (q) { q.life = p.life; q.state = 1 - p.state; }
      }
      for (const p of particles) p.mix += (p.state - p.mix) * (1 - Math.exp(-dt / 0.09));
    }

    function draw(time: number) {
      if (!ctx) return;
      const I = current;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas!.width, canvas!.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = sources(time);

      // Interference fringes: tiny buffer, upscaled with smoothing. Updated every other frame.
      if (fringe && fringeCtx && fringeImg) {
        if (frameNo % 2 === 0) {
          const fw = fringe.width, fh = fringe.height, data = fringeImg.data;
          const amp = 7 + 22 * I; // max alpha out of 255 (≈ 0.03–0.11)
          for (let y = 0; y < fh; y++) {
            const cy = (y + 0.5) * fringeCell;
            const vy = (cy / H - 0.5) * 2;
            for (let x = 0; x < fw; x++) {
              const cx = (x + 0.5) * fringeCell;
              const vx = (cx / W - 0.5) * 2;
              const w = wave(cx, cy, s, time);
              const vign = Math.max(0, 1 - 0.55 * (vx * vx + vy * vy));
              const o = (y * fw + x) * 4;
              data[o] = 237; data[o + 1] = 237; data[o + 2] = 237;
              data[o + 3] = Math.pow(w, 2.5) * amp * vign;
            }
          }
          fringeCtx.putImageData(fringeImg, 0, 0);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(fringe, 0, 0, fringe.width * fringeCell, fringe.height * fringeCell);
      }

      const activeCount = Math.round(particles.length * (0.5 + 0.5 * I));
      const gain = 0.55 + 0.9 * I;
      const pos = (p: Particle, which: number) => {
        const par = 28 * p.z;
        let x = p.u * W + pointer.x * par + (which ? p.ox : 0);
        let y = p.v * H + pointer.y * par * 0.7 - scrollSmooth * 0.05 * p.z + (which ? p.oy : 0);
        x = ((x + 24) % (W + 48) + (W + 48)) % (W + 48) - 24;
        y = ((y + 24) % (H + 48) + (H + 48)) % (H + 48) - 24;
        return [x, y] as const;
      };
      const env = (p: Particle) => {
        const e = Math.sin(p.life) * 0.7 + 0.3; // visible ~60% of the cycle, soft fade at both ends
        return e > 0 ? Math.pow(e, 1.3) : 0;
      };

      // Entanglement hairlines (drawn under particles, only some pairs at a time).
      ctx.lineWidth = 0.6;
      const maxD = Math.min(W, H) * 0.32;
      for (let i = 0; i < activeCount; i++) {
        const p = particles[i]!;
        if (!p.leader || p.partner >= activeCount) continue;
        const q = particles[p.partner];
        if (!q) continue;
        const e = env(p);
        if (e < 0.15) continue;
        const gate = Math.pow(Math.max(0, Math.sin(time * 0.11 + p.seed * TAU)), 3) * (0.4 + 0.6 * I);
        if (gate < 0.02) continue;
        const [ax, ay] = pos(p, Math.round(p.mix));
        const [bx, by] = pos(q, Math.round(q.mix));
        const d = Math.hypot(ax - bx, ay - by);
        if (d > maxD) continue;
        const a = e * gate * (1 - d / maxD) * 0.32 * gain;
        ctx.strokeStyle = `rgba(189,189,189,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }

      for (let i = 0; i < activeCount; i++) {
        const p = particles[i]!;
        const e = env(p);
        if (e <= 0.002) continue;
        const [x0, y0] = pos(p, 0);
        const w = wave(x0, y0, s, time);
        const bright = 0.4 + 0.6 * w;
        const transit = p.mix > 0.04 && p.mix < 0.96;
        const flicker = transit ? 0.55 + 0.45 * Math.sin(time * 47 + p.seed * 100) : 1;
        const base = Math.min(0.9, e * bright * (0.3 + 0.7 * p.z) * gain * flicker);
        const size = p.r * 6.5;
        const sprite = sprites[p.tone]!;
        for (let which = 0; which < 2; which++) {
          const weight = which ? p.mix : 1 - p.mix;
          if (weight < 0.02) continue;
          const [x, y] = which ? pos(p, 1) : [x0, y0];
          ctx.globalAlpha = base * weight;
          ctx.drawImage(sprite, x - size / 2, y - size / 2 - w * 2 * p.z, size, size);
        }
      }
      ctx.globalAlpha = 1;
      frameNo++;
    }

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      const busy = now - lastActivity < 2500 || Math.abs(target - current) > 0.01 || current > 0.6;
      const minGap = busy ? 1000 / 60 - 1.5 : 1000 / 30 - 1.5;
      if (now - lastDraw < minGap) return;
      const dt = Math.min(0.1, (now - lastDraw) / 1000);
      lastDraw = now;
      step(dt);
      draw(t);
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    function play() {
      if (!started || disposed || raf || document.hidden || reduceMq.matches) return;
      lastDraw = performance.now();
      raf = requestAnimationFrame(frame);
    }
    function staticFrame() {
      // Reduced motion: a single, settled frame at a fixed time (deterministic look, no animation).
      for (const p of particles) p.mix = p.state;
      draw(t);
    }
    function wake() {
      lastActivity = performance.now();
      if (started && reduceMq.matches) {
        current = target;
        staticFrame();
      }
    }

    // ---- listeners ----
    let resizeRaf = 0;
    const onResize = () => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resize();
        if (reduceMq.matches) staticFrame();
      });
    };
    const onPointer = (e: PointerEvent) => {
      if (!W) return;
      pointer.tx = (e.clientX / W - 0.5) * 2;
      pointer.ty = (e.clientY / H - 0.5) * 2;
      lastActivity = performance.now();
    };
    const onScroll = () => { lastActivity = performance.now(); };
    const onVisibility = () => (document.hidden ? stop() : play());
    const onReduce = () => {
      if (reduceMq.matches) { stop(); staticFrame(); } else play();
    };

    function init() {
      if (disposed || started) return;
      ctx = canvas!.getContext("2d", { alpha: true });
      if (!ctx) return;
      started = true;
      sprites = [makeSprite("237,237,237"), makeSprite("189,189,189")];
      resize();
      window.addEventListener("resize", onResize, { passive: true });
      window.addEventListener("pointermove", onPointer, { passive: true });
      window.addEventListener("scroll", onScroll, { passive: true });
      document.addEventListener("visibilitychange", onVisibility);
      reduceMq.addEventListener("change", onReduce);
      t = 4; // start mid-flow so the first frame already looks alive
      for (let i = 0; i < 30; i++) step(1 / 30); // settle states/mixes without drawing
      draw(t);
      canvas!.style.opacity = "1"; // CSS fades it in
      if (!reduceMq.matches) play();
    }

    type IdleWin = Window & {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const w = window as IdleWin;
    let idleId = 0;
    let timeoutId = 0;
    // after first paint: rAF → idle (or a short timeout where rIC is unavailable, e.g. Safari)
    const kick = requestAnimationFrame(() => {
      if (w.requestIdleCallback) idleId = w.requestIdleCallback(init, { timeout: 1500 });
      else timeoutId = window.setTimeout(init, 250);
    });

    return () => {
      disposed = true;
      stop();
      cancelAnimationFrame(kick);
      cancelAnimationFrame(resizeRaf);
      if (idleId && w.cancelIdleCallback) w.cancelIdleCallback(idleId);
      if (timeoutId) clearTimeout(timeoutId);
      window.removeEventListener(QUANTUM_EVENT, onQuantum);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      reduceMq.removeEventListener("change", onReduce);
    };
  }, []);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full opacity-0 transition-opacity duration-[1600ms] ease-out"
      />
      {/* static vignette: keeps the center readable and the edges deep, costs nothing per frame */}
      <div className="absolute inset-0 [background:radial-gradient(120%_85%_at_50%_40%,transparent_0%,rgba(10,10,10,0.35)_60%,rgba(10,10,10,0.85)_100%)]" />
    </div>
  );
}

export default QuantumBackdrop;
