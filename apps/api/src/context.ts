import type { AppConfig } from "./config.js";
import type { Hub } from "./lib/hub.js";
import type { Log } from "./lib/logger.js";
import type { Rpc } from "./lib/rpc.js";
import type { Store } from "./store/store.js";
import type { TxSender } from "./services/txSender.js";
import type { PrivacyService } from "./services/privacy.js";

export interface ReconStatus {
  healthy: boolean | null; // null = never run
  lastRunAt: string | null;
  mode: "paper" | "live";
  walletLamports: string | null;
  ledgerLamports: string | null;
  driftLamports: string | null;
  message: string;
  alerts: { at: string; message: string }[];
  /** live: per-mint token custody check results (onChain = public ATA + company shielded balance) */
  tokens?: { coinId: string; mint: string; onChain: string | null; expected: string; drift: string | null }[];
  /** live: company custody split between public balances and the privacy-ring shielded balance */
  shielded?: { solLamports: string | null; publicSolLamports: string | null };
}

/** $QUBIT balance source. Returns null when unknown (TOKEN_MINT unset or RPC failure) — never guessed. */
export interface QubitBalances { get(wallet: string): Promise<bigint | null> }

export interface Ctx {
  config: AppConfig;
  store: Store;
  log: Log;
  hub: Hub;
  rpc: Rpc;
  now: () => Date;
  fetch: typeof fetch;
  balances: QubitBalances;
  recon: ReconStatus;
  txSender: TxSender;
  /** Helius privacy ring (paper: simulated) */
  privacy: PrivacyService;
  queueKind: "bullmq" | "interval" | "none";
  /** register fire-and-forget work (payout sends, launch pipelines) so tests / shutdown can await it */
  track(p: Promise<unknown>): void;
  /** resolves when all tracked work has settled */
  idle(): Promise<void>;
  /** raise an admin alert (kept on ctx.recon.alerts and logged at error level) */
  alert(message: string, extra?: Record<string, unknown>): void;
}
