"use client";

import { motion, useInView, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";

/** Deterministic integer hash -> [0,1). Safe during render (identical on server and client). */
function hash(i: number, salt = 0): number {
  let x = (i * 374761393 + salt * 668265263) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return ((x >>> 0) % 10000) / 10000;
}

const EASE = [0.22, 1, 0.36, 1] as const;

/* ---------------- Superposition: many buys collapse into one price ---------------- */
export function SuperpositionVisual() {
  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref, { once: true, margin: "-60px" });
  const dots = Array.from({ length: 56 }, (_, i) => ({
    x: 30 + hash(i, 1) * 340,
    y: 30 + hash(i, 2) * 200,
    tx: 40 + (i / 55) * 320,
  }));
  return (
    <svg ref={ref} viewBox="0 0 400 300" className="h-full w-full" role="img" aria-label="Scattered buy orders collapsing into one clearing price">
      <text x="20" y="24" className="fill-ash font-mono" fontSize="10" letterSpacing="1.5">COMMIT WINDOW · 5–15 MIN</text>
      {dots.map((d, i) => (
        <motion.circle
          key={i}
          r={2.4}
          initial={{ cx: d.x, cy: d.y, opacity: 0.9 }}
          animate={inView ? { cx: d.tx, cy: 200, opacity: [0.9, 1, 0.5] } : undefined}
          transition={{ duration: 1.6, delay: 0.4 + hash(i, 3) * 0.6, ease: EASE }}
          fill={i % 3 === 0 ? "#EDEDED" : "#8A8A8A"}
        />
      ))}
      <motion.line
        x1={40} x2={360} y1={200} y2={200}
        stroke="#EDEDED" strokeWidth={1.5} strokeDasharray="320 320"
        initial={{ strokeDashoffset: 320, opacity: 0 }}
        animate={inView ? { strokeDashoffset: 0, opacity: 1 } : undefined}
        transition={{ duration: 0.9, delay: 2.2, ease: EASE }}
      />
      <motion.text
        x="360" y="190" textAnchor="end" className="fill-fg font-mono" fontSize="11"
        initial={{ opacity: 0 }} animate={inView ? { opacity: 1 } : undefined} transition={{ delay: 2.8 }}
      >
        ONE CLEARING PRICE
      </motion.text>
      <motion.text
        x="40" y="232" className="fill-ash font-mono" fontSize="10"
        initial={{ opacity: 0 }} animate={inView ? { opacity: 1 } : undefined} transition={{ delay: 3 }}
      >
        Every wallet in the window pays the same. No slot-0 advantage.
      </motion.text>
    </svg>
  );
}

/* ---------------- Vault: WOTS chain + 24h timelock countdown ---------------- */
function fmt(sec: number) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}
export function VaultVisual() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const reduced = useReducedMotion();
  const TOTAL = 24 * 3600;
  const [left, setLeft] = useState(TOTAL);
  useEffect(() => {
    if (!inView || reduced) return;
    const id = window.setInterval(() => setLeft((l) => (l <= 1 ? TOTAL : l - 1)), 1000);
    return () => window.clearInterval(id);
  }, [inView, reduced, TOTAL]);
  const pct = left / TOTAL;
  const C = 2 * Math.PI * 70;
  return (
    <div ref={ref} className="flex h-full w-full flex-col items-center justify-center gap-6 p-6">
      <div className="relative h-44 w-44">
        <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90" aria-hidden>
          <circle cx="80" cy="80" r="70" fill="none" stroke="rgba(237,237,237,0.08)" strokeWidth="2" />
          <circle cx="80" cy="80" r="70" fill="none" stroke="#EDEDED" strokeWidth="2" strokeDasharray={C} strokeDashoffset={C * (1 - pct)} strokeLinecap="round" />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="label mb-0.5">Timelock</span>
          <span className="font-mono text-2xl tabular-nums text-fg" aria-live="off">{fmt(left)}</span>
        </div>
      </div>
      <div className="flex items-center gap-1.5" aria-label="One-time Winternitz key chain">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className={`h-6 w-6 rounded-md border ${i < 3 ? "border-fg/10 bg-graphite" : i === 3 ? "border-fg bg-fg/10" : "border-fg/15"}`} />
        ))}
      </div>
      <p className="text-center font-mono text-[11px] uppercase tracking-[0.14em] text-ash">WOTS key #4 · used once, then rotated</p>
    </div>
  );
}

/* ---------------- Entangled pairs ---------------- */
export function EntangledVisual() {
  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref);
  const loop = { duration: 3, repeat: Infinity, ease: "easeInOut" as const };
  return (
    <svg ref={ref} viewBox="0 0 400 300" className="h-full w-full" role="img" aria-label="Two coins linked so that their states move together">
      <motion.line x1={110} y1={150} x2={290} y2={150} stroke="#8A8A8A" strokeDasharray="3 5"
        animate={inView ? { strokeDashoffset: [0, -16] } : undefined} transition={{ duration: 1, repeat: Infinity, ease: "linear" }} />
      {[110, 290].map((cx, k) => (
        <g key={cx}>
          <circle cx={cx} cy={150} r={46} fill="none" stroke="rgba(237,237,237,0.15)" />
          <motion.circle cx={cx} r={10} fill="#EDEDED"
            initial={{ cy: 150 }}
            animate={inView ? { cy: k === 0 ? [118, 182, 118] : [182, 118, 182] } : undefined}
            transition={loop} />
          <text x={cx} y={222} textAnchor="middle" className="fill-ash font-mono" fontSize="11">{k === 0 ? "$ALPHA" : "$OMEGA"}</text>
        </g>
      ))}
      <text x="200" y="60" textAnchor="middle" className="fill-ash-light font-mono" fontSize="10" letterSpacing="1.5">ENTANGLED</text>
    </svg>
  );
}

/* ---------------- Clone shield ---------------- */
export function CloneVisual() {
  return (
    <div className="grid h-full grid-cols-2 gap-4 p-6">
      {[
        { t: "$NOVA", tag: "ORIGINAL", note: "First mint · verified", strong: true },
        { t: "$NOVA", tag: "COPY", note: "Same ticker · 3h later", strong: false },
      ].map((c, i) => (
        <motion.div
          key={c.tag}
          className={`flex flex-col justify-between rounded-xl border p-4 ${c.strong ? "border-fg/30 bg-graphite" : "border-fg/10 bg-black"}`}
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: c.strong ? 1 : 0.55, y: 0 }}
          viewport={{ once: true }}
          transition={{ delay: 0.3 + i * 0.4, duration: 0.6, ease: EASE }}
        >
          <span className={`self-start rounded-full px-2.5 py-1 font-mono text-[10px] tracking-[0.16em] ${c.strong ? "bg-fg text-black" : "border border-ash text-ash line-through"}`}>
            {c.tag}
          </span>
          <div>
            <div className={`text-2xl font-semibold tracking-tight ${c.strong ? "text-fg" : "text-ash"}`}>{c.t}</div>
            <div className="mt-1 text-xs text-ash">{c.note}</div>
          </div>
        </motion.div>
      ))}
    </div>
  );
}

/* ---------------- Quantum score gauge ---------------- */
const FACTORS = [
  { k: "Sealed dev funds", max: 20, v: 20 },
  { k: "Locked liquidity", max: 20, v: 18 },
  { k: "Revoked authorities", max: 20, v: 20 },
  { k: "Clone status", max: 15, v: 15 },
  { k: "Holder concentration", max: 15, v: 9 },
  { k: "Sniper share", max: 10, v: 8 },
];
const ARC = Math.PI * 85;
export function ScoreVisual() {
  const total = FACTORS.reduce((a, f) => a + f.v, 0);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-60px" });
  return (
    <div ref={ref} className="grid h-full grid-cols-1 items-center gap-4 p-6 sm:grid-cols-[auto,1fr]">
      <div className="relative mx-auto h-28 w-48 sm:h-32 sm:w-52">
        <svg viewBox="0 0 200 110" className="h-full w-full" aria-hidden>
          <path d="M15 100 A85 85 0 0 1 185 100" fill="none" stroke="rgba(237,237,237,0.08)" strokeWidth="8" strokeLinecap="round" />
          <motion.path d="M15 100 A85 85 0 0 1 185 100" fill="none" stroke="#EDEDED" strokeWidth="8" strokeLinecap="round"
            strokeDasharray={`${ARC} ${ARC}`}
            initial={{ strokeDashoffset: ARC }} animate={inView ? { strokeDashoffset: ARC * (1 - total / 100) } : undefined} transition={{ duration: 1.6, ease: EASE }} />
        </svg>
        <div className="absolute inset-x-0 bottom-0 text-center">
          <div className="text-4xl font-semibold tabular-nums tracking-tight">{total}</div>
          <div className="label mb-0">/ 100 · example</div>
        </div>
      </div>
      <ul className="space-y-2">
        {FACTORS.map((f, i) => (
          <li key={f.k} className="text-xs">
            <div className="flex justify-between text-ash-light"><span>{f.k}</span><span className="font-mono tabular-nums text-ash">{f.v}/{f.max}</span></div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-fg/[0.08]">
              <motion.div className="h-full origin-left rounded-full bg-ash-light" style={{ width: `${(f.v / f.max) * 100}%` }}
                initial={{ scaleX: 0 }} animate={inView ? { scaleX: 1 } : undefined} transition={{ duration: 1, delay: 0.2 + i * 0.08, ease: EASE }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- Normal launchpad vs AGORAND ---------------- */
function Lane({ blocked }: { blocked: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref);
  const bots = [0, 1, 2, 3];
  const humans = [0, 1, 2, 3, 4];
  return (
    <svg ref={ref} viewBox="0 0 300 220" className="h-full w-full" aria-hidden>
      <line x1={220} y1={20} x2={220} y2={200} stroke={blocked ? "#EDEDED" : "rgba(237,237,237,0.12)"} strokeWidth={blocked ? 2 : 1} strokeDasharray={blocked ? undefined : "4 4"} />
      <text x={228} y={30} className="fill-ash font-mono" fontSize="9">{blocked ? "SEALED" : "OPEN"}</text>
      {bots.map((b) => (
        <motion.g key={`b${b}`}
          initial={{ x: 0, opacity: 0 }}
          animate={inView ? (blocked ? { x: [0, 196, 190], opacity: [0, 1, 0] } : { x: [0, 260], opacity: [0, 1] }) : undefined}
          transition={{ duration: blocked ? 1.6 : 0.9, delay: b * 0.5, repeat: Infinity, repeatDelay: 1.2, ease: "easeIn" }}>
          <rect x={10} y={36 + b * 40} width={12} height={12} fill="none" stroke="#8A8A8A" />
          <text x={8} y={32 + b * 40} className="fill-ash font-mono" fontSize="7">BOT</text>
        </motion.g>
      ))}
      {humans.map((h) => (
        <motion.circle key={`h${h}`} cx={10} cy={30 + h * 38} r={4} fill="#EDEDED"
          initial={{ x: 0, opacity: 0 }}
          animate={inView ? { x: [0, 260], opacity: [0, 1, 1] } : undefined}
          transition={{ duration: blocked ? 2.2 : 3.4, delay: 0.3 + h * 0.45, repeat: Infinity, repeatDelay: 0.8, ease: "easeInOut" }} />
      ))}
    </svg>
  );
}
export function VersusVisual() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {[{ t: "Normal launchpad", s: "Bots land in slot 0. You buy their exit.", b: false }, { t: "AGORAND", s: "Sniper buys hit the seal. Humans clear together.", b: true }].map((l) => (
        <div key={l.t} className={`${l.b ? "surface" : "surface-quiet"} p-5`}>
          <div className="flex items-baseline justify-between">
            <h3 className="text-lg font-semibold tracking-tight">{l.t}</h3>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-ash">{l.b ? "blocked" : "sniped"}</span>
          </div>
          <div className="mt-3 aspect-[300/220] w-full"><Lane blocked={l.b} /></div>
          <p className="mt-3 text-sm text-ash-light">{l.s}</p>
        </div>
      ))}
    </div>
  );
}
