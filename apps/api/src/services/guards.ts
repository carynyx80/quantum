import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import type { AdminConfigData } from "../store/types.js";
import { companyIdentity } from "../wallet/company.js";
import { minLaunchCostLamports } from "./solana.js";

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
    launchFeeLamports: effectiveLaunchFee(ctx, a?.launchFeeLamports ? BigInt(a.launchFeeLamports) : c.launchFeeLamports),
  };
}

/** live: the launch fee can never be lower than the on-chain cost of creating the coin (rent + Metaplex fee + tx fees) */
export function effectiveLaunchFee(ctx: Ctx, configured: bigint): bigint {
  if (ctx.config.mode !== "live") return configured;
  const min = minLaunchCostLamports();
  return configured < min ? min : configured;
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
 * Live identity: MODE=live AND COMPANY_WALLET_SECRET_KEY present AND it derives exactly
 * COMPANY_WALLET_ADDRESS AND a durable store. Otherwise live mode is REFUSED (reported live:false).
 */
export function liveIdentityStatus(ctx: Ctx): { ok: boolean; reason: string } {
  if (ctx.config.mode !== "live") return { ok: false, reason: "MODE is not live" };
  const id = companyIdentity(ctx.config.companyWalletAddress);
  if (!id.ok) return id;
  if (ctx.store.kind !== "prisma" && !ctx.config.allowMemoryStoreLive) return { ok: false, reason: "live mode requires a durable Postgres store (DATABASE_URL)" };
  return { ok: true, reason: "ok" };
}

/**
 * Live-money guard: real value may move into or out of the company wallet ONLY when the live identity
 * holds AND the privacy ring is available (all payments/payouts are private, no public fallback) AND the last
 * reconciliation was healthy.
 */
export function liveMoneyStatus(ctx: Ctx): { ok: boolean; reason: string } {
  const id = liveIdentityStatus(ctx);
  if (!id.ok) return id;
  if (!ctx.privacy.available) return { ok: false, reason: `private payments unavailable: ${ctx.privacy.unavailableReason ?? "not initialized"}` };
  if (ctx.recon.healthy !== true) return { ok: false, reason: "reconciliation not healthy" };
  return { ok: true, reason: "ok" };
}
export function assertLiveMoney(ctx: Ctx): void {
  const s = liveMoneyStatus(ctx);
  if (!s.ok) throw new HttpError(503, "live_money_refused", `live-money operation refused: ${s.reason}`);
}
