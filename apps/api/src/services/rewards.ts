import { randomUUID } from "node:crypto";
import { QUBIT_TIERS, type QubitTier, type RewardsSummary } from "@qubit/shared";
import type { Ctx, QubitBalances } from "../context.js";
import { KeyedMutex } from "../lib/mutex.js";
import { HttpError } from "../lib/util.js";
import type { Rpc } from "../lib/rpc.js";
import { UniqueViolation, type Store } from "../store/store.js";
import type { PayoutRec } from "../store/types.js";
import { assertLiveMoney, assertNotPaused } from "./guards.js";
import { A, cr, dr, post } from "./ledger.js";

export function tierFor(balance: bigint): QubitTier {
  let t: QubitTier = "none";
  for (const x of QUBIT_TIERS) if (balance >= x.minBalance) t = x.tier;
  return t;
}

/** On-chain $QUBIT balances via getTokenAccountsByOwner (cached 60 s). null = unknown. */
export function rpcBalances(rpc: Rpc, mint: string | null): QubitBalances {
  const cache = new Map<string, { at: number; v: bigint }>();
  return {
    async get(wallet) {
      if (!mint) return null;
      const hit = cache.get(wallet);
      if (hit && Date.now() - hit.at < 60_000) return hit.v;
      try {
        const v = await rpc.tokenBalance(wallet, mint);
        cache.set(wallet, { at: Date.now(), v });
        return v;
      } catch {
        return null;
      }
    },
  };
}

export async function qubitBalance(ctx: Ctx, wallet: string): Promise<bigint | null> {
  if (!ctx.config.tokenMint) return null;
  return ctx.balances.get(wallet);
}

async function owed(s: Store, wallet: string) {
  const accrued = await s.sumAccruals(wallet);
  const payouts = (await s.listPayouts({ wallet })).filter((p) => p.kind === "reward");
  const paid = payouts.filter((p) => p.status === "paid").reduce((a, p) => a + p.amount, 0n);
  // pending/sending/failed payouts still reserve their amount (failed requires admin review — never auto re-paid)
  const reserved = payouts.filter((p) => p.status !== "paid").reduce((a, p) => a + p.amount, 0n);
  return { accrued, paid, claimable: accrued - paid - reserved };
}

export async function rewardsSummary(ctx: Ctx, wallet: string): Promise<RewardsSummary> {
  if (!ctx.config.tokenMint) {
    // TOKEN_MINT unset: no $QUBIT => no tier, no accruals. Never faked.
    return { wallet, qubitBalance: "0", tier: "none", accruedLamports: "0", claimedLamports: "0", claimableLamports: "0" };
  }
  const bal = await qubitBalance(ctx, wallet);
  const o = await owed(ctx.store, wallet);
  return {
    wallet, qubitBalance: (bal ?? 0n).toString(), tier: bal === null ? "none" : tierFor(bal),
    accruedLamports: o.accrued.toString(), claimedLamports: o.paid.toString(), claimableLamports: (o.claimable > 0n ? o.claimable : 0n).toString(),
  };
}

/**
 * Distribute the undistributed holder pool pro-rata by $QUBIT balance across known wallets.
 * Remainder (rounding) stays in the pool for the next run.
 */
export async function accrueRewards(ctx: Ctx): Promise<{ distributed: bigint; wallets: number }> {
  if (!ctx.config.tokenMint) return { distributed: 0n, wallets: 0 };
  const wallets = await ctx.store.listKnownWallets();
  const bals: { wallet: string; bal: bigint }[] = [];
  for (const w of wallets) {
    const b = await ctx.balances.get(w);
    if (b !== null && b > 0n) bals.push({ wallet: w, bal: b });
  }
  const total = bals.reduce((a, x) => a + x.bal, 0n);
  if (total === 0n) return { distributed: 0n, wallets: 0 };
  return ctx.store.tx(async (s) => {
    const pool = await s.accountBalance(A.holders);
    if (pool <= 0n) return { distributed: 0n, wallets: 0 };
    const shares = bals.map((x) => ({ wallet: x.wallet, amt: (pool * x.bal) / total })).filter((x) => x.amt > 0n);
    const sum = shares.reduce((a, x) => a + x.amt, 0n);
    if (sum === 0n) return { distributed: 0n, wallets: 0 };
    const journal = `accrual:${randomUUID()}`;
    const at = ctx.now();
    await post(s, journal, [cr(A.holders, sum, "accrual"), ...shares.map((x) => dr(A.payable(x.wallet), x.amt, "accrued"))], at);
    for (const x of shares) await s.insertAccrual({ id: randomUUID(), wallet: x.wallet, lamports: x.amt, sourceJournalId: journal, createdAt: at });
    return { distributed: sum, wallets: shares.length };
  });
}

const claimLocks = new KeyedMutex();

/**
 * Idempotent claim. Never double pays:
 *  - same idempotencyKey => same payout (DB unique constraint on Payout.idempotencyKey)
 *  - per-wallet lock + serializable tx: claimable excludes every non-paid payout
 *  - payout status machine pending -> sending -> paid|failed (CAS transitions in TxSender)
 */
export async function claim(ctx: Ctx, wallet: string, idempotencyKey: string): Promise<PayoutRec> {
  if (!idempotencyKey || idempotencyKey.length > 128) throw new HttpError(400, "bad_key", "idempotencyKey required");
  const prior = await ctx.store.getPayoutByKey(idempotencyKey);
  if (prior) {
    if (prior.wallet !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return prior;
  }
  await assertNotPaused(ctx, "payouts");
  if (ctx.config.mode === "live") assertLiveMoney(ctx);
  const payout = await claimLocks.run(wallet, () =>
    ctx.store.tx(async (s) => {
      const again = await s.getPayoutByKey(idempotencyKey);
      if (again) return { p: again, fresh: false };
      const o = await owed(s, wallet);
      if (o.claimable <= 0n) throw new HttpError(409, "nothing_to_claim", "nothing to claim");
      const now = ctx.now();
      const p: PayoutRec = newPayout({ idempotencyKey, wallet, kind: "reward", asset: "sol", mint: null, amount: o.claimable, ref: null }, now);
      await s.insertPayout(p);
      return { p, fresh: true };
    }),
  ).catch(async (e: unknown) => {
    if (e instanceof UniqueViolation) { const p = await ctx.store.getPayoutByKey(idempotencyKey); if (p) return { p, fresh: false }; }
    throw e;
  });
  if (payout.p.wallet !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
  if (payout.fresh) void ctx.txSender.enqueue(payout.p.id);
  return payout.p;
}

export function newPayout(p: Pick<PayoutRec, "idempotencyKey" | "wallet" | "kind" | "asset" | "mint" | "amount" | "ref">, now: Date): PayoutRec {
  return { id: randomUUID(), ...p, status: "pending", signature: null, attempts: 0, error: null, createdAt: now, updatedAt: now };
}

/**
 * Insert a payout idempotently inside a store tx (same idempotencyKey => the existing row, never a second payout).
 * Returns the row and whether it is new (only new rows need enqueueing).
 */
export async function ensurePayout(s: Store, p: Pick<PayoutRec, "idempotencyKey" | "wallet" | "kind" | "asset" | "mint" | "amount" | "ref">, now: Date): Promise<{ payout: PayoutRec; fresh: boolean }> {
  const prior = await s.getPayoutByKey(p.idempotencyKey);
  if (prior) return { payout: prior, fresh: false };
  const rec = newPayout(p, now);
  await s.insertPayout(rec);
  return { payout: rec, fresh: true };
}
