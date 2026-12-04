import { Mutex } from "../lib/mutex.js";
import { UnbalancedJournal, UniqueViolation, type Store } from "./store.js";
import type {
  AccrualRec, AdminConfigData, BatchRec, CoinPatch, CoinQuery, CoinRec, CommitRec, CursorRec, HolderRec,
  IntentPatch, IntentRec, LaunchRec, LedgerEntryRec, LedgerLine, NonceRec, PairRec, PayoutRec, PayoutStatus, TradeRec, VaultRec, WithdrawalRec,
} from "./types.js";
import { randomUUID } from "node:crypto";

const clone = <T>(x: T): T => structuredClone(x);

export function assertBalanced(lines: LedgerLine[]): void {
  if (lines.length < 2) throw new UnbalancedJournal("journal needs >= 2 lines");
  let d = 0n;
  let c = 0n;
  for (const l of lines) {
    if (l.debit < 0n || l.credit < 0n) throw new UnbalancedJournal("negative amount");
    if ((l.debit === 0n) === (l.credit === 0n)) throw new UnbalancedJournal("each line must have exactly one of debit/credit");
    d += l.debit;
    c += l.credit;
  }
  if (d !== c) throw new UnbalancedJournal(`unbalanced journal: debits ${d} != credits ${c}`);
}

/**
 * DEGRADED fallback store. Single-process, non-durable. `tx` serializes through a global mutex
 * (no rollback: services validate before writing).
 */
export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  private mutex = new Mutex();
  private coins = new Map<string, CoinRec>();
  private launches = new Map<string, LaunchRec>();
  private intents = new Map<string, IntentRec>();
  private batches = new Map<string, BatchRec>();
  private commits = new Map<string, CommitRec>();
  private trades = new Map<string, TradeRec>();
  private holders = new Map<string, HolderRec>();
  private vaults = new Map<string, VaultRec>();
  private withdrawals = new Map<string, WithdrawalRec>();
  private pairs = new Map<string, PairRec>();
  private ledger: LedgerEntryRec[] = [];
  private journalKeys = new Set<string>();
  private payouts = new Map<string, PayoutRec>();
  private accruals = new Map<string, AccrualRec>();
  private cursors = new Map<string, CursorRec>();
  private processed = new Set<string>();
  private adminConfig: AdminConfigData | null = null;
  private nonces = new Map<string, NonceRec>();
  private known = new Set<string>();

  async tx<T>(fn: (s: Store) => Promise<T>): Promise<T> {
    return this.mutex.run(() => fn(this.inner));
  }
  /** re-entrant view used inside tx */
  private readonly inner: Store = new Proxy(this, {
    get: (target, prop, recv) => {
      if (prop === "tx") return <T>(fn: (s: Store) => Promise<T>) => fn(recv as Store);
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  async ping() { return true; }
  async close() {}

  async insertCoin(c: CoinRec) {
    if (this.coins.has(c.id)) throw new UniqueViolation("id");
    if (c.mint && [...this.coins.values()].some((x) => x.mint === c.mint)) throw new UniqueViolation("mint");
    this.coins.set(c.id, clone(c));
  }
  async getCoin(id: string) { const c = this.coins.get(id); return c ? clone(c) : null; }
  async getCoinByMint(mint: string) { const c = [...this.coins.values()].find((x) => x.mint === mint); return c ? clone(c) : null; }
  async updateCoin(id: string, patch: CoinPatch) {
    const c = this.coins.get(id);
    if (!c) throw new Error("coin not found");
    const n = { ...c, ...clone(patch) };
    this.coins.set(id, n);
    return clone(n);
  }
  async listCoins(q: CoinQuery) {
    return [...this.coins.values()]
      .filter((c) => (q.includeHidden ? true : !c.hidden))
      .filter((c) => (q.status ? q.status.includes(c.status) : true))
      .filter((c) => (q.launchType ? c.launchType === q.launchType : true))
      .filter((c) => (q.tickerNorm !== undefined || q.nameNorm !== undefined ? c.tickerNorm === q.tickerNorm || c.nameNorm === q.nameNorm : true))
      .filter((c) => (q.creator ? c.creator === q.creator : true))
      .filter((c) => (q.entangled ? c.entangledWith !== null : true))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(clone);
  }
  async countCoins() { return [...this.coins.values()].filter((c) => c.status !== "failed").length; }

  async getLaunchByKey(key: string) { const l = [...this.launches.values()].find((x) => x.idempotencyKey === key); return l ? clone(l) : null; }
  async getLaunch(id: string) { const l = this.launches.get(id); return l ? clone(l) : null; }
  async insertLaunch(l: LaunchRec) {
    if ([...this.launches.values()].some((x) => x.idempotencyKey === l.idempotencyKey)) throw new UniqueViolation("idempotencyKey");
    this.launches.set(l.id, clone(l));
  }
  async getLaunchByCoin(coinId: string) { const l = [...this.launches.values()].find((x) => x.coinId === coinId); return l ? clone(l) : null; }

  async insertIntent(i: IntentRec) {
    if ([...this.intents.values()].some((x) => x.idempotencyKey === i.idempotencyKey)) throw new UniqueViolation("idempotencyKey");
    if (i.paymentSignature && [...this.intents.values()].some((x) => x.paymentSignature === i.paymentSignature)) throw new UniqueViolation("paymentSignature");
    this.intents.set(i.id, clone(i));
  }
  async getIntent(id: string) { const i = this.intents.get(id); return i ? clone(i) : null; }
  async getIntentByKey(key: string) { const i = [...this.intents.values()].find((x) => x.idempotencyKey === key); return i ? clone(i) : null; }
  async getIntentByPaymentSig(sig: string) { const i = [...this.intents.values()].find((x) => x.paymentSignature === sig); return i ? clone(i) : null; }
  private patchIntent(i: IntentRec, patch: IntentPatch, status = i.status): IntentRec {
    if (patch.paymentSignature && [...this.intents.values()].some((x) => x.id !== i.id && x.paymentSignature === patch.paymentSignature)) throw new UniqueViolation("paymentSignature");
    const n: IntentRec = { ...i, ...clone(patch), status, updatedAt: new Date() };
    this.intents.set(i.id, n);
    return clone(n);
  }
  async transitionIntent(id: string, from: IntentRec["status"][], to: IntentRec["status"], patch: IntentPatch = {}) {
    const i = this.intents.get(id);
    if (!i || !from.includes(i.status)) return null;
    return this.patchIntent(i, patch, to);
  }
  async updateIntent(id: string, patch: IntentPatch) {
    const i = this.intents.get(id);
    if (!i) throw new Error("intent not found");
    return this.patchIntent(i, patch);
  }
  async listIntents(q: { status?: IntentRec["status"][]; expiresBefore?: Date }) {
    return [...this.intents.values()]
      .filter((i) => (!q.status || q.status.includes(i.status)) && (!q.expiresBefore || i.expiresAt < q.expiresBefore))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(clone);
  }

  async updateLaunch(id: string, patch: Partial<Pick<LaunchRec, "steps" | "unsignedTxs" | "intentId">>) {
    const l = this.launches.get(id);
    if (!l) throw new Error("launch not found");
    const n = { ...l, ...clone(patch) };
    this.launches.set(id, n);
    return clone(n);
  }

  async insertBatch(b: BatchRec) { if (this.batches.has(b.coinId)) throw new UniqueViolation("coinId"); this.batches.set(b.coinId, clone(b)); }
  async getBatch(coinId: string) { const b = this.batches.get(coinId); return b ? clone(b) : null; }
  async updateBatch(coinId: string, patch: Partial<Omit<BatchRec, "coinId">>) {
    const b = this.batches.get(coinId);
    if (!b) throw new Error("batch not found");
    const n = { ...b, ...clone(patch) };
    this.batches.set(coinId, n);
    return clone(n);
  }
  async listOpenBatches() { return [...this.batches.values()].filter((b) => !b.collapsedAt).map(clone); }
  async insertCommit(c: CommitRec) {
    if ([...this.commits.values()].some((x) => x.idempotencyKey === c.idempotencyKey)) throw new UniqueViolation("idempotencyKey");
    this.commits.set(c.id, clone(c));
  }
  async getCommitByKey(key: string) { const c = [...this.commits.values()].find((x) => x.idempotencyKey === key); return c ? clone(c) : null; }
  async listCommits(coinId: string) {
    return [...this.commits.values()].filter((c) => c.coinId === coinId).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(clone);
  }
  async updateCommit(id: string, patch: Partial<Pick<CommitRec, "filledTokens" | "refundLamports" | "signature">>) {
    const c = this.commits.get(id);
    if (!c) throw new Error("commit not found");
    this.commits.set(id, { ...c, ...clone(patch) });
  }
  async countFilledCommits() { return [...this.commits.values()].filter((c) => c.filledTokens !== null && c.filledTokens > 0n).length; }

  async insertTrade(t: TradeRec) { if (this.trades.has(t.signature)) return false; this.trades.set(t.signature, clone(t)); return true; }
  async listTrades(coinId: string, opts?: { since?: Date; limit?: number }) {
    let r = [...this.trades.values()].filter((t) => t.coinId === coinId && (!opts?.since || t.blockTime >= opts.since));
    r.sort((a, b) => b.blockTime.getTime() - a.blockTime.getTime() || b.slot - a.slot);
    if (opts?.limit) r = r.slice(0, opts.limit);
    return r.map(clone);
  }
  async listTradesByWallet(wallet: string, limit: number) {
    return [...this.trades.values()].filter((t) => t.wallet === wallet).sort((a, b) => b.blockTime.getTime() - a.blockTime.getTime()).slice(0, limit).map(clone);
  }
  async addHolderBalance(coinId: string, wallet: string, delta: bigint) {
    const k = `${coinId}:${wallet}`;
    const cur = this.holders.get(k)?.amount ?? 0n;
    const n = cur + delta;
    if (n < 0n) throw new Error("insufficient token balance");
    this.holders.set(k, { coinId, wallet, amount: n });
    return n;
  }
  async getHolder(coinId: string, wallet: string) { return this.holders.get(`${coinId}:${wallet}`)?.amount ?? 0n; }
  async listHolders(coinId: string) { return [...this.holders.values()].filter((h) => h.coinId === coinId && h.amount > 0n).map(clone); }
  async listHoldingsByWallet(wallet: string) { return [...this.holders.values()].filter((h) => h.wallet === wallet && h.amount > 0n).map(clone); }

  async insertVault(v: VaultRec) { if (this.vaults.has(v.coinId)) throw new UniqueViolation("coinId"); this.vaults.set(v.coinId, clone(v)); }
  async getVault(coinId: string) { const v = this.vaults.get(coinId); return v ? clone(v) : null; }
  async updateVault(coinId: string, patch: Partial<Omit<VaultRec, "coinId">>) {
    const v = this.vaults.get(coinId);
    if (!v) throw new Error("vault not found");
    const n = { ...v, ...clone(patch) };
    this.vaults.set(coinId, n);
    return clone(n);
  }
  async sumSealedLamports() { let s = 0n; for (const v of this.vaults.values()) s += v.sealedLamports; return s; }
  async insertWithdrawal(w: WithdrawalRec) {
    if ([...this.withdrawals.values()].some((x) => x.coinId === w.coinId && x.nonce === w.nonce)) throw new UniqueViolation("coinId_nonce");
    this.withdrawals.set(w.id, clone(w));
  }
  async getWithdrawal(id: string) { const w = this.withdrawals.get(id); return w ? clone(w) : null; }
  async listWithdrawals(coinId: string) { return [...this.withdrawals.values()].filter((w) => w.coinId === coinId).sort((a, b) => a.nonce - b.nonce).map(clone); }
  async updateWithdrawal(id: string, patch: Partial<Pick<WithdrawalRec, "status" | "signature">>) {
    const w = this.withdrawals.get(id);
    if (!w) throw new Error("withdrawal not found");
    const n = { ...w, ...clone(patch) };
    this.withdrawals.set(id, n);
    return clone(n);
  }

  async insertPair(p: PairRec) { this.pairs.set(p.id, clone(p)); }
  async listPairs() { return [...this.pairs.values()].map(clone); }
  async getActivePairForA(coinA: string, now: Date) { const p = [...this.pairs.values()].find((x) => x.coinA === coinA && x.endsAt > now); return p ? clone(p) : null; }
  async addPairRouted(id: string, delta: bigint) { const p = this.pairs.get(id); if (p) p.totalRouted += delta; }

  async postJournal(idempotencyKey: string, lines: LedgerLine[], at: Date) {
    assertBalanced(lines);
    if (this.journalKeys.has(idempotencyKey)) return false;
    this.journalKeys.add(idempotencyKey);
    lines.forEach((l, i) =>
      this.ledger.push(Object.freeze({ id: randomUUID(), journalId: idempotencyKey, idempotencyKey, lineNo: i, account: l.account, debit: l.debit, credit: l.credit, memo: l.memo ?? "", createdAt: at })),
    );
    return true;
  }
  async listLedger(opts?: { account?: string; journalId?: string }) {
    return this.ledger.filter((e) => (!opts?.account || e.account === opts.account) && (!opts?.journalId || e.journalId === opts.journalId)).map((e) => ({ ...e }));
  }
  async accountBalance(prefix: string) {
    let s = 0n;
    for (const e of this.ledger) if (e.account.startsWith(prefix)) s += e.debit - e.credit;
    return s;
  }

  async getPayout(id: string) { const p = this.payouts.get(id); return p ? clone(p) : null; }
  async getPayoutByKey(key: string) { const p = [...this.payouts.values()].find((x) => x.idempotencyKey === key); return p ? clone(p) : null; }
  async insertPayout(p: PayoutRec) {
    if ([...this.payouts.values()].some((x) => x.idempotencyKey === p.idempotencyKey)) throw new UniqueViolation("idempotencyKey");
    this.payouts.set(p.id, clone(p));
  }
  async transitionPayout(id: string, from: PayoutStatus, to: PayoutStatus, patch?: Partial<Pick<PayoutRec, "signature" | "error" | "attempts">>) {
    const p = this.payouts.get(id);
    if (!p || p.status !== from) return null;
    const n: PayoutRec = { ...p, ...patch, status: to, updatedAt: new Date() };
    this.payouts.set(id, n);
    return clone(n);
  }
  async listPayouts(opts?: { wallet?: string; status?: PayoutStatus[] }) {
    return [...this.payouts.values()].filter((p) => (!opts?.wallet || p.wallet === opts.wallet) && (!opts?.status || opts.status.includes(p.status))).map(clone);
  }
  async insertAccrual(a: AccrualRec) {
    const k = `${a.sourceJournalId}:${a.wallet}`;
    if (this.accruals.has(k)) return false;
    this.accruals.set(k, clone(a));
    return true;
  }
  async sumAccruals(wallet: string) { let s = 0n; for (const a of this.accruals.values()) if (a.wallet === wallet) s += a.lamports; return s; }
  async sumAllAccruals() { let s = 0n; for (const a of this.accruals.values()) s += a.lamports; return s; }

  async getCursor(id: string) { const c = this.cursors.get(id); return c ? clone(c) : null; }
  async setCursor(c: CursorRec) { this.cursors.set(c.id, clone(c)); }
  async markSignatureProcessed(sig: string) { if (this.processed.has(sig)) return false; this.processed.add(sig); return true; }
  async hasProcessedSignature(sig: string) { return this.processed.has(sig); }

  async getAdminConfig() { return this.adminConfig ? clone(this.adminConfig) : null; }
  async setAdminConfig(d: AdminConfigData) { this.adminConfig = clone(d); }
  async insertNonce(n: NonceRec) { this.nonces.set(n.nonce, clone(n)); }
  async consumeNonce(nonce: string, now: Date) {
    const n = this.nonces.get(nonce);
    if (!n || n.used || n.expiresAt < now) return null;
    n.used = true;
    return clone(n);
  }
  async addKnownWallet(wallet: string) { this.known.add(wallet); }
  async listKnownWallets() { return [...this.known]; }
}
