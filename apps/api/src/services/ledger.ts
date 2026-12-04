import type { Ctx } from "../context.js";
import type { Store } from "../store/store.js";
import type { LedgerLine } from "../store/types.js";

/**
 * Chart of accounts (balance = debits - credits; positive = SOL held at that location):
 *  user:<wallet>            external user funds (negative = net paid in)
 *  curve:<coinId>           bonding-curve SOL escrow
 *  batch:<coinId>           superposition commit escrow
 *  vault:<coinId>           dev vault SOL
 *  company:holders          holder-share pool (undistributed)
 *  company:payable:<wallet> accrued, unpaid holder rewards
 *  company:buyback|reserve  fee pools
 *  company:entangle         in-flight entangled routing
 *  company:ops              launch-fee slice reserved for on-chain costs; network fees/rent are drawn from it
 *  company:launch:<coinId>  live: dev-buy SOL received with the launch fee, until the dev buy executes
 *  company:unidentified     live: inflows to the company wallet that match no intent (suspense; admin alert)
 *  company:opening          live-mode opening balance (recon)
 *  equity:opening           counter-entry for the opening balance
 *  expense:network          network fees + rent actually spent by the company wallet
 *  external:unidentified    counter-entry for unidentified inflows
 * CUSTODIAL MODE: every `company:*`, `curve:*`, `batch:*` and `vault:*` account is SOL that sits in the
 * company wallet => reconciled against the real (RPC, finalized) balance. See CUSTODY_PREFIXES.
 */
export const CUSTODY_PREFIXES = ["company:", "curve:", "batch:", "vault:"] as const;
export const A = {
  user: (w: string) => `user:${w}`,
  curve: (c: string) => `curve:${c}`,
  batch: (c: string) => `batch:${c}`,
  vault: (c: string) => `vault:${c}`,
  holders: "company:holders",
  payable: (w: string) => `company:payable:${w}`,
  buyback: "company:buyback",
  reserve: "company:reserve",
  entangle: "company:entangle",
  ops: "company:ops",
  launchEscrow: (c: string) => `company:launch:${c}`,
  unidentified: "company:unidentified",
  expense: "expense:network",
  external: "external:unidentified",
} as const;

export function feeSplit(ctx: Ctx, fee: bigint): { holders: bigint; buyback: bigint; reserve: bigint } {
  const holders = (fee * BigInt(ctx.config.holderShareBps)) / 10_000n;
  const buyback = (fee * BigInt(ctx.config.buybackBps)) / 10_000n;
  return { holders, buyback, reserve: fee - holders - buyback };
}

export const dr = (account: string, amt: bigint, memo?: string): LedgerLine => ({ account, debit: amt, credit: 0n, memo });
export const cr = (account: string, amt: bigint, memo?: string): LedgerLine => ({ account, debit: 0n, credit: amt, memo });

/** debit lines for a platform fee, split across pools */
export function feeLines(ctx: Ctx, fee: bigint): LedgerLine[] {
  const s = feeSplit(ctx, fee);
  return [dr(A.holders, s.holders, "fee:holders"), dr(A.buyback, s.buyback, "fee:buyback"), dr(A.reserve, s.reserve, "fee:reserve")];
}

/** Drops zero lines and posts. Returns false if journal already existed (idempotent). */
export async function post(store: Store, key: string, lines: LedgerLine[], at: Date): Promise<boolean> {
  const nz = lines.filter((l) => l.debit !== 0n || l.credit !== 0n);
  if (nz.length === 0) return false;
  return store.postJournal(key, nz, at);
}

/** Verifies every journal balances and the whole ledger nets to zero. */
export async function verifyLedger(store: Store): Promise<{ ok: boolean; journals: number; problems: string[] }> {
  const entries = await store.listLedger();
  const sums = new Map<string, bigint>();
  let total = 0n;
  for (const e of entries) {
    sums.set(e.journalId, (sums.get(e.journalId) ?? 0n) + e.debit - e.credit);
    total += e.debit - e.credit;
  }
  const problems: string[] = [];
  for (const [j, s] of sums) if (s !== 0n) problems.push(`journal ${j} unbalanced by ${s}`);
  if (total !== 0n) problems.push(`ledger nets to ${total}`);
  return { ok: problems.length === 0, journals: sums.size, problems };
}
