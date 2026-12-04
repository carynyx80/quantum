import Link from "next/link";
import { HeroFieldLazy } from "./HeroFieldLazy";
import { BetaBadge } from "./BetaBadge";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative isolate flex min-h-[100svh] cursor-crosshair items-center overflow-hidden">
      <div className="absolute inset-0 -z-10">
        <HeroFieldLazy />
        {/* keeps the headline legible over the brightest particles; no layout impact */}
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/70 via-black/20 to-transparent" />
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-black/80" />
      </div>
      <div className="mx-auto w-full max-w-6xl px-5 pb-20 pt-36 sm:px-8">
        <BetaBadge className="mb-8 sm:hidden" />
        <p className="label font-mono">Privacy · Quantum · Solana</p>
        <h1
          id="hero-title"
          className="mt-4 text-balance break-words font-display text-[clamp(1.75rem,9vw,7.5rem)] font-semibold leading-[0.9] tracking-tightest text-fg"
        >
          THE FIRST PRIVACY QUANTUM LAUNCHPAD{" "}
          <span className="mt-5 block text-[clamp(1.05rem,3.4vw,2.6rem)] leading-[1.05] tracking-tight text-ash-light">
            POWERED BY HELIUS PRIVACY RINGS.
          </span>
        </h1>
        <p className="mt-8 max-w-xl text-lg leading-relaxed text-ash sm:text-xl">
          Private launches, trades and payouts. On Solana.
        </p>
        <div className="mt-10 flex flex-wrap items-center gap-3">
          <Link href="/enter" className="btn-primary min-h-[60px] cursor-pointer px-10 text-lg">
            Enter App
          </Link>
          <a href="#privacy" className="btn-ghost min-h-[60px] cursor-pointer bg-black/30 px-7 text-base backdrop-blur-sm">
            How it works
          </a>
        </div>
        <p aria-hidden className="mt-10 font-mono text-[11px] uppercase tracking-[0.18em] text-ash">
          <span className="hidden md:inline">Move to observe · Click to collapse</span>
          <span className="md:hidden">Touch to observe · Tap to collapse</span>
        </p>
      </div>
    </section>
  );
}
