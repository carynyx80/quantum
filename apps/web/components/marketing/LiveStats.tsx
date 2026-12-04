"use client";

import { API, type PlatformStats } from "@qubit/shared";
import { useEffect, useState } from "react";
import { SimField } from "./SimField";

type State =
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "ok"; stats: PlatformStats };

const nf = new Intl.NumberFormat("en-US");

function lamportsToSol(l: string | null): string | null {
  if (l == null || !/^\d+$/.test(l)) return null;
  const v = BigInt(l);
  const whole = v / 1_000_000_000n;
  const frac = Number(v % 1_000_000_000n) / 1e9;
  const n = Number(whole) + frac;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 }).format(n);
}

/** Real numbers only. Shows "—" whenever the API is unreachable or a value is null. */
export function LiveStats() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const base = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
    if (!base) { setState({ kind: "offline" }); return; }
    let cancelled = false;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6000);
    fetch(`${base}${API.stats}`, { signal: ctrl.signal, headers: { accept: "application/json" } })
      .then((r) => (r.ok ? (r.json() as Promise<PlatformStats>) : Promise.reject(new Error(String(r.status)))))
      .then((stats) => {
        if (cancelled) return;
        if (!stats || typeof stats !== "object" || stats.source === "down") setState({ kind: "offline" });
        else setState({ kind: "ok", stats });
      })
      .catch(() => { if (!cancelled) setState({ kind: "offline" }); })
      .finally(() => window.clearTimeout(timer));
    return () => { cancelled = true; window.clearTimeout(timer); ctrl.abort(); };
  }, []);

  const s = state.kind === "ok" ? state.stats : null;
  const items = [
    { label: "Launches", value: s?.launches != null ? nf.format(s.launches) : null },
    { label: "Sniper buys blocked", value: s?.sniperBuysBlocked != null ? nf.format(s.sniperBuysBlocked) : null },
    { label: "Funds sealed", value: s ? lamportsToSol(s.fundsSealedLamports) : null, unit: "SOL" },
  ];

  const status =
    state.kind === "loading" ? { text: "Connecting…", dot: "bg-ash" }
    : state.kind === "offline" ? { text: "API offline", dot: "bg-graphite border border-ash" }
    : state.stats.source === "degraded" ? { text: "Live · degraded", dot: "bg-ash-light" }
    : { text: "Live", dot: "bg-fg animate-pulse" };

  return (
    <section id="stats" aria-labelledby="stats-title" className="relative isolate scroll-mt-20 overflow-hidden px-5 py-28 sm:px-8 md:py-40">
      <SimField variant="foam" className="-z-10" />
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="label font-mono">Live stats</p>
            <h2 id="stats-title" className="mt-3 font-display text-4xl font-semibold tracking-tightest sm:text-5xl">Measured, not marketed.</h2>
          </div>
          <p className="inline-flex min-h-[32px] items-center gap-2 rounded-full bg-black/40 px-3 font-mono ring-1 ring-inset ring-fg/10 backdrop-blur-sm text-xs text-ash-light" role="status" aria-live="polite">
            <span aria-hidden className={`h-2 w-2 rounded-full ${status.dot}`} />
            {status.text}
          </p>
        </div>
        <dl className="mt-12 grid gap-4 sm:grid-cols-3">
          {items.map((it) => (
            <div key={it.label} className="surface-quiet p-6">
              <dt className="label">{it.label}</dt>
              <dd className="mt-3 flex h-14 items-baseline gap-2 text-5xl font-semibold tabular-nums tracking-tight">
                {it.value ?? <span className="text-ash" aria-label="unavailable">—</span>}
                {it.value && it.unit ? <span className="text-base font-normal text-ash">{it.unit}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
