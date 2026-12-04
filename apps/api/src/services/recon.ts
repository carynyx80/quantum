import { CURVE_TOKEN_SUPPLY, TOKEN_TOTAL_SUPPLY } from "@qubit/shared";
import type { Ctx } from "../context.js";
import type { CoinRec } from "../store/types.js";
import { setPaused } from "./guards.js";
import { CUSTODY_PREFIXES, cr, dr, post, verifyLedger } from "./ledger.js";
import { RING_SOL } from "./privacy.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** SOL the ledger says the company wallet holds (every custody account) */
export async function ledgerCustodyLamports(ctx: Ctx): Promise<bigint> {
  let t = 0n;
  for (const p of CUSTODY_PREFIXES) t += await ctx.store.accountBalance(p);
  return t;
}

/**
 * One-time correction for a ledger that only holds pre-launch wallet history: before the indexer started at the
 * wallet's tip, it booked the company wallet's older inflows (company:unidentified) without the outflows that followed,
 * so custody exceeded the real balance. Only when NO platform activity exists (every journal is an inflow or recon
 * entry, no intents): reverse those inflows and re-base the opening to the real wallet balance, as one balanced
 * journal (nothing is deleted). Idempotent per journal key; never runs once real activity exists.
 */
export async function rebasePreLaunch(ctx: Ctx, wallet: bigint, ledger: bigint, now: Date): Promise<boolean> {
  if ((await ctx.store.listLedger({ journalId: "recon:rebase:v1" })).length > 0) return false;
  // only intents nobody ever paid (abandoned checkouts) may exist
  const paid = (await ctx.store.listIntents({})).filter((i) => i.paymentSignature || ["settled", "verifying", "refunded"].includes(i.status));
  if (paid.length > 0) { ctx.log.warn({ paidIntents: paid.length }, "recon: pre-launch re-base skipped (paid intents exist)"); return false; }
  const all = await ctx.store.listLedger();
  // inflow: old wallet history, recon: opening, netcost: the company's own network fees (booked correctly)
  const foreign = [...new Set(all.map((e) => e.journalId.split(":")[0]!).filter((p) => p !== "inflow" && p !== "recon" && p !== "netcost"))];
  if (all.length === 0 || foreign.length > 0) { ctx.log.warn({ journalKinds: foreign }, "recon: pre-launch re-base skipped (platform activity exists)"); return false; }
  const unidentified = await ctx.store.accountBalance("company:unidentified");
  const opening = await ctx.store.accountBalance("company:opening");
  const otherCustody = ledger - unidentified - opening;
  const targetOpening = wallet - otherCustody;
  const lines = [];
  if (unidentified !== 0n) lines.push(unidentified > 0n ? cr("company:unidentified", unidentified, "pre-launch history reversed") : dr("company:unidentified", -unidentified), unidentified > 0n ? dr("external:unidentified", unidentified) : cr("external:unidentified", -unidentified));
  const dOpen = targetOpening - opening;
  if (dOpen !== 0n) lines.push(dOpen > 0n ? dr("company:opening", dOpen, "re-based to wallet balance") : cr("company:opening", -dOpen, "re-based to wallet balance"), dOpen > 0n ? cr("equity:opening", dOpen) : dr("equity:opening", -dOpen));
  if (lines.length === 0) return false;
  await post(ctx.store, "recon:rebase:v1", lines, now);
  // the old history is now accounted for by the opening: the indexer resumes from the wallet's current tip
  const { INDEXER_CURSOR_ID } = await import("../indexer/indexer.js");
  const tip = (await ctx.rpc.signaturesForAddress(ctx.config.companyWalletAddress, { limit: 1 }))[0];
  if (tip) await ctx.store.setCursor({ id: INDEXER_CURSOR_ID, slot: tip.slot, lastSignature: tip.signature });
  ctx.log.warn({ reversedUnidentified: unidentified.toString(), openingDelta: dOpen.toString(), wallet: wallet.toString() }, "recon: pre-launch ledger re-based to the real wallet balance");
  return true;
}

/**
 * Tokens of `coin` the company ATA must hold:
 *   unsold curve inventory (realToken) + migration reserve (TOTAL - CURVE supply) + dev vault
 *   + entangled custody (holder rows owned by other coins' vault custody IDs) + unpaid token payouts.
 */
export async function expectedTokenCustody(ctx: Ctx, coin: CoinRec): Promise<bigint> {
  let t = coin.realToken + (TOKEN_TOTAL_SUPPLY - CURVE_TOKEN_SUPPLY);
  t += (await ctx.store.getVault(coin.id))?.tokenBalance ?? 0n;
  for (const p of await ctx.store.listPairs()) {
    if (p.coinB !== coin.id) continue;
    const va = await ctx.store.getVault(p.coinA);
    if (va) t += await ctx.store.getHolder(coin.id, va.address);
  }
  for (const p of await ctx.store.listPayouts({ status: ["pending", "sending", "awaiting_registration"] })) {
    if (p.asset === "token" && p.mint === coin.mint) t += p.amount;
  }
  return t;
}

/**
 * Reconciliation (every 5 min).
 *  live:  1) index the company wallet (so every finalized inflow is booked), 2) snapshot under the sender
 *         mutex (no company tx in flight): real SOL (public + company SHIELDED ring balance, decrypted) vs ledger
 *         custody, and every custodied mint's public ATA + shielded balance vs expectedTokenCustody.
 *         Privacy ring unavailable => unhealthy (custody cannot be verified). First run books an opening balance.
 *         SOL drift > tolerance (either direction) or a token SHORTFALL => pause payouts + batches, admin alert.
 *         A token SURPLUS (someone sent tokens without a memo) only alerts (no griefing via dust).
 *         Drift is re-checked up to 3 times (a payment may finalize between balance read and indexing).
 *  paper: internal invariants — every journal balances, ledger nets to zero, paid <= accrued.
 */
export async function runRecon(ctx: Ctx, opts: { retries?: number; retryDelayMs?: number } = {}): Promise<void> {
  const r = ctx.recon;
  const now = ctx.now();
  r.lastRunAt = now.toISOString();
  r.mode = ctx.config.mode;
  let problems: string[] = [];
  const warnings: string[] = [];
  const attempts = ctx.config.mode === "live" ? (opts.retries ?? 3) : 1;
  let rebased = false;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    problems = [];
    warnings.length = 0;
    try {
      const lv = await verifyLedger(ctx.store);
      problems.push(...lv.problems);
      const accrued = await ctx.store.sumAllAccruals();
      const paid = (await ctx.store.listPayouts({ status: ["paid"] })).filter((p) => p.kind === "reward").reduce((a, p) => a + p.amount, 0n);
      if (paid > accrued) problems.push(`paid rewards ${paid} exceed accrued ${accrued}`);

      if (ctx.config.mode === "live") {
        const addr = ctx.config.companyWalletAddress;
        const { backfill } = await import("../indexer/indexer.js");
        await backfill(ctx).catch((e: unknown) => warnings.push(`indexer backfill failed: ${e instanceof Error ? e.message : "unknown"}`));
        const ring = ctx.privacy.available ? ctx.privacy.backend : null;
        if (!ring) {
          problems.push(`privacy ring unavailable (${ctx.privacy.unavailableReason ?? "not initialized"}): company shielded balances unknown`);
        } else await ctx.txSender.exclusive(async () => {
          // custody = public balances + company SHIELDED balances (decrypted with the company viewing key)
          const shielded = await ring.companyBalances();
          const publicSol = await ctx.rpc.getBalance(addr);
          const wallet = publicSol + (shielded.get(RING_SOL) ?? 0n);
          r.shielded = { solLamports: (shielded.get(RING_SOL) ?? 0n).toString(), publicSolLamports: publicSol.toString() };
          let ledger = await ledgerCustodyLamports(ctx);
          if (wallet !== ledger && (await rebasePreLaunch(ctx, wallet, ledger, now))) { ledger = await ledgerCustodyLamports(ctx); rebased = true; }
          if ((await ctx.store.listLedger({ journalId: "recon:opening" })).length === 0) {
            const diff = wallet - ledger;
            if (diff !== 0n) {
              await post(ctx.store, "recon:opening", diff > 0n ? [dr("company:opening", diff), cr("equity:opening", diff)] : [cr("company:opening", -diff), dr("equity:opening", -diff)], now);
            }
            ledger = await ledgerCustodyLamports(ctx);
          }
          const drift = wallet > ledger ? wallet - ledger : ledger - wallet;
          r.walletLamports = wallet.toString();
          r.ledgerLamports = ledger.toString();
          r.driftLamports = drift.toString();
          if (drift > ctx.config.reconToleranceLamports) {
            problems.push(`SOL drift ${drift} lamports (wallet ${wallet}, ledger ${ledger}) exceeds tolerance ${ctx.config.reconToleranceLamports}`);
            // diagnostics (amounts + account names only; no wallets of users)
            const byPrefix: Record<string, string> = {};
            for (const p of CUSTODY_PREFIXES) byPrefix[p] = (await ctx.store.accountBalance(p)).toString();
            const opening = (await ctx.store.listLedger({ journalId: "recon:opening" })).map((e) => ({ account: e.account, debit: String(e.debit), credit: String(e.credit), at: e.createdAt }));
            ctx.log.warn({ publicSol: publicSol.toString(), shielded: Object.fromEntries([...shielded].map(([k, v]) => [k, v.toString()])), ledgerByPrefix: byPrefix, opening }, "recon drift breakdown");
          }

          const tokens: NonNullable<typeof r.tokens> = [];
          const coins = await ctx.store.listCoins({ includeHidden: true, status: ["live", "migrating"] });
          for (const c of coins) {
            if (!c.mint) continue;
            const expected = await expectedTokenCustody(ctx, c);
            let onChain: bigint | null = null;
            try { onChain = (await ctx.rpc.tokenBalance(addr, c.mint)) + (shielded.get(c.mint) ?? 0n); } catch { warnings.push(`token balance unavailable for ${c.mint}`); }
            const d = onChain === null ? null : onChain - expected;
            tokens.push({ coinId: c.id, mint: c.mint, onChain: onChain?.toString() ?? null, expected: expected.toString(), drift: d?.toString() ?? null });
            if (d !== null && d < -ctx.config.reconTokenTolerance) problems.push(`token shortfall for ${c.mint}: on-chain ${onChain} < expected ${expected}`);
            else if (d !== null && d > ctx.config.reconTokenTolerance) warnings.push(`token surplus for ${c.mint}: on-chain ${onChain} > expected ${expected} (unexpected inflow)`);
          }
          r.tokens = tokens;
        });
      } else {
        r.walletLamports = null;
        r.ledgerLamports = (await ctx.store.accountBalance("company:")).toString();
        r.driftLamports = "0";
      }
    } catch (e) {
      problems.push(`recon error: ${e instanceof Error ? e.message : "unknown"}`);
    }
    if (problems.length === 0) break;
    if (attempt < attempts) await sleep(opts.retryDelayMs ?? 5000);
  }
  for (const w of warnings) ctx.alert(`recon warning: ${w}`);
  if (problems.length === 0) {
    r.healthy = true;
    // the pause came only from the pre-launch history drift (nothing was ever paid): lift it with the correction
    if (rebased) await setPaused(ctx, { payouts: false, batches: false });
    r.message = warnings.length ? `ok (warnings: ${warnings.join("; ")})` : "ok";
    return;
  }
  r.healthy = false;
  r.message = problems.join("; ");
  await setPaused(ctx, { payouts: true, batches: true }).catch(() => undefined);
  ctx.alert(`reconciliation failed — payouts and batches paused: ${r.message}`, { problems });
}
