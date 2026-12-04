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
      <PageHeader eyebrow="Six factors · on-chain" title="Quantum Score" subtitle="A 0–100 safety score computed from on-chain facts. Six factors, no opinions." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card quiet>
          <SectionTitle>The six factors</SectionTitle>
          <ul className="space-y-6">
            {SCORE_FACTORS.map((f) => (
              <li key={f.key} className="flex gap-4">
                <span className="qb-numeral w-10 shrink-0 font-display text-2xl font-medium text-ash-light">{f.max}</span>
                <div className="min-w-0">
                  <p className="font-medium">{f.label}</p>
                  <p className="mt-1 text-sm leading-relaxed text-ash">{EXPLAIN[f.key]}</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <SectionTitle>Leaderboard</SectionTitle>
          {error ? (
            <ErrorState error={error} onRetry={reload} compact />
          ) : loading && !data ? (
            <div className="space-y-2">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[52px] w-full rounded-2xl" />)}</div>
          ) : !data?.items.length ? (
            <Empty title="No scored coins yet" />
          ) : (
            <ol className="space-y-1" data-testid="leaderboard">
              {data.items.map((c, i) => (
                <li key={c.id}>
                  <Link href={`/app/coin/${c.id}`} className="-mx-2 flex min-h-[52px] items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-fg/[0.04]">
                    <span className={`qb-numeral w-7 text-right font-display ${i < 3 ? "text-xl text-fg" : "text-base text-ash"}`}>{i + 1}</span>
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
