import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import type { AdminConfigData } from "../store/types.js";
import { hasCompanySecret } from "../wallet/company.js";

export interface Effective {
  paused: AdminConfigData["paused"];
  superpositionMinWindowSec: number;
  superpositionMaxWindowSec: number;
  vaultTimelockSec: number;
  perWalletCommitCapLamports: bigint;
  launchFeeLamports: bigint;
}

export const DEFAULT_PAUSED: AdminConfigData["paused"] = { global: false, launches: false, payouts: false, batches: false };

export async function effective(ctx: Ctx): Promise<Effective> {
  const a = await ctx.store.getAdminConfig();
  const c = ctx.config;
  return {
    paused: a?.paused ?? DEFAULT_PAUSED,
    superpositionMinWindowSec: a?.superpositionMinWindowSec ?? c.superpositionMinWindowSec,
    superpositionMaxWindowSec: a?.superpositionMaxWindowSec ?? c.superpositionMaxWindowSec,
    vaultTimelockSec: a?.vaultTimelockSec ?? c.vaultTimelockSec,
    perWalletCommitCapLamports: a?.perWalletCommitCapLamports ? BigInt(a.perWalletCommitCapLamports) : c.perWalletCommitCapLamports,
    launchFeeLamports: a?.launchFeeLamports ? BigInt(a.launchFeeLamports) : c.launchFeeLamports,
  };
}

export async function setPaused(ctx: Ctx, patch: Partial<AdminConfigData["paused"]>): Promise<void> {
  const a = (await ctx.store.getAdminConfig()) ?? { paused: { ...DEFAULT_PAUSED } };
  await ctx.store.setAdminConfig({ ...a, paused: { ...a.paused, ...patch } });
}

export async function assertNotPaused(ctx: Ctx, what?: keyof AdminConfigData["paused"]): Promise<void> {
  const e = await effective(ctx);
  if (e.paused.global) throw new HttpError(503, "kill_switch", "platform is paused (global kill switch)");
  if (what && e.paused[what]) throw new HttpError(503, `${what}_paused`, `${what} are paused`);
}

/**
 * Live-money guard: real SOL may move from the company wallet ONLY when
 * MODE=live AND the company secret is configured AND the last reconciliation was healthy.
 */
export function liveMoneyStatus(ctx: Ctx): { ok: boolean; reason: string } {
  if (ctx.config.mode !== "live") return { ok: false, reason: "MODE is not live" };
  if (!hasCompanySecret()) return { ok: false, reason: "company wallet secret not configured" };
  if (ctx.recon.healthy !== true) return { ok: false, reason: "reconciliation not healthy" };
  return { ok: true, reason: "ok" };
}
export function assertLiveMoney(ctx: Ctx): void {
  const s = liveMoneyStatus(ctx);
  if (!s.ok) throw new HttpError(503, "live_money_refused", `live-money operation refused: ${s.reason}`);
}
