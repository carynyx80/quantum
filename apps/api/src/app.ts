import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { ZodError } from "zod";
import type { AppConfig } from "./config.js";
import type { Ctx, QubitBalances } from "./context.js";
import { Hub } from "./lib/hub.js";
import { loggerOptions } from "./lib/logger.js";
import { Rpc } from "./lib/rpc.js";
import { HttpError } from "./lib/util.js";
import { registerAdmin } from "./routes/admin.js";
import { registerPublic } from "./routes/public.js";
import { effective } from "./services/guards.js";
import { rpcBalances } from "./services/rewards.js";
import { TxSender } from "./services/txSender.js";
import { LocalFiles } from "./services/upload.js";
import type { Store } from "./store/store.js";
import { initPrivacy, type PrivacyBackend } from "./services/privacy.js";
import { registerPrivacy } from "./routes/privacy.js";

export interface BuildOpts {
  config: AppConfig;
  store: Store;
  queueKind?: Ctx["queueKind"];
  now?: () => Date;
  fetch?: typeof fetch;
  balances?: QubitBalances;
  logger?: boolean | { stream?: NodeJS.WritableStream; level?: string };
  rateLimitMax?: number;
  /** TxSender poll interval (tests use a few ms) */
  txPollMs?: number;
  /** live: inject a privacy backend (tests: FakeRing). Omitted => Helius backend or privacy unavailable. */
  privacy?: PrivacyBackend | null;
}

export async function buildApp(o: BuildOpts): Promise<{ app: FastifyInstance; ctx: Ctx }> {
  const app = Fastify({
    logger: o.logger === false ? false : loggerOptions(typeof o.logger === "object" ? o.logger : {}),
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });
  // prover calls over the privacy proxy carry encrypted (TEE) bodies as raw bytes
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 4 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  const privacy = await initPrivacy(o.config, o.privacy);
  const rpc = new Rpc(o.config.rpcUrls);
  let ctx!: Ctx;
  const txSender = new TxSender(() => ctx, { pollMs: o.txPollMs });
  const inflight = new Set<Promise<unknown>>();
  ctx = {
    config: o.config,
    store: o.store,
    log: app.log,
    hub: new Hub(),
    rpc,
    now: o.now ?? (() => new Date()),
    fetch: o.fetch ?? fetch,
    balances: o.balances ?? rpcBalances(rpc, o.config.tokenMint),
    recon: { healthy: null, lastRunAt: null, mode: o.config.mode, walletLamports: null, ledgerLamports: null, driftLamports: null, message: "not run yet", alerts: [] },
    txSender,
    privacy,
    queueKind: o.queueKind ?? "none",
    track(p) {
      const q = p.catch(() => undefined).finally(() => inflight.delete(q));
      inflight.add(q);
    },
    async idle() {
      while (inflight.size) await Promise.all([...inflight]);
    },
    alert(message, extra) {
      ctx.recon.alerts.unshift({ at: new Date().toISOString(), message });
      ctx.recon.alerts.splice(100);
      app.log.error({ ...extra, alert: message }, "ADMIN ALERT");
    },
  };

  await app.register(cors, { origin: o.config.webOrigins, credentials: true, methods: ["GET", "POST", "PATCH", "OPTIONS"], exposedHeaders: ["Spr-Tee", "Retry-After"] });
  await app.register(cookie, { secret: o.config.sessionSecret });
  await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5 } });
  await app.register(rateLimit, { max: o.rateLimitMax ?? 300, timeWindow: "1 minute" });
  await app.register(websocket);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code });
    if (err instanceof ZodError) return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), code: "validation" });
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.message ?? "bad request", code: e.code ?? "bad_request" });
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "internal error", code: "internal" });
  });

  // Global kill switch: every mutating route except auth/admin/webhooks is refused while paused.
  app.addHook("preHandler", async (req) => {
    if (req.method === "GET" || req.method === "OPTIONS" || req.method === "HEAD") return;
    const url = req.url;
    if (url.startsWith("/v1/admin") || url.startsWith("/v1/auth") || url.startsWith("/v1/webhooks") || url.startsWith("/v1/privacy/") || url === "/v1/trade/quote") return;
    if ((await effective(ctx)).paused.global) throw new HttpError(503, "kill_switch", "platform is paused (global kill switch)");
  });

  const files = new LocalFiles();
  registerPublic(app, ctx, files);
  registerAdmin(app, ctx);
  registerPrivacy(app, ctx);

  app.get("/ws", { websocket: true }, (socket) => {
    ctx.hub.add(socket);
    let alive = true;
    socket.on("pong", () => { alive = true; });
    const hb = setInterval(() => {
      if (!alive) { socket.terminate(); return; }
      alive = false;
      try { socket.ping(); } catch { /* closed */ }
    }, 25_000);
    hb.unref();
    socket.on("close", () => { clearInterval(hb); ctx.hub.remove(socket); });
    socket.on("message", (m: Buffer) => { if (m.toString() === "ping") socket.send(JSON.stringify({ type: "pong" })); });
  });

  return { app, ctx };
}
