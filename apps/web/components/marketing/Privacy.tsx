import { BetaBadge } from "./BetaBadge";
import { Reveal } from "./Reveal";

const ROWS: { k: string; v: string }[] = [
  { k: "Hidden", v: "Payment amounts and balances. Encrypted on-chain; only your browser decrypts yours." },
  { k: "Public", v: "Wallet addresses, plus deposits and withdrawals between your public wallet and your private balance." },
  { k: "QUBIT sees", v: "Only the amounts it is party to: your payments to QUBIT and its payouts to you." },
];

/** Homepage: "Private by default" (Helius Privacy Rings). Black/ash only. */
export function Privacy() {
  return (
    <section id="privacy" aria-labelledby="privacy-title" className="scroll-mt-24 border-t border-fg/[0.06] px-5 py-24 sm:px-8 md:py-32" data-testid="home-privacy">
      <div className="mx-auto grid max-w-6xl items-start gap-12 md:grid-cols-2 md:gap-16">
        <Reveal>
          <p className="label">Private by default</p>
          <h2 id="privacy-title" className="mt-3 text-4xl font-semibold leading-[1.02] tracking-tightest text-fg sm:text-5xl md:text-6xl">
            Every payment, private.
          </h2>
          <div className="mt-6 max-w-md space-y-4 text-base leading-relaxed text-ash-light">
            <p>Every QUBIT trade, commit, launch and payout runs through Helius Solana Privacy Rings. Amounts and balances are encrypted on-chain.</p>
            <p>Nobody can read your size from the feed. Trades show no wallets, and holders show only concentration.</p>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3 text-xs text-ash">
            <BetaBadge />
            <span>Privacy SDK is alpha.</span>
            <a href="https://www.helius.dev/docs/privacy" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-fg">How it works</a>
          </div>
        </Reveal>
        <Reveal delay={0.1}>
          <dl className="glass divide-y divide-fg/[0.08]">
            {ROWS.map((r) => (
              <div key={r.k} className="grid gap-1 p-5 sm:grid-cols-[120px_1fr] sm:gap-4">
                <dt className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ash">{r.k}</dt>
                <dd className="text-sm leading-relaxed text-ash-light">{r.v}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  );
}
