import { randomUUID } from "node:crypto";
import { SystemProgram, type ParsedInstruction, type ParsedTransactionWithMeta, type PartiallyDecodedInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { INTENT_TTL_SEC, memoForIntent, type Intent, type IntentKind, type IntentResponse } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { KeyedMutex } from "../lib/mutex.js";
import { HttpError, paperSig } from "../lib/util.js";
import { UniqueViolation, type Store } from "../store/store.js";
import type { IntentMeta, IntentRec, PayoutRec } from "../store/types.js";
import { liveIdentityStatus, liveMoneyStatus } from "./guards.js";
import { A, cr, dr, post } from "./ledger.js";
import { ensurePayout } from "./rewards.js";
import { MEMO_PROGRAM, ata, buildSolPaymentTx, buildTokenPaymentTx, pk } from "./solana.js";

/**
 * Two-step payment intents (spec: packages/shared/src/intents.ts).
 *  1. create -> unsigned tx paying the company wallet (+ memo `qubit:v1:<intentId>`)
 *  2. confirm(signature) -> fetch at FINALIZED, verify signer / destination / amount / memo / signature
 *     never used before (DB unique constraint), then settle exactly once (CAS awaiting -> verifying -> settled).
 * Confirmation can come from the user (POST /v1/intents/:id/confirm) or from the indexer watching the
 * company wallet; both race safely.
 */

/** A payment whose block time is later than expiresAt + this grace is "late" and is refunded. */
export const LATE_GRACE_SEC = 90;

export interface SettleResult {
  status: "settled" | "refunded";
  error?: string | null;
  /** payouts created in this settlement (enqueued after commit) */
  payouts: PayoutRec[];
  /** post-commit side effects (WS broadcasts, async pipelines) */
  after?: () => Promise<void>;
}
export type Settler = (ctx: Ctx, s: Store, r: IntentRec, at: Date) => Promise<SettleResult>;

const settlers = new Map<IntentKind, Settler>();
/** each domain module registers the settler for its intent kind (avoids import cycles) */
export const registerSettler = (kind: IntentKind, fn: Settler): void => { settlers.set(kind, fn); };

export const toIntent = (r: IntentRec): Intent => ({
  id: r.id, kind: r.kind, wallet: r.wallet, coinId: r.coinId, payAmount: r.payAmount.toString(), payAsset: r.payAsset,
  minOut: r.minOut?.toString() ?? null, status: r.status, paymentSignature: r.paymentSignature,
  settlementSignatures: r.settlementSignatures, expiresAt: r.expiresAt.toISOString(), error: r.error,
});

export interface NewIntent {
  kind: IntentKind; wallet: string; coinId: string; payAmount: bigint; payAsset: "sol" | "token";
  minOut: bigint | null; idempotencyKey: string; meta?: IntentMeta;
}

export function newIntentRec(ctx: Ctx, n: NewIntent, now = ctx.now()): IntentRec {
  return {
    id: randomUUID(), idempotencyKey: n.idempotencyKey, kind: n.kind, wallet: n.wallet, coinId: n.coinId, payAmount: n.payAmount,
    payAsset: n.payAsset, minOut: n.minOut, status: "awaiting_payment", paymentSignature: null, settlementSignatures: [],
    expiresAt: new Date(now.getTime() + INTENT_TTL_SEC * 1000), error: null, meta: n.meta ?? {}, createdAt: now, updatedAt: now,
  };
}

/** Paper mode: an already-settled intent with simulated signatures (nothing is paid). */
export function paperIntentRec(ctx: Ctx, n: NewIntent, settlementSig: string, now = ctx.now()): IntentRec {
  const r = newIntentRec(ctx, n, now);
  return { ...r, status: "settled", paymentSignature: paperSig("intent-payment", n.idempotencyKey), settlementSignatures: [settlementSig] };
}

/** insert or return the existing intent for this idempotency key (must belong to the same wallet) */
export async function insertIntentIdempotent(s: Store, r: IntentRec): Promise<{ rec: IntentRec; fresh: boolean }> {
  const prior = await s.getIntentByKey(r.idempotencyKey);
  if (prior) {
    if (prior.wallet !== r.wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return { rec: prior, fresh: false };
  }
  try {
    await s.insertIntent(r);
    return { rec: r, fresh: true };
  } catch (e) {
    if (e instanceof UniqueViolation) {
      const again = await s.getIntentByKey(r.idempotencyKey);
      if (again) {
        if (again.wallet !== r.wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
        return { rec: again, fresh: false };
      }
    }
    throw e;
  }
}

/** the unsigned payment tx for an intent (fresh blockhash). Buys also create the buyer's ATA (buyer pays its rent). */
export async function buildIntentTx(ctx: Ctx, r: IntentRec): Promise<string> {
  const memo = memoForIntent(r.id);
  if (r.payAsset === "sol") return buildSolPaymentTx(ctx, r.wallet, r.payAmount, memo, r.kind === "buy" ? r.meta.mint ?? null : null);
  if (!r.meta.mint) throw new HttpError(500, "corrupt", "token intent without mint");
  return buildTokenPaymentTx(ctx, r.wallet, r.meta.mint, r.payAmount, memo);
}

/** IntentResponse; live + still payable => includes a freshly built unsigned tx */
export async function intentResponse(ctx: Ctx, r: IntentRec): Promise<IntentResponse> {
  if (ctx.config.mode === "paper") return { intent: toIntent(r), simulated: true };
  const payable = r.status === "awaiting_payment" && ctx.now() < r.expiresAt;
  return { intent: toIntent(r), ...(payable ? { unsignedTx: await buildIntentTx(ctx, r) } : {}), simulated: false };
}

/** live intake guard: never accept a user's money unless we could also pay it out */
export function assertLiveIntake(ctx: Ctx): void {
  const st = liveMoneyStatus(ctx);
  if (!st.ok) throw new HttpError(503, "live_refused", `live mode refused: ${st.reason}`);
}

// ---------------- verification ----------------
export type Verification =
  | { ok: true; slot: number; blockTime: number | null }
  | { ok: false; transient: boolean; reason: string };

type AnyIx = ParsedInstruction | PartiallyDecodedInstruction;
const isParsed = (ix: AnyIx): ix is ParsedInstruction => "parsed" in ix;
interface TransferInfo { source?: string; destination?: string; lamports?: number | string; authority?: string; mint?: string; tokenAmount?: { amount?: string; decimals?: number } }

export function memosOf(tx: ParsedTransactionWithMeta): string[] {
  const out: string[] = [];
  for (const ix of tx.transaction.message.instructions as AnyIx[]) {
    if (!ix.programId.equals(MEMO_PROGRAM)) continue;
    if (isParsed(ix) && typeof ix.parsed === "string") out.push(ix.parsed);
    else if (!isParsed(ix)) { try { out.push(Buffer.from(bs58.decode(ix.data)).toString("utf8")); } catch { /* ignore */ } }
  }
  return out;
}

/** Verify the payment tx for an intent at FINALIZED. Pure read: no state changes. */
export async function verifyPayment(ctx: Ctx, r: IntentRec, signature: string): Promise<Verification> {
  let tx: ParsedTransactionWithMeta | null;
  try { tx = await ctx.rpc.getParsedTransaction(signature); } catch { return { ok: false, transient: true, reason: "RPC unavailable" }; }
  if (!tx) return { ok: false, transient: true, reason: "transaction not found at finalized commitment (yet)" };
  if (!tx.meta) return { ok: false, transient: true, reason: "transaction meta unavailable" };
  if (tx.meta.err) return { ok: false, transient: false, reason: "transaction failed on-chain" };
  const keys = tx.transaction.message.accountKeys;
  const payer = keys[0];
  if (!payer || payer.pubkey.toBase58() !== r.wallet || !payer.signer) return { ok: false, transient: false, reason: "fee payer / signer is not the intent wallet" };
  if (!memosOf(tx).includes(memoForIntent(r.id))) return { ok: false, transient: false, reason: "memo does not match this intent" };
  const company = ctx.config.companyWalletAddress;
  const ixs = (tx.transaction.message.instructions as AnyIx[]).filter(isParsed);
  const idx = (addr: string) => keys.findIndex((k) => k.pubkey.toBase58() === addr);

  if (r.payAsset === "sol") {
    const toCompany = ixs.filter((ix) => ix.programId.equals(SystemProgram.programId) && (ix.parsed as { type?: string })?.type === "transfer"
      && ((ix.parsed as { info?: TransferInfo }).info?.destination === company));
    if (toCompany.length !== 1) return { ok: false, transient: false, reason: "expected exactly one SOL transfer to the company wallet" };
    const info = (toCompany[0]!.parsed as { info: TransferInfo }).info;
    if (info.source !== r.wallet) return { ok: false, transient: false, reason: "SOL transfer source is not the intent wallet" };
    if (BigInt(info.lamports ?? -1) !== r.payAmount) return { ok: false, transient: false, reason: `amount mismatch: expected ${r.payAmount} lamports` };
    const ci = idx(company);
    const delta = ci >= 0 ? BigInt(tx.meta.postBalances[ci] ?? 0) - BigInt(tx.meta.preBalances[ci] ?? 0) : -1n;
    if (delta < r.payAmount) return { ok: false, transient: false, reason: "company wallet balance did not increase by the paid amount" };
  } else {
    const mint = r.meta.mint;
    if (!mint) return { ok: false, transient: false, reason: "intent has no mint" };
    const companyAta = ata(pk(mint, "mint"), pk(company, "company_wallet")).toBase58();
    const userAta = ata(pk(mint, "mint"), pk(r.wallet)).toBase58();
    const toCompany = ixs.filter((ix) => (ix.program === "spl-token") && ((ix.parsed as { info?: TransferInfo }).info?.destination === companyAta));
    if (toCompany.length !== 1) return { ok: false, transient: false, reason: "expected exactly one token transfer to the company token account" };
    const p = toCompany[0]!.parsed as { type?: string; info: TransferInfo };
    if (p.type !== "transferChecked") return { ok: false, transient: false, reason: "token transfer must be transferChecked" };
    if (p.info.mint !== mint) return { ok: false, transient: false, reason: "wrong mint" };
    if (p.info.authority !== r.wallet) return { ok: false, transient: false, reason: "token transfer authority is not the intent wallet" };
    if (p.info.source !== userAta) return { ok: false, transient: false, reason: "token transfer must come from the wallet's associated token account" };
    if (BigInt(p.info.tokenAmount?.amount ?? "-1") !== r.payAmount) return { ok: false, transient: false, reason: `amount mismatch: expected ${r.payAmount} base units` };
    const ai = idx(companyAta);
    const bal = (arr: typeof tx.meta.postTokenBalances) => BigInt(arr?.find((b) => b.accountIndex === ai && b.mint === mint)?.uiTokenAmount.amount ?? "0");
    if (ai < 0 || bal(tx.meta.postTokenBalances) - bal(tx.meta.preTokenBalances) < r.payAmount) return { ok: false, transient: false, reason: "company token balance did not increase by the paid amount" };
  }
  return { ok: true, slot: tx.slot, blockTime: tx.blockTime ?? null };
}

// ---------------- confirmation & settlement ----------------
const confirmLocks = new KeyedMutex();
const TERMINAL = new Set(["settled", "refunded", "failed"]);

const isSignature = (s: string): boolean => {
  try { return bs58.decode(s).length === 64; } catch { return false; }
};

/**
 * Confirm an intent with a payment signature. Idempotent and race-safe:
 *  - per-intent in-process lock + store CAS (awaiting/expired -> verifying) => settles at most once
 *  - paymentSignature unique constraint => one payment can never settle two intents
 */
export async function confirmIntent(ctx: Ctx, id: string, signature: string, o: { wallet?: string; source: "user" | "indexer" }): Promise<IntentRec> {
  return confirmLocks.run(id, async () => {
    const r = await ctx.store.getIntent(id);
    if (!r) throw new HttpError(404, "not_found", "intent not found");
    if (o.wallet && r.wallet !== o.wallet) throw new HttpError(403, "forbidden", "not your intent");
    if (r.paymentSignature && r.paymentSignature !== signature) {
      throw new HttpError(409, "already_paid", "intent was already confirmed with a different signature");
    }
    if (TERMINAL.has(r.status)) return r;
    if (ctx.config.mode === "paper") return r;
    if (r.status === "verifying") { await settleIntent(ctx, id); return (await ctx.store.getIntent(id)) ?? r; }
    if (!isSignature(signature)) throw new HttpError(400, "bad_signature", "signature must be a base58 transaction signature");
    const other = await ctx.store.getIntentByPaymentSig(signature);
    if (other && other.id !== id) throw new HttpError(409, "signature_reused", "this transaction already settled another intent");
    const st = liveIdentityStatus(ctx);
    if (!st.ok) throw new HttpError(503, "live_refused", `live mode refused: ${st.reason}`);

    const v = await verifyPayment(ctx, r, signature);
    if (!v.ok) {
      if (v.transient) throw new HttpError(409, "not_finalized", v.reason);
      if (o.source === "indexer") ctx.alert(`payment ${signature} carries memo for intent ${id} but failed verification: ${v.reason}`);
      throw new HttpError(400, "payment_invalid", v.reason);
    }
    const paidAtMs = v.blockTime !== null ? v.blockTime * 1000 : ctx.now().getTime();
    const late = paidAtMs > r.expiresAt.getTime() + LATE_GRACE_SEC * 1000;
    let moved: IntentRec | null;
    try {
      moved = await ctx.store.transitionIntent(id, ["awaiting_payment", "expired"], "verifying", {
        paymentSignature: signature, meta: { ...r.meta, paymentSlot: v.slot, paymentBlockTime: v.blockTime, late },
      });
    } catch (e) {
      if (e instanceof UniqueViolation) throw new HttpError(409, "signature_reused", "this transaction already settled another intent");
      throw e;
    }
    if (!moved) return (await ctx.store.getIntent(id)) ?? r;
    await settleIntent(ctx, id);
    return (await ctx.store.getIntent(id)) ?? moved;
  });
}

/** refund the full payment (SOL or tokens) back to the payer */
export async function refundIntent(ctx: Ctx, s: Store, r: IntentRec, reason: string, at: Date): Promise<SettleResult> {
  if (r.payAsset === "sol") {
    // SOL is in the company wallet: user paid in (cr user), now owed back (dr payable) until the payout lands
    await post(s, `intent-refund:${r.id}`, [cr(A.user(r.wallet), r.payAmount, `refund:${r.kind}`), dr(A.payable(r.wallet), r.payAmount, "refund owed")], at);
  }
  const { payout, fresh } = await ensurePayout(s, {
    idempotencyKey: `intent:${r.id}:refund`, wallet: r.wallet, kind: "refund", asset: r.payAsset,
    mint: r.payAsset === "token" ? r.meta.mint ?? null : null, amount: r.payAmount, ref: `intent:${r.id}`,
  }, at);
  if (r.kind === "launch") {
    const c = await s.getCoin(r.coinId);
    if (c && c.status === "pending") await s.updateCoin(c.id, { status: "failed" });
  }
  return { status: "refunded", error: reason, payouts: fresh ? [payout] : [] };
}

/** settle a verified intent exactly once (CAS verifying -> settled|refunded inside the store tx) */
export async function settleIntent(ctx: Ctx, id: string): Promise<void> {
  let result: SettleResult | null;
  try {
    result = await ctx.store.tx(async (s) => {
      const r = await s.getIntent(id);
      if (!r || r.status !== "verifying") return null;
      const at = ctx.now();
      const settler = settlers.get(r.kind);
      const res = r.meta.late ? await refundIntent(ctx, s, r, "payment arrived after the intent expired; refunded", at)
        : settler ? await settler(ctx, s, r, at) : await refundIntent(ctx, s, r, `no settler for ${r.kind}`, at);
      await s.transitionIntent(id, ["verifying"], res.status, { error: res.error ?? null });
      return res;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown";
    await ctx.store.updateIntent(id, { error: `settlement error (will retry): ${msg.slice(0, 300)}` }).catch(() => undefined);
    ctx.alert(`intent ${id} settlement failed: ${msg.slice(0, 200)}`, { intentId: id });
    throw new HttpError(500, "settlement_failed", "payment verified but settlement failed; it will be retried automatically");
  }
  if (!result) return;
  for (const p of result.payouts) void ctx.txSender.enqueue(p.id);
  if (result.after) await result.after().catch((e: unknown) => ctx.log.error({ err: e, intentId: id }, "post-settlement step failed"));
}

/**
 * Scheduler tick:
 *  - awaiting_payment intents past expiresAt + grace -> expired (launch coins -> failed); a later payment is refunded
 *  - verifying intents stuck > 30 s (crash between verify and settle) -> settle again
 */
export async function sweepIntents(ctx: Ctx): Promise<{ expired: number; resumed: number }> {
  const now = ctx.now();
  let expired = 0;
  let resumed = 0;
  for (const r of await ctx.store.listIntents({ status: ["awaiting_payment"], expiresBefore: new Date(now.getTime() - LATE_GRACE_SEC * 1000) })) {
    const moved = await ctx.store.transitionIntent(r.id, ["awaiting_payment"], "expired");
    if (!moved) continue;
    expired++;
    if (r.kind === "launch") {
      const c = await ctx.store.getCoin(r.coinId);
      if (c && c.status === "pending") {
        await ctx.store.updateCoin(c.id, { status: "failed" });
        const { publishCoin } = await import("./coins.js");
        await publishCoin(ctx, c.id);
      }
    }
  }
  if (ctx.config.mode === "live") {
    for (const r of await ctx.store.listIntents({ status: ["verifying"] })) {
      if (now.getTime() - r.updatedAt.getTime() < 30_000) continue;
      try { await settleIntent(ctx, r.id); resumed++; } catch { /* alerted inside */ }
    }
  }
  return { expired, resumed };
}
