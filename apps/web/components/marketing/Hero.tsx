import Link from "next/link";
import { HeroFieldLazy } from "./HeroFieldLazy";
import { BetaBadge } from "./BetaBadge";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="relative isolate overflow-hidden">
      <div className="absolute inset-0 -z-10">
        <HeroFieldLazy />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-black" />
      </div>
      <div className="mx-auto flex min-h-[calc(100svh-4rem)] max-w-6xl flex-col justify-center px-5 py-24 sm:px-8">
        <BetaBadge className="mb-8 self-start sm:hidden" />
        <p className="label">The first quantum launchpad on Solana</p>
        <h1
          id="hero-title"
          className="mt-4 max-w-4xl text-[clamp(3rem,10vw,8.5rem)] font-semibold leading-[0.92] tracking-tightest text-fg"
        >
          THE FIRST QUANTUM LAUNCHPAD.
        </h1>
        <p className="mt-8 max-w-xl text-lg leading-relaxed text-ash-light sm:text-xl">
          Coins that can&apos;t be sniped, can&apos;t be cloned, and can&apos;t be rugged fast. On Solana.
        </p>
        <div className="mt-10 flex flex-wrap items-center gap-3">
          <Link href="/enter" className="btn-primary min-h-[56px] px-9 text-base">
            Enter App
          </Link>
          <a href="#superposition" className="btn-ghost min-h-[56px] px-7 text-base">
            How it works
          </a>
        </div>
      </div>
    </section>
  );
}
