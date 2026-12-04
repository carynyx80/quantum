import type { AppConfig } from "./config.js";
import type { Hub } from "./lib/hub.js";
import type { Log } from "./lib/logger.js";
import type { Rpc } from "./lib/rpc.js";
import type { Store } from "./store/store.js";
import type { TxSender } from "./services/txSender.js";

export interface ReconStatus {
  healthy: boolean | null; // null = never run
  lastRunAt: string | null;
  mode: "paper" | "live";
  walletLamports: string | null;
  ledgerLamports: string | null;
  driftLamports: string | null;
  message: string;
  alerts: { at: string; message: string }[];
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
  queueKind: "bullmq" | "interval" | "none";
}
