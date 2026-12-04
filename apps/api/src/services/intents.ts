import { randomUUID } from "node:crypto";
import { type ParsedInstruction, type ParsedTransactionWithMeta, type PartiallyDecodedInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { INTENT_TTL_SEC, type Intent, type IntentKind, type IntentResponse } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { KeyedMutex } from "../lib/mutex.js";
import { HttpError, paperSig } from "../lib/util.js";
import { UniqueViolation, type Store } from "../store/store.js";
import type { IntentMeta, IntentRec, PayoutRec } from "../store/types.js";
import { liveIdentityStatus, liveMoneyStatus } from "./guards.js";
import { A, cr, dr, post } from "./ledger.js";
import { ensurePayout } from "./rewards.js";
import { verifyConfidentialPayment, type ConfidentialVerification } from "./privacy.js";
import { MEMO_PROGRAM } from "./solana.js";

/**
 * Two-step payment intents (spec: packages/shared/src/intents.ts + privacy.ts).
 *  1. create -> intent with payAmount / payAsset (+ mint, payTo); the client builds a CONFIDENTIAL TRANSFER to the
 *     company shielded address inside the Helius privacy ring (no unsigned tx from the server, no memo).
 *  2. confirm(signature) -> Solana tx FINALIZED + fee payer signed by the intent wallet, company-decrypted shielded
 *     events contain exactly one inbound transfer of payAmount of the right asset, signature never used before
 *     (DB unique constraint), then settle exactly once (CAS awaiting -> verifying -> settled).
 * Confirmation can come from the user (POST /v1/intents/:id/confirm) or from the shielded inbound scanner
 * (indexer.scanShieldedInbound); both race safely.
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

export const toIntent = (r: IntentRec, payTo: string | null = null): Intent => ({
  id: r.id, kind: r.kind, wallet: r.wallet, coinId: r.coinId, payAmount: r.payAmount.toString(), payAsset: r.payAsset,
  minOut: r.minOut?.toString() ?? null, status: r.status, paymentSignature: r.paymentSignature,
  settlementSignatures: r.settlementSignatures, expiresAt: r.expiresAt.toISOString(), error: r.error,
  mint: r.meta.mint ?? null, payTo,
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

/**
 * IntentResponse. Live: NO unsignedTx — the client builds + proves the CONFIDENTIAL TRANSFER of `payAmount`
 * (`payAsset`: SOL, or `mint` tokens for sells) to `payTo` (the company shielded address) itself.
 * Extra intent fields beyond the shared Intent type: `mint` (coin mint, null while hidden) and `payTo`.
 */
export async function intentResponse(ctx: Ctx, r: IntentRec): Promise<IntentResponse> {
  if (ctx.config.mode === "paper") return { intent: toIntent(r), simulated: true };
  const intent = toIntent(r, ctx.privacy.companyShieldedAddress);
  return { intent, simulated: false };
}

/**
 * Live intake guard: never accept a user's money unless we could also pay it out, the privacy ring is up
 * (503 privacy_unavailable — there is no public fallback) and the payer has a registered private wallet
 * (409 privacy_not_registered: the client registers first).
 */
export async function assertLiveIntake(ctx: Ctx, wallet: string): Promise<void> {
  const backend = ctx.privacy.requireReceiving();
  const st = liveMoneyStatus(ctx);
  if (!st.ok) throw new HttpError(503, "live_refused", `live mode refused: ${st.reason}`);
  let key: string | null;
  try { key = await backend.registeredViewingKey(wallet); } catch { throw new HttpError(503, "privacy_unavailable", "privacy registry lookup failed; retry"); }
  if (!key) throw new HttpError(409, "privacy_not_registered", "register your private wallet before paying (all Agorand payments are private)");
}

// ---------------- verification ----------------
export type Verification = ConfidentialVerification;

type AnyIx = ParsedInstruction | PartiallyDecodedInstruction;
const isParsed = (ix: AnyIx): ix is ParsedInstruction => "parsed" in ix;

export function memosOf(tx: ParsedTransactionWithMeta): string[] {
  const out: string[] = [];
  for (const ix of tx.transaction.message.instructions as AnyIx[]) {
    if (!ix.programId.equals(MEMO_PROGRAM)) continue;
    if (isParsed(ix) && typeof ix.parsed === "string") out.push(ix.parsed);
    else if (!isParsed(ix)) { try { out.push(Buffer.from(bs58.decode(ix.data)).toString("utf8")); } catch { /* ignore */ } }
  }
  return out;
}

/** Verify the CONFIDENTIAL payment for an intent at FINALIZED (privacy.ts). Pure read: no state changes. */
export async function verifyPayment(ctx: Ctx, r: IntentRec, signature: string): Promise<Verification> {
  return verifyConfidentialPayment(ctx, { wallet: r.wallet, payAmount: r.payAmount, payAsset: r.payAsset, mint: r.meta.mint ?? null }, signature);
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
    ctx.privacy.require();

    const v = await verifyPayment(ctx, r, signature);
    if (!v.ok) {
      if (v.transient) throw new HttpError(409, "not_finalized", v.reason);
      if (o.source === "indexer") ctx.alert(`private payment ${signature} matched intent ${id} but failed verification: ${v.reason}`);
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
