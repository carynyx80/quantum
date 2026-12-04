import type { CloneStatus, CoinStatus, IntentKind, IntentStatus, LaunchStep, LaunchType, QuantumScoreBreakdown, Socials, WithdrawalStatus } from "@qubit/shared";

export interface CoinRec {
  id: string;
  mint: string | null;
  /**
   * Mint kept server-side until the coin goes live. Paper: generated pubkey. Live: the deterministic
   * createAccountWithSeed address (company wallet + secret seed), created on-chain only at go-live / collapse.
   */
  hiddenMint: string | null;
  name: string;
  ticker: string;
  tickerNorm: string;
  nameNorm: string;
  description: string;
  imageUrl: string;
  metadataUri: string;
  socials: Socials;
  creator: string;
  launchType: LaunchType;
  status: CoinStatus;
  createdAt: Date;
  liveAt: Date | null;
  liveSlot: number | null;
  revealWindowStart: Date | null;
  revealWindowEnd: Date | null;
  seedCommitment: string | null;
  revealedSeed: string | null;
  virtualSol: bigint;
  virtualToken: bigint;
  realSol: bigint;
  realToken: bigint;
  complete: boolean;
  cloneStatus: CloneStatus;
  score: QuantumScoreBreakdown;
  entangledWith: string | null;
  hidden: boolean;
  flagged: boolean;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  /** tokens bought by the dev (all routed into the vault) */
  devTokens: bigint;
}

export interface LaunchRec {
  id: string;
  idempotencyKey: string;
  coinId: string;
  creator: string;
  steps: LaunchStep[];
  unsignedTxs: string[];
  /** live: the launch-fee payment intent */
  intentId: string | null;
  createdAt: Date;
}

export interface BatchRec {
  coinId: string;
  windowStart: Date;
  windowEnd: Date;
  /** SECRET until collapse — never serialized to public responses */
  revealAt: Date;
  seedEnc: string | null;
  perWalletCap: bigint;
  earlyAccessUntil: Date | null;
  paused: boolean;
  collapsedAt: Date | null;
  clearingPriceSol: string | null;
  totalCommitted: bigint;
  commitCount: number;
}

export interface CommitRec {
  id: string;
  coinId: string;
  wallet: string;
  lamports: bigint;
  idempotencyKey: string;
  signature: string | null;
  filledTokens: bigint | null;
  refundLamports: bigint | null;
  createdAt: Date;
}

export type TradeSource = "paper" | "indexed" | "live" | "superposition" | "entangled" | "dev_buy";
export interface TradeRec {
  signature: string;
  coinId: string;
  wallet: string;
  side: "buy" | "sell";
  solLamports: bigint;
  tokenAmount: bigint;
  feeLamports: bigint;
  priceSol: string;
  slot: number;
  blockTime: Date;
  isSniper: boolean;
  source: TradeSource;
}

export interface HolderRec { coinId: string; wallet: string; amount: bigint }

export interface VaultRec {
  coinId: string;
  address: string;
  owner: string;
  tokenBalance: bigint;
  solBalance: bigint;
  /** SOL value sealed (dev buy lamports + sol balance), used by stats */
  sealedLamports: bigint;
  timelockSec: number;
  wotsPubkeyHash: string;
  /** withdrawal nonce = number of requests made so far (used in the WOTS message) */
  nonce: number;
}

export interface WithdrawalRec {
  id: string;
  coinId: string;
  amount: bigint;
  asset: "token" | "sol";
  requestedAt: Date;
  executableAt: Date;
  status: WithdrawalStatus;
  signature: string | null;
  nonce: number;
}

export interface PairRec { id: string; coinA: string; coinB: string; bps: number; endsAt: Date; totalRouted: bigint }

export interface LedgerLine { account: string; debit: bigint; credit: bigint; memo?: string }
export interface LedgerEntryRec {
  id: string;
  journalId: string;
  idempotencyKey: string;
  lineNo: number;
  account: string;
  debit: bigint;
  credit: bigint;
  memo: string;
  createdAt: Date;
}

/** awaiting_registration: live recipient has no registered private wallet yet; released to pending when they register */
export type PayoutStatus = "pending" | "awaiting_registration" | "sending" | "paid" | "failed";
export type PayoutKind = "reward" | "buy_fill" | "sell_proceeds" | "refund" | "superposition_fill" | "vault_withdrawal";
/** An outbound CONFIDENTIAL transfer from the company shielded address (live), sent by the single-flight TxSender. */
export interface PayoutRec {
  id: string;
  idempotencyKey: string;
  wallet: string;
  kind: PayoutKind;
  asset: "sol" | "token";
  /** token mint (asset = token) */
  mint: string | null;
  /** lamports (sol) or token base units (token) */
  amount: bigint;
  /** "intent:<id>" | "withdrawal:<id>" | null — receives the settlement signature when paid */
  ref: string | null;
  status: PayoutStatus;
  signature: string | null;
  attempts: number;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AccrualRec { id: string; wallet: string; lamports: bigint; sourceJournalId: string; createdAt: Date }
export interface CursorRec { id: string; slot: number; lastSignature: string | null }
export interface NonceRec { nonce: string; wallet: string; message: string; expiresAt: Date; used: boolean }

export interface AdminConfigData {
  paused: { global: boolean; launches: boolean; payouts: boolean; batches: boolean };
  superpositionMinWindowSec?: number;
  superpositionMaxWindowSec?: number;
  vaultTimelockSec?: number;
  perWalletCommitCapLamports?: string;
  launchFeeLamports?: string;
}

export interface CoinQuery {
  includeHidden?: boolean;
  status?: CoinRec["status"][];
  launchType?: CoinRec["launchType"];
  tickerNorm?: string;
  nameNorm?: string;
  creator?: string;
  entangled?: boolean;
}

export type CoinPatch = Partial<Omit<CoinRec, "id">>;

export interface IntentMeta {
  side?: "buy" | "sell";
  launchId?: string;
  devBuyLamports?: string;
  launchFeeLamports?: string;
  mint?: string;
  paymentSlot?: number;
  paymentBlockTime?: number | null;
  late?: boolean;
}

export interface IntentRec {
  id: string;
  idempotencyKey: string;
  kind: IntentKind;
  wallet: string;
  coinId: string;
  payAmount: bigint;
  payAsset: "sol" | "token";
  minOut: bigint | null;
  status: IntentStatus;
  /** UNIQUE across all intents: one payment can settle at most one intent */
  paymentSignature: string | null;
  settlementSignatures: string[];
  expiresAt: Date;
  error: string | null;
  meta: IntentMeta;
  createdAt: Date;
  updatedAt: Date;
}
export type IntentPatch = Partial<Pick<IntentRec, "paymentSignature" | "settlementSignatures" | "error" | "meta">>;
