"use client";

import Image from "next/image";
import { AnimatePresence, motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { QuantumStage } from "./QuantumStage";
import { CHAR_S, LINE_GAP_S, T, TERMINAL_LINES, TYPE_START } from "./timeline";

const KEY = "agorand:cinematic";
const WORDMARK = "AGORAND";
const CIPHER = "0123456789ABCDEF#$%&*+=<>";

function markSeen() {
  try { window.sessionStorage.setItem(KEY, "1"); } catch { /* storage unavailable */ }
}
function seen(): boolean {
  try { return window.sessionStorage.getItem(KEY) != null; } catch { return false; }
}
function quantum(intensity: number) {
  window.dispatchEvent(new CustomEvent("agorand:quantum", { detail: { intensity } }));
}

type Mode = "check" | "play" | "static";
type Phase = "intro" | "logo" | "implode" | "silence" | "flash";

/** Wordmark that decrypts from cipher noise into AGORAND. Random glyphs only ever appear client-side, post-mount. */
function DecryptWordmark() {
  const [text, setText] = useState(WORDMARK.replace(/./g, " "));
  useEffect(() => {
    const start = performance.now();
    const id = window.setInterval(() => {
      const p = Math.min(1, (performance.now() - start) / 700);
      const solved = Math.floor(p * WORDMARK.length);
      setText(WORDMARK.split("").map((c, i) => (i < solved ? c : CIPHER[Math.floor(Math.random() * CIPHER.length)])).join(""));
      if (p >= 1) window.clearInterval(id);
    }, 40);
    return () => window.clearInterval(id);
  }, []);
  return <>{text}</>;
}

export function Cinematic() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("check");
  const [startAt, setStartAt] = useState(0);
  const [typed, setTyped] = useState<string[]>([]);
  const [done, setDone] = useState<number>(-1); // index of the last fully typed line
  const [phase, setPhase] = useState<Phase>("intro");
  const leaving = useRef(false);
  const decided = useRef(false);

  const go = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    markSeen();
    quantum(0.3);
    router.replace("/app");
  }, [router]);

  // Decide once (client only; the ref survives strict-mode effect replays so a dev remount doesn't self-skip).
  useEffect(() => {
    router.prefetch("/app");
    if (decided.current) return;
    decided.current = true;
    if (seen()) { go(); return; }
    markSeen(); // once per session, even if the user reloads mid-sequence
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setStartAt(performance.now());
    setMode(reduced ? "static" : "play");
  }, [router, go]);

  // Reduced motion: one still frame, then straight in.
  useEffect(() => {
    if (mode !== "static") return;
    const id = window.setTimeout(go, 600);
    return () => window.clearTimeout(id);
  }, [mode, go]);

  // The DOM timeline (terminal, logo, backdrop intensity, navigation), aligned to the canvas clock via startAt.
  useEffect(() => {
    if (mode !== "play") return;
    const timers: number[] = [];
    const at = (s: number, fn: () => void) => {
      timers.push(window.setTimeout(fn, Math.max(0, startAt + s * 1000 - performance.now())));
    };

    let s = TYPE_START;
    TERMINAL_LINES.forEach((line, li) => {
      for (let c = 1; c <= line.length; c++) {
        at(s, () => setTyped((prev) => {
          const next = prev.slice();
          next[li] = line.slice(0, c);
          return next;
        }));
        s += CHAR_S;
      }
      at(s, () => setDone(li));
      s += LINE_GAP_S;
    });

    at(0, () => quantum(0.12));
    at(T.BURST, () => quantum(0.75));
    at(T.LOCK0, () => quantum(0.55));
    at(T.LOGO, () => setPhase("logo"));
    at(T.IMP0, () => { setPhase("implode"); quantum(1); });
    at(T.IMP1, () => { setPhase("silence"); quantum(0); });
    at(T.FLASH, () => { setPhase("flash"); quantum(1); });
    at(T.NAV, go);
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [mode, startAt, go]);

  // Esc also skips.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") go(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const still = mode === "static";
  const lines = still ? TERMINAL_LINES : typed;
  const active = typed.length - 1;
  const showBrand = still || phase === "logo";
  const showTerminal = still || phase === "intro" || phase === "logo";

  return (
    <div className="fixed inset-0 z-[55] overflow-hidden bg-[#0A0A0A] font-sans text-[#EDEDED]">
      <h1 className="sr-only">Entering AGORAND</h1>

      {mode !== "check" && (
        <>
          <QuantumStage startAt={startAt} staticAt={still ? 3.6 : undefined} />

          {/* Logo at the heart of the privacy rings; it is swallowed by the implosion. */}
          <AnimatePresence>
            {showBrand && (
              <motion.div
                key="logo"
                className="pointer-events-none absolute left-1/2 top-1/2 -ml-7 -mt-7 h-14 w-14 sm:-ml-9 sm:-mt-9 sm:h-[72px] sm:w-[72px]"
                initial={still ? false : { opacity: 0, scale: 0.4, filter: "blur(12px)" }}
                animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, scale: 0, rotate: 200, filter: "blur(6px)", transition: { duration: 0.55, ease: [0.7, 0, 0.84, 0] } }}
                transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
              >
                <Image src="/logo.png" alt="" fill sizes="72px" priority className="rounded-2xl object-cover shadow-[0_0_60px_rgba(237,237,237,0.25)]" />
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showBrand && (
              <motion.div
                key="wordmark"
                className="pointer-events-none absolute inset-x-0 top-[9%] text-center sm:top-[10%]"
                initial={still ? false : { opacity: 0, y: -8, letterSpacing: "0.9em" }}
                animate={{ opacity: 1, y: 0, letterSpacing: "0.5em" }}
                exit={{ opacity: 0, scale: 0.6, y: 120, filter: "blur(8px)", transition: { duration: 0.5, ease: [0.7, 0, 0.84, 0] } }}
                transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className="pl-[0.5em] font-display text-3xl font-semibold text-[#EDEDED] sm:text-5xl" aria-hidden>
                  {still ? WORDMARK : <DecryptWordmark />}
                </div>
                <div className="mt-3 font-mono text-[10px] uppercase tracking-[0.35em] text-[#8A8A8A] sm:text-xs">
                  privacy rings · sealed
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Terminal */}
          <AnimatePresence>
            {showTerminal && (
              <motion.div
                key="terminal"
                className="absolute inset-x-0 bottom-[7%] mx-auto w-[min(92vw,460px)] rounded-xl border border-[#1C1C1C] bg-[#0A0A0A]/75 font-mono text-[12px] leading-6 shadow-[0_0_80px_rgba(10,10,10,0.9)] backdrop-blur-md sm:bottom-[8%] sm:left-10 sm:right-auto sm:mx-0 sm:text-[13px]"
                initial={still ? false : { opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8, filter: "blur(6px)", transition: { duration: 0.3 } }}
                transition={{ duration: 0.5, delay: still ? 0 : 0.3 }}
              >
                <div className="flex items-center gap-1.5 border-b border-[#1C1C1C] px-4 py-2" aria-hidden>
                  <span className="h-2 w-2 rounded-full bg-[#1C1C1C]" />
                  <span className="h-2 w-2 rounded-full bg-[#1C1C1C]" />
                  <span className="h-2 w-2 rounded-full bg-[#1C1C1C]" />
                  <span className="ml-2 text-[10px] uppercase tracking-[0.25em] text-[#8A8A8A]">agorand://enter — tty0</span>
                </div>
                <ol className="min-h-[168px] px-4 py-3" aria-live="polite">
                  {lines.map((l, i) => {
                    const isActive = !still && i === active && done < i;
                    const isLast = i === TERMINAL_LINES.length - 1;
                    const finished = still || done >= i;
                    return (
                      <li key={i} className={`flex justify-between gap-3 ${isActive || (isLast && finished) ? "text-[#EDEDED]" : "text-[#BDBDBD]"}`}>
                        <span>
                          <span className="text-[#8A8A8A]" aria-hidden>{"> "}</span>
                          {l}
                          {(isActive || (isLast && finished && !still)) && (
                            <span aria-hidden className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-[#EDEDED]" />
                          )}
                        </span>
                        {finished && !isLast && <span className="text-[#8A8A8A]" aria-hidden>[ok]</span>}
                      </li>
                    );
                  })}
                </ol>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Fly-through: the whole frame pushes toward the light as it detonates. */}
          {phase === "flash" && (
            <motion.div
              aria-hidden
              className="pointer-events-none absolute inset-0"
              style={{ background: "radial-gradient(circle at 50% 50%, rgba(237,237,237,0) 0%, rgba(10,10,10,0) 30%, rgba(10,10,10,0.85) 100%)" }}
              initial={{ opacity: 0, scale: 1 }}
              animate={{ opacity: 1, scale: 1.6 }}
              transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            />
          )}
        </>
      )}

      <button
        type="button"
        onClick={go}
        aria-label="Skip intro"
        className="absolute right-4 top-4 z-10 inline-flex min-h-[44px] min-w-[88px] items-center justify-center gap-2 rounded-full border border-[#1C1C1C] bg-[#0A0A0A]/60 px-4 font-mono text-xs uppercase tracking-[0.2em] text-[#BDBDBD] backdrop-blur transition-colors hover:border-[#8A8A8A] hover:text-[#EDEDED] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EDEDED]"
      >
        Skip
        <kbd aria-hidden className="rounded border border-[#1C1C1C] px-1 text-[10px] text-[#8A8A8A]">Esc</kbd>
      </button>
    </div>
  );
}
