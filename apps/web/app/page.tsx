import { BuyBox } from "@/components/marketing/BuyBox";
import Link from "next/link";
import { Navbar } from "@/components/marketing/Navbar";
import { Hero } from "@/components/marketing/Hero";
import { Section, Stage } from "@/components/marketing/Section";
import { MotionRoot, Reveal } from "@/components/marketing/Reveal";
import {
  CloneVisual,
  EntangledVisual,
  ScoreVisual,
  SuperpositionVisual,
  VaultVisual,
  VersusVisual,
} from "@/components/marketing/visuals";
import { LiveStats } from "@/components/marketing/LiveStats";
import { Token } from "@/components/marketing/Token";
import { Faq } from "@/components/marketing/Faq";
import { Privacy } from "@/components/marketing/Privacy";
import { Footer } from "@/components/marketing/Footer";
import { SimField } from "@/components/marketing/SimField";

export default function HomePage() {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-fg focus:px-4 focus:py-2 focus:text-black">
        Skip to content
      </a>
      <Navbar />
      <main id="main">
        <Hero />
        <BuyBox />
        <MotionRoot>
          <Privacy />

          <Section
            id="superposition"
            sim="superpose"
            eyebrow="01 · Superposition Launch"
            title="Every buy exists at once. Then it collapses."
            body={
              <>
                <p>Launches open with a commit window. Buys are gathered in superposition and settle together at one fair clearing price.</p>
                <p>Speed buys nothing, so sniper bots buy nothing.</p>
              </>
            }
          >
            <Stage label="Superposition launch animation"><SuperpositionVisual /></Stage>
          </Section>

          <Section
            id="vaults"
            sim="seal"
            reverse
            eyebrow="02 · Quantum-Sealed Vaults"
            title="Dev funds behind a seal and a clock."
            body={
              <>
                <p>Dev allocation and creator fees are locked in a vault that only opens with a one-time Winternitz (WOTS) signature, a hash-based scheme built to survive quantum computers.</p>
                <p>Every withdrawal waits out a public 24-hour timelock. Holders see it coming. No rug happens fast.</p>
              </>
            }
          >
            <Stage label="Vault timelock countdown"><VaultVisual /></Stage>
          </Section>

          <Section
            id="entangled"
            sim="entangle"
            eyebrow="03 · Entangled Pairs"
            title="Two coins. One fate."
            body={<p>Entangle two coins for a set period. A small share of every buy on one automatically buys the other, so momentum in one is felt by both.</p>}
          >
            <Stage label="Entangled pair animation"><EntangledVisual /></Stage>
          </Section>

          <Section
            id="clone-shield"
            sim="lattice"
            reverse
            eyebrow="04 · Clone Shield"
            title="Originals get the badge. Copies get the label."
            body={<p>Same ticker, same name, different mint? AGORAND checks every launch against existing coins and marks the first as ORIGINAL and the rest as COPY.</p>}
          >
            <Stage label="Original versus copy badges"><CloneVisual /></Stage>
          </Section>

          <Section
            id="score"
            sim="field"
            eyebrow="05 · Quantum Score"
            title="One number for how safe a coin is."
            body={<p>A 0–100 score computed from on-chain facts: sealed dev funds, locked liquidity, revoked authorities, clone status, holder concentration and sniper share.</p>}
          >
            <Stage label="Quantum score gauge"><ScoreVisual /></Stage>
          </Section>

          <section id="versus" aria-labelledby="versus-title" className="relative isolate scroll-mt-20 overflow-hidden px-5 py-28 sm:px-8 md:py-40">
            <SimField variant="interference" className="-z-10" />
            <div className="mx-auto max-w-6xl">
              <Reveal>
                <p className="label font-mono">06 · The difference</p>
                <h2 id="versus-title" className="mt-3 max-w-3xl font-display text-4xl font-semibold leading-[1.02] tracking-tightest sm:text-5xl md:text-6xl">
                  Normal launchpad vs AGORAND.
                </h2>
              </Reveal>
              <Reveal delay={0.1} className="mt-12"><VersusVisual /></Reveal>
            </div>
          </section>

          <LiveStats />
          <Token />
          <Faq />

          <section aria-labelledby="cta-title" className="relative isolate overflow-hidden px-5 py-32 text-center sm:px-8 md:py-48">
            <SimField variant="superpose" className="-z-10" />
            <Reveal>
              <h2 id="cta-title" className="mx-auto max-w-4xl font-display text-5xl font-semibold leading-[0.95] tracking-tightest sm:text-7xl">Collapse into AGORAND.</h2>
              <Link href="/enter" className="btn-primary mt-10 min-h-[60px] px-10 text-lg">Enter App</Link>
            </Reveal>
          </section>
        </MotionRoot>
      </main>
      <Footer />
    </>
  );
}
