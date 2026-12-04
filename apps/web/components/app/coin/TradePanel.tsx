"use client";
import type { Coin, PlatformConfig, QuoteResponse } from "@qubit/shared";
import { useEffect, useState } from "react";
import { api, errorMessage, isAbort } from "@/lib/api";
import { bpsToPct, formatPrice, formatTokens, lamportsToSol, solToLamports, tokensToBase } from "@/lib/format";
import { useDebounced } from "@/lib/hooks";
import { useIntentFlow } from "@/lib/useIntent";
import { CustodialNotice } from "../Custodial";
import { IconAlert } from "../Icons";
import { IntentStatusLine } from "../IntentStatus";
import { PrivateWalletRequired } from "../privacy/PrivateWalletRequired";
import { usePrivateWallet } from "../privacy/PrivateWalletProvider";
import { useSession } from "../SessionProvider";
import { useToast } from "../Toast";
import { useWalletModal } from "../WalletProviders";
import { Card, SectionTitle, Stat, TxLink } from "../ui";

const SLIPPAGES = [50, 100, 200] as const;
const IMPACT_WARN_BPS = 500;

export function TradePanel({ coin, config, onTraded }: { coin: Coin; config: PlatformConfig | undefined; onTraded?: () => void }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState<number>(100);
  const [custom, setCustom] = useState("");
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<{ sig: string; simulated: boolean } | null>(null);
  const flow = useIntentFlow();
  const busy = flow.busy;
  const { session } = useSession();
  const { setOpen } = useWalletModal();
  const toast = useToast();
  const pw = usePrivateWallet();
  const privateReady = pw.ready && !pw.unavailableReason;

  const tradable = coin.status === "live";
  const paused = config?.paused.global;
  const base = side === "buy" ? solToLamports(amount) : tokensToBase(amount);
  const baseStr = base !== null && base > 0n ? base.toString() : null;
  const debounced = useDebounced(baseStr, 350);

  const { newAttempt } = flow;
  useEffect(() => {
    newAttempt(); // new order -> new idempotency key
  }, [side, baseStr, slippageBps, newAttempt]);

  useEffect(() => {
    setQuote(null);
    setQuoteErr(null);
    if (!debounced || !tradable) return;
    const ctrl = new AbortController();
    setQuoting(true);
    api
      .quote({ coinId: coin.id, side, amount: debounced }, ctrl.signal)
      .then((q) => !ctrl.signal.aborted && setQuote(q))
      .catch((e: unknown) => !ctrl.signal.aborted && !isAbort(e) && setQuoteErr(errorMessage(e)))
      .finally(() => !ctrl.signal.aborted && setQuoting(false));
    return () => ctrl.abort();
  }, [debounced, side, coin.id, tradable]);

  const highImpact = quote !== null && quote.priceImpactBps >= IMPACT_WARN_BPS;
  const stale = quote !== null && debounced !== baseStr;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!baseStr) return setErr(side === "buy" ? "Enter a SOL amount." : "Enter a token amount.");
    if (!quote || stale) return setErr("Wait for a fresh quote.");
    if (busy) return;
    if (!privateReady) return setErr("Enable your private wallet first.");
    try {
      const intent = await flow.run((idempotencyKey) => api.trade({ coinId: coin.id, side, amount: baseStr, slippageBps, idempotencyKey }), {
        tokenMint: coin.mint,
        tokenLabel: `$${coin.ticker}`,
      });
      if (!intent) return; // error shown in the status line
      const sig = intent.settlementSignatures[0] ?? intent.paymentSignature;
      const simulated = config?.mode !== "live";
      if (sig) setLast({ sig, simulated });
      if (intent.status === "settled") {
        setAmount("");
        toast({ kind: "success", title: side === "buy" ? "Buy settled" : "Sell settled", body: simulated ? "Paper trade (simulated)." : side === "buy" ? "Private payment verified; tokens sent to your private balance." : "Private payment verified; SOL sent to your private balance." });
        onTraded?.();
      } else {
        toast({ kind: "error", title: `Trade ${intent.status}`, body: intent.error ?? undefined });
      }
    } catch (e2) {
      setErr(errorMessage(e2));
    }
  };

  return (
    <Card data-testid="trade-panel">
      <SectionTitle right={config && <span className="text-[10px] uppercase tracking-widest text-ash">{config.mode === "paper" ? "Paper" : "Live"}</span>}>Trade</SectionTitle>
      <div role="tablist" aria-label="Side" className="mb-5 grid grid-cols-2 gap-1 rounded-full bg-black/30 p-1 ring-1 ring-inset ring-fg/[0.06]">
        {(["buy", "sell"] as const).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={side === s}
            onClick={() => {
              setSide(s);
              setAmount("");
            }}
            className={`min-h-[40px] rounded-full text-sm font-medium capitalize ${side === s ? (s === "buy" ? "bg-fg text-black" : "ring-2 ring-inset ring-fg") : "text-ash hover:text-fg"}`}
          >
            {s}
          </button>
        ))}
      </div>
      {!tradable ? (
        <p className="surface-quiet !rounded-2xl p-4 text-sm text-ash" data-testid="trade-closed">
          {coin.status === "superposition" || coin.status === "collapsing"
            ? "Trading opens after the superposition collapses. Commit above to get the shared clearing price."
            : coin.status === "migrated" || coin.status === "migrating"
              ? "This coin has migrated off the bonding curve. Trade it on the DEX pool."
              : "Trading isn't open for this coin."}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="label" htmlFor="trade-amt">{side === "buy" ? "Amount (SOL)" : `Amount (${coin.ticker})`}</label>
            <input id="trade-amt" className="input font-mono" inputMode="decimal" placeholder={side === "buy" ? "0.1" : "1000"} value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="trade-amount" />
          </div>
          <div>
            <span className="label">Max slippage</span>
            <div className="flex flex-wrap gap-1">
              {SLIPPAGES.map((b) => (
                <button type="button" key={b} onClick={() => { setSlippageBps(b); setCustom(""); }} className={`min-h-[40px] rounded-full px-3 text-xs ${slippageBps === b && !custom ? "bg-fg text-black" : "bg-fg/[0.04] text-ash hover:text-fg"}`}>
                  {bpsToPct(b)}
                </button>
              ))}
              <input
                aria-label="Custom slippage percent"
                className="min-h-[40px] w-24 rounded-full border border-fg/10 bg-black/40 px-3 text-xs text-fg placeholder:text-ash focus:border-ash-light focus:outline-none"
                placeholder="Custom %"
                inputMode="decimal"
                value={custom}
                onChange={(e) => {
                  setCustom(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n > 0 && n <= 50) setSlippageBps(Math.round(n * 100));
                }}
              />
            </div>
          </div>

          <div className={`rounded-2xl p-4 text-sm ${highImpact ? "bg-fg/[0.04] ring-2 ring-inset ring-fg" : "bg-fg/[0.03]"}`} data-testid="quote">
            {quoting && !quote ? (
              <p className="text-ash">Quoting…</p>
            ) : quoteErr ? (
              <p className="flex items-center gap-2 font-semibold"><IconAlert className="h-4 w-4" />{quoteErr}</p>
            ) : quote ? (
              <div className={`grid grid-cols-2 gap-2 ${stale ? "opacity-50" : ""}`}>
                <Stat label="You receive" value={side === "buy" ? `${formatTokens(quote.amountOut)} ${coin.ticker}` : `${lamportsToSol(quote.amountOut)} SOL`} testId="quote-out" />
                <Stat label="Fee" value={`${lamportsToSol(quote.feeLamports, 6)} SOL`} />
                <Stat label="Price impact" value={<span className={highImpact ? "font-bold" : ""}>{bpsToPct(quote.priceImpactBps)}</span>} testId="price-impact" />
                <Stat label="New price" value={`${formatPrice(quote.newPriceSol)} SOL`} />
              </div>
            ) : (
              <p className="text-ash">Enter an amount to get a quote.</p>
            )}
            {highImpact && (
              <p className="mt-2 flex items-center gap-2 font-semibold" role="alert" data-testid="impact-warning">
                <IconAlert className="h-4 w-4" /> High price impact ({bpsToPct(quote.priceImpactBps)}). Consider a smaller size.
              </p>
            )}
          </div>

          {session && <PrivateWalletRequired action={side === "buy" ? "buy" : "sell"} />}
          {session ? (
            <button className={`w-full ${side === "buy" ? "btn-primary" : "btn-ghost border-2 border-fg"}`} disabled={busy || !quote || stale || !!paused || !privateReady} data-testid="trade-submit">
              {busy ? (flow.state.stage === "signing" ? "Paying privately…" : flow.state.stage === "verifying" ? "Verifying…" : "Submitting…") : side === "buy" ? `Buy ${coin.ticker}` : `Sell ${coin.ticker}`}
            </button>
          ) : (
            <button type="button" className="btn-primary w-full" onClick={() => setOpen(true)}>Connect wallet to trade</button>
          )}
          {paused && <p className="flex items-center gap-2 text-sm font-semibold"><IconAlert className="h-4 w-4" />Trading is paused by the platform.</p>}
          {err && <p role="alert" className="flex items-start gap-2 text-sm font-semibold"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{err}</p>}
          <IntentStatusLine state={flow.state} canResume={flow.canResume} onResume={() => void flow.resume()} testId="trade-intent" />
          {last && <p className="text-xs text-ash" data-testid="trade-result">Last trade: <TxLink sig={last.sig} simulated={last.simulated} /></p>}
        </form>
      )}
      <CustodialNotice topic="trade" className="mt-4" />
    </Card>
  );
}
