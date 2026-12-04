import type { FastifyInstance } from "fastify";
import { LAMPORTS_PER_SOL } from "@qubit/shared";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { requireAdmin } from "../services/auth.js";
import { refreshScore, toCoin } from "../services/coins.js";
import { DEFAULT_PAUSED, liveMoneyStatus } from "../services/guards.js";
import { runRecon } from "../services/recon.js";
import { toIntent } from "../services/intents.js";
import { MIGRATION_NOTE, platformConfig, toPayout } from "./public.js";

const patchSchema = z.object({
  paused: z.object({ global: z.boolean(), launches: z.boolean(), payouts: z.boolean(), batches: z.boolean() }).partial().optional(),
  superpositionMinWindowSec: z.number().int().min(30).max(86_400).optional(),
  superpositionMaxWindowSec: z.number().int().min(30).max(86_400).optional(),
  vaultTimelockSec: z.number().int().min(0).max(30 * 86_400).optional(),
  perWalletCommitCapLamports: z.string().regex(/^\d{1,20}$/).optional(),
  launchFeeLamports: z.string().regex(/^\d{1,20}$/).optional(), // live: floored at the on-chain launch cost
}).strict();

export function registerAdmin(app: FastifyInstance, ctx: Ctx): void {
  app.get("/v1/admin/config", async (req) => { requireAdmin(ctx, req); return platformConfig(ctx); });
  app.patch("/v1/admin/config", async (req) => {
    const admin = requireAdmin(ctx, req);
    const p = patchSchema.parse(req.body);
    const cur = (await ctx.store.getAdminConfig()) ?? { paused: { ...DEFAULT_PAUSED } };
    const next = { ...cur, ...p, paused: { ...cur.paused, ...(p.paused ?? {}) } };
    const min = next.superpositionMinWindowSec ?? ctx.config.superpositionMinWindowSec;
    const max = next.superpositionMaxWindowSec ?? ctx.config.superpositionMaxWindowSec;
    if (min > max) throw new HttpError(400, "bad_window", "min window > max window");
    await ctx.store.setAdminConfig(next);
    ctx.log.warn({ admin: admin.wallet, patch: p }, "admin config changed");
    return platformConfig(ctx);
  });
  app.patch("/v1/admin/coins/:id", async (req) => {
    requireAdmin(ctx, req);
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const b = z.object({ hidden: z.boolean().optional(), flagged: z.boolean().optional() }).strict().parse(req.body);
    if (!(await ctx.store.getCoin(id))) throw new HttpError(404, "not_found", "coin not found");
    await ctx.store.updateCoin(id, b);
    const c = await refreshScore(ctx, id);
    if (!c) throw new HttpError(404, "not_found", "coin not found");
    const coin = await toCoin(ctx, c);
    ctx.hub.broadcast({ type: "coin.updated", coin });
    return coin;
  });
  app.get("/v1/admin/recon", async (req) => { requireAdmin(ctx, req); return { ...ctx.recon, liveMoney: liveMoneyStatus(ctx) }; });
  app.post("/v1/admin/recon", async (req) => { requireAdmin(ctx, req); await runRecon(ctx); return { ...ctx.recon, liveMoney: liveMoneyStatus(ctx) }; });
  app.get("/v1/admin/payouts", async (req) => {
    requireAdmin(ctx, req);
    return (await ctx.store.listPayouts()).map(toPayout);
  });
  app.get("/v1/admin/migrations", async (req) => {
    requireAdmin(ctx, req);
    const coins = await ctx.store.listCoins({ includeHidden: true, status: ["migrating"] });
    return { automated: false, note: MIGRATION_NOTE, coins: await Promise.all(coins.map((c) => toCoin(ctx, c))) };
  });
  app.get("/v1/admin/intents", async (req) => {
    requireAdmin(ctx, req);
    const { status } = z.object({ status: z.enum(["awaiting_payment", "verifying", "settled", "expired", "refunded", "failed"]).optional() }).parse(req.query);
    return (await ctx.store.listIntents(status ? { status: [status] } : {})).slice(-500).map((r) => toIntent(r, ctx.privacy.companyShieldedAddress));
  });
  app.get("/v1/admin/tx-sender", async (req) => { requireAdmin(ctx, req); return { ...ctx.txSender.health(), liveMoney: liveMoneyStatus(ctx) }; });
  app.post("/v1/admin/faucet", async (req) => {
    requireAdmin(ctx, req);
    if (ctx.config.cluster !== "devnet") throw new HttpError(403, "devnet_only", "faucet is devnet only");
    const { wallet } = z.object({ wallet: z.string() }).parse(req.body);
    let pk: PublicKey;
    try { pk = new PublicKey(wallet); } catch { throw new HttpError(400, "bad_wallet", "invalid wallet"); }
    try {
      const signature = await ctx.rpc.call((c) => c.requestAirdrop(pk, Number(LAMPORTS_PER_SOL)));
      return { signature, lamports: LAMPORTS_PER_SOL.toString() };
    } catch (e) {
      throw new HttpError(502, "airdrop_failed", e instanceof Error ? e.message.slice(0, 200) : "airdrop failed");
    }
  });
}
