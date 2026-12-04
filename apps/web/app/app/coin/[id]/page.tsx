"use client";
import { useParams } from "next/navigation";
import { CoinImage } from "@/components/app/CoinCard";
import { useConfig } from "@/components/app/ConfigProvider";
import { ChartCard, CloneRank, CurveProgress, EntangledCard, HoldersList, ScoreBreakdown, TradesFeed } from "@/components/app/coin/Market";
import { SuperpositionPanel } from "@/components/app/coin/SuperpositionPanel";
import { TradePanel } from "@/components/app/coin/TradePanel";
import { VaultPanel } from "@/components/app/coin/VaultPanel";
import { IconAlert, IconLock } from "@/components/app/Icons";
import { AccountLink, Badge, Card, CloneBadge, ErrorState, ScoreBadge, SectionTitle, Skeleton, Stat, StatusBadge } from "@/components/app/ui";
import { api } from "@/lib/api";
import { formatPrice, formatSolDecimal, shortAddr } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { useWsEvents } from "@/lib/ws";

export default function CoinPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const { config } = useConfig();
  const { data: coin, error, reload, setData } = useAsync(() => api.coin(id), id ? `coin:${id}` : null);
  const partnerId = coin?.entangledWith ?? null;
  const partner = useAsync(() => api.coin(partnerId ?? ""), partnerId ? `coin:${partnerId}` : null);
  const simulated = config?.mode !== "live";

  useWsEvents((e) => {
    if (e.type === "coin.updated" && e.coin.id === id) setData(e.coin);
    if (e.type === "batch.collapsed" && e.batch.coinId === id) reload();
  });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!coin)
    return (
      <div className="space-y-4" aria-busy>
        <div className="flex gap-4">
          <Skeleton className="h-20 w-20 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-7 w-1/2" />
            <Skeleton className="h-4 w-1/4" />
          </div>
        </div>
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <Skeleton className="h-[380px]" />
          <Skeleton className="h-[380px]" />
        </div>
      </div>
    );

  const superposing = coin.status === "superposition" || coin.status === "collapsing";

  return (
    <div className="space-y-4">
      {(coin.hidden || coin.flagged) && (
        <p className="flex items-center gap-2 rounded-xl border-2 border-fg p-3 text-sm font-semibold">
          <IconAlert className="h-4 w-4" /> This coin has been {coin.hidden ? "hidden" : "flagged"} by moderators. Proceed with caution.
        </p>
      )}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <CoinImage coin={coin} size={80} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="coin-name">{coin.name}</h1>
            <span className="font-mono text-ash">${coin.ticker}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <StatusBadge status={coin.status} />
            <CloneBadge status={coin.cloneStatus} />
            {coin.entangledWith && <Badge variant="outline" data-testid="badge-entangled">Entangled</Badge>}
            <Badge variant="muted">{coin.launchType}</Badge>
          </div>
          <p className="mt-2 text-xs text-ash" data-testid="coin-mint">
            {coin.mint ? (
              <>Mint <AccountLink addr={coin.mint} /></>
            ) : (
              <span className="inline-flex items-center gap-1"><IconLock className="h-3 w-3" /> Mint sealed in superposition</span>
            )}
            <span className="mx-2">·</span>Creator {shortAddr(coin.creator)}
          </p>
          {coin.description && <p className="mt-2 max-w-2xl text-sm text-ash-light">{coin.description}</p>}
          <div className="mt-2 flex flex-wrap gap-3 text-xs">
            {coin.socials.website && <a className="underline underline-offset-2" href={coin.socials.website} target="_blank" rel="noreferrer nofollow">Website</a>}
            {coin.socials.x && <a className="underline underline-offset-2" href={coin.socials.x} target="_blank" rel="noreferrer nofollow">X</a>}
            {coin.socials.telegram && <a className="underline underline-offset-2" href={coin.socials.telegram} target="_blank" rel="noreferrer nofollow">Telegram</a>}
          </div>
        </div>
        <ScoreBadge score={coin.score.total} size="lg" />
      </header>

      <Card className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Stat label="Price" value={coin.priceSol ? `${formatPrice(coin.priceSol)} SOL` : "—"} />
        <Stat label="Market cap" value={coin.marketCapSol ? `${formatSolDecimal(coin.marketCapSol)} SOL` : "—"} />
        <Stat label="Volume 24h" value={coin.volume24hSol ? `${formatSolDecimal(coin.volume24hSol)} SOL` : "—"} />
        <Stat label="Holders" value={coin.holders ?? "—"} />
        <div className="col-span-2 sm:col-span-1"><CurveProgress coin={coin} /></div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-4">
          {coin.launchType === "superposition" && <SuperpositionPanel coin={coin} config={config} onCollapsed={reload} />}
          {!superposing && <ChartCard coin={coin} />}
          {!superposing && <TradesFeed coin={coin} simulated={simulated} />}
          <EntangledCard coin={coin} partner={partner.data} />
        </div>
        <div className="space-y-4">
          <TradePanel coin={coin} config={config} onTraded={reload} />
          <Card>
            <SectionTitle right={<span className="font-mono text-sm">{coin.score.total}/100</span>}>Quantum score</SectionTitle>
            <ScoreBreakdown score={coin.score} />
          </Card>
          <VaultPanel coinId={coin.id} simulated={simulated} />
          <CloneRank coin={coin} />
          {!superposing && <HoldersList coin={coin} />}
        </div>
      </div>
    </div>
  );
}
