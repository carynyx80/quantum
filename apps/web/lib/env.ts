import type { Cluster } from "@qubit/shared";

const trimSlash = (s: string) => s.replace(/\/+$/, "");

/** Public env. NEXT_PUBLIC_* are inlined at build time; keep accesses literal. */
/**
 * API base. NEXT_PUBLIC_API_URL="same-origin" (production) routes every call through this site's own /v1/* rewrite
 * (next.config.mjs -> API_PROXY_TARGET), so the httpOnly session cookie is first-party: browsers drop third-party
 * cookies on cross-site fetches, which would lose the session right after Sign-In With Solana.
 */
const RAW_API = process.env.NEXT_PUBLIC_API_URL;
export const SAME_ORIGIN_API = RAW_API === "same-origin" || RAW_API === "";
export const API_URL = !SAME_ORIGIN_API
  ? trimSlash(RAW_API ?? "http://localhost:4000")
  : typeof window !== "undefined"
    ? window.location.origin
    : trimSlash(process.env.API_PROXY_TARGET ?? "http://localhost:4000");

export const WS_URL = trimSlash(
  process.env.NEXT_PUBLIC_WS_URL ?? `${API_URL.replace(/^http/, "ws")}/ws`,
);

const rawCluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? process.env.NEXT_PUBLIC_CLUSTER;
/** Defaults to mainnet-beta; only an explicit "devnet" switches clusters. */
export const CLUSTER: Cluster = rawCluster === "devnet" ? "devnet" : "mainnet-beta";

/**
 * Wallet RPC. Public mainnet RPC rejects browser origins (403), so by default the browser uses the API's read/send
 * proxy (/v1/rpc), which forwards server-side to Helius (when configured) or the public cluster RPC.
 */
export const RPC_URL: string = process.env.NEXT_PUBLIC_RPC_URL || `${API_URL}/v1/rpc`;

export const AUDITED = process.env.NEXT_PUBLIC_AUDITED === "true";

export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "";

/** Official X account */
export const X_HANDLE = "@agorand_xyz";
export const X_URL = "https://x.com/agorand_xyz";

/** $qAGORAND contract address (mint). NEXT_PUBLIC_TOKEN_MINT overrides; the API's TOKEN_MINT must match. */
export const TOKEN_MINT = process.env.NEXT_PUBLIC_TOKEN_MINT || "7wMcgpLcyYYEpSd4SZpUfCrFXrM7Jwo5ovFQVZLupump";

export const PUMP_URL = `https://pump.fun/coin/${TOKEN_MINT}`;
