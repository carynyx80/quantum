import type { Metadata } from "next";
import { DEFAULT_VAULT_TIMELOCK_SEC, DEFAULT_WINDOW_MAX_SEC, DEFAULT_WINDOW_MIN_SEC, INTENT_TTL_SEC, TRADE_FEE_BPS } from "@qubit/shared";
import { CompanyWalletLink, UnauditedPill } from "@/components/app/Custodial";

export const metadata: Metadata = { title: "Docs" };

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "custody",
    title: "Custodial, off-chain",
    body: (
      <>
        <p>
          QUBIT runs off-chain. There is no QUBIT smart contract: SOL you pay, curve tokens, batch commits and dev vaults are held by the QUBIT company
          wallet <CompanyWalletLink />, and balances are tracked in the QUBIT service&apos;s ledger. Vault time locks, batch rules (caps, window, one
          clearing price) and slippage limits are enforced by the QUBIT service rather than an on-chain program. You are trusting QUBIT to follow these
          rules. <UnauditedPill />
        </p>
        <p>
          Every action that moves value is a two-step intent. The API returns a plain SOL or SPL token transfer to the company wallet with the memo{" "}
          <code className="font-mono text-xs">qubit:v1:&lt;intentId&gt;</code> and a priority fee. You sign and send it, then the service checks the
          transaction at <em>finalized</em> (signer, destination, amount, memo, never reused) before it settles from the company wallet. Unpaid
          intents expire after {INTENT_TTL_SEC / 60} minutes. Late payments, or fills that would break your slippage limit, are refunded. Every payment
          and settlement links to Solscan.
        </p>
      </>
    ),
  },
  {
    id: "superposition",
    title: "Superposition: commit / reveal",
    body: (
      <>
        <p>
          A superposition launch keeps the mint address hidden. During the window, anyone can commit SOL (capped per wallet). The creator&apos;s browser
          generates a 32-byte secret seed and publishes only its sha256 commitment at launch. The collapse moment is derived from that seed and falls
          somewhere inside the window (default T+{DEFAULT_WINDOW_MIN_SEC / 60}m to T+{DEFAULT_WINDOW_MAX_SEC / 60}m). The UI only ever shows the window, never the moment.
        </p>
        <p>After collapse the seed is revealed, so anyone can check it against the commitment. Commits are payments to the company wallet; the batch rules are enforced by the QUBIT service.</p>
      </>
    ),
  },
  {
    id: "clearing",
    title: "One clearing price",
    body: (
      <p>
        At collapse the QUBIT service combines every committed lamport into a single buy against the fresh bonding curve (kept in its ledger). Each
        committer gets tokens pro-rata from the company wallet, so everyone pays the same average price (total SOL ÷ total tokens). Being first gets you
        nothing, which is why there is nothing to snipe. If the curve sells out, the remainder is refunded pro-rata.
      </p>
    ),
  },
  {
    id: "vault",
    title: "Quantum vault (WOTS)",
    body: (
      <p>
        Dev allocation and creator fees are held by the company wallet in a vault record sealed by a Winternitz one-time signature (SHA-256, w=16, 67
        chains). It&apos;s hash-based, so it stays secure against quantum attacks. Your browser generates the 32-byte seed and you download it as a
        keyfile. It is never sent to the server. Every withdrawal request must be signed locally with key #n; the QUBIT service verifies the WOTS
        signature before accepting it and rotates the vault to key #n+1. Always keep the newest keyfile.
      </p>
    ),
  },
  {
    id: "timelock",
    title: "Timelock",
    body: (
      <p>
        Every vault withdrawal is published the moment it&apos;s requested, and the QUBIT service only executes it after the timelock (default{" "}
        {DEFAULT_VAULT_TIMELOCK_SEC / 3600}h). Holders see a dev sell coming a full timelock early, and the dev can cancel at any time before it executes.
      </p>
    ),
  },
  {
    id: "clone",
    title: "Clone shield",
    body: (
      <p>
        Tickers are checked against existing QUBIT coins and, when it&apos;s reachable, DexScreener. The first coin with a ticker is ORIGINAL. Any later
        coin with the same ticker is permanently labeled COPY and gets zero clone points. If the external source is down, the UI says so and only
        QUBIT coins are checked.
      </p>
    ),
  },
  {
    id: "score",
    title: "Quantum Score",
    body: (
      <p>
        A 0–100 score built from six factors: sealed dev funds (20), locked liquidity (20), revoked authorities (20, checked on-chain), clone status
        (15), holder concentration (15), and sniper share (10). See the Quantum Score page for the exact formula.
      </p>
    ),
  },
  {
    id: "fees",
    title: "Fees",
    body: (
      <p>
        There&apos;s a fixed launch fee (shown on the Launch page), discounted for $QUBIT tiers, plus a {TRADE_FEE_BPS / 100}% fee on bonding-curve trades.
        Platform fees are split between $QUBIT holders, buyback, and a reserve (live numbers are on the $QUBIT page). A launch is one payment from you;
        the company wallet pays for the mint, metadata and rent. Network and priority fees are estimated before you sign.
      </p>
    ),
  },
  {
    id: "modes",
    title: "Paper vs live",
    body: (
      <p>
        In PAPER mode the backend simulates every intent: no SOL moves and signatures are labeled &quot;simulated&quot;. In LIVE mode your wallet signs
        real payments to the company wallet on the cluster shown in the top bar, and the status line shows Awaiting payment → Verifying on-chain
        (finalized) → Settled, or Refunded with the reason. Prices, volume, and stats always come from indexed data. If there&apos;s no data, the UI
        shows a dash instead of a number.
      </p>
    ),
  },
  {
    id: "beta",
    title: "Beta, unaudited",
    body: (
      <p>
        QUBIT is beta software and has not been audited. It is custodial: the QUBIT service and the company wallet are trusted parties, and there is no
        on-chain program enforcing the rules above. Only use amounts you can afford to lose. The badge in the top bar goes away once an audit is
        published.
      </p>
    ),
  },
];

export default function DocsPage() {
  return (
    <div className="grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)]">
      <nav aria-label="Docs sections" className="hidden lg:block">
        <ul className="sticky top-24 space-y-1 text-sm">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="block rounded-lg px-2 py-1.5 text-ash hover:bg-graphite hover:text-fg">{s.title}</a>
            </li>
          ))}
        </ul>
      </nav>
      <article className="max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight">Docs</h1>
        <p className="mt-2 text-ash">How QUBIT works, in short.</p>
        {SECTIONS.map((s) => (
          <section key={s.id} id={s.id} className="mt-10 scroll-mt-24">
            <h2 className="text-lg font-semibold">{s.title}</h2>
            <div className="mt-2 space-y-3 text-sm leading-relaxed text-ash-light">{s.body}</div>
          </section>
        ))}
      </article>
    </div>
  );
}
