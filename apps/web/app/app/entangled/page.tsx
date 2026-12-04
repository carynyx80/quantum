"use client";
import type { Coin, EntangledPair } from "@qubit/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { EntangledChart } from "@/components/app/coin/Market";
import { CoinImage } from "@/components/app/CoinCard";
import { IconEntangled } from "@/components/app/Icons";
import { Card, Empty, ErrorState, PageHeader, SectionTitle, Skeleton } from "@/components/app/ui";
import { api } from "@/lib/api";
import { bpsToPct, lamportsToSol } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";

function CoinChip({ coin, id }: { coin: Coin | undefined; id: string }) {
  return (
    <Link href={`/app/coin/${id}`} className="flex min-w-0 items-center gap-2 hover:underline">
      {coin ? <CoinImage coin={coin} size={32} /> : <Skeleton className="h-8 w-8" />}
      <span className="truncate text-sm font-medium">{coin ? `$${coin.ticker}` : id.slice(0, 6)}</span>
    </Link>
  );
}

export default function EntangledPage() {
  const { data, error, loading, reload } = useAsync(() => api.pairs(), "pairs");
  const [coins, setCoins] = useState<Record<string, Coin>>({});
  const [selected, setSelected] = useState<EntangledPair | null>(null);
  const now = useNow(30_000);

  useEffect(() => {
    if (!data) return;
    const ids = [...new Set(data.flatMap((p) => [p.coinA, p.coinB]))];
    let alive = true;
    ids.forEach((id) =>
      api
        .coin(id)
        .then((c) => alive && setCoins((m) => ({ ...m, [id]: c })))
        .catch(() => {}),
    );
    if (data[0]) setSelected((s) => s ?? data[0]!);
    return () => {
      alive = false;
    };
  }, [data]);

  return (
    <div>
      <PageHeader eyebrow="Shared fate" title="Entangled Pairs" subtitle="Two coins, one fate: a share of every buy on one automatically buys the other." />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="space-y-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-[76px] w-full rounded-3xl" />)}</div>
      ) : !data?.length ? (
        <Empty title="No entangled pairs yet" body="Entangle a new launch with an existing coin from the Launch page." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <ul className="space-y-3">
            {data.map((p) => {
              const active = selected?.id === p.id;
              const ended = now > 0 && Date.parse(p.endsAt) < now;
              return (
                <li key={p.id}>
                  <div className={`flex flex-wrap items-center gap-3 p-4 transition-colors ${active ? "surface !bg-fg/[0.06] !ring-fg/40" : "surface-quiet"}`}>
                    <CoinChip coin={coins[p.coinA]} id={p.coinA} />
                    <IconEntangled className="h-4 w-4 shrink-0 text-ash" />
                    <CoinChip coin={coins[p.coinB]} id={p.coinB} />
                    <div className="ml-auto flex items-center gap-3 text-xs">
                      <span className="qb-numeral font-display text-base font-medium">{bpsToPct(p.bps)}</span>
                      <span className="font-mono text-ash">{lamportsToSol(p.totalRoutedLamports, 3)} SOL routed</span>
                      <span className="text-ash">{ended ? "ended" : `ends ${new Date(p.endsAt).toLocaleDateString()}`}</span>
                      <button className="btn-ghost min-h-[40px] px-3 text-xs" onClick={() => setSelected(p)} aria-pressed={active}>Chart</button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {selected && (
            <Card>
              <SectionTitle>Shared chart</SectionTitle>
              <EntangledChart
                key={selected.id}
                a={{ id: selected.coinA, label: coins[selected.coinA] ? `$${coins[selected.coinA]!.ticker}` : "A" }}
                b={{ id: selected.coinB, label: coins[selected.coinB] ? `$${coins[selected.coinB]!.ticker}` : "B" }}
              />
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
