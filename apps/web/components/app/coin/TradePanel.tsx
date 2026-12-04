"use client";
import type { Coin, PlatformConfig, QuoteResponse } from "@qubit/shared";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage, isAbort } from "@/lib/api";
import { uuid } from "@/lib/crypto";
import { bpsToPct, formatPrice, formatTokens, lamportsToSol, solToLamports, tokensToBase } from "@/lib/format";
import { useDebounced } from "@/lib/hooks";
import { useTxRunner } from "@/lib/useTx";
import { IconAlert } from "../Icons";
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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<{ sig: string; simulated: boolean } | null>(null);
  const idem = useRef<string | null>(null);
  const { session } = useSession();
  const { setOpen } = useWalletModal();
  const toast = useToast();
  const runTx = useTxRunner();

  const tradable = coin.status === "live";
  const paused = config?.paused.global;
  const base = side === "buy" ? solToLamports(amount) : tokensToBase(amount);
  const baseStr = base !== null && base > 0n ? base.toString() : null;
  const debounced = useDebounced(baseStr, 350);

  useEffect(() => {
    idem.current = null; // new intent -> new idempotency key
  }, [side, baseStr, slippageBps]);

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
    idem.current ??= uuid();
    setBusy(true);
    try {
      const resp = await api.trade({ coinId: coin.id, side, amount: baseStr, slippageBps, idempotencyKey: idem.current });
      const out = await runTx(resp, config?.mode !== "live");
      if (out.signature) setLast({ sig: out.signature, simulated: out.simulated });
      idem.current = null;
      setAmount("");
      toast({ kind: "success", title: side === "buy" ? "Buy submitted" : "Sell submitted", body: out.simulated ? "Paper trade (simulated)." : "Confirmed on-chain." });
      onTraded?.();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="trade-panel">
      <SectionTitle right={config && <span className="text-[10px] uppercase tracking-widest text-ash">{config.mode === "paper" ? "Paper" : "Live"}</span>}>Trade</SectionTitle>
      <div role="tablist" aria-label="Side" className="mb-4 grid grid-cols-2 gap-1 rounded-full border border-fg/10 p-1">
        {(["buy", "sell"] as const).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={side === s}
            onClick={() => {
              setSide(s);
              setAmount("");
            }}
            className={`min-h-[40px] rounded-full text-sm font-medium capitalize ${side === s ? (s === "buy" ? "bg-fg text-black" : "border-2 border-fg") : "text-ash"}`}
          >
            {s}
          </button>
        ))}
      </div>
      {!tradable ? (
        <p className="rounded-xl border border-dashed border-fg/15 p-4 text-sm text-ash" data-testid="trade-closed">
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
                <button type="button" key={b} onClick={() => { setSlippageBps(b); setCustom(""); }} className={`min-h-[40px] rounded-full px-3 text-xs ${slippageBps === b && !custom ? "bg-fg text-black" : "border border-fg/15 text-ash"}`}>
                  {bpsToPct(b)}
                </button>
              ))}
              <input
                aria-label="Custom slippage percent"
                className="min-h-[40px] w-24 rounded-full border border-fg/15 bg-black px-3 text-xs text-fg placeholder:text-ash focus:border-ash-light focus:outline-none"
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

          <div className={`rounded-xl p-3 text-sm ${highImpact ? "border-2 border-fg" : "border border-fg/10"}`} data-testid="quote">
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

          {session ? (
            <button className={`w-full ${side === "buy" ? "btn-primary" : "btn-ghost border-2 border-fg"}`} disabled={busy || !quote || stale || !!paused} data-testid="trade-submit">
              {busy ? "Submitting…" : side === "buy" ? `Buy ${coin.ticker}` : `Sell ${coin.ticker}`}
            </button>
          ) : (
            <button type="button" className="btn-primary w-full" onClick={() => setOpen(true)}>Connect wallet to trade</button>
          )}
          {paused && <p className="flex items-center gap-2 text-sm font-semibold"><IconAlert className="h-4 w-4" />Trading is paused by the platform.</p>}
          {err && <p role="alert" className="flex items-start gap-2 text-sm font-semibold"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{err}</p>}
          {last && <p className="text-xs text-ash" data-testid="trade-result">Last trade: <TxLink sig={last.sig} simulated={last.simulated} /></p>}
        </form>
      )}
    </Card>
  );
}
