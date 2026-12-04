/**
 * QUBIT public REST routes. LIVE = OFF-CHAIN CUSTODIAL mode on Solana mainnet-beta: the company wallet
 * (PlatformConfig.companyWallet) custodies curve tokens, batch SOL and dev vaults. No custom program.
 *
 * Response shapes (types from @qubit/shared; "+" = extra fields beyond the shared type):
 *
 * GET  /health -> { ok: true, mode, live: boolean, liveReason: string, cluster, companyWallet, store, queue,
 *                   degraded, storeUp, recon: { healthy, lastRunAt }, time }
 *      Always 200 (also when COMPANY_WALLET_SECRET_KEY is unset: live:false, read endpoints keep working).
 * GET  /v1/config -> PlatformConfig + { live, liveReason, custody: "company_wallet", minPaymentLamports,
 *                   migration: { automated: false, note }, privacy: PrivacyConfig }
 *      programId = "" (no program). launchFeeLamports is never below the on-chain launch cost in live mode.
 *      privacy: { enabled, required: true, ring: "default", programId, registryProgramId, companyShieldedAddress,
 *      rpcProxyPath: "/v1/privacy", unavailableReason } (paper: simulated ring, enabled, reason null).
 *
 * PRIVACY (Helius Solana Privacy Rings, no public fallback): every live payment INTO the company is a confidential
 * transfer built + proved by the browser (SPR SDK via the /v1/privacy proxy) to `intent.payTo`
 * (= companyShieldedAddress); every payout is a confidential transfer company -> recipient's shielded address.
 *
 * POST /v1/trade {coinId, side, amount, slippageBps, idempotencyKey}            -> IntentResponse
 * POST /v1/superposition/commit {coinId, lamports, idempotencyKey}             -> IntentResponse
 *      paper: { intent: {status:"settled", paymentSignature:"paper_…", settlementSignatures:["paper_…"]}, simulated:true }
 *      live:  { intent: Intent + { mint, payTo }, simulated:false } — NO unsignedTx. The client sends a confidential
 *             transfer of exactly intent.payAmount of intent.payAsset ("sol", or "token" = `mint` for sells) to payTo.
 *      503 "privacy_unavailable" (ring not initialized / company not registered), 409 "privacy_not_registered"
 *      (caller has no registered private wallet), 503 "live_refused" (secret / recon / store guards).
 * GET  /v1/intents/:id (session = intent wallet or admin; 401/403) -> Intent
 * POST /v1/intents/:id/confirm {signature} (session = intent wallet) -> Intent
 *      Usually "settled" (or "refunded" with intent.error = human-readable reason, e.g. slippage exceeded).
 *      409 "not_finalized" while the tx is not finalized yet (client retries); 400 "payment_invalid" (fee payer !=
 *      session wallet, failed tx, no INBOUND confidential transfer to the company, wrong asset/amount, disclosed
 *      counterparty viewing key != registered key); 409 "signature_reused" / "already_paid".
 *      settlementSignatures fill in as company payouts FINALIZE (poll GET /v1/intents/:id).
 *
 * POST /v1/launches CreateLaunchRequest -> CreateLaunchResponse + { intent?: Intent + { mint: null, payTo } }
 *      live: coin.status "pending", unsignedTxs = [] (pay the intent confidentially), steps: upload done, rest idle.
 * POST /v1/launches/:id/confirm {step:"finalize", signature} -> same shape. 409 "not_finalized" until finalized.
 *      Once paid: finalize step "done" (signature = payment). Then the company wallet runs create_mint ->
 *      init_curve (metadata + fixed supply) -> init_vault (revoke mint+freeze) -> shield custodied supply into the
 *      company shielded balance -> dev_buy, streaming coin.updated;
 *      coin -> "live" (standard) / "superposition" immediately (mint created only at collapse) / "failed".
 * POST /v1/vaults/:coinId/withdrawals/:wid/execute -> VaultWithdrawal (no unsignedTx; confidential payout,
 *      signature filled once finalized). Vault.address = base58(coinIdBytes(coinId)) — a custody ID, not an account.
 * POST /v1/rewards/claim {idempotencyKey} -> { payout: Payout + {kind, asset, mint} }
 *      Payout.status may be "awaiting_registration" (recipient has no registered private wallet; paid automatically
 *      once registered — GET /v1/privacy/status triggers it).
 *
 * SITE PRIVACY: GET /v1/coins/:id/trades -> PublicTrade[] (no wallet/signature), /holders -> HolderStats,
 * /v1/profiles/:wallet and /v1/rewards/:wallet are owner-only (401/403), WS "trade" events carry PublicTrade.
 */
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { API, type Candle, type Coin, type PlatformConfig } from "@qubit/shared";
import { handleSignature } from "../indexer/indexer.js";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { parseHeliusPayload } from "../indexer/indexer.js";
import { createNonce, readSession, requireSession, setSession, verifySignIn, SESSION_COOKIE } from "../services/auth.js";
import { cloneCheck, normalizeTicker, rank } from "../services/clone.js";
import { holderStats, toBatch, toCoin, toPublicTrade, toTrade } from "../services/coins.js";
import { privacyConfig } from "../services/privacy.js";
import { effective, liveIdentityStatus, liveMoneyStatus } from "../services/guards.js";
import { confirmIntent, toIntent } from "../services/intents.js";
import { confirmLaunchStep, createLaunch } from "../services/launch.js";
import { claim, rewardsSummary } from "../services/rewards.js";
import { stats } from "../services/stats.js";
import { commit, toCommit } from "../services/superposition.js";
import { quote, trade } from "../services/trading.js";
import { handleUpload, type LocalFiles } from "../services/upload.js";
import { cancelWithdrawal, executeWithdrawal, getVault, requestWithdrawal } from "../services/vault.js";
import type { PayoutRec } from "../store/types.js";

const strict = { rateLimit: { max: 30, timeWindow: "1 minute" } };

/** `lamports` = amount in base units (lamports for asset "sol", token base units for asset "token") */
export const toPayout = (p: PayoutRec) => ({
  id: p.id, wallet: p.wallet, lamports: p.amount.toString(), status: p.status, signature: p.signature,
  createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(), error: p.error,
  kind: p.kind, asset: p.asset, mint: p.mint,
});

export const MIGRATION_NOTE = "Raydium/Meteora pool creation is NOT implemented. When a bonding curve sells out the coin is marked 'migrating' and listed for admins (GET /v1/admin/migrations); trading on the curve stops and no pool is created automatically.";

export type PublicConfig = PlatformConfig & {
  live: boolean; liveReason: string; custody: "company_wallet" | "simulated"; minPaymentLamports: string;
  migration: { automated: false; note: string };
};

/** live state for /health and /v1/config: identity + recon (live:false whenever live money would be refused) */
export function liveState(ctx: Ctx): { live: boolean; liveReason: string } {
  const st = ctx.config.mode === "live" ? liveMoneyStatus(ctx) : liveIdentityStatus(ctx);
  return { live: ctx.config.mode === "live" && st.ok, liveReason: st.reason };
}

export async function platformConfig(ctx: Ctx): Promise<PublicConfig> {
  const e = await effective(ctx);
  return {
    mode: ctx.config.mode, cluster: ctx.config.cluster, programId: "", audited: ctx.config.audited,
    launchFeeLamports: e.launchFeeLamports.toString(), holderShareBps: ctx.config.holderShareBps, buybackBps: ctx.config.buybackBps,
    reserveBps: ctx.config.reserveBps, superpositionMinWindowSec: e.superpositionMinWindowSec, superpositionMaxWindowSec: e.superpositionMaxWindowSec,
    vaultTimelockSec: e.vaultTimelockSec, perWalletCommitCapLamports: e.perWalletCommitCapLamports.toString(), paused: e.paused,
    companyWallet: ctx.config.companyWalletAddress, tokenMint: ctx.config.tokenMint,
    ...liveState(ctx), custody: ctx.config.mode === "live" ? "company_wallet" : "simulated",
    minPaymentLamports: ctx.config.minPaymentLamports.toString(),
    migration: { automated: false, note: MIGRATION_NOTE },
    privacy: privacyConfig(ctx),
  };
}

const RES: Record<string, number> = { "1m": 60, "5m": 300, "1h": 3600 };

export function registerPublic(app: FastifyInstance, ctx: Ctx, files: LocalFiles): void {
  app.get(API.health, async () => ({
    ok: true, mode: ctx.config.mode, ...liveState(ctx), cluster: ctx.config.cluster, companyWallet: ctx.config.companyWalletAddress,
    store: ctx.store.kind, queue: ctx.queueKind, degraded: ctx.store.kind === "memory" || ctx.queueKind !== "bullmq",
    storeUp: await ctx.store.ping(), recon: { healthy: ctx.recon.healthy, lastRunAt: ctx.recon.lastRunAt }, time: ctx.now().toISOString(),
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
    // PublicTrade[]: no wallet / signature (site privacy)
    return (await ctx.store.listTrades(id, { limit })).map(toPublicTrade);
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
    // HolderStats: counts + concentration only, never wallets
    return holderStats(ctx, id);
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
  // ---- intents
  app.get("/v1/intents/:id", async (req) => {
    const { id } = z.object({ id: z.string().max(64) }).parse(req.params);
    const session = requireSession(ctx, req); // owner-only: an intent links a wallet to an amount
    const r = await ctx.store.getIntent(id);
    if (!r) throw new HttpError(404, "not_found", "intent not found");
    if (r.wallet !== session.wallet && !session.isAdmin) throw new HttpError(403, "forbidden", "not your intent");
    return toIntent(r, ctx.privacy.companyShieldedAddress);
  });
  app.post("/v1/intents/:id/confirm", { config: strict }, async (req) => {
    const { id } = z.object({ id: z.string().max(64) }).parse(req.params);
    const { signature } = z.object({ signature: z.string().min(32).max(100) }).parse(req.body);
    return toIntent(await confirmIntent(ctx, id, signature, { wallet: requireSession(ctx, req).wallet, source: "user" }), ctx.privacy.companyShieldedAddress);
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
  const requireOwner = (req: Parameters<typeof requireSession>[1], wallet: string) => {
    const s = readSession(ctx, req);
    if (!s) throw new HttpError(401, "unauthorized", "sign in required");
    if (s.wallet !== wallet) throw new HttpError(403, "forbidden", "visible only to its signed-in owner");
  };
  app.get("/v1/profiles/:wallet", async (req) => {
    const { wallet } = z.object({ wallet: z.string().max(64) }).parse(req.params);
    requireOwner(req, wallet); // site privacy: profiles are owner-only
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
    requireOwner(req, wallet); // wallet-linked amounts: owner-only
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
    if (ctx.config.mode !== "live") return { ok: true, processed: 0, pending: 0 };
    let processed = 0;
    let pending = 0;
    // signatures only: each tx is re-fetched at FINALIZED; not-yet-finalized ones are left to the backfill
    for (const t of parseHeliusPayload(req.body)) {
      const r = await handleSignature(ctx, t.signature, t.slot);
      if (r === "handled") processed++;
      if (r === "transient") pending++;
    }
    return { ok: true, processed, pending };
  });
}
