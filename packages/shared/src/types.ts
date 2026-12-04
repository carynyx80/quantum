// ============ QUBIT shared end-to-end contract ============
// All monetary amounts crossing the wire are strings of integer lamports / base units
// (u64-safe). Prices are decimal strings in SOL per whole token. Times are ISO strings.

export type Mode = "paper" | "live";
export type Cluster = "devnet" | "mainnet-beta";
export type LaunchType = "standard" | "superposition";

export type CoinStatus =
  | "pending"        // launch record created, txs not yet confirmed
  | "superposition"  // mint hidden, batch accepting commits
  | "collapsing"     // reveal moment reached, clearing in progress
  | "live"           // trading on bonding curve
  | "migrating"
  | "migrated"       // moved to Raydium/Meteora pool
  | "failed";

export type CloneStatus = "original" | "copy" | "unique";

export interface Socials { x?: string; telegram?: string; website?: string }

export interface QuantumScoreBreakdown {
  sealedDevFunds: number;      // 0-20
  lockedLiquidity: number;     // 0-20
  revokedAuthorities: number;  // 0-20
  cloneStatus: number;         // 0-15
  holderConcentration: number; // 0-15
  sniperShare: number;         // 0-10
  total: number;               // 0-100
}

export interface Coin {
  id: string;
  /** null while in superposition (hidden-until-live) */
  mint: string | null;
  name: string;
  ticker: string;
  description: string;
  imageUrl: string;
  metadataUri: string;
  socials: Socials;
  creator: string;
  launchType: LaunchType;
  status: CoinStatus;
  createdAt: string;
  liveAt: string | null;
  // superposition
  revealWindowStart: string | null;
  revealWindowEnd: string | null;
  seedCommitment: string | null; // sha256(seed) hex, public from creation
  revealedSeed: string | null;   // published after collapse
  // market (null = no data indexed yet; never faked)
  priceSol: string | null;
  marketCapSol: string | null;
  volume24hSol: string | null;
  holders: number | null;
  curveProgressBps: number | null; // 0-10000
  // safety
  cloneStatus: CloneStatus;
  score: QuantumScoreBreakdown;
  entangledWith: string | null; // coin id
  hidden: boolean;
  flagged: boolean;
}

export interface SuperpositionBatch {
  coinId: string;
  totalCommittedLamports: string;
  commitCount: number;
  perWalletCapLamports: string;
  windowStart: string;
  windowEnd: string;
  /** exact reveal moment is NOT exposed until collapse */
  collapsedAt: string | null;
  clearingPriceSol: string | null;
  earlyAccessUntil: string | null; // $QUBIT holder early window
}

export interface Commit {
  id: string;
  coinId: string;
  wallet: string;
  lamports: string;
  signature: string | null;
  filledTokens: string | null;
  createdAt: string;
}

export type WithdrawalStatus = "pending" | "executable" | "executed" | "cancelled";

export interface Vault {
  coinId: string;
  address: string;
  owner: string;
  tokenBalance: string;
  solBalanceLamports: string;
  timelockSeconds: number;
  /** hex of current Winternitz public key hash (rotates after each use: one-time) */
  wotsPubkeyHash: string;
  /** nonce for the next wots.withdrawalMessage */
  withdrawalNonce: number;
  pendingWithdrawals: VaultWithdrawal[];
}

export interface VaultWithdrawal {
  id: string;
  coinId: string;
  amount: string;
  asset: "token" | "sol";
  requestedAt: string;
  executableAt: string;
  status: WithdrawalStatus;
  signature: string | null;
}

export interface Trade {
  signature: string;
  coinId: string;
  wallet: string;
  side: "buy" | "sell";
  solLamports: string;
  tokenAmount: string;
  priceSol: string;
  slot: number;
  blockTime: string;
  isSniper: boolean;
}

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }

export interface Holder { wallet: string; amount: string; pct: number }

export interface EntangledPair {
  id: string;
  coinA: string;
  coinB: string;
  bps: number;          // % of each buy routed to auto-buy the other (e.g. 100 = 1%)
  endsAt: string;
  totalRoutedLamports: string;
}

export interface CloneRankEntry {
  coinId: string; mint: string | null; name: string; ticker: string;
  createdAt: string; liquiditySol: string | null; holders: number | null;
  cloneStatus: CloneStatus; source: "qubit" | "dexscreener";
}

export interface CloneCheckResult {
  ticker: string;
  name: string;
  isCopy: boolean;
  matches: CloneRankEntry[];
  dexscreenerAvailable: boolean; // false = source down; show it
}

export interface RewardsSummary {
  wallet: string;
  qubitBalance: string;
  tier: QubitTier;
  accruedLamports: string;
  claimedLamports: string;
  claimableLamports: string;
}

export type QubitTier = "none" | "electron" | "photon" | "quark"; // ascending

export interface PlatformStats {
  launches: number | null;
  sniperBuysBlocked: number | null;
  fundsSealedLamports: string | null;
  source: "ok" | "degraded" | "down";
}

export interface PlatformConfig {
  mode: Mode;
  cluster: Cluster;
  programId: string;
  audited: boolean;
  launchFeeLamports: string;
  holderShareBps: number;
  buybackBps: number;
  reserveBps: number;
  superpositionMinWindowSec: number;
  superpositionMaxWindowSec: number;
  vaultTimelockSec: number;
  perWalletCommitCapLamports: string;
  paused: { global: boolean; launches: boolean; payouts: boolean; batches: boolean };
  companyWallet: string | null;
  tokenMint: string | null;
  privacy: import("./privacy.js").PrivacyConfig;
}

export interface SessionUser { wallet: string; isAdmin: boolean }

export type LaunchStepId = "upload" | "create_mint" | "init_curve" | "init_vault" | "dev_buy" | "finalize";
export interface LaunchStep {
  id: LaunchStepId;
  status: "idle" | "running" | "done" | "error";
  signature: string | null;
  error: string | null;
}

// ---------- Requests ----------
export interface CreateLaunchRequest {
  idempotencyKey: string; // uuid generated client-side once per form
  name: string;
  ticker: string;
  description: string;
  imageUrl: string;
  metadataUri: string;
  socials: Socials;
  devBuyLamports: string;
  launchType: LaunchType;
  windowMinSec?: number;   // superposition window
  windowMaxSec?: number;
  seedCommitment?: string; // sha256(seed) hex
  /** paper mode only: server holds the seed and reveals it at collapse */
  seed?: string;
  wotsPubkeyHash: string;  // dev Winternitz public key hash; private key never sent
  entangleWithCoinId?: string;
  entangleBps?: number;
}
export interface CreateLaunchResponse { launchId: string; coin: Coin; steps: LaunchStep[]; unsignedTxs: string[] /* base64 */ }

export interface CommitRequest { coinId: string; lamports: string; idempotencyKey: string }
export interface QuoteRequest { coinId: string; side: "buy" | "sell"; amount: string }
export interface QuoteResponse {
  side: "buy" | "sell"; amountIn: string; amountOut: string;
  priceImpactBps: number; feeLamports: string; newPriceSol: string;
}
export interface TradeRequest extends QuoteRequest { slippageBps: number; idempotencyKey: string }
export interface TxResponse { signature: string; unsignedTx?: string; simulated: boolean }

// ---------- WebSocket ----------
export type WsEvent =
  | { type: "coin.created"; coin: Coin }
  | { type: "coin.updated"; coin: Coin }
  | { type: "batch.updated"; batch: SuperpositionBatch }
  | { type: "batch.collapsed"; batch: SuperpositionBatch; mint: string }
  | { type: "trade"; trade: import("./privacy.js").PublicTrade }
  | { type: "vault.withdrawal"; withdrawal: VaultWithdrawal }
  | { type: "stats"; stats: PlatformStats };

export interface CoinListResponse { items: Coin[]; nextCursor: string | null }
export interface Payout {
  id: string; wallet: string; lamports: string;
  status: "pending" | "queued" | "awaiting_registration" | "sending" | "paid" | "failed" | "review";
  signature: string | null; createdAt: string; updatedAt: string; error: string | null;
}
export interface ClaimResponse { payout: Payout }
export interface Profile {
  wallet: string;
  created: Coin[];
  holdings: { coinId: string; amount: string }[];
  trades: Trade[];
  openCommits: Commit[];
}

export interface ApiError { error: string; code: string }
