import { loadConfig, redactedConfig } from "./config.js";
import { buildApp } from "./app.js";
import type { Log } from "./lib/logger.js";
import { tcpProbe } from "./lib/probe.js";
import { IntervalScheduler, createBullScheduler, type Scheduler } from "./lib/scheduler.js";
import { MemoryStore } from "./store/memory.js";
import type { Store } from "./store/store.js";
import { backfill } from "./indexer/indexer.js";
import { runRecon } from "./services/recon.js";
import { accrueRewards } from "./services/rewards.js";
import { stats } from "./services/stats.js";
import { collapseDue } from "./services/superposition.js";

async function main() {
  const config = loadConfig();
  const bootLog = (msg: string) => process.stdout.write(`${JSON.stringify({ level: 30, time: Date.now(), msg })}\n`);
  const jobLog: Log = {
    info: (o, m) => bootLog(`${m ?? ""} ${JSON.stringify(o)}`),
    warn: (o, m) => bootLog(`${m ?? ""} ${JSON.stringify(o)}`),
    error: (o, m) => bootLog(`${m ?? ""} ${o instanceof Error ? o.message : JSON.stringify(o)}`),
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

  // ---- jobs
  await scheduler.every("superposition-collapse", 2_000, async () => { await collapseDue(ctx); });
  await scheduler.every("recon", 5 * 60_000, () => runRecon(ctx));
  await scheduler.every("rewards-accrual", 60_000, async () => { await accrueRewards(ctx); });
  await scheduler.every("indexer-backfill", 30_000, async () => { await backfill(ctx); });
  await scheduler.every("stats-broadcast", 15_000, async () => { ctx.hub.broadcast({ type: "stats", stats: await stats(ctx) }); });
  await runRecon(ctx);

  await app.listen({ port: config.port, host: config.host });
  const shutdown = async () => {
    await scheduler?.close();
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
