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
      <div style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-2xl bg-fg/[0.06] font-mono text-xs text-ash">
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
      className="shrink-0 rounded-2xl bg-fg/[0.06] object-cover"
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
      className={`surface qb-tile group flex h-full flex-col gap-4 p-5 ${superposing ? "qb-superpose qb-shimmer" : ""}`}
    >
      <div className="flex items-start gap-4">
        <CoinImage coin={coin} size={56} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-lg font-semibold leading-tight">{coin.name}</p>
          <p className="mt-0.5 font-mono text-xs text-ash">${coin.ticker}</p>
          <div className="mt-2.5 flex flex-wrap gap-1">
            <StatusBadge status={coin.status} />
            <CloneBadge status={coin.cloneStatus} />
            {coin.entangledWith && (
              <Badge variant="outline" data-testid="badge-entangled">
                <IconEntangled className="h-3 w-3" /> Entangled
              </Badge>
            )}
          </div>
        </div>
        <ScoreBadge score={coin.score.total} />
      </div>
      {coin.description && <p className="line-clamp-2 text-xs leading-relaxed text-ash">{coin.description}</p>}
      <div className="mt-auto grid grid-cols-3 gap-3 pt-2">
        {superposing ? (
          <>
            <div className="col-span-2 min-w-0">
              <p className="qb-eyebrow">Committed</p>
              <p className="qb-numeral mt-1.5 truncate font-display text-xl font-medium">
                {batch ? lamportsToSol(batch.totalCommittedLamports, 3) : "—"}
                {batch && <span className="ml-1 font-mono text-[10px] font-normal tracking-normal text-ash">SOL</span>}
              </p>
            </div>
            <div className="min-w-0">
              <p className="qb-eyebrow">Commits</p>
              <p className="qb-numeral mt-1.5 font-display text-xl font-medium">{batch ? batch.commitCount : "—"}</p>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <p className="qb-eyebrow">MCap</p>
              <p className="mt-1.5 truncate font-mono text-xs">{coin.marketCapSol ? `${formatSolDecimal(coin.marketCapSol)} SOL` : "—"}</p>
            </div>
            <div className="min-w-0">
              <p className="qb-eyebrow">Vol 24h</p>
              <p className="mt-1.5 truncate font-mono text-xs">{coin.volume24hSol ? formatSolDecimal(coin.volume24hSol) : "—"}</p>
            </div>
            <div className="min-w-0">
              <p className="qb-eyebrow">Holders</p>
              <p className="mt-1.5 truncate font-mono text-xs">{coin.holders ?? "—"}</p>
            </div>
          </>
        )}
      </div>
      {coin.curveProgressBps !== null && !superposing && (
        <div className="h-px overflow-hidden bg-fg/[0.08]" aria-label="Bonding curve progress">
          <div className="h-full bg-fg shadow-[0_0_8px_rgba(237,237,237,0.7)]" style={{ width: `${Math.min(100, coin.curveProgressBps / 100)}%` }} />
        </div>
      )}
    </Link>
  );
}

export function CoinCardSkeleton() {
  return (
    <div className="surface flex h-[204px] flex-col gap-4 p-5" aria-hidden>
      <div className="flex gap-4">
        <Skeleton className="h-14 w-14 rounded-xl" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-5 w-2/3" />
        </div>
        <Skeleton className="h-[34px] w-[34px] rounded-full" />
      </div>
      <Skeleton className="mt-auto h-10 w-full" />
    </div>
  );
}
