"use client";

import Image from "next/image";
import { motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { SwirlCanvas } from "./SwirlCanvas";

const KEY = "qubit:cinematic";
const LINES = ["Initializing qubits…", "Entangling Solana…", "Sealing vaults…", "Scanning for clones…", "Collapse."];

// Timeline (ms)
const TYPE_START = 300;
const CHAR_MS = 26;
const LINE_GAP = 220;
const COLLAPSE_AT = 3300;
const COLLAPSE_MS = 900;
const EXPAND_AT = COLLAPSE_AT + COLLAPSE_MS; // 4200
const DONE_AT = EXPAND_AT + 750; // ~4.95s

function markSeen() {
  try { window.sessionStorage.setItem(KEY, "1"); } catch { /* storage unavailable */ }
}
function seen(): boolean {
  try { return window.sessionStorage.getItem(KEY) != null; } catch { return false; }
}

type Mode = "check" | "play" | "static";

export function Cinematic() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("check");
  const [typed, setTyped] = useState<string[]>([]);
  const [phase, setPhase] = useState<"swirl" | "expand">("swirl");
  const leaving = useRef(false);

  const go = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    markSeen();
    router.replace("/app");
  }, [router]);

  // Decide what to do (client only).
  useEffect(() => {
    router.prefetch("/app");
    if (seen()) { go(); return; }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    markSeen();
    setMode(reduced ? "static" : "play");
  }, [router, go]);

  // Reduced motion: brief static frame.
  useEffect(() => {
    if (mode !== "static") return;
    const id = window.setTimeout(go, 600);
    return () => window.clearTimeout(id);
  }, [mode, go]);

  // Typing + timeline.
  useEffect(() => {
    if (mode !== "play") return;
    const timers: number[] = [];
    let at = TYPE_START;
    LINES.forEach((line, li) => {
      for (let c = 1; c <= line.length; c++) {
        timers.push(window.setTimeout(() => {
          setTyped((prev) => {
            const next = prev.slice();
            next[li] = line.slice(0, c);
            return next;
          });
        }, at));
        at += CHAR_MS;
      }
      at += LINE_GAP;
    });
    timers.push(window.setTimeout(() => setPhase("expand"), EXPAND_AT));
    timers.push(window.setTimeout(go, DONE_AT));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [mode, go]);

  // Esc also skips.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") go(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const activeLine = typed.length - 1;

  return (
    <div className="fixed inset-0 z-[55] overflow-hidden bg-black text-fg">
      <h1 className="sr-only">Entering QUBIT</h1>
      {mode !== "check" && (
        <motion.div
          className="absolute inset-0"
          animate={phase === "expand" ? { opacity: 0, scale: 1.08 } : { opacity: 1, scale: 1 }}
          transition={{ duration: 0.7, ease: [0.65, 0, 0.35, 1] }}
        >
          <SwirlCanvas collapseAt={COLLAPSE_AT} collapseMs={COLLAPSE_MS} staticFrame={mode === "static"} />

          <div className="absolute left-1/2 top-[12%] flex -translate-x-1/2 items-center gap-3">
            <Image src="/logo.png" alt="QUBIT" width={36} height={36} priority className="rounded-lg" />
            <span className="text-sm font-semibold tracking-[0.3em]">QUBIT</span>
          </div>

          <div className="glass absolute bottom-[14%] left-1/2 w-[min(88vw,420px)] -translate-x-1/2 p-5 font-mono text-[13px] leading-6">
            <div className="mb-3 flex gap-1.5" aria-hidden>
              <span className="h-2 w-2 rounded-full bg-graphite" />
              <span className="h-2 w-2 rounded-full bg-graphite" />
              <span className="h-2 w-2 rounded-full bg-graphite" />
            </div>
            <ol className="min-h-[120px]" aria-live="polite">
              {(mode === "static" ? LINES : typed).map((l, i) => (
                <li key={i} className={i === activeLine && mode === "play" ? "text-fg" : "text-ash"}>
                  <span className="text-ash" aria-hidden>{"> "}</span>
                  {l}
                  {i === activeLine && mode === "play" && <span aria-hidden className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-fg" />}
                </li>
              ))}
            </ol>
          </div>
        </motion.div>
      )}

      {phase === "expand" && (
        <motion.div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 h-24 w-24 -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ background: "radial-gradient(circle, rgba(237,237,237,0.9) 0%, rgba(237,237,237,0.25) 35%, rgba(237,237,237,0) 70%)" }}
          initial={{ scale: 0.2, opacity: 1 }}
          animate={{ scale: 30, opacity: 0 }}
          transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
        />
      )}

      <button
        type="button"
        onClick={go}
        className="btn-ghost absolute right-4 top-4 z-10 min-w-[88px] bg-black/40 backdrop-blur"
      >
        Skip
      </button>
    </div>
  );
}
