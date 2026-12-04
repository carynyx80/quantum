import type { ParsedTransactionWithMeta } from "@solana/web3.js";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { confirmIntent, memosOf } from "../services/intents.js";
import { ringAsset } from "../services/privacy.js";
import { A, cr, dr, post } from "../services/ledger.js";

/**
 * Company-wallet indexer (custodial mode; there is no program to index).
 * PRIVACY: intents settle ONLY from confidential transfers (scanShieldedInbound below + user confirms). A public
 * transfer carrying an intent memo is NOT accepted as payment (no public fallback): confirmIntent's confidential
 * verification rejects it, and the inflow is booked to suspense + alerted for a manual refund.
 * Sources: Helius webhook (signatures only — every tx is re-fetched at FINALIZED, the webhook body is
 * never trusted) + getSignaturesForAddress(COMPANY_WALLET, finalized) backfill with a slot cursor.
 * For each new signature (deduped via ProcessedSignature):
 *  - memo `qubit:v1:<intentId>` => confirmIntent (users who closed the tab still get settled; races with
 *    the user's own confirm are safe — settlement is CAS-guarded)
 *  - SOL inflow from someone else with no intent memo => booked to company:unidentified (suspense) + admin alert
 *  - token inflow to a company token account with no memo => admin alert (recon reports the surplus)
 */
const MEMO_RE = /^qubit:v1:([0-9a-f-]{36})$/i;
export const INDEXER_CURSOR_ID = "company-wallet";

export type HandleResult = "handled" | "skipped" | "transient";

export async function handleSignature(ctx: Ctx, signature: string, slotHint = 0): Promise<HandleResult> {
  if (await ctx.store.hasProcessedSignature(signature)) return "skipped";
  let info: Awaited<ReturnType<Ctx["rpc"]["getTxInfo"]>>;
  try { info = await ctx.rpc.getTxInfo(signature); } catch { return "transient"; }
  if (!info) return "transient"; // not finalized yet: backfill will pick it up
  const slot = info.slot || slotHint;
  if (info.err) { await ctx.store.markSignatureProcessed(signature, slot); return "handled"; }
  const company = ctx.config.companyWalletAddress;
  // v1 (privacy-ring) transactions are not jsonParsed-decodable by web3.js; ring payments are settled by
  // scanShieldedInbound, so only a PUBLIC SOL inflow into the company wallet needs attention here.
  let tx: ParsedTransactionWithMeta | null = null;
  try { tx = await ctx.rpc.getParsedTransaction(signature); } catch { tx = null; }
  if (!tx || !tx.meta) {
    const ci = info.accountKeys.indexOf(company);
    const delta = ci >= 0 ? BigInt(info.postBalances[ci] ?? 0) - BigInt(info.preBalances[ci] ?? 0) : 0n;
    if (delta > 0n && info.feePayer !== company) {
      await post(ctx.store, `inflow:${signature}`, [dr(A.unidentified, delta, `unidentified inflow ${signature}`), cr(A.external, delta)], ctx.now());
      ctx.alert(`unexpected public SOL inflow of ${delta} lamports to the company wallet: ${signature}`, { signature });
    }
    await ctx.store.markSignatureProcessed(signature, slot);
    return "handled";
  }
  const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  const feePayer = keys[0];
  const intentIds = memosOf(tx).map((m) => MEMO_RE.exec(m)?.[1]).filter((x): x is string => !!x);

  let matched = false;
  for (const id of intentIds) {
    const intent = await ctx.store.getIntent(id);
    if (!intent) continue;
    try {
      await confirmIntent(ctx, id, signature, { source: "indexer" });
      matched = true;
    } catch (e) {
      if (e instanceof HttpError && (e.code === "not_finalized" || e.code === "live_refused" || e.status >= 500)) return "transient";
      // payment_invalid / already_paid (double payment) / signature_reused: the money is NOT accounted for by
      // any intent -> falls through to the unidentified-inflow path below (suspense + admin alert for manual refund)
      ctx.log.warn({ signature, intentId: id, code: e instanceof HttpError ? e.code : "error" }, "indexer: intent memo not settled");
    }
  }

  if (!matched && feePayer !== company) {
    const ci = keys.indexOf(company);
    const delta = ci >= 0 ? BigInt(tx.meta.postBalances[ci] ?? 0) - BigInt(tx.meta.preBalances[ci] ?? 0) : 0n;
    if (delta > 0n) {
      await post(ctx.store, `inflow:${signature}`, [dr(A.unidentified, delta, `unidentified inflow ${signature}`), cr(A.external, delta)], ctx.now());
      ctx.alert(`unexpected SOL inflow of ${delta} lamports to the company wallet (no intent memo): ${signature}`, { signature });
    }
    const pre = new Map((tx.meta.preTokenBalances ?? []).filter((b) => b.owner === company).map((b) => [b.accountIndex, BigInt(b.uiTokenAmount.amount)]));
    for (const b of tx.meta.postTokenBalances ?? []) {
      if (b.owner !== company) continue;
      const d = BigInt(b.uiTokenAmount.amount) - (pre.get(b.accountIndex) ?? 0n);
      if (d > 0n) ctx.alert(`unexpected token inflow of ${d} (mint ${b.mint}) to the company wallet (no intent memo): ${signature}`, { signature });
    }
  }
  await ctx.store.markSignatureProcessed(signature, slot);
  return "handled";
}

/** Helius webhook payloads (raw or enhanced) — only the signature (and slot hint) is used. */
const heliusTx = z.object({
  signature: z.string().optional(),
  slot: z.number().optional(),
  transaction: z.object({ signatures: z.array(z.string()).optional() }).partial().optional(),
}).passthrough();

export function parseHeliusPayload(body: unknown): { signature: string; slot: number }[] {
  const arr = z.array(heliusTx).safeParse(Array.isArray(body) ? body : [body]);
  if (!arr.success) return [];
  const out: { signature: string; slot: number }[] = [];
  for (const t of arr.data) {
    const signature = t.signature ?? t.transaction?.signatures?.[0];
    if (signature && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) out.push({ signature, slot: t.slot ?? 0 });
  }
  return out;
}

/**
 * Backfill: every finalized signature touching the company wallet since the cursor, oldest first.
 * Pages backwards with `before` until the cursor (max 10 pages per run). The cursor only advances past
 * signatures that were handled, so a transient failure is retried next run.
 */
export async function backfill(ctx: Ctx, limit = 100): Promise<number> {
  if (ctx.config.mode !== "live") return 0;
  const addr = ctx.config.companyWalletAddress;
  const cursor = await ctx.store.getCursor(INDEXER_CURSOR_ID);
  if (!cursor && (await ctx.store.listIntents({})).length === 0) {
    // First run on a fresh platform: the company wallet's earlier history predates every intent, so none of it is ours
    // to book (booking old inflows without their outflows would inflate custody). Start from the current tip.
    const tip = (await ctx.rpc.signaturesForAddress(addr, { limit: 1 }))[0];
    if (tip) await ctx.store.setCursor({ id: INDEXER_CURSOR_ID, slot: tip.slot, lastSignature: tip.signature });
    return 0;
  }
  const all: { signature: string; slot: number; err: unknown }[] = [];
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const sigs = await ctx.rpc.signaturesForAddress(addr, { limit, ...(before ? { before } : {}), ...(cursor?.lastSignature ? { until: cursor.lastSignature } : {}) });
    all.push(...sigs);
    if (sigs.length < limit) break;
    before = sigs[sigs.length - 1]?.signature;
  }
  let n = 0;
  let last: { signature: string; slot: number } | null = null;
  for (const s of all.reverse()) {
    const r = await handleSignature(ctx, s.signature, s.slot);
    if (r === "transient") break;
    if (r === "handled") n++;
    last = s;
  }
  if (last) await ctx.store.setCursor({ id: INDEXER_CURSOR_ID, slot: last.slot, lastSignature: last.signature });
  return n;
}

/**
 * Shielded inbound scanner (live): sync the company private wallet (decrypt with the company viewing key) and settle
 * awaiting intents whose user paid privately but never called confirm. A row matches an intent when asset + amount
 * match AND the paying transaction's fee payer is the intent wallet (SDK 0.9.0-alpha does not disclose the sender
 * on received rows). Exactly one candidate -> confirmIntent (full re-verification by signature); none -> alert.
 */
export async function scanShieldedInbound(ctx: Ctx): Promise<number> {
  if (ctx.config.mode !== "live" || !ctx.privacy.available) return 0;
  const backend = ctx.privacy.require();
  const rows = (await backend.companyHistory()).filter((r) => r.direction === "inbound" && r.kind === "privateTransfer");
  let settled = 0;
  for (const row of rows) {
    const key = `ring:${row.signature}`;
    if (await ctx.store.hasProcessedSignature(key)) continue;
    if (await ctx.store.getIntentByPaymentSig(row.signature)) { await ctx.store.markSignatureProcessed(key, row.slot); continue; }
    let feePayer: string | null = null;
    try { feePayer = (await ctx.rpc.getTxInfo(row.signature))?.feePayer ?? null; } catch { continue; }
    if (!feePayer) continue; // not finalized yet
    const open = await ctx.store.listIntents({ status: ["awaiting_payment", "expired"] });
    const candidates = open.filter((i) => i.wallet === feePayer && i.payAmount === row.amount && ringAsset(i.payAsset, i.meta.mint ?? null) === row.asset);
    if (candidates.length === 1) {
      try {
        await confirmIntent(ctx, candidates[0]!.id, row.signature, { source: "indexer" });
        settled++;
      } catch (e) {
        if (e instanceof HttpError && (e.code === "not_finalized" || e.code === "privacy_unavailable" || e.status >= 500)) continue;
        ctx.log.warn({ intentId: candidates[0]!.id, code: e instanceof HttpError ? e.code : "error" }, "shielded scanner: intent not settled");
      }
    } else {
      ctx.alert(`private inflow ${row.signature} (${row.amount} of ${row.asset}) matched ${candidates.length} open intents; manual review`, { signature: row.signature });
    }
    await ctx.store.markSignatureProcessed(key, row.slot);
  }
  return settled;
}
