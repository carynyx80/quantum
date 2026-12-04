"use client";
import type { Coin, RewardsSummary } from "@qubit/shared";
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { CoinCard, CoinImage } from "@/components/app/CoinCard";
import { VaultSummary, WithdrawalRow } from "@/components/app/coin/VaultPanel";
import { useConfig } from "@/components/app/ConfigProvider";
import { PrivateWalletCard } from "@/components/app/privacy/PrivateWalletCard";
import { useSession } from "@/components/app/SessionProvider";
import { Card, Empty, ErrorState, NeedWallet, Numeral, PageHeader, SectionTitle, Skeleton, TxLink } from "@/components/app/ui";
import { api, ApiError, type Profile, type VaultView } from "@/lib/api";
import { formatTokens, lamportsToSol, shortAddr, timeAgo } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";

interface PortfolioData {
  profile: Profile;
  coins: Record<string, Coin>;
  vaults: VaultView[];
  rewards: RewardsSummary | null;
}

async function loadPortfolio(wallet: string): Promise<PortfolioData> {
  const [profile, rewards] = await Promise.all([api.profile(wallet), api.rewards(wallet).catch(() => null)]);
  const coins: Record<string, Coin> = Object.fromEntries(profile.created.map((c) => [c.id, c]));
  const missing = [...new Set([...profile.holdings.map((h) => h.coinId), ...profile.openCommits.map((c) => c.coinId)])].filter((id) => !coins[id]);
  const extra = await Promise.all(missing.map((id) => api.coin(id).catch(() => null)));
  for (const c of extra) if (c) coins[c.id] = c;
  const vaults = (await Promise.all(profile.created.map((c) => api.coinVault(c.id).catch(() => null)))).filter((v): v is VaultView => v !== null);
  return { profile, coins, vaults, rewards };
}

export default function PortfolioPage() {
  const { publicKey } = useWallet();
  const { session } = useSession();
  const { config } = useConfig();
  // Profiles are owner-only: only the signed-in wallet's own portfolio is ever requested.
  const wallet = session?.wallet ?? null;
  const connected = publicKey?.toBase58() ?? null;
  const { data, error, reload } = useAsync(() => loadPortfolio(wallet ?? ""), wallet ? `portfolio:${wallet}` : null);
  const forbidden = error instanceof ApiError && (error.status === 403 || error.status === 401);
  const now = useNow(1000);
  const simulated = config?.mode !== "live";

  return (
    <div>
      <PageHeader eyebrow="Owner-only" title="Portfolio" subtitle={wallet ? `Wallet ${shortAddr(wallet, 6)}` : undefined} />
      {!wallet ? (
        connected ? (
          <Empty title="Sign in to view" body="Portfolios are private: only the signed-in owner can see one. Sign the login message from the wallet menu." />
        ) : (
          <NeedWallet what="see your coins, holdings, vaults and rewards" />
        )
      ) : forbidden ? (
        <Empty title="Private" body="This portfolio is only visible to its signed-in owner." />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <div className="grid gap-4 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[180px] rounded-3xl" />)}</div>
      ) : (
        <div className="space-y-12">
          <PrivateWalletCard
            assets={Object.values(data.coins)
              .filter((c) => c.mint)
              .map((c) => ({ mint: c.mint, label: `$${c.ticker}` }))}
          />
          <Card>
            <SectionTitle right={<Link href="/app/rewards" className="text-xs underline underline-offset-2">Rewards</Link>}>Rewards earned</SectionTitle>
            {data.rewards ? (
              <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
                <Numeral label="Tier" value={<span className="capitalize">{data.rewards.tier}</span>} />
                <Numeral label="Accrued" value={lamportsToSol(data.rewards.accruedLamports)} unit="SOL" />
                <Numeral label="Claimed" value={lamportsToSol(data.rewards.claimedLamports)} unit="SOL" />
                <Numeral label="Claimable" value={lamportsToSol(data.rewards.claimableLamports)} unit="SOL" />
              </div>
            ) : (
              <p className="text-sm text-ash">Rewards unavailable.</p>
            )}
          </Card>

          <section>
            <SectionTitle right={<span className="text-[10px] uppercase tracking-widest text-ash">Only you can see this</span>}>Holdings</SectionTitle>
            {data.profile.holdings.length === 0 ? (
              <Empty title="No holdings" body="Coins you buy or receive from superposition fills show up here." />
            ) : (
              <Card className="divide-y divide-fg/[0.04] p-0 sm:p-0">
                {data.profile.holdings.map((h) => {
                  const c = data.coins[h.coinId];
                  return (
                    <Link key={h.coinId} href={`/app/coin/${h.coinId}`} className="flex items-center gap-3 p-3 hover:bg-fg/[0.03]">
                      {c ? <CoinImage coin={c} size={36} /> : <Skeleton className="h-9 w-9" />}
                      <span className="flex-1 truncate text-sm">{c ? <>{c.name} <span className="font-mono text-xs text-ash">${c.ticker}</span></> : h.coinId}</span>
                      <span className="font-mono text-sm">{formatTokens(h.amount)}</span>
                    </Link>
                  );
                })}
              </Card>
            )}
          </section>

          {data.profile.openCommits.length > 0 && (
            <section>
              <SectionTitle>Open superposition commits</SectionTitle>
              <Card className="divide-y divide-fg/[0.04] p-0 text-sm sm:p-0">
                {data.profile.openCommits.map((c) => (
                  <Link key={c.id} href={`/app/coin/${c.coinId}`} className="flex items-center justify-between gap-3 p-3 hover:bg-fg/[0.03]">
                    <span>{data.coins[c.coinId] ? `$${data.coins[c.coinId]!.ticker}` : c.coinId}</span>
                    <span className="font-mono">{lamportsToSol(c.lamports)} SOL</span>
                  </Link>
                ))}
              </Card>
            </section>
          )}

          <section>
            <SectionTitle>Created coins</SectionTitle>
            {data.profile.created.length === 0 ? (
              <Empty title="You haven't launched yet">
                <Link href="/app/launch" className="btn-primary">Launch a coin</Link>
              </Empty>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{data.profile.created.map((c) => <CoinCard key={c.id} coin={c} />)}</div>
            )}
          </section>

          <section>
            <SectionTitle right={<Link href="/app/vaults" className="text-xs underline underline-offset-2">Manage vaults</Link>}>Vaults &amp; pending withdrawals</SectionTitle>
            <p className="mb-3 text-xs text-ash">Pending dev-vault withdrawals stay public with amounts on purpose: holders must see a dev sell coming before the timelock ends (anti-rug).</p>
            {data.vaults.length === 0 ? (
              <p className="text-sm text-ash">No vaults.</p>
            ) : (
              <div className="space-y-3">
                {data.vaults.map((v) => (
                  <Card key={v.coinId}>
                    <p className="mb-4 font-display text-lg font-medium">{data.coins[v.coinId]?.name ?? v.coinId}</p>
                    <VaultSummary vault={v} />
                    {v.pendingWithdrawals.length > 0 && (
                      <ul className="mt-3 space-y-2">{v.pendingWithdrawals.map((w) => <WithdrawalRow key={w.id} w={w} now={now} simulated={simulated} />)}</ul>
                    )}
                  </Card>
                ))}
              </div>
            )}
          </section>

          {data.profile.trades.length > 0 && (
            <section>
              <SectionTitle>Recent trades</SectionTitle>
              <Card className="divide-y divide-fg/[0.04] p-0 text-xs sm:p-0">
                {data.profile.trades.slice(0, 25).map((t) => (
                  <div key={t.signature} className="grid grid-cols-[48px_1fr_1fr_auto] items-center gap-2 p-3 font-mono">
                    <span className={t.side === "buy" ? "font-bold" : "text-ash"}>{t.side.toUpperCase()}</span>
                    <span>{data.coins[t.coinId] ? `$${data.coins[t.coinId]!.ticker}` : shortAddr(t.coinId)}</span>
                    <span>{lamportsToSol(t.solLamports, 3)} SOL</span>
                    <span className="flex items-center gap-2 text-ash">{now ? timeAgo(t.blockTime, now) : ""}<TxLink sig={t.signature} simulated={simulated} /></span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
