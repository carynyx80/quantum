"use client";
import type { Coin, SuperpositionBatch } from "@qubit/shared";
import { useCallback, useMemo, useState } from "react";
import { CoinCard, CoinCardSkeleton } from "@/components/app/CoinCard";
import { IconSearch } from "@/components/app/Icons";
import { Empty, ErrorState, PageHeader, Tabs } from "@/components/app/ui";
import { api, type CoinTab, errorMessage } from "@/lib/api";
import { useAsync, useDebounced } from "@/lib/hooks";
import { useWsEvents, useWsStatus } from "@/lib/ws";

const TABS: { id: CoinTab; label: string }[] = [
  { id: "superposing", label: "Superposing Now" },
  { id: "new", label: "New" },
  { id: "trending", label: "Trending" },
  { id: "score", label: "Highest Quantum Score" },
  { id: "entangled", label: "Entangled" },
  { id: "migrated", label: "Migrated" },
];
type Sort = "default" | "score" | "newest" | "mcap";

function matchesTab(c: Coin, tab: CoinTab): boolean {
  if (c.hidden) return false;
  switch (tab) {
    case "superposing":
      return c.status === "superposition" || c.status === "collapsing";
    case "migrated":
      return c.status === "migrated";
    case "entangled":
      return c.entangledWith !== null;
    default:
      return true;
  }
}

export default function DiscoverPage() {
  const [tab, setTab] = useState<CoinTab>("superposing");
  const [q, setQ] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [sort, setSort] = useState<Sort>("default");
  const dq = useDebounced(q.trim(), 300);
  const [batches, setBatches] = useState<Record<string, SuperpositionBatch>>({});
  const [more, setMore] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const wsStatus = useWsStatus();

  const key = `${tab}|${dq}|${minScore}|${sort}`;
  const { data, error, loading, reload, setData } = useAsync(
    (signal) => api.coins({ tab, q: dq || undefined, minScore: minScore || undefined, sort: sort === "default" ? undefined : sort }, signal),
    key,
  );

  const passes = useCallback(
    (c: Coin) => matchesTab(c, tab) && c.score.total >= minScore && (!dq || `${c.name} ${c.ticker}`.toLowerCase().includes(dq.toLowerCase())),
    [tab, minScore, dq],
  );

  useWsEvents((e) => {
    if (e.type === "coin.created") {
      if (passes(e.coin)) setData((d) => (d && !d.items.some((x) => x.id === e.coin.id) ? { ...d, items: [e.coin, ...d.items] } : d));
    } else if (e.type === "coin.updated") {
      setData((d) => {
        if (!d) return d;
        const has = d.items.some((x) => x.id === e.coin.id);
        if (!has) return d;
        return { ...d, items: passes(e.coin) ? d.items.map((x) => (x.id === e.coin.id ? e.coin : x)) : d.items.filter((x) => x.id !== e.coin.id) };
      });
    } else if (e.type === "batch.updated" || e.type === "batch.collapsed") {
      setBatches((b) => ({ ...b, [e.batch.coinId]: e.batch }));
    }
  });

  const items = useMemo(() => {
    const xs = [...(data?.items ?? [])];
    if (sort === "score") xs.sort((a, b) => b.score.total - a.score.total);
    else if (sort === "newest") xs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    else if (sort === "mcap") xs.sort((a, b) => Number(b.marketCapSol ?? -1) - Number(a.marketCapSol ?? -1));
    return xs;
  }, [data, sort]);

  const loadMore = async () => {
    if (!data?.nextCursor) return;
    setMore({ loading: true, error: null });
    try {
      const next = await api.coins({ tab, q: dq || undefined, minScore: minScore || undefined, cursor: data.nextCursor });
      setData((d) => (d ? { items: [...d.items, ...next.items.filter((n) => !d.items.some((x) => x.id === n.id))], nextCursor: next.nextCursor } : d));
      setMore({ loading: false, error: null });
    } catch (e) {
      setMore({ loading: false, error: errorMessage(e) });
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Quantum field · live" title="Discover" subtitle="Coins that can't be sniped, can't be cloned, and can't be rugged fast.">
        <span className="inline-flex items-center gap-2 text-[11px] uppercase tracking-widest text-ash" data-testid="ws-status">
          <span className={`h-1.5 w-1.5 rounded-full ${wsStatus === "open" ? "bg-fg" : "border border-ash"}`} />
          {wsStatus === "open" ? "Live updates" : wsStatus === "connecting" ? "Connecting…" : "Updates paused"}
        </span>
      </PageHeader>

      <div className="mb-5">
        <Tabs label="Coin lists" value={tab} onChange={setTab} items={TABS} />
      </div>
      <div className="mb-10 flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">Search coins</span>
          <IconSearch className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ash" />
          <input className="input pl-10" placeholder="Search name or $TICKER" value={q} onChange={(e) => setQ(e.target.value)} data-testid="search" />
        </label>
        <label className="flex items-center gap-2 sm:w-48">
          <span className="sr-only">Minimum Quantum Score</span>
          <select className="input" value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} aria-label="Minimum Quantum Score">
            {[0, 40, 60, 70, 80, 90].map((s) => (
              <option key={s} value={s}>{s === 0 ? "Any score" : `Score ≥ ${s}`}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 sm:w-44">
          <span className="sr-only">Sort</span>
          <select className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
            <option value="default">Default order</option>
            <option value="score">Quantum Score</option>
            <option value="newest">Newest</option>
            <option value="mcap">Market cap</option>
          </select>
        </label>
      </div>

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => <CoinCardSkeleton key={i} />)}
        </div>
      ) : items.length === 0 ? (
        <Empty
          title={tab === "superposing" ? "Nothing in superposition right now" : "No coins here yet"}
          body={dq || minScore ? "Try clearing the search or lowering the score filter." : "New launches appear here live."}
        />
      ) : (
        <>
          <div className={`grid gap-5 sm:grid-cols-2 xl:grid-cols-3 ${loading ? "opacity-60" : ""}`} data-testid="coin-grid">
            {items.map((c) => <CoinCard key={c.id} coin={c} batch={batches[c.id]} />)}
          </div>
          {data?.nextCursor && (
            <div className="mt-10 flex flex-col items-center gap-2">
              <button className="btn-ghost" onClick={loadMore} disabled={more.loading}>{more.loading ? "Loading…" : "Load more"}</button>
              {more.error && <p className="text-sm text-ash">{more.error}</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
