import type { ParsedTransactionWithMeta } from "@solana/web3.js";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { confirmIntent, memosOf } from "../services/intents.js";
import { A, cr, dr, post } from "../services/ledger.js";

/**
 * Company-wallet indexer (custodial mode; there is no program to index).
 * Sources: Helius webhook (signatures only — every tx is re-fetched at FINALIZED, the webhook body is
 * never trusted) + getSignaturesForAddress(COMPANY_WALLET, finalized) backfill with a slot cursor.
 * For each new signature (deduped via ProcessedSignature):
 *  - memo `qubit:v1:<intentId>` => confirmIntent (users who closed the tab still get settled; races with
 *    the user's own confirm are safe — settlement is CAS-guarded)
 *  - SOL inflow from someone else with no intent memo => booked to company:unidentified (suspense) + admin alert
 *  - token inflow to a company token account with no memo => admin alert (recon reports the surplus)
 */
const MEMO_RE = /^qubit:v1:([0-9a-f-]{36})$/i;
const CURSOR_ID = "company-wallet";

export type HandleResult = "handled" | "skipped" | "transient";

export async function handleSignature(ctx: Ctx, signature: string, slotHint = 0): Promise<HandleResult> {
  if (await ctx.store.hasProcessedSignature(signature)) return "skipped";
  let tx: ParsedTransactionWithMeta | null;
  try { tx = await ctx.rpc.getParsedTransaction(signature); } catch { return "transient"; }
  if (!tx || !tx.meta) return "transient"; // not finalized yet: backfill will pick it up
  const slot = tx.slot || slotHint;
  if (tx.meta.err) { await ctx.store.markSignatureProcessed(signature, slot); return "handled"; }
  const company = ctx.config.companyWalletAddress;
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
  const cursor = await ctx.store.getCursor(CURSOR_ID);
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
  if (last) await ctx.store.setCursor({ id: CURSOR_ID, slot: last.slot, lastSignature: last.signature });
  return n;
}
