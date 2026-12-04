/**
 * Privacy-ring routes (spec: packages/shared/src/privacy.ts, routes.ts).
 *
 * GET  /v1/privacy/status (auth) -> PrivacyStatus { wallet, registered, pendingPayouts }
 *      Also releases this wallet's payouts parked as `awaiting_registration` once it is registered.
 * POST /v1/privacy/rpc (auth)    -> JSON-RPC passthrough to Helius Solana RPC (allowlisted methods only)
 * POST /v1/rpc (public)         -> wallet JSON-RPC passthrough (same allowlist; per-IP limit) for the browser ConnectionProvider
 * GET|POST /v1/privacy/spr/<path> (auth) -> passthrough to Helius /v1/spr/<path> (indexer methods + prover routes)
 *
 * The browser needs RPC + indexer + prover but must never see HELIUS_API_KEY: the key is appended server-side
 * and scrubbed from every response / error. Request bodies are NEVER logged (prover calls carry key material;
 * they are TEE-encrypted by the SDK, and forwarded as opaque bytes). Body limits, per-IP (fastify rate-limit)
 * and per-session limits, upstream timeouts. Paper mode: the ring is simulated, the proxy is disabled (503).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { PRIVACY_PROGRAM_ID, PRIVACY_REGISTRY_PROGRAM_ID, type PrivacyStatus } from "@qubit/shared";
import { heliusRpcUrl, heliusSprUrl } from "../config.js";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";
import { requireSession } from "../services/auth.js";
import { scrubKey } from "../services/privacy.js";
import { releaseAwaitingRegistration } from "../services/txSender.js";

/** Solana RPC methods the SPR SDK (client.js / wallet flows / kit) + the web wallet flow use. */
export const RPC_ALLOWLIST = new Set([
  "getLatestBlockhash", "getAccountInfo", "getMultipleAccounts", "getBalance", "sendTransaction", "getSignatureStatuses",
  "simulateTransaction", "getMinimumBalanceForRentExemption", "getSlot", "getBlockHeight", "getProgramAccounts",
  "getTokenAccountsByOwner", "getTokenAccountBalance", "getTransaction", "isBlockhashValid", "getFeeForMessage", "getEpochInfo",
]);
/** getProgramAccounts is only proxied for the ring's own programs (SDK: shielded pool = SPL asset registrations, user registry). */
export const GPA_PROGRAMS = new Set([PRIVACY_PROGRAM_ID, PRIVACY_REGISTRY_PROGRAM_ID]);

/** Helius /v1/spr indexer methods (SDK indexer/names.js). */
export const SPR_INDEXER_METHODS = new Set([
  "getEncryptedUtxosByTags", "getShieldedTransactionsByTags", "getShieldedTransactionsByNullifiers", "getShieldedTransactionsBySignature",
  "getMerkleProofs", "getNonInclusionProofs", "getUserRecords",
]);
const KEY_RE = "[A-Za-z0-9_.-]{1,128}";
/** prover routes (SDK client/prover/client.js): /prove/<key>[/indexed|/status], /health, /proving-keys, /attestation */
const PROVER_ROUTES: { re: RegExp; methods: ("GET" | "POST")[]; prove: boolean }[] = [
  { re: new RegExp(`^prove/${KEY_RE}$`), methods: ["POST"], prove: true },
  { re: new RegExp(`^prove/${KEY_RE}/indexed$`), methods: ["POST"], prove: true },
  { re: new RegExp(`^prove/${KEY_RE}/status$`), methods: ["GET"], prove: false },
  { re: /^health$/, methods: ["GET"], prove: false },
  { re: /^proving-keys$/, methods: ["GET"], prove: false },
  { re: /^attestation$/, methods: ["GET", "POST"], prove: false },
];
const FORWARD_REQ_HEADERS = ["content-type", "spr-tee", "spr-tee-enc", "spr-tee-ciphertext"];
const FORWARD_RES_HEADERS = ["content-type", "spr-tee", "retry-after"];

const RPC_BODY_LIMIT = 256 * 1024;
const SPR_BODY_LIMIT = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const PROVE_TIMEOUT_MS = 120_000;

/** fixed-window per-key limiter (per session wallet) */
export class WindowLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(private max: number, private windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || now - h.start >= this.windowMs) {
      this.hits.set(key, { start: now, n: 1 });
      if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(k);
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
}

export function registerPrivacy(app: FastifyInstance, ctx: Ctx): void {
  const limits = { rpc: new WindowLimiter(600, 60_000), spr: new WindowLimiter(300, 60_000), prove: new WindowLimiter(20, 60_000) };

  app.get("/v1/privacy/status", async (req): Promise<PrivacyStatus> => {
    const { wallet } = requireSession(ctx, req);
    const open = (await ctx.store.listPayouts({ wallet, status: ["pending", "sending", "awaiting_registration"] })).length;
    if (ctx.config.mode === "paper") return { wallet, registered: true, pendingPayouts: open };
    const backend = ctx.privacy.require();
    let key: string | null;
    try { key = await backend.registeredViewingKey(wallet); } catch { throw new HttpError(503, "privacy_unavailable", "privacy registry lookup failed; retry"); }
    if (key) await releaseAwaitingRegistration(ctx, wallet);
    return { wallet, registered: key !== null, pendingPayouts: open };
  });

  // raw bodies inside this scope: forwarded byte-for-byte (JSON re-serialization could alter big integers)
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: SPR_BODY_LIMIT }, (_req, body, done) => done(null, body));

    const gate = (req: FastifyRequest, limiter: WindowLimiter): string => {
      const { wallet } = requireSession(ctx, req);
      if (ctx.config.mode === "paper") throw new HttpError(503, "privacy_simulated", "paper mode simulates the privacy ring; the Helius proxy is disabled");
      if (!ctx.config.heliusApiKey) throw new HttpError(503, "privacy_unavailable", "private payments unavailable: HELIUS_API_KEY not configured");
      if (!limiter.take(wallet)) throw new HttpError(429, "rate_limited", "too many privacy proxy requests; slow down");
      return wallet;
    };

    scope.post("/v1/privacy/rpc", { bodyLimit: RPC_BODY_LIMIT, config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
      gate(req, limits.rpc);
      const raw = checkRpc(req.body);
      return forward(ctx, reply, heliusRpcUrl(ctx.config)!, "POST", raw, { "content-type": "application/json" }, TIMEOUT_MS);
    });

    // Public wallet RPC for the browser (balances, blockhash, send, status polling). Public mainnet RPC rejects browser
    // origins, and the Helius key must stay server-side, so the web app's ConnectionProvider points here. No session
    // needed (the wallet connects before sign-in); same method allowlist; per-IP limit; forwards to the first
    // configured RPC (SOLANA_RPC_URL, else Helius, else the public cluster endpoint, called server-side).
    scope.post("/v1/rpc", { bodyLimit: RPC_BODY_LIMIT, config: { rateLimit: { max: 240, timeWindow: "1 minute" } } }, async (req, reply) => {
      const raw = checkRpc(req.body);
      return forward(ctx, reply, ctx.config.rpcUrls[0]!, "POST", raw, { "content-type": "application/json" }, TIMEOUT_MS);
    });

    const spr = async (req: FastifyRequest, reply: FastifyReply) => {
      const path = String((req.params as { "*"?: string })["*"] ?? "");
      const method = req.method as "GET" | "POST";
      const raw = method === "POST" ? bodyBytes(req.body) : Buffer.alloc(0);
      let prove = false;
      let query = "";
      if (SPR_INDEXER_METHODS.has(path)) {
        if (method !== "POST") throw new HttpError(405, "method_not_allowed", "indexer methods are POST");
        let msg: unknown;
        try { msg = JSON.parse(raw.toString("utf8")); } catch { throw new HttpError(400, "bad_json", "body must be one JSON-RPC request"); }
        if (Array.isArray(msg) || (msg as { method?: unknown })?.method !== path) throw new HttpError(400, "bad_request", "JSON-RPC method must equal the path method");
      } else {
        const route = PROVER_ROUTES.find((r) => r.re.test(path));
        if (!route) throw new HttpError(403, "method_not_allowed", "SPR method not allowed by the privacy proxy");
        if (!route.methods.includes(method)) throw new HttpError(405, "method_not_allowed", "wrong HTTP method for this SPR route");
        prove = route.prove;
        const jobId = (req.query as { jobId?: unknown } | undefined)?.jobId;
        if (path.endsWith("/status")) {
          if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) throw new HttpError(400, "bad_job", "jobId required");
          query = `jobId=${jobId}`;
        }
      }
      gate(req, prove ? limits.prove : limits.spr);
      const headers: Record<string, string> = {};
      for (const h of FORWARD_REQ_HEADERS) {
        const v = req.headers[h];
        if (typeof v === "string" && v.length <= 2 * 1024 * 1024) headers[h] = v;
      }
      return forward(ctx, reply, heliusSprUrl(ctx.config, path, query)!, method, method === "POST" ? raw : null, headers, prove ? PROVE_TIMEOUT_MS : TIMEOUT_MS);
    };
    scope.route({ method: ["GET", "POST"], url: "/v1/privacy/spr/*", bodyLimit: SPR_BODY_LIMIT, config: { rateLimit: { max: 300, timeWindow: "1 minute" } }, handler: spr });
  });
}

/** one allowlisted JSON-RPC request; returns the raw bytes to forward unchanged */
function checkRpc(body: unknown): Buffer {
  const raw = bodyBytes(body);
  let msg: unknown;
  try { msg = JSON.parse(raw.toString("utf8")); } catch { throw new HttpError(400, "bad_json", "body must be one JSON-RPC request"); }
  if (Array.isArray(msg) || !msg || typeof msg !== "object") throw new HttpError(400, "batch_not_allowed", "send one JSON-RPC request per call");
  const m = msg as { method?: unknown; params?: unknown };
  if (typeof m.method !== "string" || !RPC_ALLOWLIST.has(m.method)) throw new HttpError(403, "method_not_allowed", "RPC method not allowed by the proxy");
  if (m.method === "getProgramAccounts") {
    const prog = Array.isArray(m.params) ? m.params[0] : undefined;
    if (typeof prog !== "string" || !GPA_PROGRAMS.has(prog)) throw new HttpError(403, "method_not_allowed", "getProgramAccounts is only proxied for privacy-ring programs");
  }
  return raw;
}

function bodyBytes(b: unknown): Buffer {
  if (Buffer.isBuffer(b)) return b;
  if (b === undefined || b === null) return Buffer.alloc(0);
  if (typeof b === "string") return Buffer.from(b, "utf8");
  return Buffer.from(JSON.stringify(b), "utf8");
}

async function forward(ctx: Ctx, reply: FastifyReply, url: string, method: "GET" | "POST", body: Buffer | null, headers: Record<string, string>, timeoutMs: number) {
  let res: Response;
  try {
    res = await ctx.fetch(url, { method, headers, ...(body ? { body } : {}), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    // never echo the upstream URL (it carries the API key) — log the error class only
    ctx.log.warn({ err: e instanceof Error ? e.name : "error" }, "privacy proxy upstream failed");
    throw new HttpError(502, "upstream_unavailable", "privacy upstream unavailable");
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get("content-type") ?? "application/octet-stream";
  reply.code(res.status);
  for (const h of FORWARD_RES_HEADERS) { const v = res.headers.get(h); if (v) reply.header(h, v); }
  reply.header("cache-control", "no-store");
  // text bodies are scrubbed of the API key (binary TEE ciphertext cannot contain it in clear)
  if (/json|text/i.test(ct)) {
    const text = buf.toString("utf8");
    const clean = scrubKey(text, ctx.config);
    return reply.send(clean === text ? buf : Buffer.from(clean, "utf8"));
  }
  return reply.send(buf);
}
