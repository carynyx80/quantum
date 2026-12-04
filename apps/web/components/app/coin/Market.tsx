"use client";
import type { Candle, Coin, PublicTrade, QuantumScoreBreakdown } from "@qubit/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api, toPublicTrade } from "@/lib/api";
import { formatPrice, formatTokens, lamportsToSol, timeAgo } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";
import { useWsEvents } from "@/lib/ws";
import { IconAlert } from "../Icons";
import { Badge, Card, CloneBadge, ErrorState, SectionTitle, Skeleton, Stat } from "../ui";

const CandleChart = dynamic(() => import("../CandleChart"), { ssr: false, loading: () => <Skeleton className="h-[320px] w-full rounded-2xl" /> });
const DualLineChart = dynamic(() => import("../CandleChart").then((m) => m.DualLineChart), { ssr: false, loading: () => <Skeleton className="h-[300px] w-full" /> });

type Res = "1m" | "5m" | "1h";

export function ChartCard({ coin }: { coin: Coin }) {
  const [res, setRes] = useState<Res>("5m");
  const { data, error, loading, reload } = useAsync(() => api.coinCandles(coin.id, res), `candles:${coin.id}:${res}`);
  return (
    <Card>
      <SectionTitle
        right={
          <div className="flex gap-1" role="tablist" aria-label="Resolution">
            {(["1m", "5m", "1h"] as const).map((r) => (
              <button key={r} role="tab" aria-selected={res === r} onClick={() => setRes(r)} className={`min-h-[36px] rounded-full px-3 font-mono text-xs ${res === r ? "bg-fg text-black" : "text-ash hover:text-fg"}`}>
                {r}
              </button>
            ))}
          </div>
        }
      >
        Price · SOL
      </SectionTitle>
      {error ? (
        <ErrorState error={error} onRetry={reload} compact />
      ) : loading && !data ? (
        <Skeleton className="h-[320px] w-full" />
      ) : !data || data.length === 0 ? (
        <div className="grid h-[320px] place-items-center surface-quiet !rounded-2xl text-sm text-ash" data-testid="chart-empty">
          No trades indexed yet
        </div>
      ) : (
        <CandleChart candles={data} />
      )}
    </Card>
  );
}

export function EntangledChart({ a, b }: { a: { id: string; label: string }; b: { id: string; label: string } }) {
  const ca = useAsync(() => api.coinCandles(a.id, "5m"), `candles:${a.id}:5m`);
  const cb = useAsync(() => api.coinCandles(b.id, "5m"), `candles:${b.id}:5m`);
  const sa = useMemo(() => ({ label: a.label, candles: ca.data ?? ([] as Candle[]) }), [a.label, ca.data]);
  const sb = useMemo(() => ({ label: b.label, candles: cb.data ?? ([] as Candle[]) }), [b.label, cb.data]);
  if (ca.error || cb.error) return <ErrorState error={ca.error ?? cb.error} onRetry={() => { ca.reload(); cb.reload(); }} compact />;
  if (ca.loading || cb.loading) return <Skeleton className="h-[300px] w-full" />;
  if (!sa.candles.length && !sb.candles.length)
    return <div className="grid h-[300px] place-items-center surface-quiet !rounded-2xl text-sm text-ash">No trades indexed yet</div>;
  return (
    <div>
      <div className="mb-2 flex gap-4 text-xs text-ash">
        <span className="flex items-center gap-2"><span className="h-0.5 w-5 bg-fg" />{a.label}</span>
        <span className="flex items-center gap-2"><span className="h-0 w-5 border-t-2 border-dashed border-ash" />{b.label}</span>
        <span className="ml-auto">% change</span>
      </div>
      <DualLineChart a={sa} b={sb} />
    </div>
  );
}

/** Public trade feed. Wallets are never shown (Helius Privacy Rings): side, size, price and time only. */
export function TradesFeed({ coin }: { coin: Coin }) {
  const { data, error, loading, reload, setData } = useAsync(() => api.coinTrades(coin.id), `trades:${coin.id}`);
  const now = useNow(5000);
  useWsEvents((e) => {
    if (e.type === "trade" && e.trade.coinId === coin.id) {
      const t = toPublicTrade(e.trade); // strips any wallet field
      if (t) setData((d) => [t, ...(d ?? []).filter((x) => x.id !== t.id)].slice(0, 100));
    }
  });
  return (
    <Card>
      <SectionTitle right={<span className="text-[10px] uppercase tracking-widest text-ash">Wallets private</span>}>Trades</SectionTitle>
      {error ? (
        <ErrorState error={error} onRetry={reload} compact />
      ) : loading && !data ? (
        <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
      ) : !data?.length ? (
        <p className="py-6 text-center text-sm text-ash">No trades yet.</p>
      ) : (
        <ul className="qb-scroll-y max-h-[360px] divide-y divide-fg/[0.04] overflow-y-auto text-xs" data-testid="trades-feed">
          {data.map((t: PublicTrade) => (
            <li key={t.id} className="grid grid-cols-[52px_1fr_1fr_auto] items-center gap-2 py-2 font-mono" data-testid="trade-row">
              <span className={t.side === "buy" ? "font-bold" : "text-ash"}>{t.side === "buy" ? "BUY" : "SELL"}</span>
              <span>{lamportsToSol(t.solLamports, 3)} SOL</span>
              <span className="truncate text-ash">{formatTokens(t.tokenAmount, 0)} @ {formatPrice(t.priceSol)}</span>
              <span className="text-ash">{now ? timeAgo(t.blockTime, now) : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);

/** Holder concentration without an address list (balances are private). */
export function HoldersList({ coin }: { coin: Coin }) {
  const { data, error, loading, reload } = useAsync(() => api.coinHolders(coin.id), `holders:${coin.id}`);
  return (
    <Card data-testid="holder-stats">
      <SectionTitle right={<span className="text-[10px] uppercase tracking-widest text-ash">Balances private</span>}>Holders</SectionTitle>
      {error ? (
        <ErrorState error={error} onRetry={reload} compact />
      ) : loading && !data ? (
        <Skeleton className="h-12 w-full" />
      ) : !data ? null : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Holders" value={data.holderCount ?? coin.holders ?? "—"} testId="holder-count" />
            <Stat label="Top 10" value={pct(data.top10Pct)} testId="holder-top10" />
            <Stat label="Dev vault" value={pct(data.devVaultPct)} testId="holder-devvault" />
          </div>
          <p className="mt-3 text-[11px] text-ash">Individual holders and amounts are private (Helius Privacy Rings). Only counts and concentration are published.</p>
        </>
      )}
    </Card>
  );
}

const FACTORS: { key: keyof Omit<QuantumScoreBreakdown, "total">; label: string; max: number }[] = [
  { key: "sealedDevFunds", label: "Sealed dev funds", max: 20 },
  { key: "lockedLiquidity", label: "Locked liquidity", max: 20 },
  { key: "revokedAuthorities", label: "Revoked authorities", max: 20 },
  { key: "cloneStatus", label: "Clone status", max: 15 },
  { key: "holderConcentration", label: "Holder concentration", max: 15 },
  { key: "sniperShare", label: "Sniper share", max: 10 },
];
export { FACTORS as SCORE_FACTORS };

export function ScoreBreakdown({ score }: { score: QuantumScoreBreakdown }) {
  return (
    <ul className="space-y-3.5" data-testid="score-breakdown">
      {FACTORS.map((f) => {
        const v = score[f.key];
        return (
          <li key={f.key}>
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-ash-light">{f.label}</span>
              <span className="font-mono">{v}/{f.max}</span>
            </div>
            <div className="h-[3px] overflow-hidden rounded-full bg-fg/[0.07]">
              <div className="qb-ring-arc h-full rounded-full bg-fg shadow-[0_0_8px_rgba(237,237,237,0.5)]" style={{ width: `${(v / f.max) * 100}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function CloneRank({ coin }: { coin: Coin }) {
  const { data, error, loading, reload } = useAsync(() => api.cloneRank(coin.ticker), `clonerank:${coin.ticker}`);
  return (
    <Card>
      <SectionTitle right={<CloneBadge status={coin.cloneStatus} />}>Clone shield · ${coin.ticker}</SectionTitle>
      {coin.cloneStatus === "copy" && (
        <p className="mb-3 flex items-start gap-2 rounded-2xl ring-2 ring-inset ring-fg/70 p-3 text-sm font-semibold">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" /> This ticker existed before this coin. It is marked COPY.
        </p>
      )}
      {error ? (
        <ErrorState error={error} onRetry={reload} compact />
      ) : loading && !data ? (
        <Skeleton className="h-20 w-full" />
      ) : !data?.length ? (
        <p className="text-sm text-ash">No other coins use this ticker.</p>
      ) : (
        <ol className="space-y-1.5 text-xs">
          {data.map((r, i) => (
            <li key={`${r.source}:${r.coinId}`} className={`flex items-center gap-2 ${r.coinId === coin.id ? "font-bold" : ""}`}>
              <span className="w-5 font-mono text-ash">#{i + 1}</span>
              <span className="flex-1 truncate">{r.name} <span className="text-ash">{r.source === "dexscreener" ? "· external" : ""}</span></span>
              <span className="text-ash">{new Date(r.createdAt).toLocaleDateString()}</span>
              <Badge variant={r.cloneStatus === "original" ? "solid" : r.cloneStatus === "copy" ? "heavy" : "muted"}>{r.cloneStatus}</Badge>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function CurveProgress({ coin }: { coin: Coin }) {
  const pct = coin.curveProgressBps === null ? null : Math.min(100, coin.curveProgressBps / 100);
  const migration =
    coin.status === "migrated" ? "Migrated to DEX pool" : coin.status === "migrating" ? "Migration in progress…" : pct !== null && pct >= 100 ? "Curve complete — migration pending" : "Migrates when the curve completes";
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <span className="qb-eyebrow">Bonding curve</span>
        <span className="font-mono text-xs">{pct === null ? "—" : `${pct.toFixed(1)}%`}</span>
      </div>
      <div className="h-[3px] overflow-hidden rounded-full bg-fg/[0.07]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <div className="h-full rounded-full bg-fg shadow-[0_0_8px_rgba(237,237,237,0.6)] transition-[width]" style={{ width: `${pct ?? 0}%` }} />
      </div>
      <p className="mt-1 text-[11px] text-ash">{migration}</p>
    </div>
  );
}

export function EntangledCard({ coin, partner }: { coin: Coin; partner: Coin | undefined }) {
  if (!coin.entangledWith) return null;
  return (
    <Card>
      <SectionTitle right={<Badge variant="outline">Entangled</Badge>}>Entangled pair</SectionTitle>
      <p className="mb-3 text-sm">
        Paired with{" "}
        <Link href={`/app/coin/${coin.entangledWith}`} className="font-semibold underline underline-offset-2">
          {partner ? `${partner.name} ($${partner.ticker})` : "partner coin"}
        </Link>
        . A share of every buy auto-buys the partner.
      </p>
      <EntangledChart a={{ id: coin.id, label: `$${coin.ticker}` }} b={{ id: coin.entangledWith, label: partner ? `$${partner.ticker}` : "Partner" }} />
      {partner?.priceSol && <p className="mt-2 text-xs text-ash">Partner price {formatPrice(partner.priceSol)} SOL</p>}
    </Card>
  );
}
