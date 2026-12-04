import {
  TOKEN_TOTAL_SUPPLY, computeQuantumScore, progressBps, spotPriceSol,
  type Coin, type CurveState, type Holder, type SuperpositionBatch, type Trade, type VaultWithdrawal,
} from "@qubit/shared";
import type { Ctx } from "../context.js";
import { fmtPrice } from "../lib/util.js";
import type { BatchRec, CoinRec, TradeRec, WithdrawalRec } from "../store/types.js";
import type { Store } from "../store/store.js";
import { vaultAddress } from "./chain.js";

export const curveOf = (c: CoinRec): CurveState => ({
  virtualSol: c.virtualSol, virtualToken: c.virtualToken, realSol: c.realSol, realToken: c.realToken, complete: c.complete,
});
export const curvePatch = (s: CurveState) => ({
  virtualSol: s.virtualSol, virtualToken: s.virtualToken, realSol: s.realSol, realToken: s.realToken, complete: s.complete,
});

const isTrading = (c: CoinRec) => c.status === "live" || c.status === "migrating" || c.status === "migrated";

export async function toCoin(ctx: Ctx, c: CoinRec, store: Store = ctx.store): Promise<Coin> {
  let priceSol: string | null = null;
  let marketCapSol: string | null = null;
  let volume24hSol: string | null = null;
  let holders: number | null = null;
  let curveProgress: number | null = null;
  if (isTrading(c)) {
    const curve = curveOf(c);
    const p = spotPriceSol(curve);
    priceSol = fmtPrice(p);
    marketCapSol = fmtPrice(p * (Number(TOKEN_TOTAL_SUPPLY) / 1e6));
    const since = new Date(ctx.now().getTime() - 86_400_000);
    const trades = await store.listTrades(c.id, { since });
    volume24hSol = fmtPrice(trades.reduce((a, t) => a + Number(t.solLamports), 0) / 1e9);
    holders = (await store.listHolders(c.id)).length;
    curveProgress = progressBps(curve);
  }
  const hideMint = c.status === "superposition" || c.status === "collapsing" || (c.status === "pending" && c.launchType === "superposition");
  return {
    id: c.id,
    mint: hideMint ? null : c.mint,
    name: c.name,
    ticker: c.ticker,
    description: c.description,
    imageUrl: c.imageUrl,
    metadataUri: c.metadataUri,
    socials: c.socials,
    creator: c.creator,
    launchType: c.launchType,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    liveAt: c.liveAt?.toISOString() ?? null,
    revealWindowStart: c.revealWindowStart?.toISOString() ?? null,
    revealWindowEnd: c.revealWindowEnd?.toISOString() ?? null,
    seedCommitment: c.seedCommitment,
    revealedSeed: c.revealedSeed,
    priceSol,
    marketCapSol,
    volume24hSol,
    holders,
    curveProgressBps: curveProgress,
    cloneStatus: c.cloneStatus,
    score: c.score,
    entangledWith: c.entangledWith,
    hidden: c.hidden,
    flagged: c.flagged,
  };
}

export const toTrade = (t: TradeRec): Trade => ({
  signature: t.signature, coinId: t.coinId, wallet: t.wallet, side: t.side,
  solLamports: t.solLamports.toString(), tokenAmount: t.tokenAmount.toString(), priceSol: t.priceSol,
  slot: t.slot, blockTime: t.blockTime.toISOString(), isSniper: t.isSniper,
});

/** Public batch view — revealAt and the sealed seed are NEVER included. */
export const toBatch = (b: BatchRec): SuperpositionBatch => ({
  coinId: b.coinId,
  totalCommittedLamports: b.totalCommitted.toString(),
  commitCount: b.commitCount,
  perWalletCapLamports: b.perWalletCap.toString(),
  windowStart: b.windowStart.toISOString(),
  windowEnd: b.windowEnd.toISOString(),
  collapsedAt: b.collapsedAt?.toISOString() ?? null,
  clearingPriceSol: b.clearingPriceSol,
  earlyAccessUntil: b.earlyAccessUntil?.toISOString() ?? null,
});

export const toWithdrawal = (w: WithdrawalRec, now: Date): VaultWithdrawal => ({
  id: w.id, coinId: w.coinId, amount: w.amount.toString(), asset: w.asset,
  requestedAt: w.requestedAt.toISOString(), executableAt: w.executableAt.toISOString(),
  status: w.status === "pending" && now >= w.executableAt ? "executable" : w.status,
  signature: w.signature,
});

export async function holdersOf(ctx: Ctx, coinId: string, store: Store = ctx.store): Promise<Holder[]> {
  const hs = await store.listHolders(coinId);
  const vault = await store.getVault(coinId);
  const rows = hs.map((h) => ({ wallet: h.wallet, amount: h.amount }));
  if (vault && vault.tokenBalance > 0n) rows.push({ wallet: vault.address, amount: vault.tokenBalance });
  rows.sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  return rows.map((r) => ({ wallet: r.wallet, amount: r.amount.toString(), pct: Number((r.amount * 1_000_000n) / TOKEN_TOTAL_SUPPLY) / 10_000 }));
}

/** Recompute the Quantum Safety Score from stored facts (shared computeQuantumScore). */
export async function refreshScore(ctx: Ctx, coinId: string, store: Store = ctx.store): Promise<CoinRec | null> {
  const c = await store.getCoin(coinId);
  if (!c) return null;
  const vault = await store.getVault(coinId);
  const vaultAddr = vault?.address ?? vaultAddress(ctx, coinId).toBase58();
  const hs = (await store.listHolders(coinId)).filter((h) => h.wallet !== vaultAddr);
  const circulating = hs.reduce((a, h) => a + h.amount, 0n);
  const sorted = [...hs].sort((a, b) => (b.amount > a.amount ? 1 : -1));
  const top10 = sorted.slice(0, 10).reduce((a, h) => a + h.amount, 0n);
  const trades = await store.listTrades(coinId);
  const sniperWallets = new Set(trades.filter((t) => t.isSniper && t.side === "buy").map((t) => t.wallet));
  const sniperHeld = hs.filter((h) => sniperWallets.has(h.wallet)).reduce((a, h) => a + h.amount, 0n);
  const ratio = (a: bigint, b: bigint) => (b === 0n ? 0 : Number((a * 1_000_000n) / b) / 1_000_000);
  const score = computeQuantumScore({
    // nothing bought by dev => nothing unsealed
    devFundsSealedPct: c.devTokens === 0n ? 1 : ratio(vault?.tokenBalance ?? 0n, c.devTokens),
    // curve liquidity is program-owned (locked) until migration
    liquidityLockedPct: c.status === "failed" || c.status === "pending" ? 0 : 1,
    mintAuthorityRevoked: c.mintAuthorityRevoked,
    freezeAuthorityRevoked: c.freezeAuthorityRevoked,
    cloneStatus: c.cloneStatus,
    top10HolderPct: ratio(top10, circulating),
    sniperSupplyPct: ratio(sniperHeld, circulating),
  });
  return store.updateCoin(coinId, { score });
}

export async function publishCoin(ctx: Ctx, coinId: string): Promise<void> {
  const c = await ctx.store.getCoin(coinId);
  if (c) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, c) });
}
