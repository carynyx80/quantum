import { z } from "zod";
import { DEFAULT_VAULT_TIMELOCK_SEC, DEFAULT_WINDOW_MAX_SEC, DEFAULT_WINDOW_MIN_SEC, LAMPORTS_PER_SOL } from "@qubit/shared";

/**
 * Typed configuration. NOTE: COMPANY_WALLET_SECRET_KEY is deliberately NOT part of this schema;
 * the company secret is read only in src/wallet/company.ts. HELIUS_API_KEY is server-only: it appears in rpcUrls
 * and heliusApiKey (both redacted by redactedConfig()), and in URLs built by heliusRpcUrl/heliusSprUrl, which are
 * used only for server-side fetches (privacy SDK + /v1/privacy proxy) and never returned by any route.
 */
export const DEFAULT_COMPANY_WALLET = "DDhVBh8HSwvYmCmXRowowUdDLcCc5vA9BM3GJMR3hm1j";
const sol = (d: number, positive = false) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? d : Number(v)))
    .pipe(positive ? z.number().positive() : z.number().nonnegative());
const bool = z
  .string()
  .optional()
  .transform((v) => v === "true" || v === "1");
const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []));
const optStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : null));
const int = (d: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? d : Number.parseInt(v, 10)))
    .pipe(z.number().int().nonnegative());

const schema = z
  .object({
    NODE_ENV: z.string().default("development"),
    PORT: int(4000),
    HOST: z.string().default("0.0.0.0"),
    MODE: z.enum(["paper", "live"]).default("paper"),
    SOLANA_CLUSTER: z.enum(["devnet", "mainnet-beta"]).default("mainnet-beta"),
    SOLANA_RPC_URL: optStr,
    HELIUS_API_KEY: optStr,
    HELIUS_WEBHOOK_SECRET: optStr,
    DATABASE_URL: optStr,
    REDIS_URL: optStr,
    COMPANY_WALLET_ADDRESS: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : DEFAULT_COMPANY_WALLET)),
    ADMIN_WALLETS: csv,
    TOKEN_MINT: optStr,
    HOLDER_SHARE_BPS: int(5000),
    BUYBACK_BPS: int(3000),
    RESERVE_BPS: int(2000),
    LAUNCH_FEE_SOL: sol(0.025),
    /** live: minimum buy / commit (company pays ATA rent for superposition fills) */
    MIN_PAYMENT_SOL: sol(0.01),
    /** live: refuse to run with the non-durable in-memory store unless explicitly allowed (tests) */
    ALLOW_MEMORY_STORE_LIVE: bool,
    AUDITED: bool,
    PINATA_JWT: optStr,
    WEB_ORIGIN: z.string().default("http://localhost:3000"),
    SESSION_SECRET: z.string().default("dev-insecure-session-secret-change-me-please"),
    RECON_TOLERANCE_LAMPORTS: int(10_000_000),
    RECON_TOKEN_TOLERANCE: int(0),
    PER_WALLET_COMMIT_CAP_SOL: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v === "" ? 5 : Number(v)))
      .pipe(z.number().positive()),
    PUBLIC_URL: optStr,
  })
  .superRefine((c, ctx) => {
    if (c.HOLDER_SHARE_BPS + c.BUYBACK_BPS + c.RESERVE_BPS !== 10_000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "HOLDER_SHARE_BPS + BUYBACK_BPS + RESERVE_BPS must equal 10000" });
    }
    if (c.NODE_ENV === "production" && c.SESSION_SECRET.length < 32) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "SESSION_SECRET must be >= 32 chars in production" });
    }
  });

export interface AppConfig {
  nodeEnv: string;
  isProd: boolean;
  port: number;
  host: string;
  mode: "paper" | "live";
  cluster: "devnet" | "mainnet-beta";
  rpcUrls: string[];
  heliusWebhookSecret: string | null;
  /** server-only; used by the privacy service + /v1/privacy proxy. Never logged / returned. */
  heliusApiKey: string | null;
  databaseUrl: string | null;
  redisUrl: string | null;
  companyWalletAddress: string;
  adminWallets: string[];
  tokenMint: string | null;
  holderShareBps: number;
  buybackBps: number;
  reserveBps: number;
  launchFeeLamports: bigint;
  minPaymentLamports: bigint;
  allowMemoryStoreLive: boolean;
  audited: boolean;
  pinataJwt: string | null;
  webOrigins: string[];
  sessionSecret: string;
  reconToleranceLamports: bigint;
  reconTokenTolerance: bigint;
  perWalletCommitCapLamports: bigint;
  superpositionMinWindowSec: number;
  superpositionMaxWindowSec: number;
  vaultTimelockSec: number;
  publicUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const c = schema.parse(env);
  const rpcUrls: string[] = [];
  if (c.SOLANA_RPC_URL) rpcUrls.push(c.SOLANA_RPC_URL);
  if (c.HELIUS_API_KEY) rpcUrls.push(`https://${c.SOLANA_CLUSTER === "devnet" ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${c.HELIUS_API_KEY}`);
  // public endpoint last (rate-limited; fallback only)
  rpcUrls.push(c.SOLANA_CLUSTER === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com");
  return {
    nodeEnv: c.NODE_ENV,
    isProd: c.NODE_ENV === "production",
    port: c.PORT,
    host: c.HOST,
    mode: c.MODE,
    cluster: c.SOLANA_CLUSTER,
    rpcUrls: [...new Set(rpcUrls)],
    heliusWebhookSecret: c.HELIUS_WEBHOOK_SECRET,
    heliusApiKey: c.HELIUS_API_KEY,
    databaseUrl: c.DATABASE_URL,
    redisUrl: c.REDIS_URL,
    companyWalletAddress: c.COMPANY_WALLET_ADDRESS,
    adminWallets: c.ADMIN_WALLETS,
    tokenMint: c.TOKEN_MINT,
    holderShareBps: c.HOLDER_SHARE_BPS,
    buybackBps: c.BUYBACK_BPS,
    reserveBps: c.RESERVE_BPS,
    launchFeeLamports: BigInt(Math.round(c.LAUNCH_FEE_SOL * Number(LAMPORTS_PER_SOL))),
    minPaymentLamports: BigInt(Math.round(c.MIN_PAYMENT_SOL * Number(LAMPORTS_PER_SOL))),
    allowMemoryStoreLive: c.ALLOW_MEMORY_STORE_LIVE,
    audited: c.AUDITED,
    pinataJwt: c.PINATA_JWT,
    webOrigins: c.WEB_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean),
    sessionSecret: c.SESSION_SECRET,
    reconToleranceLamports: BigInt(c.RECON_TOLERANCE_LAMPORTS),
    reconTokenTolerance: BigInt(c.RECON_TOKEN_TOLERANCE),
    perWalletCommitCapLamports: BigInt(Math.round(c.PER_WALLET_COMMIT_CAP_SOL * Number(LAMPORTS_PER_SOL))),
    superpositionMinWindowSec: DEFAULT_WINDOW_MIN_SEC,
    superpositionMaxWindowSec: DEFAULT_WINDOW_MAX_SEC,
    vaultTimelockSec: DEFAULT_VAULT_TIMELOCK_SEC,
    publicUrl: c.PUBLIC_URL ?? `http://localhost:${c.PORT}`,
  };
}

/** Safe-to-log view of config (secrets/URLs with credentials stripped). */
export function redactedConfig(c: AppConfig): Record<string, unknown> {
  return {
    ...c,
    launchFeeLamports: c.launchFeeLamports.toString(),
    minPaymentLamports: c.minPaymentLamports.toString(),
    reconToleranceLamports: c.reconToleranceLamports.toString(),
    reconTokenTolerance: c.reconTokenTolerance.toString(),
    perWalletCommitCapLamports: c.perWalletCommitCapLamports.toString(),
    rpcUrls: c.rpcUrls.map(redactUrl),
    databaseUrl: c.databaseUrl ? "***" : null,
    redisUrl: c.redisUrl ? "***" : null,
    sessionSecret: "***",
    pinataJwt: c.pinataJwt ? "***" : null,
    heliusWebhookSecret: c.heliusWebhookSecret ? "***" : null,
    heliusApiKey: c.heliusApiKey ? "***" : null,
  };
}

/** Helius RPC root for the configured cluster (server-side only: carries the API key). */
export function heliusRpcUrl(c: AppConfig): string | null {
  if (!c.heliusApiKey) return null;
  return `https://${c.cluster === "devnet" ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${encodeURIComponent(c.heliusApiKey)}`;
}
/** Helius SPR gateway (indexer + prover) URL for `path` below /v1/spr (server-side only). */
export function heliusSprUrl(c: AppConfig, path: string, query = ""): string | null {
  if (!c.heliusApiKey) return null;
  const q = new URLSearchParams(query);
  q.set("api-key", c.heliusApiKey);
  return `https://${c.cluster === "devnet" ? "devnet" : "mainnet"}.helius-rpc.com/v1/spr/${path}?${q.toString()}`;
}

/** Strip credentials (api keys, user:pass, tokens in query) from an RPC URL before logging. */
export function redactUrl(u: string): string {
  try {
    const url = new URL(u);
    if (url.username || url.password) { url.username = "***"; url.password = ""; }
    for (const k of [...url.searchParams.keys()]) url.searchParams.set(k, "***");
    // path segments that look like tokens (e.g. QuickNode /<token>/)
    url.pathname = url.pathname.split("/").map((p) => (p.length >= 20 ? "***" : p)).join("/");
    return url.toString();
  } catch {
    return "***";
  }
}
