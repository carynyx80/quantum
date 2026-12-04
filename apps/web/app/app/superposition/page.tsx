"use client";
import type { Coin, SuperpositionBatch } from "@qubit/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CoinImage } from "@/components/app/CoinCard";
import { windowLabel } from "@/components/app/coin/SuperpositionPanel";
import { Empty, ErrorState, PageHeader, ScoreBadge, Skeleton, StatusBadge } from "@/components/app/ui";
import { api } from "@/lib/api";
import { formatDuration, lamportsToSol } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";
import { useWsEvents } from "@/lib/ws";

function Row({ coin, batch, now }: { coin: Coin; batch: SuperpositionBatch | undefined; now: number }) {
  const start = batch?.windowStart ?? coin.revealWindowStart;
  const end = batch?.windowEnd ?? coin.revealWindowEnd;
  const ws = start ? Date.parse(start) : null;
  const we = end ? Date.parse(end) : null;
  return (
    <Link href={`/app/coin/${coin.id}`} className="surface qb-tile qb-superpose qb-shimmer flex flex-col gap-5 p-5 sm:flex-row sm:items-center" data-testid="superposition-row">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <CoinImage coin={coin} size={48} />
        <div className="min-w-0">
          <p className="truncate font-display text-lg font-semibold">{coin.name} <span className="font-mono text-xs font-normal text-ash">${coin.ticker}</span></p>
          <p className="mt-0.5 text-xs text-ash">{start && end ? windowLabel(coin, start, end) : "Window pending"}</p>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-4 sm:w-[440px]">
        <div className="min-w-0">
          <p className="qb-eyebrow">Committed</p>
          <p className="qb-numeral mt-1.5 truncate font-display text-xl font-medium">
            {batch ? lamportsToSol(batch.totalCommittedLamports, 3) : "—"}
            {batch && <span className="ml-1 font-mono text-[10px] font-normal tracking-normal text-ash">SOL</span>}
          </p>
        </div>
        <div className="min-w-0">
          <p className="qb-eyebrow">Commits</p>
          <p className="qb-numeral mt-1.5 font-display text-xl font-medium">{batch?.commitCount ?? "—"}</p>
        </div>
        <div className="min-w-0">
          <p className="qb-eyebrow">Window</p>
          <p className="qb-flicker mt-2 truncate font-mono text-xs">
            {!now || ws === null || we === null ? "—" : now < ws ? `opens ${formatDuration(ws - now)}` : now < we ? `open · ${formatDuration(we - now)}` : "collapsing"}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <StatusBadge status={coin.status} />
        <ScoreBadge score={coin.score.total} />
      </div>
    </Link>
  );
}

export default function SuperpositionPage() {
  const { data, error, loading, reload, setData } = useAsync((s) => api.coins({ tab: "superposing" }, s), "superposing");
  const [batches, setBatches] = useState<Record<string, SuperpositionBatch>>({});
  const now = useNow(1000);

  const ids = data?.items.map((c) => c.id).join(",") ?? "";
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    for (const id of ids.split(",")) {
      api
        .coinBatch(id)
        .then((b) => alive && b && setBatches((m) => ({ ...m, [id]: b.batch })))
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [ids]);

  useWsEvents((e) => {
    if (e.type === "batch.updated" || e.type === "batch.collapsed") setBatches((m) => ({ ...m, [e.batch.coinId]: e.batch }));
    if (e.type === "coin.created" && e.coin.status === "superposition") setData((d) => (d && !d.items.some((c) => c.id === e.coin.id) ? { ...d, items: [e.coin, ...d.items] } : d));
    if (e.type === "coin.updated") setData((d) => (d ? { ...d, items: d.items.map((c) => (c.id === e.coin.id ? e.coin : c)).filter((c) => c.status === "superposition" || c.status === "collapsing") } : d));
  });

  return (
    <div>
      <PageHeader
        eyebrow="Sealed batches"
        title="Superposition"
        subtitle="Mints hidden until collapse. Everyone commits; at one sealed moment inside the window, all commits clear at a single price. Snipers get nothing to snipe."
      />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="space-y-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[96px] w-full rounded-3xl" />)}</div>
      ) : !data?.items.length ? (
        <Empty title="Nothing in superposition right now" body="New superposition launches appear here live." />
      ) : (
        <div className="space-y-4">{data.items.map((c) => <Row key={c.id} coin={c} batch={batches[c.id]} now={now} />)}</div>
      )}
    </div>
  );
}
