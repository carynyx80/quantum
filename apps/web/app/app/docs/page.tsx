import type { Metadata } from "next";
import { DEFAULT_VAULT_TIMELOCK_SEC, DEFAULT_WINDOW_MAX_SEC, DEFAULT_WINDOW_MIN_SEC, INTENT_TTL_SEC, TRADE_FEE_BPS } from "@qubit/shared";
import { CompanyWalletLink, UnauditedPill } from "@/components/app/Custodial";

export const metadata: Metadata = { title: "Docs" };

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "privacy",
    title: "Private by Helius Privacy Rings",
    body: (
      <>
        <p>
          Every AGORAND payment and payout moves inside a Helius Solana Privacy Ring (the default confidential ring). It is required: there is no public
          payment path. Before your first trade, commit, launch or sell you enable a <strong className="text-fg">private wallet</strong>. Your wallet signs
          one key-derivation message (a Solana off-chain message), your browser derives your private keys from that signature and keeps them in memory
          only. They are never stored or sent to AGORAND. First-time setup also registers the private wallet on-chain.
        </p>
        <p>
          <strong className="text-fg">What&apos;s hidden:</strong> amounts and balances. Payments to AGORAND, token payouts, refunds, rewards and transfers
          between private balances are encrypted on-chain. Only you can decrypt your balance, and your browser does it locally.
        </p>
        <p>
          <strong className="text-fg">What&apos;s public:</strong> wallet addresses, and every deposit or withdrawal between your public wallet and your
          private balance, including its amount. If your private balance can&apos;t cover a payment, the app asks before topping it up from your public
          wallet. That deposit is public on-chain; the payment after it is private. Withdrawing to your public wallet is public too.
        </p>
        <p>
          <strong className="text-fg">What AGORAND sees:</strong> AGORAND&apos;s server still sees the amounts it is party to. It decrypts your payment to
          verify it and knows what it pays you. On the site, trades show side, size and price without wallets. Holders show only counts and
          concentration. Portfolios are visible only to their signed-in owner. One exception is deliberate: pending dev-vault withdrawals stay public with
          amounts (anti-rug), so holders see a dev sell coming.
        </p>
        <p>
          The browser reaches Helius RPC, indexer and prover only through AGORAND&apos;s API proxy, so no API key is exposed. Proof requests are encrypted
          end to end to an attested prover enclave. The Privacy Rings SDK is <strong className="text-fg">alpha</strong>, and AGORAND is beta and
          unaudited. Private transactions are Solana version 1 transactions, so your wallet must be able to sign them. Learn more at{" "}
          <a className="underline underline-offset-2" href="https://www.helius.dev/docs/privacy" target="_blank" rel="noreferrer">
            helius.dev/docs/privacy
          </a>
          . <UnauditedPill />
        </p>
      </>
    ),
  },
  {
    id: "custody",
    title: "Custodial, off-chain",
    body: (
      <>
        <p>
          AGORAND runs off-chain. There is no AGORAND smart contract: SOL you pay, curve tokens, batch commits and dev vaults are held by the AGORAND company
          wallet <CompanyWalletLink />, and balances are tracked in the AGORAND service&apos;s ledger. Vault time locks, batch rules (caps, window, one
          clearing price) and slippage limits are enforced by the AGORAND service rather than an on-chain program. You are trusting AGORAND to follow these
          rules. <UnauditedPill />
        </p>
        <p>
          Every action that moves value is a two-step intent. The API quotes the exact amount. Your browser builds a private (confidential) transfer
          of that amount to AGORAND&apos;s private wallet, proves it and has your wallet sign it. The service then decrypts the transaction and checks it
          (sender, asset, amount, never reused) before it settles from the company wallet. Settlements are paid privately to your private wallet. Unpaid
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
        <p>After collapse the seed is revealed, so anyone can check it against the commitment. Commits are payments to the company wallet; the batch rules are enforced by the AGORAND service.</p>
      </>
    ),
  },
  {
    id: "clearing",
    title: "One clearing price",
    body: (
      <p>
        At collapse the AGORAND service combines every committed lamport into a single buy against the fresh bonding curve (kept in its ledger). Each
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
        keyfile. It is never sent to the server. Every withdrawal request must be signed locally with key #n; the AGORAND service verifies the WOTS
        signature before accepting it and rotates the vault to key #n+1. Always keep the newest keyfile.
      </p>
    ),
  },
  {
    id: "timelock",
    title: "Timelock",
    body: (
      <p>
        Every vault withdrawal is published the moment it&apos;s requested, and the AGORAND service only executes it after the timelock (default{" "}
        {DEFAULT_VAULT_TIMELOCK_SEC / 3600}h). Holders see a dev sell coming a full timelock early, and the dev can cancel at any time before it executes.
      </p>
    ),
  },
  {
    id: "clone",
    title: "Clone shield",
    body: (
      <p>
        Tickers are checked against existing AGORAND coins and, when it&apos;s reachable, DexScreener. The first coin with a ticker is ORIGINAL. Any later
        coin with the same ticker is permanently labeled COPY and gets zero clone points. If the external source is down, the UI says so and only
        AGORAND coins are checked.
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
        There&apos;s a fixed launch fee (shown on the Launch page), discounted for $qAGORAND tiers, plus a {TRADE_FEE_BPS / 100}% fee on bonding-curve trades.
        Platform fees are split between $qAGORAND holders, buyback, and a reserve (live numbers are on the $qAGORAND page). A launch is one payment from you;
        the company wallet pays for the mint, metadata and rent. Network and priority fees are estimated before you sign.
      </p>
    ),
  },
  {
    id: "modes",
    title: "Paper vs live",
    body: (
      <p>
        In PAPER mode the backend simulates every intent, and the private wallet is simulated too. No SOL moves, nothing is signed and signatures are
        labeled &quot;simulated&quot;. In LIVE mode your wallet signs real private payments on the cluster shown in the top bar. The status line shows
        Awaiting private payment → Verifying on-chain (finalized) → Settled, or Refunded with the reason. Prices, volume, and stats always come from indexed data. If there&apos;s no data, the UI
        shows a dash instead of a number.
      </p>
    ),
  },
  {
    id: "beta",
    title: "Beta, unaudited",
    body: (
      <p>
        AGORAND is beta software and has not been audited. It is custodial: the AGORAND service and the company wallet are trusted parties, and there is no
        on-chain program enforcing the rules above. Only use amounts you can afford to lose. The badge in the top bar goes away once an audit is
        published.
      </p>
    ),
  },
];

export default function DocsPage() {
  return (
    <div className="grid gap-10 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Docs sections" className="hidden lg:block">
        <ul className="sticky top-24 space-y-0.5 text-sm">
          {SECTIONS.map((s, i) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="flex items-baseline gap-3 rounded-xl px-2 py-1.5 text-ash transition-colors hover:bg-fg/[0.04] hover:text-fg">
                <span className="w-5 font-mono text-[10px] text-ash/70">{String(i + 1).padStart(2, "0")}</span>
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <article className="max-w-3xl">
        <p className="qb-eyebrow mb-3">Reference</p>
        <h1 className="font-display text-4xl font-semibold tracking-tightest sm:text-5xl">Docs</h1>
        <p className="mt-3 text-ash">How AGORAND works, in short.</p>
        {SECTIONS.map((s, i) => (
          <section key={s.id} id={s.id} className="mt-14 scroll-mt-24">
            <p className="font-mono text-[10px] text-ash">{String(i + 1).padStart(2, "0")}</p>
            <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">{s.title}</h2>
            <div className="mt-4 space-y-4 text-sm leading-relaxed text-ash-light">{s.body}</div>
          </section>
        ))}
      </article>
    </div>
  );
}
