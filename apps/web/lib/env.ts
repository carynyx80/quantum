import type { Cluster } from "@qubit/shared";

const trimSlash = (s: string) => s.replace(/\/+$/, "");

/** Public env. NEXT_PUBLIC_* are inlined at build time; keep accesses literal. */
export const API_URL = trimSlash(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000");

export const WS_URL = trimSlash(
  process.env.NEXT_PUBLIC_WS_URL ?? `${API_URL.replace(/^http/, "ws")}/ws`,
);

const rawCluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? process.env.NEXT_PUBLIC_CLUSTER;
export const CLUSTER: Cluster = rawCluster === "mainnet-beta" ? "mainnet-beta" : "devnet";

/** Optional custom RPC; falls back to clusterApiUrl(CLUSTER). */
export const RPC_URL: string | undefined = process.env.NEXT_PUBLIC_RPC_URL || undefined;

export const AUDITED = process.env.NEXT_PUBLIC_AUDITED === "true";

export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "";
