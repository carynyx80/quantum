import { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CloneStatus, CoinStatus, IntentKind, IntentStatus, LaunchStep, LaunchType, WithdrawalStatus } from "@qubit/shared";
import { assertBalanced } from "./memory.js";
import { UniqueViolation, type Store } from "./store.js";
import type {
  AccrualRec, AdminConfigData, BatchRec, CoinPatch, CoinQuery, CoinRec, CommitRec, CursorRec, HolderRec,
  IntentMeta, IntentPatch, IntentRec, LaunchRec, LedgerEntryRec, LedgerLine, NonceRec, PairRec, PayoutRec, PayoutStatus, PayoutKind, TradeRec, TradeSource, VaultRec, WithdrawalRec,
} from "./types.js";

type Db = PrismaClient | Prisma.TransactionClient;

const socialsZ = z.object({ x: z.string().optional(), telegram: z.string().optional(), website: z.string().optional() });
const scoreZ = z.object({
  sealedDevFunds: z.number(), lockedLiquidity: z.number(), revokedAuthorities: z.number(), cloneStatus: z.number(),
  holderConcentration: z.number(), sniperShare: z.number(), total: z.number(),
});
const stepsZ = z.array(z.object({
  id: z.enum(["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"]),
  status: z.enum(["idle", "running", "done", "error"]),
  signature: z.string().nullable(),
  error: z.string().nullable(),
}));
const adminZ = z.object({
  paused: z.object({ global: z.boolean(), launches: z.boolean(), payouts: z.boolean(), batches: z.boolean() }),
  superpositionMinWindowSec: z.number().optional(),
  superpositionMaxWindowSec: z.number().optional(),
  vaultTimelockSec: z.number().optional(),
  perWalletCommitCapLamports: z.string().optional(),
  launchFeeLamports: z.string().optional(),
});

const toJson = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

function isUnique(e: unknown): e is Prisma.PrismaClientKnownRequestError {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}
async function uniq<T>(field: string, p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (isUnique(e)) throw new UniqueViolation(field);
    throw e;
  }
}

type PCoin = Prisma.CoinGetPayload<object>;
const coinFrom = (c: PCoin): CoinRec => ({
  ...c,
  socials: socialsZ.parse(c.socials),
  score: scoreZ.parse(c.score),
  launchType: c.launchType as LaunchType,
  status: c.status as CoinStatus,
  cloneStatus: c.cloneStatus as CloneStatus,
});
const coinPatchTo = (p: CoinPatch): Prisma.CoinUpdateInput => {
  const { socials, score, ...rest } = p;
  return { ...rest, ...(socials ? { socials: toJson(socials) } : {}), ...(score ? { score: toJson(score) } : {}) };
};
const launchFrom = (l: Prisma.LaunchGetPayload<object>): LaunchRec => ({
  ...l, steps: stepsZ.parse(l.steps) as LaunchStep[], unsignedTxs: z.array(z.string()).parse(l.unsignedTxs),
});
const tradeFrom = (t: Prisma.TradeGetPayload<object>): TradeRec => ({ ...t, side: t.side as "buy" | "sell", source: t.source as TradeSource });
const wFrom = (w: Prisma.VaultWithdrawalGetPayload<object>): WithdrawalRec => ({ ...w, asset: w.asset as "token" | "sol", status: w.status as WithdrawalStatus });
const payoutFrom = (p: Prisma.PayoutGetPayload<object>): PayoutRec => ({ ...p, status: p.status as PayoutStatus, kind: p.kind as PayoutKind, asset: p.asset as "sol" | "token" });
const metaZ = z.object({
  side: z.enum(["buy", "sell"]).optional(), launchId: z.string().optional(), devBuyLamports: z.string().optional(), launchFeeLamports: z.string().optional(),
  mint: z.string().optional(), paymentSlot: z.number().optional(), paymentBlockTime: z.number().nullable().optional(), late: z.boolean().optional(),
});
const intentFrom = (i: Prisma.IntentGetPayload<object>): IntentRec => ({
  ...i, kind: i.kind as IntentKind, status: i.status as IntentStatus, payAsset: i.payAsset as "sol" | "token",
  settlementSignatures: z.array(z.string()).parse(i.settlementSignatures), meta: metaZ.parse(i.meta) as IntentMeta,
});
const intentPatchTo = (p: IntentPatch): Prisma.IntentUpdateManyMutationInput => ({
  ...(p.paymentSignature !== undefined ? { paymentSignature: p.paymentSignature } : {}),
  ...(p.error !== undefined ? { error: p.error } : {}),
  ...(p.settlementSignatures ? { settlementSignatures: toJson(p.settlementSignatures) } : {}),
  ...(p.meta ? { meta: toJson(p.meta) } : {}),
});

export class PrismaStore implements Store {
  readonly kind = "prisma" as const;
  constructor(private readonly db: Db, private readonly root: PrismaClient, private readonly inTx = false) {}

  static async connect(url: string, timeoutMs = 3000): Promise<PrismaStore> {
    const client = new PrismaClient({ datasources: { db: { url } } });
    await Promise.race([
      client.$queryRaw`SELECT 1`,
      new Promise((_, rej) => setTimeout(() => rej(new Error("postgres connect timeout")), timeoutMs)),
    ]);
    return new PrismaStore(client, client);
  }

  async tx<T>(fn: (s: Store) => Promise<T>): Promise<T> {
    if (this.inTx) return fn(this);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.root.$transaction((t) => fn(new PrismaStore(t, this.root, true)), {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 15_000,
        });
      } catch (e) {
        // retry serialization failures
        if (attempt < 3 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") continue;
        throw e;
      }
    }
  }
  async ping() {
    try { await this.root.$queryRaw`SELECT 1`; return true; } catch { return false; }
  }
  async close() { await this.root.$disconnect(); }

  async insertCoin(c: CoinRec) {
    await uniq("coin", this.db.coin.create({ data: { ...c, socials: toJson(c.socials), score: toJson(c.score) } }));
  }
  async getCoin(id: string) { const c = await this.db.coin.findUnique({ where: { id } }); return c ? coinFrom(c) : null; }
  async getCoinByMint(mint: string) { const c = await this.db.coin.findUnique({ where: { mint } }); return c ? coinFrom(c) : null; }
  async updateCoin(id: string, patch: CoinPatch) { return coinFrom(await this.db.coin.update({ where: { id }, data: coinPatchTo(patch) })); }
  async listCoins(q: CoinQuery) {
    const where: Prisma.CoinWhereInput = {
      ...(q.includeHidden ? {} : { hidden: false }),
      ...(q.status ? { status: { in: q.status } } : {}),
      ...(q.launchType ? { launchType: q.launchType } : {}),
      ...(q.creator ? { creator: q.creator } : {}),
      ...(q.entangled ? { entangledWith: { not: null } } : {}),
      ...(q.tickerNorm !== undefined || q.nameNorm !== undefined
        ? { OR: [{ tickerNorm: q.tickerNorm ?? "\u0000" }, { nameNorm: q.nameNorm ?? "\u0000" }] }
        : {}),
    };
    return (await this.db.coin.findMany({ where, orderBy: { createdAt: "desc" }, take: 500 })).map(coinFrom);
  }
  async countCoins() { return this.db.coin.count({ where: { status: { not: "failed" } } }); }

  async getLaunchByKey(key: string) { const l = await this.db.launch.findUnique({ where: { idempotencyKey: key } }); return l ? launchFrom(l) : null; }
  async getLaunch(id: string) { const l = await this.db.launch.findUnique({ where: { id } }); return l ? launchFrom(l) : null; }
  async insertLaunch(l: LaunchRec) {
    await uniq("idempotencyKey", this.db.launch.create({ data: { ...l, steps: toJson(l.steps), unsignedTxs: toJson(l.unsignedTxs) } }));
  }
  async getLaunchByCoin(coinId: string) { const l = await this.db.launch.findUnique({ where: { coinId } }); return l ? launchFrom(l) : null; }
  async updateLaunch(id: string, patch: Partial<Pick<LaunchRec, "steps" | "unsignedTxs" | "intentId">>) {
    return launchFrom(await this.db.launch.update({
      where: { id },
      data: {
        ...(patch.steps ? { steps: toJson(patch.steps) } : {}), ...(patch.unsignedTxs ? { unsignedTxs: toJson(patch.unsignedTxs) } : {}),
        ...(patch.intentId !== undefined ? { intentId: patch.intentId } : {}),
      },
    }));
  }

  async insertIntent(i: IntentRec) {
    await uniq("idempotencyKey", this.db.intent.create({ data: { ...i, settlementSignatures: toJson(i.settlementSignatures), meta: toJson(i.meta) } }));
  }
  async getIntent(id: string) { const i = await this.db.intent.findUnique({ where: { id } }); return i ? intentFrom(i) : null; }
  async getIntentByKey(key: string) { const i = await this.db.intent.findUnique({ where: { idempotencyKey: key } }); return i ? intentFrom(i) : null; }
  async getIntentByPaymentSig(sig: string) { const i = await this.db.intent.findUnique({ where: { paymentSignature: sig } }); return i ? intentFrom(i) : null; }
  async transitionIntent(id: string, from: IntentRec["status"][], to: IntentRec["status"], patch: IntentPatch = {}) {
    const r = await uniq("paymentSignature", this.db.intent.updateMany({ where: { id, status: { in: from } }, data: { ...intentPatchTo(patch), status: to, updatedAt: new Date() } }));
    if (r.count !== 1) return null;
    return this.getIntent(id);
  }
  async updateIntent(id: string, patch: IntentPatch) {
    return intentFrom(await uniq("paymentSignature", this.db.intent.update({ where: { id }, data: { ...intentPatchTo(patch), updatedAt: new Date() } })));
  }
  async listIntents(q: { status?: IntentRec["status"][]; expiresBefore?: Date }) {
    return (await this.db.intent.findMany({
      where: { ...(q.status ? { status: { in: q.status } } : {}), ...(q.expiresBefore ? { expiresAt: { lt: q.expiresBefore } } : {}) },
      orderBy: { createdAt: "asc" }, take: 1000,
    })).map(intentFrom);
  }

  async insertBatch(b: BatchRec) { await uniq("coinId", this.db.batch.create({ data: b })); }
  async getBatch(coinId: string) { return this.db.batch.findUnique({ where: { coinId } }); }
  async updateBatch(coinId: string, patch: Partial<Omit<BatchRec, "coinId">>) { return this.db.batch.update({ where: { coinId }, data: patch }); }
  async listOpenBatches() { return this.db.batch.findMany({ where: { collapsedAt: null } }); }
  async insertCommit(c: CommitRec) { await uniq("idempotencyKey", this.db.commit.create({ data: c })); }
  async getCommitByKey(key: string) { return this.db.commit.findUnique({ where: { idempotencyKey: key } }); }
  async listCommits(coinId: string) { return this.db.commit.findMany({ where: { coinId }, orderBy: { createdAt: "asc" } }); }
  async updateCommit(id: string, patch: Partial<Pick<CommitRec, "filledTokens" | "refundLamports" | "signature">>) {
    await this.db.commit.update({ where: { id }, data: patch });
  }
  async countFilledCommits() { return this.db.commit.count({ where: { filledTokens: { gt: 0n } } }); }

  async insertTrade(t: TradeRec) {
    try { await this.db.trade.create({ data: t }); return true; } catch (e) { if (isUnique(e)) return false; throw e; }
  }
  async listTrades(coinId: string, opts?: { since?: Date; limit?: number }) {
    return (await this.db.trade.findMany({
      where: { coinId, ...(opts?.since ? { blockTime: { gte: opts.since } } : {}) },
      orderBy: [{ blockTime: "desc" }, { slot: "desc" }],
      ...(opts?.limit ? { take: opts.limit } : {}),
    })).map(tradeFrom);
  }
  async listTradesByWallet(wallet: string, limit: number) {
    return (await this.db.trade.findMany({ where: { wallet }, orderBy: { blockTime: "desc" }, take: limit })).map(tradeFrom);
  }
  async addHolderBalance(coinId: string, wallet: string, delta: bigint) {
    const cur = (await this.db.holder.findUnique({ where: { coinId_wallet: { coinId, wallet } } }))?.amount ?? 0n;
    const n = cur + delta;
    if (n < 0n) throw new Error("insufficient token balance");
    await this.db.holder.upsert({ where: { coinId_wallet: { coinId, wallet } }, create: { coinId, wallet, amount: n }, update: { amount: n } });
    return n;
  }
  async getHolder(coinId: string, wallet: string) {
    return (await this.db.holder.findUnique({ where: { coinId_wallet: { coinId, wallet } } }))?.amount ?? 0n;
  }
  async listHolders(coinId: string): Promise<HolderRec[]> { return this.db.holder.findMany({ where: { coinId, amount: { gt: 0n } } }); }
  async listHoldingsByWallet(wallet: string): Promise<HolderRec[]> { return this.db.holder.findMany({ where: { wallet, amount: { gt: 0n } } }); }

  async insertVault(v: VaultRec) { await uniq("coinId", this.db.vault.create({ data: v })); }
  async getVault(coinId: string) { return this.db.vault.findUnique({ where: { coinId } }); }
  async updateVault(coinId: string, patch: Partial<Omit<VaultRec, "coinId">>) { return this.db.vault.update({ where: { coinId }, data: patch }); }
  async sumSealedLamports() { return (await this.db.vault.aggregate({ _sum: { sealedLamports: true } }))._sum.sealedLamports ?? 0n; }
  async insertWithdrawal(w: WithdrawalRec) { await uniq("coinId_nonce", this.db.vaultWithdrawal.create({ data: w })); }
  async getWithdrawal(id: string) { const w = await this.db.vaultWithdrawal.findUnique({ where: { id } }); return w ? wFrom(w) : null; }
  async listWithdrawals(coinId: string) { return (await this.db.vaultWithdrawal.findMany({ where: { coinId }, orderBy: { nonce: "asc" } })).map(wFrom); }
  async updateWithdrawal(id: string, patch: Partial<Pick<WithdrawalRec, "status" | "signature">>) {
    return wFrom(await this.db.vaultWithdrawal.update({ where: { id }, data: patch }));
  }

  async insertPair(p: PairRec) { await this.db.entangledPair.create({ data: p }); }
  async listPairs() { return this.db.entangledPair.findMany(); }
  async getActivePairForA(coinA: string, now: Date) { return this.db.entangledPair.findFirst({ where: { coinA, endsAt: { gt: now } } }); }
  async addPairRouted(id: string, delta: bigint) { await this.db.entangledPair.update({ where: { id }, data: { totalRouted: { increment: delta } } }); }

  async postJournal(idempotencyKey: string, lines: LedgerLine[], at: Date) {
    assertBalanced(lines);
    try {
      await this.db.ledgerEntry.createMany({
        data: lines.map((l, i) => ({
          id: randomUUID(), journalId: idempotencyKey, idempotencyKey, lineNo: i, account: l.account,
          debit: l.debit, credit: l.credit, memo: l.memo ?? "", createdAt: at,
        })),
      });
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }
  async listLedger(opts?: { account?: string; journalId?: string }): Promise<LedgerEntryRec[]> {
    return this.db.ledgerEntry.findMany({
      where: { ...(opts?.account ? { account: opts.account } : {}), ...(opts?.journalId ? { journalId: opts.journalId } : {}) },
      orderBy: [{ createdAt: "asc" }, { lineNo: "asc" }],
    });
  }
  async accountBalance(prefix: string) {
    const r = await this.db.ledgerEntry.aggregate({ where: { account: { startsWith: prefix } }, _sum: { debit: true, credit: true } });
    return (r._sum.debit ?? 0n) - (r._sum.credit ?? 0n);
  }

  async getPayout(id: string) { const p = await this.db.payout.findUnique({ where: { id } }); return p ? payoutFrom(p) : null; }
  async getPayoutByKey(key: string) { const p = await this.db.payout.findUnique({ where: { idempotencyKey: key } }); return p ? payoutFrom(p) : null; }
  async insertPayout(p: PayoutRec) { await uniq("idempotencyKey", this.db.payout.create({ data: p })); }
  async transitionPayout(id: string, from: PayoutStatus, to: PayoutStatus, patch?: Partial<Pick<PayoutRec, "signature" | "error" | "attempts">>) {
    const r = await this.db.payout.updateMany({ where: { id, status: from }, data: { ...patch, status: to, updatedAt: new Date() } });
    if (r.count !== 1) return null;
    const p = await this.db.payout.findUnique({ where: { id } });
    return p ? payoutFrom(p) : null;
  }
  async listPayouts(opts?: { wallet?: string; status?: PayoutStatus[] }) {
    return (await this.db.payout.findMany({
      where: { ...(opts?.wallet ? { wallet: opts.wallet } : {}), ...(opts?.status ? { status: { in: opts.status } } : {}) },
      orderBy: { createdAt: "desc" },
    })).map(payoutFrom);
  }
  async insertAccrual(a: AccrualRec) {
    try { await this.db.rewardAccrual.create({ data: a }); return true; } catch (e) { if (isUnique(e)) return false; throw e; }
  }
  async sumAccruals(wallet: string) { return (await this.db.rewardAccrual.aggregate({ where: { wallet }, _sum: { lamports: true } }))._sum.lamports ?? 0n; }
  async sumAllAccruals() { return (await this.db.rewardAccrual.aggregate({ _sum: { lamports: true } }))._sum.lamports ?? 0n; }

  async getCursor(id: string): Promise<CursorRec | null> { return this.db.chainCursor.findUnique({ where: { id } }); }
  async setCursor(c: CursorRec) { await this.db.chainCursor.upsert({ where: { id: c.id }, create: c, update: c }); }
  async markSignatureProcessed(sig: string, slot: number) {
    try { await this.db.processedSignature.create({ data: { signature: sig, slot, processedAt: new Date() } }); return true; } catch (e) { if (isUnique(e)) return false; throw e; }
  }

  async hasProcessedSignature(sig: string) { return (await this.db.processedSignature.findUnique({ where: { signature: sig } })) !== null; }

  async getAdminConfig(): Promise<AdminConfigData | null> {
    const r = await this.db.adminConfig.findUnique({ where: { id: "singleton" } });
    return r ? adminZ.parse(r.data) : null;
  }
  async setAdminConfig(d: AdminConfigData) {
    await this.db.adminConfig.upsert({ where: { id: "singleton" }, create: { id: "singleton", data: toJson(d) }, update: { data: toJson(d) } });
  }
  async insertNonce(n: NonceRec) { await this.db.nonce.create({ data: n }); }
  async consumeNonce(nonce: string, now: Date): Promise<NonceRec | null> {
    const r = await this.db.nonce.updateMany({ where: { nonce, used: false, expiresAt: { gte: now } }, data: { used: true } });
    if (r.count !== 1) return null;
    return this.db.nonce.findUnique({ where: { nonce } });
  }
  async addKnownWallet(wallet: string) {
    await this.db.knownWallet.upsert({ where: { wallet }, create: { wallet, firstSeen: new Date() }, update: {} });
  }
  async listKnownWallets() { return (await this.db.knownWallet.findMany({ select: { wallet: true } })).map((w) => w.wallet); }
}
