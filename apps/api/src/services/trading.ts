import {
  applyBuy, applySell, buyQuote, feeOf, priceImpactBps, sellQuote, spotPriceSol,
  type IntentResponse, type QuoteRequest, type QuoteResponse, type TradeRequest,
} from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError, fmtPrice, paperSig, paperSlot, parseLamports } from "../lib/util.js";
import type { Store } from "../store/store.js";
import type { CoinRec, IntentRec, PayoutRec, TradeRec, TradeSource } from "../store/types.js";
import { curveOf, curvePatch, refreshScore, toCoin, publicTradeEvent } from "./coins.js";
import { assertNotPaused } from "./guards.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";
import {
  assertLiveIntake, insertIntentIdempotent, intentResponse, newIntentRec, paperIntentRec, refundIntent, registerSettler, type SettleResult,
} from "./intents.js";
import { ensurePayout } from "./rewards.js";
import { pk } from "./solana.js";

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

interface ExecOpts {
  signature: string; source: TradeSource; at: Date; tokenRecipient?: string; ledgerPayer?: string;
  /** false: caller credits tokens elsewhere (dev vault) */ creditHolder?: boolean;
  /** live sell: tokens were verifiably received on-chain, so the off-chain holder balance is not a precondition */
  verifiedTransfer?: boolean;
  /** live sell: ledger account credited with the proceeds (company:payable:<wallet> until the payout lands) */
  proceedsTo?: string;
}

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
    isSniper: o.source === "paper" || o.source === "indexed" || o.source === "live" ? isSniperBuy(c, slot, o.at) : false, source: o.source,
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
  if (!o.verifiedTransfer && bal < tokens) throw new HttpError(400, "insufficient_balance", "insufficient token balance");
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
  await s.addHolderBalance(coinId, wallet, -(tokens > bal ? bal : tokens));
  await s.updateCoin(coinId, curvePatch(after));
  await post(s, `trade:${o.signature}`, [cr(A.curve(coinId), solOut, "curve"), dr(o.proceedsTo ?? A.user(wallet), solOut - fee, "sell proceeds"), ...feeLines(ctx, fee)], o.at);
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
  const sig = ctx.config.mode === "paper" ? paperSig("entangle", buySig) : `entangled:${buySig}`;
  const t = await executeBuy(ctx, s, pair.coinB, vaultA.address, routed, { signature: sig, source: "entangled", at, ledgerPayer: A.entangle });
  if (t) await s.addPairRouted(pair.id, routed);
  return t;
}

/**
 * POST /v1/trade -> IntentResponse (both modes).
 *  paper: executes immediately; intent.status "settled", simulated:true, no unsignedTx.
 *  live:  intent "awaiting_payment" + unsignedTx (buy: SOL -> company wallet; sell: tokens -> company ATA; + memo).
 * Same idempotencyKey => same intent.
 */
export async function trade(ctx: Ctx, wallet: string, req: TradeRequest): Promise<IntentResponse> {
  if (!req.idempotencyKey || req.idempotencyKey.length > 128) throw new HttpError(400, "bad_key", "idempotencyKey required");
  const key = `trade:${req.idempotencyKey}`;
  const prior = await ctx.store.getIntentByKey(key);
  if (prior) {
    if (prior.wallet !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return intentResponse(ctx, prior);
  }
  await assertNotPaused(ctx);
  const amount = parseLamports(req.amount);
  if (amount === 0n) throw new HttpError(400, "bad_amount", "amount must be > 0");
  if (!Number.isInteger(req.slippageBps) || req.slippageBps < 0 || req.slippageBps > 5000) throw new HttpError(400, "bad_slippage", "slippageBps 0..5000");
  const coin = requireTradable(await ctx.store.getCoin(req.coinId));
  const expected = BigInt(quoteFor(coin, req.side, amount).amountOut);
  const minOut = (expected * BigInt(10_000 - req.slippageBps)) / 10_000n;

  if (ctx.config.mode === "live") {
    pk(wallet);
    await assertLiveIntake(ctx, wallet);
    if (!coin.mint) throw new HttpError(409, "no_mint", "coin mint not known yet");
    if (req.side === "buy" && amount < ctx.config.minPaymentLamports) throw new HttpError(400, "too_small", `minimum buy is ${ctx.config.minPaymentLamports} lamports`);
    if (expected === 0n) throw new HttpError(400, "too_small", "amount too small");
    const rec = newIntentRec(ctx, {
      kind: req.side, wallet, coinId: coin.id, payAmount: amount, payAsset: req.side === "buy" ? "sol" : "token", minOut,
      idempotencyKey: key, meta: { side: req.side, mint: coin.mint },
    });
    const { rec: r } = await insertIntentIdempotent(ctx.store, rec);
    await ctx.store.addKnownWallet(wallet);
    return intentResponse(ctx, r);
  }

  const signature = paperSig("trade", wallet, req.idempotencyKey);
  const at = ctx.now();
  const result = await ctx.store.tx(async (s) => {
    const again = await s.getIntentByKey(key);
    if (again) return { t: null, e: null, intent: again };
    const c = requireTradable(await s.getCoin(req.coinId));
    const intent = paperIntentRec(ctx, {
      kind: req.side, wallet, coinId: c.id, payAmount: amount, payAsset: req.side === "buy" ? "sol" : "token", minOut, idempotencyKey: key, meta: { side: req.side },
    }, signature, at);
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
      await s.insertIntent(intent);
      return { t, e, intent };
    }
    const out = BigInt(quoteFor(c, "sell", amount).amountOut);
    if (out < minOut) throw new HttpError(409, "slippage", "price moved beyond slippage");
    const t = await executeSell(ctx, s, c.id, wallet, amount, { signature, source: "paper", at });
    await s.insertIntent(intent);
    return { t, e: null, intent };
  });
  await ctx.store.addKnownWallet(wallet);
  await publishTrades(ctx, [result.t, result.e]);
  return intentResponse(ctx, result.intent);
}

async function publishTrades(ctx: Ctx, trades: (TradeRec | null)[]): Promise<void> {
  for (const t of trades) {
    if (!t) continue;
    ctx.hub.broadcast(publicTradeEvent(t));
    const updated = await refreshScore(ctx, t.coinId);
    if (updated) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, updated) });
  }
}

const liveTradable = (c: CoinRec | null): boolean => !!c && !c.hidden && c.status === "live" && !c.complete && !!c.mint;

/** live buy settlement: SOL verified in the company wallet -> curve math -> token payout (or full refund on slippage) */
async function settleBuy(ctx: Ctx, s: Store, r: IntentRec, at: Date): Promise<SettleResult> {
  const c = await s.getCoin(r.coinId);
  if (!c || !liveTradable(c)) return refundIntent(ctx, s, r, `coin is not tradable (${c?.status ?? "missing"}); refunded`, at);
  const sig = r.paymentSignature ?? `intent:${r.id}`;
  const amount = r.payAmount;
  const pair = await s.getActivePairForA(c.id, at);
  let routed = 0n;
  if (pair) {
    const b = await s.getCoin(pair.coinB);
    if (liveTradable(b) && (await s.getVault(c.id))) routed = (amount * BigInt(pair.bps)) / 10_000n;
  }
  const out = BigInt(quoteFor(c, "buy", amount - routed).amountOut);
  if (out === 0n || (r.minOut !== null && out < r.minOut)) return refundIntent(ctx, s, r, "slippage exceeded: price moved beyond your minimum; refunded", at);
  const t = await executeBuy(ctx, s, c.id, r.wallet, amount - routed, { signature: sig, source: "live", at });
  if (!t) return { status: "settled", payouts: [] };
  const payouts: PayoutRec[] = [];
  const add = async (p: Parameters<typeof ensurePayout>[1]) => { const x = await ensurePayout(s, p, at); if (x.fresh) payouts.push(x.payout); };
  await add({ idempotencyKey: `intent:${r.id}:tokens`, wallet: r.wallet, kind: "buy_fill", asset: "token", mint: c.mint, amount: t.tokenAmount, ref: `intent:${r.id}` });
  // curve sold out mid-buy: unused SOL goes back
  const change = amount - routed - t.solLamports - t.feeLamports;
  if (change > 0n) {
    await post(s, `buy-change:${r.id}`, [cr(A.user(r.wallet), change, "unused SOL"), dr(A.payable(r.wallet), change)], at);
    await add({ idempotencyKey: `intent:${r.id}:change`, wallet: r.wallet, kind: "refund", asset: "sol", mint: null, amount: change, ref: `intent:${r.id}` });
  }
  let e: TradeRec | null = null;
  if (routed > 0n) {
    // entangled slice: auto-buy of the partner coin into company custody (ledger only — tokens stay in the company ATA)
    await post(s, `entangle-in:${sig}`, [cr(A.user(r.wallet), routed, "entangled slice"), dr(A.entangle, routed)], at);
    e = await routeEntangled(ctx, s, c.id, sig, routed, at);
    if (!e) {
      await post(s, `entangle-refund:${sig}`, [cr(A.entangle, routed), dr(A.payable(r.wallet), routed, "entangle refund")], at);
      await add({ idempotencyKey: `intent:${r.id}:entangle-refund`, wallet: r.wallet, kind: "refund", asset: "sol", mint: null, amount: routed, ref: `intent:${r.id}` });
    }
  }
  return { status: "settled", payouts, after: () => publishTrades(ctx, [t, e]) };
}

/** live sell settlement: tokens verified in the company ATA -> curve math -> SOL payout (or token refund on slippage) */
async function settleSell(ctx: Ctx, s: Store, r: IntentRec, at: Date): Promise<SettleResult> {
  const c = await s.getCoin(r.coinId);
  if (!c || !liveTradable(c) || c.mint !== r.meta.mint) return refundIntent(ctx, s, r, `coin is not tradable (${c?.status ?? "missing"}); tokens refunded`, at);
  const q = quoteFor(c, "sell", r.payAmount);
  const proceeds = BigInt(q.amountOut);
  if (q.solUsed === 0n || proceeds <= 0n || (r.minOut !== null && proceeds < r.minOut)) return refundIntent(ctx, s, r, "slippage exceeded: price moved beyond your minimum; tokens refunded", at);
  const t = await executeSell(ctx, s, c.id, r.wallet, r.payAmount, {
    signature: r.paymentSignature ?? `intent:${r.id}`, source: "live", at, verifiedTransfer: true, proceedsTo: A.payable(r.wallet),
  });
  if (!t) return { status: "settled", payouts: [] };
  const { payout, fresh } = await ensurePayout(s, { idempotencyKey: `intent:${r.id}:proceeds`, wallet: r.wallet, kind: "sell_proceeds", asset: "sol", mint: null, amount: proceeds, ref: `intent:${r.id}` }, at);
  return { status: "settled", payouts: fresh ? [payout] : [], after: () => publishTrades(ctx, [t]) };
}

registerSettler("buy", settleBuy);
registerSettler("sell", settleSell);
