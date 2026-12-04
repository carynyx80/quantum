import {
  applyBuy, applySell, buyQuote, feeOf, priceImpactBps, sellQuote, spotPriceSol,
  type QuoteRequest, type QuoteResponse, type TradeRequest, type TxResponse,
} from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError, fmtPrice, paperSig, paperSlot, parseLamports } from "../lib/util.js";
import type { Store } from "../store/store.js";
import type { CoinRec, TradeRec, TradeSource } from "../store/types.js";
import { buildTrade } from "./chain.js";
import { curveOf, curvePatch, refreshScore, toCoin, toTrade } from "./coins.js";
import { assertNotPaused } from "./guards.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";

const SNIPER_SLOTS = 2;
const SNIPER_MS = 10_000;

/**
 * Sniper rule: a buy within the first 2 slots OR 10 s after the coin went live.
 * Superposition coins: the first block is absorbed by the batch (everyone fills at the clearing
 * price, mint hidden until collapse), so by design no trade on them is flagged.
 */
export function isSniperBuy(c: CoinRec, slot: number, at: Date): boolean {
  if (c.launchType === "superposition") return false;
  if (!c.liveAt || c.liveSlot === null) return false;
  return slot - c.liveSlot <= SNIPER_SLOTS || at.getTime() - c.liveAt.getTime() <= SNIPER_MS;
}

function requireTradable(c: CoinRec | null): CoinRec {
  if (!c || c.hidden) throw new HttpError(404, "not_found", "coin not found");
  if (c.status !== "live") throw new HttpError(409, "not_tradable", `coin is ${c.status}`);
  if (c.complete) throw new HttpError(409, "curve_complete", "bonding curve complete");
  return c;
}

export function quoteFor(c: CoinRec, side: "buy" | "sell", amount: bigint): QuoteResponse & { solUsed: bigint; refund: bigint } {
  const curve = curveOf(c);
  if (side === "buy") {
    const fee = feeOf(amount);
    const net = amount - fee;
    const { tokensOut, solUsed } = buyQuote(curve, net);
    const after = applyBuy(curve, net).state;
    return {
      side, amountIn: amount.toString(), amountOut: tokensOut.toString(), priceImpactBps: priceImpactBps(curve, net),
      feeLamports: fee.toString(), newPriceSol: fmtPrice(spotPriceSol(after)), solUsed, refund: net - solUsed,
    };
  }
  const solOut = sellQuote(curve, amount);
  const fee = feeOf(solOut);
  const after = applySell(curve, amount).state;
  const before = spotPriceSol(curve);
  return {
    side, amountIn: amount.toString(), amountOut: (solOut - fee).toString(),
    priceImpactBps: before === 0 ? 0 : Math.round(((before - spotPriceSol(after)) / before) * 10_000),
    feeLamports: fee.toString(), newPriceSol: fmtPrice(spotPriceSol(after)), solUsed: solOut, refund: 0n,
  };
}

export async function quote(ctx: Ctx, req: QuoteRequest): Promise<QuoteResponse> {
  const amount = parseLamports(req.amount);
  if (amount === 0n) throw new HttpError(400, "bad_amount", "amount must be > 0");
  const { solUsed: _s, refund: _r, ...q } = quoteFor(requireTradable(await ctx.store.getCoin(req.coinId)), req.side, amount);
  return q;
}

interface ExecOpts { signature: string; source: TradeSource; at: Date; tokenRecipient?: string; ledgerPayer?: string; /** false: caller credits tokens elsewhere (dev vault) */ creditHolder?: boolean }

/**
 * Paper buy against stored curve state. Writes Trade + holder balance + curve + balanced journal.
 * Returns null if the signature was already recorded (idempotent replay).
 */
export async function executeBuy(ctx: Ctx, s: Store, coinId: string, wallet: string, amount: bigint, o: ExecOpts): Promise<TradeRec | null> {
  const c = requireTradable(await s.getCoin(coinId));
  const q = quoteFor(c, "buy", amount);
  const tokensOut = BigInt(q.amountOut);
  if (tokensOut === 0n) throw new HttpError(400, "too_small", "amount too small");
  const fee = BigInt(q.feeLamports);
  const slot = paperSlot(o.at);
  const after = applyBuy(curveOf(c), amount - fee).state;
  const t: TradeRec = {
    signature: o.signature, coinId, wallet, side: "buy", solLamports: q.solUsed, tokenAmount: tokensOut, feeLamports: fee,
    priceSol: fmtPrice(Number(q.solUsed) / 1e9 / (Number(tokensOut) / 1e6)), slot, blockTime: o.at,
    isSniper: o.source === "paper" || o.source === "indexed" ? isSniperBuy(c, slot, o.at) : false, source: o.source,
  };
  if (!(await s.insertTrade(t))) return null;
  if (o.creditHolder !== false) await s.addHolderBalance(coinId, o.tokenRecipient ?? wallet, tokensOut);
  await s.updateCoin(coinId, { ...curvePatch(after), ...(after.complete ? { status: "migrating" as const } : {}) });
  const payer = o.ledgerPayer ?? A.user(wallet);
  await post(s, `trade:${o.signature}`, [cr(payer, q.solUsed + fee, "buy"), dr(A.curve(coinId), q.solUsed, "curve"), ...feeLines(ctx, fee)], o.at);
  return t;
}

export async function executeSell(ctx: Ctx, s: Store, coinId: string, wallet: string, tokens: bigint, o: ExecOpts): Promise<TradeRec | null> {
  const c = requireTradable(await s.getCoin(coinId));
  const bal = await s.getHolder(coinId, wallet);
  if (bal < tokens) throw new HttpError(400, "insufficient_balance", "insufficient token balance");
  const q = quoteFor(c, "sell", tokens);
  const solOut = q.solUsed;
  if (solOut === 0n) throw new HttpError(400, "too_small", "amount too small");
  const fee = BigInt(q.feeLamports);
  const after = applySell(curveOf(c), tokens).state;
  const t: TradeRec = {
    signature: o.signature, coinId, wallet, side: "sell", solLamports: solOut, tokenAmount: tokens, feeLamports: fee,
    priceSol: fmtPrice(Number(solOut) / 1e9 / (Number(tokens) / 1e6)), slot: paperSlot(o.at), blockTime: o.at, isSniper: false, source: o.source,
  };
  if (!(await s.insertTrade(t))) return null;
  await s.addHolderBalance(coinId, wallet, -tokens);
  await s.updateCoin(coinId, curvePatch(after));
  await post(s, `trade:${o.signature}`, [cr(A.curve(coinId), solOut, "curve"), dr(A.user(wallet), solOut - fee, "sell proceeds"), ...feeLines(ctx, fee)], o.at);
  return t;
}

/**
 * Entangled routing: bps of every buy of A is routed (from the buyer's amount) to an auto-buy of B
 * executed by the company wallet; the B tokens are sealed into A's vault.
 * Paper: simulated company trade + ledger. Live: guarded by assertLiveMoney (skipped with a log if refused).
 */
async function routeEntangled(ctx: Ctx, s: Store, coinA: string, buySig: string, routed: bigint, at: Date): Promise<TradeRec | null> {
  const pair = await s.getActivePairForA(coinA, at);
  if (!pair || routed === 0n) return null;
  const vaultA = await s.getVault(coinA);
  if (!vaultA) return null;
  const sig = paperSig("entangle", buySig);
  const t = await executeBuy(ctx, s, pair.coinB, vaultA.address, routed, { signature: sig, source: "entangled", at, ledgerPayer: A.entangle });
  if (t) await s.addPairRouted(pair.id, routed);
  return t;
}

export async function trade(ctx: Ctx, wallet: string, req: TradeRequest): Promise<TxResponse> {
  await assertNotPaused(ctx);
  const amount = parseLamports(req.amount);
  if (amount === 0n) throw new HttpError(400, "bad_amount", "amount must be > 0");
  if (!Number.isInteger(req.slippageBps) || req.slippageBps < 0 || req.slippageBps > 5000) throw new HttpError(400, "bad_slippage", "slippageBps 0..5000");
  if (!req.idempotencyKey || req.idempotencyKey.length > 128) throw new HttpError(400, "bad_key", "idempotencyKey required");
  const coin = requireTradable(await ctx.store.getCoin(req.coinId));
  const expected = BigInt(quoteFor(coin, req.side, amount).amountOut);
  const minOut = (expected * BigInt(10_000 - req.slippageBps)) / 10_000n;

  if (ctx.config.mode === "live") {
    if (!coin.mint) throw new HttpError(409, "no_mint", "coin mint not known yet");
    const unsignedTx = await buildTrade(ctx, wallet, coin.id, coin.mint, req.side, amount, minOut);
    return { signature: "", unsignedTx, simulated: false };
  }

  const signature = paperSig("trade", wallet, req.idempotencyKey);
  const at = ctx.now();
  const result = await ctx.store.tx(async (s) => {
    const c = requireTradable(await s.getCoin(req.coinId));
    if (req.side === "buy") {
      const pair = await s.getActivePairForA(c.id, at);
      const routed = pair ? (amount * BigInt(pair.bps)) / 10_000n : 0n;
      const out = BigInt(quoteFor(c, "buy", amount - routed).amountOut);
      if (out < minOut && routed === 0n) throw new HttpError(409, "slippage", "price moved beyond slippage");
      const t = await executeBuy(ctx, s, c.id, wallet, amount - routed, { signature, source: "paper", at });
      let e: TradeRec | null = null;
      if (t && routed > 0n) {
        // the routed slice leaves the buyer and lands in company:entangle before the auto-buy
        await post(s, `entangle-in:${signature}`, [cr(A.user(wallet), routed, "entangled slice"), dr(A.entangle, routed)], at);
        e = await routeEntangled(ctx, s, c.id, signature, routed, at);
        const pairB = pair?.coinB;
        if (!e && pairB) await post(s, `entangle-refund:${signature}`, [cr(A.entangle, routed), dr(A.user(wallet), routed, "entangle refund")], at);
      }
      return { t, e };
    }
    const out = BigInt(quoteFor(c, "sell", amount).amountOut);
    if (out < minOut) throw new HttpError(409, "slippage", "price moved beyond slippage");
    return { t: await executeSell(ctx, s, c.id, wallet, amount, { signature, source: "paper", at }), e: null };
  });
  await ctx.store.addKnownWallet(wallet);
  for (const t of [result.t, result.e]) {
    if (!t) continue;
    ctx.hub.broadcast({ type: "trade", trade: toTrade(t) });
    const updated = await refreshScore(ctx, t.coinId);
    if (updated) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, updated) });
  }
  return { signature, simulated: true };
}

