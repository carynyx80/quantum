import type { Log } from "./logger.js";

export type JobFn = () => Promise<void>;
export interface Scheduler {
  readonly kind: "bullmq" | "interval";
  every(name: string, ms: number, fn: JobFn): Promise<void>;
  close(): Promise<void>;
}

/** In-process fallback scheduler (no overlap per job). */
export class IntervalScheduler implements Scheduler {
  readonly kind = "interval" as const;
  private timers: NodeJS.Timeout[] = [];
  constructor(private log: Log) {}
  async every(name: string, ms: number, fn: JobFn) {
    let running = false;
    const t = setInterval(() => {
      if (running) return;
      running = true;
      fn().catch((e: unknown) => this.log.error({ err: e, job: name }, "job failed")).finally(() => (running = false));
    }, ms);
    t.unref();
    this.timers.push(t);
  }
  async close() { this.timers.forEach(clearInterval); this.timers = []; }
}

/** BullMQ-backed scheduler: repeatable jobs, one worker per queue (concurrency 1). */
export async function createBullScheduler(redisUrl: string, log: Log): Promise<Scheduler> {
  const { Queue, Worker } = await import("bullmq");
  const { Redis } = await import("ioredis");
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null, connectTimeout: 1500, lazyConnect: true });
  await connection.connect();
  await connection.ping();
  const closers: (() => Promise<void>)[] = [];
  return {
    kind: "bullmq",
    async every(name, ms, fn) {
      const q = new Queue(`qubit-${name}`, { connection });
      await q.upsertJobScheduler(`${name}-every`, { every: ms }, { name, opts: { removeOnComplete: 100, removeOnFail: 100 } });
      const w = new Worker(`qubit-${name}`, async () => { await fn(); }, { connection, concurrency: 1 });
      w.on("failed", (_j, err) => log.error({ err, job: name }, "job failed"));
      closers.push(async () => { await w.close(); await q.close(); });
    },
    async close() { for (const c of closers) await c(); connection.disconnect(); },
  };
}
