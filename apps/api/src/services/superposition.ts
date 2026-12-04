import { randomUUID } from "node:crypto";
import { QUBIT_TIERS, clearBatch, feeOf, initialCurve, type Commit, type CommitRequest } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError, fmtPrice, openString, paperSig, paperSlot, parseLamports } from "../lib/util.js";
import { UniqueViolation } from "../store/store.js";
import type { CommitRec } from "../store/types.js";
import { buildClaimFill, buildCommit } from "./chain.js";
import { curveOf, curvePatch, refreshScore, toBatch, toCoin, toTrade } from "./coins.js";
import { assertNotPaused } from "./guards.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";
import { qubitBalance, tierFor } from "./rewards.js";

const DEV_SUFFIX = ":devbuy";

export const toCommit = (c: CommitRec): Commit => ({
  id: c.id, coinId: c.coinId, wallet: c.wallet, lamports: c.lamports.toString(), signature: c.signature,
  filledTokens: c.filledTokens?.toString() ?? null, createdAt: c.createdAt.toISOString(),
});

export async function commit(ctx: Ctx, wallet: string, req: CommitRequest): Promise<Commit & { unsignedTx?: string }> {
  const lamports = parseLamports(req.lamports, "lamports");
  if (lamports === 0n) throw new HttpError(400, "bad_amount", "lamports must be > 0");
  if (!req.idempotencyKey || req.idempotencyKey.length > 128) throw new HttpError(400, "bad_key", "idempotencyKey required");
  const prior = await ctx.store.getCommitByKey(req.idempotencyKey);
  if (prior) {
    if (prior.wallet !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return toCommit(prior);
  }
  await assertNotPaused(ctx, "batches");
  const now = ctx.now();
  const coin = await ctx.store.getCoin(req.coinId);
  if (!coin || coin.hidden) throw new HttpError(404, "not_found", "coin not found");
  const batch = await ctx.store.getBatch(req.coinId);
  if (!batch || coin.status !== "superposition") throw new HttpError(409, "not_superposition", "coin is not in superposition");
  if (batch.paused) throw new HttpError(503, "batch_paused", "this batch is paused");
  if (now < batch.windowStart) throw new HttpError(409, "not_open", "batch not open yet");
  // NOTE: refusing commits once the (secret) reveal moment passed is unavoidable and mirrors the program.
  if (now >= batch.revealAt || batch.collapsedAt) throw new HttpError(409, "collapsing", "batch is collapsing");
  if (batch.earlyAccessUntil && now < batch.earlyAccessUntil) {
    const bal = await qubitBalance(ctx, wallet);
    const tier = bal === null ? null : QUBIT_TIERS.find((t) => t.tier === tierFor(bal));
    if (!tier || now.getTime() >= batch.windowStart.getTime() + tier.earlyAccessSec * 1000) {
      throw new HttpError(403, "early_access", "early-access window: $QUBIT holders only");
    }
  }
  if (ctx.config.mode === "live") {
    const unsignedTx = await buildCommit(ctx, wallet, coin.id, lamports);
    return { id: "", coinId: coin.id, wallet, lamports: lamports.toString(), signature: null, filledTokens: null, createdAt: now.toISOString(), unsignedTx };
  }
  const rec = await ctx.store.tx(async (s) => {
    const again = await s.getCommitByKey(req.idempotencyKey);
    if (again) return again;
    const b = await s.getBatch(req.coinId);
    if (!b || b.collapsedAt) throw new HttpError(409, "collapsing", "batch is collapsing");
    const mine = (await s.listCommits(req.coinId)).filter((c) => c.wallet === wallet).reduce((a, c) => a + c.lamports, 0n);
    if (mine + lamports > b.perWalletCap) throw new HttpError(400, "wallet_cap", `per-wallet cap is ${b.perWalletCap} lamports`);
    const c: CommitRec = {
      id: randomUUID(), coinId: req.coinId, wallet, lamports, idempotencyKey: req.idempotencyKey,
      signature: paperSig("commit", wallet, req.idempotencyKey), filledTokens: null, refundLamports: null, createdAt: now,
    };
    await s.insertCommit(c);
    await s.updateBatch(req.coinId, { totalCommitted: b.totalCommitted + lamports, commitCount: b.commitCount + 1 });
    await post(s, `commit:${req.idempotencyKey}`, [cr(A.user(wallet), lamports, "commit"), dr(A.batch(req.coinId), lamports)], now);
    return c;
  }).catch(async (e: unknown) => {
    if (e instanceof UniqueViolation) { const c = await ctx.store.getCommitByKey(req.idempotencyKey); if (c) return c; }
    throw e;
  });
  await ctx.store.addKnownWallet(wallet);
  const b = await ctx.store.getBatch(req.coinId);
  if (b) ctx.hub.broadcast({ type: "batch.updated", batch: toBatch(b) });
  return toCommit(rec);
}

/**
 * Collapse a batch at its reveal moment: ONE clearing price for every commit (shared clearBatch),
 * pro-rata fills/refunds, mint revealed, balanced ledger, WS events.
 * Refuses to collapse before the reveal moment (early-collapse protection).
 */
export async function collapse(ctx: Ctx, coinId: string): Promise<void> {
  const now = ctx.now();
  const result = await ctx.store.tx(async (s) => {
    const batch = await s.getBatch(coinId);
    const coin = await s.getCoin(coinId);
    if (!batch || !coin) throw new HttpError(404, "not_found", "batch not found");
    if (batch.collapsedAt) return null;
    if (now < batch.revealAt) throw new HttpError(409, "early_collapse", "reveal moment not reached");
    if (ctx.config.mode === "live") throw new HttpError(501, "live_collapse", "live collapse is executed on-chain by the program and indexed");
    await s.updateCoin(coinId, { status: "collapsing" });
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
    for (const c of commits) {
      const f = fills.find((x) => x.id === c.id);
      if (!f) continue;
      await s.updateCommit(c.id, { filledTokens: f.tokens, refundLamports: f.refundLamports });
      if (f.refundLamports > 0n) lines.push(dr(A.user(c.wallet), f.refundLamports, "refund"));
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
        }
        const t = {
          signature: paperSig("fill", c.id), coinId, wallet: c.wallet, side: "buy" as const,
          solLamports: c.lamports - (fees.get(c.id) ?? 0n) - f.refundLamports, tokenAmount: f.tokens, feeLamports: fees.get(c.id) ?? 0n,
          priceSol: priceStr ?? "0", slot, blockTime: now, isSniper: false, source: "superposition" as const,
        };
        if (await s.insertTrade(t)) trades.push(t);
      }
    }
    await post(s, `collapse:${coinId}`, lines, now);
    await s.updateBatch(coinId, { collapsedAt: now, clearingPriceSol: priceStr });
    const updated = await s.updateCoin(coinId, {
      status: cleared.state.complete ? "migrating" : "live", mint: coin.hiddenMint, liveAt: now, liveSlot: slot, revealedSeed: seed,
      ...curvePatch(cleared.state),
    });
    await refreshScore(ctx, coinId, s);
    return { trades, mint: updated.mint ?? "", curve: curveOf(updated) };
  });
  if (!result) return;
  const b = await ctx.store.getBatch(coinId);
  const c = await ctx.store.getCoin(coinId);
  if (b) ctx.hub.broadcast({ type: "batch.collapsed", batch: toBatch(b), mint: result.mint });
  for (const t of result.trades) ctx.hub.broadcast({ type: "trade", trade: toTrade(t) });
  if (c) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, c) });
  ctx.log.info({ coinId, commits: result.trades.length }, "superposition collapsed");
}

/** Scheduler tick: collapse every batch whose reveal moment has passed (paper mode). */
export async function collapseDue(ctx: Ctx): Promise<number> {
  if (ctx.config.mode !== "paper") return 0;
  const eff = await ctx.store.getAdminConfig();
  if (eff?.paused.global || eff?.paused.batches) return 0;
  const now = ctx.now();
  let n = 0;
  for (const b of await ctx.store.listOpenBatches()) {
    if (b.paused || now < b.revealAt) continue;
    try { await collapse(ctx, b.coinId); n++; } catch (e) { ctx.log.error({ err: e, coinId: b.coinId }, "collapse failed"); }
  }
  return n;
}

/** Live mode: unsigned claim_fill tx for a collapsed batch (tokens + refund to the committer's ATA). */
export async function claimFillTx(ctx: Ctx, wallet: string, coinId: string): Promise<{ unsignedTx: string }> {
  if (ctx.config.mode !== "live") throw new HttpError(409, "paper_mode", "paper fills are credited automatically at collapse");
  const coin = await ctx.store.getCoin(coinId);
  if (!coin || !coin.mint) throw new HttpError(409, "not_collapsed", "batch not collapsed yet");
  return { unsignedTx: await buildClaimFill(ctx, wallet, wallet, coinId, coin.mint) };
}
