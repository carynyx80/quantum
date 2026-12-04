
import { QUBIT_TIERS, clearBatch, feeOf, initialCurve, type Commit, type CommitRequest, type IntentResponse } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { KeyedMutex } from "../lib/mutex.js";
import { HttpError, fmtPrice, openString, paperSig, paperSlot, parseLamports } from "../lib/util.js";
import type { Store } from "../store/store.js";
import type { BatchRec, CoinRec, CommitRec, IntentRec, PayoutRec } from "../store/types.js";
import { curveOf, curvePatch, refreshScore, toBatch, toCoin, publicTradeEvent } from "./coins.js";
import { assertNotPaused, effective, liveMoneyStatus } from "./guards.js";
import {
  assertLiveIntake, insertIntentIdempotent, intentResponse, newIntentRec, paperIntentRec, refundIntent, registerSettler, type SettleResult,
} from "./intents.js";
import { ensureMintLive } from "./launch.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";
import { ensurePayout, qubitBalance, tierFor } from "./rewards.js";
import { pk } from "./solana.js";

const DEV_SUFFIX = ":devbuy";

export const toCommit = (c: CommitRec): Commit => ({
  id: c.id, coinId: c.coinId, wallet: c.wallet, lamports: c.lamports.toString(), signature: c.signature,
  filledTokens: c.filledTokens?.toString() ?? null, createdAt: c.createdAt.toISOString(),
});

/** commit-window checks shared by intake and settlement */
function checkOpen(coin: CoinRec | null, batch: BatchRec | null, at: Date): void {
  if (!coin || coin.hidden) throw new HttpError(404, "not_found", "coin not found");
  if (!batch || coin.status !== "superposition") throw new HttpError(409, "not_superposition", "coin is not in superposition");
  if (batch.paused) throw new HttpError(503, "batch_paused", "this batch is paused");
  if (at < batch.windowStart) throw new HttpError(409, "not_open", "batch not open yet");
  // refusing commits once the (secret) reveal moment passed is unavoidable
  if (at >= batch.revealAt || batch.collapsedAt) throw new HttpError(409, "collapsing", "batch is collapsing");
}

/**
 * POST /v1/superposition/commit -> IntentResponse (both modes).
 *  paper: commit recorded immediately; intent "settled", simulated:true.
 *  live:  intent "awaiting_payment" + unsignedTx (SOL -> company wallet + memo); the commit is recorded on confirm.
 */
export async function commit(ctx: Ctx, wallet: string, req: CommitRequest): Promise<IntentResponse> {
  if (!req.idempotencyKey || req.idempotencyKey.length > 128) throw new HttpError(400, "bad_key", "idempotencyKey required");
  const key = `commit:${req.idempotencyKey}`;
  const prior = await ctx.store.getIntentByKey(key);
  if (prior) {
    if (prior.wallet !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return intentResponse(ctx, prior);
  }
  const lamports = parseLamports(req.lamports, "lamports");
  if (lamports === 0n) throw new HttpError(400, "bad_amount", "lamports must be > 0");
  await assertNotPaused(ctx, "batches");
  const now = ctx.now();
  const coin = await ctx.store.getCoin(req.coinId);
  const batch = await ctx.store.getBatch(req.coinId);
  checkOpen(coin, batch, now);
  if (batch!.earlyAccessUntil && now < batch!.earlyAccessUntil) {
    const bal = await qubitBalance(ctx, wallet);
    const tier = bal === null ? null : QUBIT_TIERS.find((t) => t.tier === tierFor(bal));
    if (!tier || now.getTime() >= batch!.windowStart.getTime() + tier.earlyAccessSec * 1000) {
      throw new HttpError(403, "early_access", "early-access window: $qAGORAND holders only");
    }
  }
  const mine = (await ctx.store.listCommits(req.coinId)).filter((c) => c.wallet === wallet).reduce((a, c) => a + c.lamports, 0n);

  if (ctx.config.mode === "live") {
    pk(wallet);
    await assertLiveIntake(ctx, wallet);
    if (lamports < ctx.config.minPaymentLamports) throw new HttpError(400, "too_small", `minimum commit is ${ctx.config.minPaymentLamports} lamports`);
    if (mine + lamports > batch!.perWalletCap) throw new HttpError(400, "wallet_cap", `per-wallet cap is ${batch!.perWalletCap} lamports`);
    const rec = newIntentRec(ctx, { kind: "commit", wallet, coinId: req.coinId, payAmount: lamports, payAsset: "sol", minOut: null, idempotencyKey: key });
    const { rec: r } = await insertIntentIdempotent(ctx.store, rec);
    await ctx.store.addKnownWallet(wallet);
    return intentResponse(ctx, r);
  }

  const sig = paperSig("commit", wallet, req.idempotencyKey);
  const intent = await ctx.store.tx(async (s) => {
    const again = await s.getIntentByKey(key);
    if (again) return again;
    const b = await s.getBatch(req.coinId);
    if (!b || b.collapsedAt) throw new HttpError(409, "collapsing", "batch is collapsing");
    const mineNow = (await s.listCommits(req.coinId)).filter((c) => c.wallet === wallet).reduce((a, c) => a + c.lamports, 0n);
    if (mineNow + lamports > b.perWalletCap) throw new HttpError(400, "wallet_cap", `per-wallet cap is ${b.perWalletCap} lamports`);
    const r = paperIntentRec(ctx, { kind: "commit", wallet, coinId: req.coinId, payAmount: lamports, payAsset: "sol", minOut: null, idempotencyKey: key }, sig, now);
    await s.insertCommit({ id: r.id, coinId: req.coinId, wallet, lamports, idempotencyKey: req.idempotencyKey, signature: sig, filledTokens: null, refundLamports: null, createdAt: now });
    await s.updateBatch(req.coinId, { totalCommitted: b.totalCommitted + lamports, commitCount: b.commitCount + 1 });
    await post(s, `commit:${req.idempotencyKey}`, [cr(A.user(wallet), lamports, "commit"), dr(A.batch(req.coinId), lamports)], now);
    await s.insertIntent(r);
    return r;
  });
  await ctx.store.addKnownWallet(wallet);
  const b = await ctx.store.getBatch(req.coinId);
  if (b) ctx.hub.broadcast({ type: "batch.updated", batch: toBatch(b) });
  return intentResponse(ctx, intent);
}

/** live commit settlement: SOL verified -> commit recorded (or refunded if the window closed / cap exceeded) */
async function settleCommit(ctx: Ctx, s: Store, r: IntentRec, at: Date): Promise<SettleResult> {
  const coin = await s.getCoin(r.coinId);
  const batch = await s.getBatch(r.coinId);
  const paidAt = r.meta.paymentBlockTime ? new Date(r.meta.paymentBlockTime * 1000) : at;
  try { checkOpen(coin, batch, paidAt); } catch (e) {
    return refundIntent(ctx, s, r, `commit window closed (${e instanceof Error ? e.message : "closed"}); refunded`, at);
  }
  if (batch!.collapsedAt || coin!.status !== "superposition") return refundIntent(ctx, s, r, "batch already collapsing; refunded", at);
  const mine = (await s.listCommits(r.coinId)).filter((c) => c.wallet === r.wallet).reduce((a, c) => a + c.lamports, 0n);
  if (mine + r.payAmount > batch!.perWalletCap) return refundIntent(ctx, s, r, "per-wallet cap exceeded; refunded", at);
  await s.insertCommit({
    id: r.id, coinId: r.coinId, wallet: r.wallet, lamports: r.payAmount, idempotencyKey: r.idempotencyKey,
    signature: r.paymentSignature, filledTokens: null, refundLamports: null, createdAt: at,
  });
  await s.updateBatch(r.coinId, { totalCommitted: batch!.totalCommitted + r.payAmount, commitCount: batch!.commitCount + 1 });
  await post(s, `commit:${r.idempotencyKey}`, [cr(A.user(r.wallet), r.payAmount, "commit"), dr(A.batch(r.coinId), r.payAmount)], at);
  return {
    status: "settled", payouts: [],
    after: async () => { const b = await ctx.store.getBatch(r.coinId); if (b) ctx.hub.broadcast({ type: "batch.updated", batch: toBatch(b) }); },
  };
}
registerSettler("commit", settleCommit);

const collapseLocks = new KeyedMutex();

/**
 * Collapse a batch at its reveal moment: ONE clearing price for every commit (shared clearBatch),
 * pro-rata fills/refunds, mint revealed, balanced ledger, WS events.
 * Refuses to collapse before the reveal moment (early-collapse protection).
 * Live: the SPL mint is created on-chain ONLY here (create, metadata, supply, revoke — finalized), then each
 * committer gets a token Payout (+ SOL refund Payout if the curve sold out) via the single-flight sender.
 */
export async function collapse(ctx: Ctx, coinId: string): Promise<void> {
  return collapseLocks.run(coinId, async () => {
    const live = ctx.config.mode === "live";
    const now = ctx.now();
    // phase 1: mark collapsing (refuses early)
    const go = await ctx.store.tx(async (s) => {
      const batch = await s.getBatch(coinId);
      const coin = await s.getCoin(coinId);
      if (!batch || !coin) throw new HttpError(404, "not_found", "batch not found");
      if (batch.collapsedAt) return false;
      if (now < batch.revealAt) throw new HttpError(409, "early_collapse", "reveal moment not reached");
      if (coin.status === "superposition") await s.updateCoin(coinId, { status: "collapsing" });
      else if (coin.status !== "collapsing") throw new HttpError(409, "bad_state", `coin is ${coin.status}`);
      return true;
    });
    if (!go) return;
    // phase 2 (live): create the mint on-chain now — resumable, each step finalized and recorded
    let mint: string | null = null;
    if (live) mint = await ensureMintLive(ctx, coinId);
    // phase 3: clearing + fills + payouts
    const result = await ctx.store.tx((s) => clearAndFill(ctx, s, coinId, now, mint));
    if (!result) return;
    for (const p of result.payouts) void ctx.txSender.enqueue(p.id);
    const b = await ctx.store.getBatch(coinId);
    const c = await ctx.store.getCoin(coinId);
    if (b) ctx.hub.broadcast({ type: "batch.collapsed", batch: toBatch(b), mint: result.mint });
    for (const t of result.trades) ctx.hub.broadcast(publicTradeEvent(t));
    if (c) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, c) });
    ctx.log.info({ coinId, commits: result.trades.length }, "superposition collapsed");
  });
}

async function clearAndFill(ctx: Ctx, s: Store, coinId: string, now: Date, liveMint: string | null) {
  const live = liveMint !== null;
  const batch = await s.getBatch(coinId);
  const coin = await s.getCoin(coinId);
  if (!batch || !coin || batch.collapsedAt) return null;
  const commits = await s.listCommits(coinId);
  const fees = new Map(commits.map((c) => [c.id, feeOf(c.lamports)] as const));
  const totalFee = [...fees.values()].reduce((a, f) => a + f, 0n);
  const cleared = clearBatch(commits.map((c) => ({ id: c.id, lamports: c.lamports - (fees.get(c.id) ?? 0n) })), initialCurve());
  const seed = batch.seedEnc ? openString(batch.seedEnc, ctx.config.sessionSecret) : null;
  // rounding dust: tokens -> largest committer, lamports -> taken from the largest refund (only non-zero when sold out)
  const fills = cleared.fills.map((f) => ({ ...f }));
  const largest = [...fills].sort((a, b) => (b.tokens > a.tokens ? 1 : -1))[0];
  const tokenDust = cleared.tokensOut - fills.reduce((a, f) => a + f.tokens, 0n);
  if (largest) largest.tokens += tokenDust;
  const usedSum = commits.reduce((a, c) => a + (c.lamports - (fees.get(c.id) ?? 0n)), 0n) - fills.reduce((a, f) => a + f.refundLamports, 0n);
  let lamportDust = cleared.solUsed - usedSum;
  for (const f of [...fills].sort((a, b) => (b.refundLamports > a.refundLamports ? 1 : -1))) {
    if (lamportDust <= 0n) break;
    const take = f.refundLamports < lamportDust ? f.refundLamports : lamportDust;
    f.refundLamports -= take;
    lamportDust -= take;
  }
  const priceStr = cleared.tokensOut === 0n ? null : fmtPrice(cleared.clearingPriceSol);
  const slot = paperSlot(now);
  const lines = [cr(A.batch(coinId), cleared.totalLamports + totalFee, "collapse"), dr(A.curve(coinId), cleared.solUsed, "clearing"), ...feeLines(ctx, totalFee)];
  const trades = [];
  const payouts: PayoutRec[] = [];
  const mint = live ? liveMint : coin.hiddenMint;
  for (const c of commits) {
    const f = fills.find((x) => x.id === c.id);
    if (!f) continue;
    await s.updateCommit(c.id, { filledTokens: f.tokens, refundLamports: f.refundLamports });
    // live: refunds are owed (payable) until the payout lands; paper: credited directly
    if (f.refundLamports > 0n) lines.push(dr(live ? A.payable(c.wallet) : A.user(c.wallet), f.refundLamports, "refund"));
    if (live && f.refundLamports > 0n) {
      const x = await ensurePayout(s, { idempotencyKey: `fill:${c.id}:refund`, wallet: c.wallet, kind: "refund", asset: "sol", mint: null, amount: f.refundLamports, ref: `intent:${c.id}` }, now);
      if (x.fresh) payouts.push(x.payout);
    }
    // the creator's dev-buy commit (created at launch) is sealed into the vault instead of the wallet
    const isDev = c.wallet === coin.creator && c.idempotencyKey.endsWith(DEV_SUFFIX);
    if (f.tokens > 0n) {
      if (isDev) {
        const v = await s.getVault(coinId);
        const used = c.lamports - (fees.get(c.id) ?? 0n) - f.refundLamports;
        await s.updateVault(coinId, { tokenBalance: (v?.tokenBalance ?? 0n) + f.tokens, sealedLamports: (v?.sealedLamports ?? 0n) + used });
        await s.updateCoin(coinId, { devTokens: f.tokens });
      } else {
        await s.addHolderBalance(coinId, c.wallet, f.tokens);
        if (live) {
          const x = await ensurePayout(s, { idempotencyKey: `fill:${c.id}:tokens`, wallet: c.wallet, kind: "superposition_fill", asset: "token", mint, amount: f.tokens, ref: `intent:${c.id}` }, now);
          if (x.fresh) payouts.push(x.payout);
        }
      }
      const t = {
        signature: live ? (c.signature ?? `fill:${c.id}`) : paperSig("fill", c.id), coinId, wallet: c.wallet, side: "buy" as const,
        solLamports: c.lamports - (fees.get(c.id) ?? 0n) - f.refundLamports, tokenAmount: f.tokens, feeLamports: fees.get(c.id) ?? 0n,
        priceSol: priceStr ?? "0", slot, blockTime: now, isSniper: false, source: "superposition" as const,
      };
      if (await s.insertTrade(t)) trades.push(t);
    }
  }
  await post(s, `collapse:${coinId}`, lines, now);
  await s.updateBatch(coinId, { collapsedAt: now, clearingPriceSol: priceStr });
  const updated = await s.updateCoin(coinId, {
    status: cleared.state.complete ? "migrating" : "live", mint, liveAt: now, liveSlot: slot, revealedSeed: seed,
    ...(live ? { mintAuthorityRevoked: true, freezeAuthorityRevoked: true } : {}),
    ...curvePatch(cleared.state),
  });
  await refreshScore(ctx, coinId, s);
  return { trades, payouts, mint: updated.mint ?? "", curve: curveOf(updated) };
}

/** Scheduler tick: collapse every batch whose reveal moment has passed. */
export async function collapseDue(ctx: Ctx): Promise<number> {
  const eff = await effective(ctx);
  if (eff.paused.global || eff.paused.batches) return 0;
  if (ctx.config.mode === "live" && !liveMoneyStatus(ctx).ok) return 0;
  const now = ctx.now();
  let n = 0;
  for (const b of await ctx.store.listOpenBatches()) {
    if (b.paused || now < b.revealAt) continue;
    const c = await ctx.store.getCoin(b.coinId);
    if (!c || (c.status !== "superposition" && c.status !== "collapsing")) continue;
    try { await collapse(ctx, b.coinId); n++; } catch (e) { ctx.log.error({ err: e, coinId: b.coinId }, "collapse failed (will retry)"); }
  }
  return n;
}

