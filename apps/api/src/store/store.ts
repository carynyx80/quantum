import type {
  AccrualRec, AdminConfigData, BatchRec, CoinPatch, CoinQuery, CoinRec, CommitRec, CursorRec, HolderRec,
  IntentPatch, IntentRec, LaunchRec, LedgerEntryRec, LedgerLine, NonceRec, PairRec, PayoutRec, PayoutStatus, TradeRec, VaultRec, WithdrawalRec,
} from "./types.js";

export class UniqueViolation extends Error {
  constructor(public readonly field: string) {
    super(`unique constraint violated: ${field}`);
  }
}
export class UnbalancedJournal extends Error {}

/**
 * Storage abstraction. Two implementations: PrismaStore (Postgres) and MemoryStore (degraded fallback).
 * `tx` runs fn atomically (memory: global async mutex; prisma: serializable transaction).
 * Ledger is append-only: there is intentionally NO update/delete method for ledger entries.
 */
export interface Store {
  readonly kind: "prisma" | "memory";
  tx<T>(fn: (s: Store) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;

  // coins
  insertCoin(c: CoinRec): Promise<void>;
  getCoin(id: string): Promise<CoinRec | null>;
  getCoinByMint(mint: string): Promise<CoinRec | null>;
  updateCoin(id: string, patch: CoinPatch): Promise<CoinRec>;
  listCoins(q: CoinQuery): Promise<CoinRec[]>;
  countCoins(): Promise<number>;

  // launches
  getLaunchByKey(key: string): Promise<LaunchRec | null>;
  getLaunch(id: string): Promise<LaunchRec | null>;
  insertLaunch(l: LaunchRec): Promise<void>; // throws UniqueViolation("idempotencyKey")
  getLaunchByCoin(coinId: string): Promise<LaunchRec | null>;
  updateLaunch(id: string, patch: Partial<Pick<LaunchRec, "steps" | "unsignedTxs" | "intentId">>): Promise<LaunchRec>;

  // intents (two-step payments into the company wallet)
  insertIntent(i: IntentRec): Promise<void>; // throws UniqueViolation("idempotencyKey")
  getIntent(id: string): Promise<IntentRec | null>;
  getIntentByKey(key: string): Promise<IntentRec | null>;
  getIntentByPaymentSig(sig: string): Promise<IntentRec | null>;
  /** compare-and-set; returns null if current status not in `from`; throws UniqueViolation("paymentSignature") */
  transitionIntent(id: string, from: IntentRec["status"][], to: IntentRec["status"], patch?: IntentPatch): Promise<IntentRec | null>;
  updateIntent(id: string, patch: IntentPatch): Promise<IntentRec>;
  listIntents(q: { status?: IntentRec["status"][]; expiresBefore?: Date }): Promise<IntentRec[]>;

  // superposition
  insertBatch(b: BatchRec): Promise<void>;
  getBatch(coinId: string): Promise<BatchRec | null>;
  updateBatch(coinId: string, patch: Partial<Omit<BatchRec, "coinId">>): Promise<BatchRec>;
  listOpenBatches(): Promise<BatchRec[]>;
  insertCommit(c: CommitRec): Promise<void>; // throws UniqueViolation("idempotencyKey")
  getCommitByKey(key: string): Promise<CommitRec | null>;
  listCommits(coinId: string): Promise<CommitRec[]>;
  updateCommit(id: string, patch: Partial<Pick<CommitRec, "filledTokens" | "refundLamports" | "signature">>): Promise<void>;
  countFilledCommits(): Promise<number>;

  // trades & holders
  insertTrade(t: TradeRec): Promise<boolean>; // false if signature exists
  listTrades(coinId: string, opts?: { since?: Date; limit?: number }): Promise<TradeRec[]>;
  listTradesByWallet(wallet: string, limit: number): Promise<TradeRec[]>;
  addHolderBalance(coinId: string, wallet: string, delta: bigint): Promise<bigint>;
  getHolder(coinId: string, wallet: string): Promise<bigint>;
  listHolders(coinId: string): Promise<HolderRec[]>;
  listHoldingsByWallet(wallet: string): Promise<HolderRec[]>;

  // vaults
  insertVault(v: VaultRec): Promise<void>;
  getVault(coinId: string): Promise<VaultRec | null>;
  updateVault(coinId: string, patch: Partial<Omit<VaultRec, "coinId">>): Promise<VaultRec>;
  sumSealedLamports(): Promise<bigint>;
  insertWithdrawal(w: WithdrawalRec): Promise<void>;
  getWithdrawal(id: string): Promise<WithdrawalRec | null>;
  listWithdrawals(coinId: string): Promise<WithdrawalRec[]>;
  updateWithdrawal(id: string, patch: Partial<Pick<WithdrawalRec, "status" | "signature">>): Promise<WithdrawalRec>;

  // pairs
  insertPair(p: PairRec): Promise<void>;
  listPairs(): Promise<PairRec[]>;
  getActivePairForA(coinA: string, now: Date): Promise<PairRec | null>;
  addPairRouted(id: string, delta: bigint): Promise<void>;

  // ledger (append-only)
  /** Appends a balanced journal; idempotent on key (returns false if already posted). */
  postJournal(idempotencyKey: string, lines: LedgerLine[], at: Date): Promise<boolean>;
  listLedger(opts?: { account?: string; journalId?: string }): Promise<LedgerEntryRec[]>;
  accountBalance(accountPrefix: string): Promise<bigint>; // sum(debit - credit) over accounts with prefix

  // payouts & rewards
  getPayout(id: string): Promise<PayoutRec | null>;
  getPayoutByKey(key: string): Promise<PayoutRec | null>;
  insertPayout(p: PayoutRec): Promise<void>; // throws UniqueViolation("idempotencyKey")
  /** compare-and-set status transition; returns null if current status != from */
  transitionPayout(id: string, from: PayoutStatus, to: PayoutStatus, patch?: Partial<Pick<PayoutRec, "signature" | "error" | "attempts">>): Promise<PayoutRec | null>;
  listPayouts(opts?: { wallet?: string; status?: PayoutStatus[] }): Promise<PayoutRec[]>;
  insertAccrual(a: AccrualRec): Promise<boolean>;
  sumAccruals(wallet: string): Promise<bigint>;
  sumAllAccruals(): Promise<bigint>;

  // indexer
  getCursor(id: string): Promise<CursorRec | null>;
  setCursor(c: CursorRec): Promise<void>;
  markSignatureProcessed(sig: string, slot: number): Promise<boolean>; // false if already processed
  hasProcessedSignature(sig: string): Promise<boolean>;

  // admin / auth
  getAdminConfig(): Promise<AdminConfigData | null>;
  setAdminConfig(d: AdminConfigData): Promise<void>;
  insertNonce(n: NonceRec): Promise<void>;
  consumeNonce(nonce: string, now: Date): Promise<NonceRec | null>; // marks used atomically
  addKnownWallet(wallet: string): Promise<void>;
  listKnownWallets(): Promise<string[]>;
}
