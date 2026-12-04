"use client";
import Link from "next/link";
import { CoinImage } from "@/components/app/CoinCard";
import { SCORE_FACTORS } from "@/components/app/coin/Market";
import { Card, CloneBadge, Empty, ErrorState, PageHeader, ScoreBadge, SectionTitle, Skeleton } from "@/components/app/ui";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks";

const EXPLAIN: Record<(typeof SCORE_FACTORS)[number]["key"], string> = {
  sealedDevFunds: "Share of the dev allocation and creator fees held inside the WOTS-sealed, timelocked quantum vault.",
  lockedLiquidity: "Share of liquidity that can't be pulled: curve liquidity counts as locked; after migration, the burned/locked LP share.",
  revokedAuthorities: "10 points each for revoked mint authority and revoked freeze authority.",
  cloneStatus: "Original ticker = 15, unique = 12, COPY of an earlier ticker = 0.",
  holderConcentration: "Top-10 holders (excluding curve, vault, pool). ≤20% = full marks, ≥80% = zero.",
  sniperShare: "Supply held by wallets that bought in the first 2 slots after going live. 0% = 10, ≥20% = 0.",
};

export default function ScorePage() {
  const { data, error, loading, reload } = useAsync((s) => api.coins({ tab: "score" }, s), "score-leaderboard");
  return (
    <div>
      <PageHeader title="Quantum Score" subtitle="A 0–100 safety score computed from on-chain facts. Six factors, no opinions." />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card>
          <SectionTitle>The six factors</SectionTitle>
          <ul className="space-y-4">
            {SCORE_FACTORS.map((f) => (
              <li key={f.key}>
                <div className="flex items-baseline justify-between gap-2">
                  <p className="font-medium">{f.label}</p>
                  <span className="font-mono text-xs text-ash">0–{f.max}</span>
                </div>
                <p className="mt-0.5 text-sm text-ash">{EXPLAIN[f.key]}</p>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <SectionTitle>Leaderboard</SectionTitle>
          {error ? (
            <ErrorState error={error} onRetry={reload} compact />
          ) : loading && !data ? (
            <div className="space-y-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : !data?.items.length ? (
            <Empty title="No scored coins yet" />
          ) : (
            <ol className="divide-y divide-fg/[0.06]" data-testid="leaderboard">
              {data.items.map((c, i) => (
                <li key={c.id}>
                  <Link href={`/app/coin/${c.id}`} className="flex min-h-[52px] items-center gap-3 py-2 hover:bg-graphite/40">
                    <span className="w-6 text-right font-mono text-xs text-ash">{i + 1}</span>
                    <CoinImage coin={c} size={32} />
                    <span className="min-w-0 flex-1 truncate text-sm">{c.name} <span className="font-mono text-xs text-ash">${c.ticker}</span></span>
                    <CloneBadge status={c.cloneStatus} />
                    <ScoreBadge score={c.score.total} />
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}
