import { BetaBadge } from "./BetaBadge";
import { Reveal } from "./Reveal";
import { SimField } from "./SimField";

const ROWS: { k: string; v: string }[] = [
  { k: "Hidden", v: "Payment amounts and balances. Encrypted on-chain; only your browser decrypts yours." },
  { k: "Public", v: "Wallet addresses, plus deposits and withdrawals between your public wallet and your private balance." },
  { k: "AGORAND sees", v: "Only the amounts it is party to: your payments to AGORAND and its payouts to you." },
];

/** Homepage: "Private by default" (Helius Privacy Rings). Black/ash only. */
export function Privacy() {
  return (
    <section
      id="privacy"
      aria-labelledby="privacy-title"
      className="relative isolate scroll-mt-20 overflow-hidden px-5 py-28 sm:px-8 md:py-40"
      data-testid="home-privacy"
    >
      <SimField variant="rings" className="-z-10" />
      <div className="mx-auto grid max-w-6xl items-center gap-12 md:grid-cols-2 md:gap-16">
        <Reveal>
          <p className="label font-mono">00 · Private by default</p>
          <h2 id="privacy-title" className="mt-3 font-display text-4xl font-semibold leading-[1.0] tracking-tightest text-fg sm:text-5xl md:text-6xl">
            Every payment, private.
          </h2>
          <div className="mt-6 max-w-md space-y-4 text-base leading-relaxed text-ash-light">
            <p>Every AGORAND trade, commit, launch and payout runs through Helius Privacy Rings on Solana. Amounts and balances are encrypted on-chain. Addresses stay public.</p>
            <p>Nobody can read your size from the feed. Trades show no wallets, and holders show only concentration.</p>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3 text-xs text-ash">
            <BetaBadge />
            <span>Privacy SDK is alpha.</span>
            <a
              href="https://www.helius.dev/docs/privacy"
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[44px] items-center underline underline-offset-2 hover:text-fg"
            >
              How Helius Privacy Rings work
            </a>
          </div>
        </Reveal>
        <Reveal delay={0.1}>
          <dl className="surface divide-y divide-fg/[0.06]">
            {ROWS.map((r) => (
              <div key={r.k} className="grid gap-1 p-6 sm:grid-cols-[130px_1fr] sm:gap-4">
                <dt className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ash">{r.k}</dt>
                <dd className="text-sm leading-relaxed text-ash-light">{r.v}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  );
}
