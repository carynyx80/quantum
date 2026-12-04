"use client";
import type { Coin, SuperpositionBatch } from "@qubit/shared";
import Image from "next/image";
import Link from "next/link";
import { formatSolDecimal, lamportsToSol } from "@/lib/format";
import { IconEntangled } from "./Icons";
import { Badge, CloneBadge, ScoreBadge, Skeleton, StatusBadge } from "./ui";

export function CoinImage({ coin, size = 64 }: { coin: Pick<Coin, "imageUrl" | "ticker">; size?: number }) {
  if (!coin.imageUrl)
    return (
      <div style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-xl bg-graphite font-mono text-xs text-ash">
        {coin.ticker.slice(0, 3)}
      </div>
    );
  return (
    <Image
      src={coin.imageUrl}
      alt={`${coin.ticker} logo`}
      width={size}
      height={size}
      unoptimized
      className="shrink-0 rounded-xl bg-graphite object-cover"
      style={{ width: size, height: size }}
    />
  );
}

export function CoinCard({ coin, batch }: { coin: Coin; batch?: SuperpositionBatch }) {
  const superposing = coin.status === "superposition";
  return (
    <Link
      href={`/app/coin/${coin.id}`}
      data-testid="coin-card"
      className={`glass group flex h-full flex-col gap-3 p-4 transition-colors hover:border-fg/25 ${superposing ? "qb-superpose border" : ""}`}
    >
      <div className="flex items-start gap-3">
        <CoinImage coin={coin} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate font-semibold">{coin.name}</p>
            <ScoreBadge score={coin.score.total} />
          </div>
          <p className="font-mono text-xs text-ash">${coin.ticker}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            <StatusBadge status={coin.status} />
            <CloneBadge status={coin.cloneStatus} />
            {coin.entangledWith && (
              <Badge variant="outline" data-testid="badge-entangled">
                <IconEntangled className="h-3 w-3" /> Entangled
              </Badge>
            )}
          </div>
        </div>
      </div>
      {coin.description && <p className="line-clamp-2 text-xs text-ash">{coin.description}</p>}
      <div className="mt-auto grid grid-cols-3 gap-2 border-t border-fg/[0.06] pt-3 text-[11px]">
        {superposing ? (
          <>
            <div className="col-span-2">
              <p className="uppercase tracking-widest text-ash">Committed</p>
              <p className="font-mono">{batch ? `${lamportsToSol(batch.totalCommittedLamports, 3)} SOL` : "—"}</p>
            </div>
            <div>
              <p className="uppercase tracking-widest text-ash">Commits</p>
              <p className="font-mono">{batch ? batch.commitCount : "—"}</p>
            </div>
          </>
        ) : (
          <>
            <div>
              <p className="uppercase tracking-widest text-ash">MCap</p>
              <p className="font-mono">{coin.marketCapSol ? `${formatSolDecimal(coin.marketCapSol)} SOL` : "—"}</p>
            </div>
            <div>
              <p className="uppercase tracking-widest text-ash">Vol 24h</p>
              <p className="font-mono">{coin.volume24hSol ? formatSolDecimal(coin.volume24hSol) : "—"}</p>
            </div>
            <div>
              <p className="uppercase tracking-widest text-ash">Holders</p>
              <p className="font-mono">{coin.holders ?? "—"}</p>
            </div>
          </>
        )}
      </div>
      {coin.curveProgressBps !== null && !superposing && (
        <div className="h-1 overflow-hidden rounded-full bg-graphite" aria-label="Bonding curve progress">
          <div className="h-full bg-fg" style={{ width: `${Math.min(100, coin.curveProgressBps / 100)}%` }} />
        </div>
      )}
    </Link>
  );
}

export function CoinCardSkeleton() {
  return (
    <div className="glass flex h-[188px] flex-col gap-3 p-4" aria-hidden>
      <div className="flex gap-3">
        <Skeleton className="h-16 w-16 rounded-xl" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-5 w-2/3" />
        </div>
      </div>
      <Skeleton className="mt-auto h-8 w-full" />
    </div>
  );
}
