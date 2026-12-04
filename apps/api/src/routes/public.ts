import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { API, type Candle, type Coin, type PlatformConfig } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { parseHeliusPayload, processTransaction } from "../indexer/indexer.js";
import { createNonce, readSession, requireSession, setSession, verifySignIn, SESSION_COOKIE } from "../services/auth.js";
import { cloneCheck, normalizeTicker, rank } from "../services/clone.js";
import { holdersOf, toBatch, toCoin, toTrade } from "../services/coins.js";
import { effective } from "../services/guards.js";
import { confirmLaunchStep, createLaunch } from "../services/launch.js";
import { claim, rewardsSummary } from "../services/rewards.js";
import { stats } from "../services/stats.js";
import { claimFillTx, commit, toCommit } from "../services/superposition.js";
import { quote, trade } from "../services/trading.js";
import { handleUpload, type LocalFiles } from "../services/upload.js";
import { cancelWithdrawal, executeWithdrawal, getVault, requestWithdrawal } from "../services/vault.js";
import type { PayoutRec } from "../store/types.js";
import { companyPublicKey } from "../wallet/company.js";

const strict = { rateLimit: { max: 30, timeWindow: "1 minute" } };

export const toPayout = (p: PayoutRec) => ({
  id: p.id, wallet: p.wallet, lamports: p.lamports.toString(), status: p.status, signature: p.signature,
  createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(), error: p.error,
});

export async function platformConfig(ctx: Ctx): Promise<PlatformConfig> {
  const e = await effective(ctx);
  return {
    mode: ctx.config.mode, cluster: ctx.config.cluster, programId: ctx.config.programId, audited: ctx.config.audited,
    launchFeeLamports: e.launchFeeLamports.toString(), holderShareBps: ctx.config.holderShareBps, buybackBps: ctx.config.buybackBps,
    reserveBps: ctx.config.reserveBps, superpositionMinWindowSec: e.superpositionMinWindowSec, superpositionMaxWindowSec: e.superpositionMaxWindowSec,
    vaultTimelockSec: e.vaultTimelockSec, perWalletCommitCapLamports: e.perWalletCommitCapLamports.toString(), paused: e.paused,
    companyWallet: ctx.config.companyWalletAddress ?? companyPublicKey()?.toBase58() ?? null, tokenMint: ctx.config.tokenMint,
  };
}

const RES: Record<string, number> = { "1m": 60, "5m": 300, "1h": 3600 };

export function registerPublic(app: FastifyInstance, ctx: Ctx, files: LocalFiles): void {
  app.get(API.health, async () => ({
    ok: true, mode: ctx.config.mode, cluster: ctx.config.cluster, store: ctx.store.kind, queue: ctx.queueKind,
    degraded: ctx.store.kind === "memory" || ctx.queueKind !== "bullmq", storeUp: await ctx.store.ping(), time: ctx.now().toISOString(),
  }));
  app.get(API.config, async () => platformConfig(ctx));
  app.get(API.stats, async () => stats(ctx));

  // ---- auth (Sign-In With Solana)
  app.post(API.authNonce, { config: strict }, async (req) => {
    const { wallet } = z.object({ wallet: z.string() }).parse(req.body);
    return createNonce(ctx, wallet);
  });
  app.post(API.authVerify, { config: strict }, async (req, reply) => {
    const b = z.object({ wallet: z.string(), signature: z.string(), message: z.string().max(2000) }).parse(req.body);
    const user = await verifySignIn(ctx, b.wallet, b.signature, b.message);
    setSession(ctx, reply, user.wallet);
    return user;
  });
  app.get(API.authMe, async (req, reply) => {
    const s = readSession(ctx, req);
    // 200 + null when signed out: a 401 here would log a console error on every anonymous page view
    reply.header("cache-control", "no-store");
    return s ?? null;
  });
  app.post(API.authLogout, async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ---- upload
  app.post(API.upload, { config: strict }, async (req) => {
    requireSession(ctx, req);
    let image: { mime: string; data: Buffer; filename: string } | null = null;
    let meta: unknown = {};
    for await (const part of req.parts()) {
      if (part.type === "file") {
        const data = await part.toBuffer();
        if (!image) image = { mime: part.mimetype, data, filename: part.filename };
      } else if (part.fieldname === "metadata" || part.fieldname === "json") {
        try { meta = JSON.parse(String(part.value)); } catch { throw new HttpError(400, "bad_metadata", "metadata must be JSON"); }
      }
    }
    if (!image) throw new HttpError(400, "no_image", "image file required");
    return handleUpload(ctx, files, image, meta);
  });
  app.get("/v1/files/:id", async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const f = files.get(id);
    if (!f) throw new HttpError(404, "not_found", "file not found");
    return reply.header("content-type", f.mime).header("cache-control", "public, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(f.data);
  });

  // ---- coins
  app.get(API.coins, async (req) => {
    const q = z.object({
      tab: z.enum(["superposing", "new", "trending", "score", "entangled", "migrated"]).default("new"),
      q: z.string().max(64).optional(),
      minScore: z.coerce.number().min(0).max(100).optional(),
      cursor: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }).parse(req.query);
    const statusByTab = { superposing: ["superposition", "collapsing"], migrated: ["migrated"] } as const;
    let recs = await ctx.store.listCoins({
      ...(q.tab === "superposing" || q.tab === "migrated" ? { status: [...statusByTab[q.tab]] } : {}),
      ...(q.tab === "entangled" ? { entangled: true } : {}),
    });
    if (q.tab === "entangled") {
      const pairs = await ctx.store.listPairs();
      const ids = new Set(pairs.flatMap((p) => [p.coinA, p.coinB]));
      recs = (await ctx.store.listCoins({})).filter((c) => ids.has(c.id));
    }
    if (q.q) {
      const needle = q.q.toLowerCase();
      const norm = normalizeTicker(q.q);
      recs = recs.filter((c) => c.name.toLowerCase().includes(needle) || (norm !== "" && c.tickerNorm.includes(norm)) || c.mint === q.q || c.id === q.q);
    }
    if (q.minScore !== undefined) recs = recs.filter((c) => c.score.total >= (q.minScore ?? 0));
    let coins: Coin[] = await Promise.all(recs.map((c) => toCoin(ctx, c)));
    if (q.tab === "trending") coins = coins.filter((c) => c.volume24hSol !== null).sort((a, b) => Number(b.volume24hSol) - Number(a.volume24hSol));
    if (q.tab === "score") coins.sort((a, b) => b.score.total - a.score.total);
    const page = coins.slice(q.cursor, q.cursor + q.limit);
    return { items: page, nextCursor: q.cursor + q.limit < coins.length ? String(q.cursor + q.limit) : null };
  });
  const coinOr404 = async (id: string, isAdmin = false) => {
    const c = await ctx.store.getCoin(id);
    if (!c || (c.hidden && !isAdmin)) throw new HttpError(404, "not_found", "coin not found");
    return c;
  };
  app.get("/v1/coins/:id", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    return toCoin(ctx, await coinOr404(id, readSession(ctx, req)?.isAdmin ?? false));
  });
  app.get("/v1/coins/:id/trades", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    await coinOr404(id);
    return (await ctx.store.listTrades(id, { limit })).map(toTrade);
  });
  app.get("/v1/coins/:id/candles", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { res } = z.object({ res: z.enum(["1m", "5m", "1h"]).default("1m") }).parse(req.query);
    await coinOr404(id);
    const step = RES[res] ?? 60;
    // aggregated only from recorded trades (paper or indexed) — never fabricated
    const trades = (await ctx.store.listTrades(id)).reverse();
    const out: Candle[] = [];
    for (const t of trades) {
      const p = Number(t.priceSol);
      if (!Number.isFinite(p) || p <= 0) continue;
      const bucket = Math.floor(t.blockTime.getTime() / 1000 / step) * step;
      const last = out[out.length - 1];
      const v = Number(t.solLamports) / 1e9;
      if (last && last.t === bucket) { last.h = Math.max(last.h, p); last.l = Math.min(last.l, p); last.c = p; last.v += v; }
      else out.push({ t: bucket, o: last ? last.c : p, h: Math.max(p, last ? last.c : p), l: Math.min(p, last ? last.c : p), c: p, v });
    }
    return out;
  });
  app.get("/v1/coins/:id/holders", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await coinOr404(id);
    return holdersOf(ctx, id);
  });
  app.get("/v1/coins/:id/vault", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await coinOr404(id);
    const v = await getVault(ctx, id);
    if (!v) throw new HttpError(404, "not_found", "vault not found");
    return v;
  });
  app.get("/v1/coins/:id/batch", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    await coinOr404(id);
    const b = await ctx.store.getBatch(id);
    if (!b) throw new HttpError(404, "not_found", "no superposition batch");
    return toBatch(b);
  });

  // ---- clones
  app.get(API.cloneCheck, async (req) => {
    const q = z.object({ ticker: z.string().min(1).max(32), name: z.string().max(64).default("") }).parse(req.query);
    return cloneCheck(ctx, q.ticker, q.name);
  });
  app.get("/v1/clones/:ticker", async (req) => {
    const { ticker } = z.object({ ticker: z.string().min(1).max(32) }).parse(req.params);
    const r = await cloneCheck(ctx, ticker, "");
    return { ...r, matches: rank(r.matches) };
  });

  // ---- launches
  app.post(API.launches, { config: strict }, async (req) => createLaunch(ctx, requireSession(ctx, req).wallet, req.body));
  app.post("/v1/launches/:id/confirm", async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    return confirmLaunchStep(ctx, requireSession(ctx, req).wallet, id, req.body);
  });

  // ---- superposition / trading
  app.post(API.commit, { config: strict }, async (req) => {
    const b = z.object({ coinId: z.string(), lamports: z.string(), idempotencyKey: z.string() }).parse(req.body);
    return commit(ctx, requireSession(ctx, req).wallet, b);
  });
  // live only (not in shared routes yet): unsigned claim_fill for a collapsed batch
  app.post("/v1/superposition/claim", { config: strict }, async (req) => {
    const { coinId } = z.object({ coinId: z.string() }).parse(req.body);
    return claimFillTx(ctx, requireSession(ctx, req).wallet, coinId);
  });
  app.post(API.quote, async (req) => quote(ctx, z.object({ coinId: z.string(), side: z.enum(["buy", "sell"]), amount: z.string() }).parse(req.body)));
  app.post(API.trade, { config: strict }, async (req) => {
    const b = z.object({ coinId: z.string(), side: z.enum(["buy", "sell"]), amount: z.string(), slippageBps: z.number().int(), idempotencyKey: z.string() }).parse(req.body);
    return trade(ctx, requireSession(ctx, req).wallet, b);
  });
  app.get(API.pairs, async () => (await ctx.store.listPairs()).map((p) => ({
    id: p.id, coinA: p.coinA, coinB: p.coinB, bps: p.bps, endsAt: p.endsAt.toISOString(), totalRoutedLamports: p.totalRouted.toString(),
  })));

  // ---- vaults
  app.post("/v1/vaults/:coinId/withdrawals", { config: strict }, async (req) => {
    const { coinId } = z.object({ coinId: z.string() }).parse(req.params);
    return requestWithdrawal(ctx, requireSession(ctx, req).wallet, coinId, req.body);
  });
  app.post("/v1/vaults/:coinId/withdrawals/:wid/cancel", async (req) => {
    const p = z.object({ coinId: z.string(), wid: z.string() }).parse(req.params);
    return cancelWithdrawal(ctx, requireSession(ctx, req).wallet, p.coinId, p.wid);
  });
  app.post("/v1/vaults/:coinId/withdrawals/:wid/execute", async (req) => {
    const p = z.object({ coinId: z.string(), wid: z.string() }).parse(req.params);
    return executeWithdrawal(ctx, requireSession(ctx, req).wallet, p.coinId, p.wid);
  });

  // ---- profiles & rewards
  app.get("/v1/profiles/:wallet", async (req) => {
    const { wallet } = z.object({ wallet: z.string().max(64) }).parse(req.params);
    const created = await ctx.store.listCoins({ creator: wallet });
    const holdings = await ctx.store.listHoldingsByWallet(wallet);
    const trades = await ctx.store.listTradesByWallet(wallet, 100);
    const commits = (await Promise.all((await ctx.store.listOpenBatches()).map((b) => ctx.store.listCommits(b.coinId)))).flat().filter((c) => c.wallet === wallet);
    return {
      wallet,
      created: await Promise.all(created.map((c) => toCoin(ctx, c))),
      holdings: holdings.map((h) => ({ coinId: h.coinId, amount: h.amount.toString() })),
      trades: trades.map(toTrade),
      openCommits: commits.map(toCommit),
    };
  });
  app.get("/v1/rewards/:wallet", async (req) => {
    const { wallet } = z.object({ wallet: z.string().max(64) }).parse(req.params);
    return rewardsSummary(ctx, wallet);
  });
  app.post(API.rewardsClaim, { config: strict }, async (req) => {
    const { idempotencyKey } = z.object({ idempotencyKey: z.string() }).parse(req.body);
    return { payout: toPayout(await claim(ctx, requireSession(ctx, req).wallet, idempotencyKey)) };
  });

  // ---- indexer webhook (Helius)
  app.post("/v1/webhooks/helius", { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    const secret = ctx.config.heliusWebhookSecret;
    if (!secret) return reply.code(503).send({ error: "webhook disabled (HELIUS_WEBHOOK_SECRET unset)", code: "disabled" });
    const got = Buffer.from(String(req.headers.authorization ?? ""));
    const want = Buffer.from(secret);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return reply.code(401).send({ error: "unauthorized", code: "unauthorized" });
    let processed = 0;
    let trades = 0;
    for (const tx of parseHeliusPayload(req.body)) {
      const r = await processTransaction(ctx, tx);
      if (r.processed) processed++;
      trades += r.trades;
    }
    return { ok: true, processed, trades };
  });
}
