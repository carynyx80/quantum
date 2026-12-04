import type { Ctx } from "../context.js";
import { setPaused } from "./guards.js";
import { cr, dr, post, verifyLedger } from "./ledger.js";

/**
 * Reconciliation (every 5 min).
 *  live:  company wallet SOL (RPC, finalized) vs ledger `company:*` balance. First run books an
 *         opening balance. Drift > tolerance => pause payouts + batches and raise an admin alert.
 *  paper: internal invariants — every journal balances, ledger nets to zero, paid <= accrued.
 */
export async function runRecon(ctx: Ctx): Promise<void> {
  const r = ctx.recon;
  const now = ctx.now();
  r.lastRunAt = now.toISOString();
  r.mode = ctx.config.mode;
  const problems: string[] = [];
  try {
    const lv = await verifyLedger(ctx.store);
    problems.push(...lv.problems);
    const accrued = await ctx.store.sumAllAccruals();
    const paid = (await ctx.store.listPayouts({ status: ["paid"] })).reduce((a, p) => a + p.lamports, 0n);
    if (paid > accrued) problems.push(`paid ${paid} exceeds accrued ${accrued}`);

    if (ctx.config.mode === "live") {
      const addr = ctx.config.companyWalletAddress;
      if (!addr) {
        problems.push("COMPANY_WALLET_ADDRESS not configured");
      } else {
        const wallet = await ctx.rpc.getBalance(addr);
        let ledger = await ctx.store.accountBalance("company:");
        if ((await ctx.store.listLedger({ journalId: "recon:opening" })).length === 0) {
          const diff = wallet - ledger;
          if (diff !== 0n) {
            await post(ctx.store, "recon:opening", diff > 0n ? [dr("company:opening", diff), cr("equity:opening", diff)] : [cr("company:opening", -diff), dr("equity:opening", -diff)], now);
          }
          ledger = await ctx.store.accountBalance("company:");
        }
        const drift = wallet > ledger ? wallet - ledger : ledger - wallet;
        r.walletLamports = wallet.toString();
        r.ledgerLamports = ledger.toString();
        r.driftLamports = drift.toString();
        if (drift > ctx.config.reconToleranceLamports) problems.push(`drift ${drift} lamports exceeds tolerance ${ctx.config.reconToleranceLamports}`);
      }
    } else {
      r.walletLamports = null;
      r.ledgerLamports = (await ctx.store.accountBalance("company:")).toString();
      r.driftLamports = "0";
    }
  } catch (e) {
    problems.push(`recon error: ${e instanceof Error ? e.message : "unknown"}`);
  }
  if (problems.length === 0) {
    r.healthy = true;
    r.message = "ok";
    return;
  }
  r.healthy = false;
  r.message = problems.join("; ");
  r.alerts.unshift({ at: now.toISOString(), message: r.message });
  r.alerts.splice(50);
  await setPaused(ctx, { payouts: true, batches: true }).catch(() => undefined);
  ctx.log.error({ problems }, "ADMIN ALERT: reconciliation failed — payouts and batches paused");
}
