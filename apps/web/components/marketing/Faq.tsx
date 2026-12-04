const QA = [
  { q: "What is a superposition launch?", a: "Instead of first-come-first-served, every buy during a 5–15 minute commit window is collected and settled together at one clearing price. Being fastest earns nothing, so sniping bots have no edge." },
  { q: "What does Quantum-Sealed mean?", a: "Dev allocations and creator fees sit in a vault that only releases with a one-time Winternitz (WOTS) hash-based signature, a scheme designed to resist quantum attacks. Every withdrawal also waits out a 24-hour public timelock, so holders see it coming." },
  { q: "How does Clone Shield work?", a: "When a ticker or name matches an existing coin, the first launch is marked ORIGINAL and later ones COPY, across AGORAND and indexed markets." },
  { q: "What goes into the Quantum Score?", a: "Six factors out of 100: sealed dev funds (20), locked liquidity (20), revoked mint/freeze authorities (20), clone status (15), holder concentration (15) and sniper share (10)." },
  { q: "Are my trades private?", a: "Yes. Every payment and payout runs through Helius Privacy Rings, so amounts and balances are encrypted on-chain. Wallet addresses stay public, and so do deposits and withdrawals between your public wallet and your private balance. AGORAND's server sees the amounts it is party to. The privacy SDK is alpha." },
  { q: "Is AGORAND audited?", a: "Not yet. AGORAND is in beta and unaudited. It runs off-chain and is custodial: funds and tokens are held by the AGORAND company wallet, and vault time locks and batch rules are enforced by the AGORAND service, not an on-chain program. Only use funds you can afford to lose." },
  { q: "Do I need a wallet to look around?", a: "No. You can browse launches without connecting. A Solana wallet is only needed to launch, commit or trade." },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="relative isolate scroll-mt-20 px-5 py-28 sm:px-8 md:py-40">
      <div className="mx-auto grid max-w-6xl gap-12 md:grid-cols-[1fr,1.6fr]">
        <div>
          <p className="label font-mono">FAQ</p>
          <h2 id="faq-title" className="mt-3 font-display text-4xl font-semibold tracking-tightest sm:text-5xl">Questions.</h2>
        </div>
        <div className="surface divide-y divide-fg/[0.06] px-6">
          {QA.map((x) => (
            <details key={x.q} className="group">
              <summary className="flex min-h-[64px] cursor-pointer list-none items-center justify-between gap-6 py-4 text-left text-base font-medium text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ash-light [&::-webkit-details-marker]:hidden">
                {x.q}
                <span aria-hidden className="relative h-3 w-3 shrink-0">
                  <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-ash-light" />
                  <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-ash-light transition-transform group-open:scale-y-0" />
                </span>
              </summary>
              <p className="pb-6 pr-10 text-sm leading-relaxed text-ash-light">{x.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
