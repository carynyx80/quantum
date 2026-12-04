import { z } from "zod";
import type { Ctx } from "../context.js";
import { fmtPrice } from "../lib/util.js";
import { coinPda, programKey, vaultAddress } from "../services/chain.js";
import { refreshScore, toCoin, toTrade, toWithdrawal } from "../services/coins.js";
import { isSniperBuy } from "../services/trading.js";
import type { Store } from "../store/store.js";
import type { TradeRec, VaultRec, WithdrawalRec } from "../store/types.js";
import { parseLogs } from "./events.js";

export interface RawTx { signature: string; slot: number; blockTime: number | null; logs: string[]; failed: boolean }

/**
 * Process one finalized transaction exactly once (ProcessedSignature dedupe). Records indexed trades
 * for known coins, updates holders + curve state from the event's reserves.
 */
export async function processTransaction(ctx: Ctx, tx: RawTx): Promise<{ processed: boolean; trades: number }> {
  const programId = programKey(ctx).toBase58();
  const recorded: TradeRec[] = [];
  const touched = new Set<string>();
  const withdrawals: WithdrawalRec[] = [];
  const processed = await ctx.store.tx(async (s) => {
    if (!(await s.markSignatureProcessed(tx.signature, tx.slot))) return false;
    if (tx.failed) return true;
    let i = 0;
    for (const ev of parseLogs(tx.logs, programId)) {
      if (ev.name === "TradeEvent") {
        const coin = await s.getCoinByMint(ev.mint);
        if (!coin) continue;
        const at = new Date((ev.timestamp || tx.blockTime || 0) * 1000);
        const t: TradeRec = {
          signature: i === 0 ? tx.signature : `${tx.signature}:${i}`, coinId: coin.id, wallet: ev.trader, side: ev.isBuy ? "buy" : "sell",
          solLamports: ev.solAmount, tokenAmount: ev.tokenAmount, feeLamports: ev.feeLamports,
          priceSol: ev.tokenAmount === 0n ? "0" : fmtPrice(Number(ev.solAmount) / 1e9 / (Number(ev.tokenAmount) / 1e6)),
          slot: tx.slot, blockTime: at, isSniper: ev.isBuy ? isSniperBuy(coin, tx.slot, at) : false, source: "indexed",
        };
        i++;
        if (!(await s.insertTrade(t))) continue;
        const cur = await s.getHolder(coin.id, ev.trader);
        await s.addHolderBalance(coin.id, ev.trader, ev.isBuy ? ev.tokenAmount : -(ev.tokenAmount > cur ? cur : ev.tokenAmount));
        await s.updateCoin(coin.id, {
          virtualSol: ev.virtualSol, virtualToken: ev.virtualToken, realSol: ev.realSol, realToken: ev.realToken, complete: ev.complete,
          ...(ev.complete ? { status: "migrating" as const } : {}),
          ...(coin.liveSlot === null && coin.status === "live" ? { liveSlot: tx.slot } : {}),
        });
        recorded.push(t);
      } else if (ev.name === "Collapsed") {
        const coins = await s.listCoins({ status: ["superposition", "collapsing", "pending"], includeHidden: true });
        const coin = coins.find((c) => coinPda(ctx, c.id).toBase58() === ev.coin);
        if (!coin) continue;
        const at = new Date((ev.timestamp || tx.blockTime || 0) * 1000);
        await s.updateCoin(coin.id, { status: "live", mint: ev.mint, liveAt: at, liveSlot: tx.slot, revealedSeed: ev.seed });
        if (await s.getBatch(coin.id)) await s.updateBatch(coin.id, { collapsedAt: at });
        touched.add(coin.id);
      } else {
        const vault = await vaultByAddress(ctx, s, ev.vault);
        if (!vault) continue;
        if (ev.name === "WithdrawalRequested") {
          const w: WithdrawalRec = {
            id: ev.withdrawal, coinId: vault.coinId, amount: ev.amount, asset: ev.asset === 1 ? "sol" : "token",
            requestedAt: new Date(ev.requestedAt * 1000), executableAt: new Date(ev.executableAt * 1000), status: "pending", signature: tx.signature, nonce: Number(ev.nonce),
          };
          if (!(await s.getWithdrawal(w.id))) await s.insertWithdrawal(w);
          await s.updateVault(vault.coinId, { wotsPubkeyHash: ev.nextPubkeyHash, nonce: Number(ev.nonce) + 1 });
          withdrawals.push(w);
        } else {
          const w = await s.getWithdrawal(ev.withdrawal);
          if (!w) continue;
          const done = await s.updateWithdrawal(w.id, { status: ev.name === "WithdrawalExecuted" ? "executed" : "cancelled", signature: tx.signature });
          if (ev.name === "WithdrawalExecuted" && w.asset === "token") await s.updateVault(vault.coinId, { tokenBalance: vault.tokenBalance > w.amount ? vault.tokenBalance - w.amount : 0n });
          withdrawals.push(done);
          touched.add(vault.coinId);
        }
      }
    }
    return true;
  });
  for (const t of recorded) {
    ctx.hub.broadcast({ type: "trade", trade: toTrade(t) });
    touched.add(t.coinId);
  }
  for (const w of withdrawals) ctx.hub.broadcast({ type: "vault.withdrawal", withdrawal: toWithdrawal(w, ctx.now()) });
  for (const id of touched) {
    const c = await refreshScore(ctx, id);
    if (c) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, c) });
  }
  return { processed, trades: recorded.length };
}

/** vault PDA -> vault record (linear scan over coins; fine at current scale, index later) */
async function vaultByAddress(ctx: Ctx, s: Store, address: string): Promise<VaultRec | null> {
  for (const c of await s.listCoins({ includeHidden: true })) {
    if (vaultAddress(ctx, c.id).toBase58() === address) return s.getVault(c.id);
  }
  return null;
}

/** Helius webhook payloads (raw or enhanced) — loosely parsed. */
const heliusTx = z.object({
  signature: z.string().optional(),
  slot: z.number().optional(),
  timestamp: z.number().optional(),
  blockTime: z.number().optional(),
  transactionError: z.unknown().optional(),
  meta: z.object({ err: z.unknown().optional(), logMessages: z.array(z.string()).nullable().optional() }).partial().optional(),
  transaction: z.object({ signatures: z.array(z.string()).optional() }).partial().optional(),
  logMessages: z.array(z.string()).optional(),
}).passthrough();

export function parseHeliusPayload(body: unknown): RawTx[] {
  const arr = z.array(heliusTx).safeParse(Array.isArray(body) ? body : [body]);
  if (!arr.success) return [];
  const out: RawTx[] = [];
  for (const t of arr.data) {
    const signature = t.signature ?? t.transaction?.signatures?.[0];
    if (!signature) continue;
    const err = t.meta?.err ?? t.transactionError ?? null;
    out.push({
      signature, slot: t.slot ?? 0, blockTime: t.timestamp ?? t.blockTime ?? null,
      logs: t.meta?.logMessages ?? t.logMessages ?? [], failed: err !== null && err !== undefined,
    });
  }
  return out;
}

/** RPC backfill: getSignaturesForAddress(PROGRAM_ID, finalized) since the saved cursor. */
export async function backfill(ctx: Ctx, limit = 100): Promise<number> {
  if (ctx.config.mode !== "live") return 0;
  const program = programKey(ctx);
  const cursor = await ctx.store.getCursor("program");
  const sigs = await ctx.rpc.call((c) => c.getSignaturesForAddress(program, { limit, ...(cursor?.lastSignature ? { until: cursor.lastSignature } : {}) }, "finalized"));
  if (sigs.length === 0) return 0;
  let n = 0;
  for (const s of [...sigs].reverse()) {
    const tx = await ctx.rpc.call((c) => c.getTransaction(s.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }));
    if (!tx) continue;
    const r = await processTransaction(ctx, { signature: s.signature, slot: s.slot, blockTime: s.blockTime ?? null, logs: tx.meta?.logMessages ?? [], failed: s.err !== null });
    if (r.processed) n++;
  }
  const newest = sigs[0];
  if (newest) await ctx.store.setCursor({ id: "program", slot: newest.slot, lastSignature: newest.signature });
  return n;
}
