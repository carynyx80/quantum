import { loadConfig, redactedConfig } from "./config.js";
import { buildApp } from "./app.js";
import { scrub, type Log } from "./lib/logger.js";
import { tcpProbe } from "./lib/probe.js";
import { IntervalScheduler, createBullScheduler, type Scheduler } from "./lib/scheduler.js";
import { MemoryStore } from "./store/memory.js";
import type { Store } from "./store/store.js";
import { backfill } from "./indexer/indexer.js";
import { runRecon } from "./services/recon.js";
import { accrueRewards } from "./services/rewards.js";
import { stats } from "./services/stats.js";
import { collapseDue } from "./services/superposition.js";
import { liveIdentityStatus } from "./services/guards.js";
import { sweepIntents } from "./services/intents.js";
import { resumeLaunches } from "./services/launch.js";
import { drainPayouts, releaseAwaitingRegistration } from "./services/txSender.js";
import { ensureCompanyRegistered } from "./services/privacy.js";
import { scanShieldedInbound } from "./indexer/indexer.js";

async function main() {
  const config = loadConfig();
  const bootLog = (msg: string) => process.stdout.write(`${scrub(JSON.stringify({ level: 30, time: Date.now(), msg }))}\n`);
  const safe = (o: unknown) => { try { return JSON.stringify(o); } catch { return "[unserializable]"; } };
  const jobLog: Log = {
    info: (o, m) => bootLog(`${m ?? ""} ${safe(o)}`),
    warn: (o, m) => bootLog(`${m ?? ""} ${safe(o)}`),
    error: (o, m) => bootLog(`${m ?? ""} ${o instanceof Error ? o.message : safe(o)}`),
  };

  // ---- store: Postgres if reachable, else loud in-memory fallback
  let store: Store;
  if (config.databaseUrl && (await tcpProbe(config.databaseUrl))) {
    try {
      const { PrismaStore } = await import("./store/prisma.js");
      store = await PrismaStore.connect(config.databaseUrl);
      bootLog("store: postgres (prisma)");
    } catch (e) {
      bootLog(`DEGRADED: in-memory store (postgres connect failed: ${e instanceof Error ? e.message : "unknown"})`);
      store = new MemoryStore();
    }
  } else {
    bootLog("DEGRADED: in-memory store — DATABASE_URL unreachable; data is NOT durable");
    store = new MemoryStore();
  }

  // ---- queue: BullMQ if Redis reachable, else in-process interval scheduler
  let scheduler: Scheduler | null = null;
  if (config.redisUrl && (await tcpProbe(config.redisUrl))) {
    try { scheduler = await createBullScheduler(config.redisUrl, jobLog); bootLog("queue: bullmq"); }
    catch (e) { bootLog(`DEGRADED: in-process scheduler (redis failed: ${e instanceof Error ? e.message : "unknown"})`); }
  } else {
    bootLog("DEGRADED: in-process scheduler — REDIS_URL unreachable");
  }

  const { app, ctx } = await buildApp({ config, store, queueKind: scheduler ? "bullmq" : "interval" });
  if (!scheduler) scheduler = new IntervalScheduler(app.log);
  app.log.info({ config: redactedConfig(config) }, "config loaded");
  if (config.mode === "live") {
    const id = liveIdentityStatus(ctx);
    if (!id.ok) app.log.error({ reason: id.reason }, "LIVE MODE REFUSED — serving read endpoints only (live:false in /health and /v1/config)");
    else app.log.info({ companyWallet: config.companyWalletAddress, cluster: config.cluster }, "live custodial mode: company wallet identity verified");
    if (!ctx.privacy.available) app.log.error({ reason: ctx.privacy.unavailableReason }, "PRIVACY RING UNAVAILABLE — live payments refused (503 privacy_unavailable); reads still served");
    else app.log.info({ companyShieldedAddress: ctx.privacy.companyShieldedAddress }, "privacy ring ready (Helius SPR)");
  }

  // ---- jobs
  await scheduler.every("superposition-collapse", 2_000, async () => { await collapseDue(ctx); });
  await scheduler.every("recon", 5 * 60_000, () => runRecon(ctx));
  await scheduler.every("rewards-accrual", 60_000, async () => { await accrueRewards(ctx); });
  await scheduler.every("indexer-backfill", 30_000, async () => { await backfill(ctx); });
  await scheduler.every("intents-sweep", 15_000, async () => { await sweepIntents(ctx); });
  await scheduler.every("payouts-drain", 15_000, async () => { await drainPayouts(ctx); });
  await scheduler.every("privacy-shielded-scan", 30_000, async () => { await scanShieldedInbound(ctx); });
  await scheduler.every("privacy-awaiting-registration", 60_000, async () => { await releaseAwaitingRegistration(ctx); });
  await scheduler.every("launch-resume", 30_000, async () => { await resumeLaunches(ctx); });
  await scheduler.every("stats-broadcast", 15_000, async () => { ctx.hub.broadcast({ type: "stats", stats: await stats(ctx) }); });
  // listen first so the platform healthcheck passes even if the first (RPC-bound) recon is slow
  await app.listen({ port: config.port, host: config.host });
  void runRecon(ctx).catch((e: unknown) => app.log.error({ err: e }, "initial recon failed"));
  // live: register the company private wallet (single-flight sender) in the background
  if (config.mode === "live" && ctx.privacy.available) void ensureCompanyRegistered(ctx);
  const shutdown = async () => {
    await scheduler?.close();
    await ctx.idle().catch(() => undefined);
    await app.close();
    await store.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((e: unknown) => {
  process.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
