import { ComputeBudgetProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import type { Ctx } from "../context.js";
import { Mutex } from "../lib/mutex.js";
import { paperSig } from "../lib/util.js";
import type { PayoutRec } from "../store/types.js";
import { signWithCompany } from "../wallet/company.js";
import { effective, liveMoneyStatus } from "./guards.js";
import { A, cr, dr, post } from "./ledger.js";
import { ringAsset, type BuiltTx, type PrivacyBackend } from "./privacy.js";
import { BASE_FEE_PER_SIGNATURE, COMPANY_CU_LIMIT, COMPANY_PRIORITY_MICROLAMPORTS, ata, companyKey, pk } from "./solana.js";

/** builds a fresh, company-signed tx for attempt n (n > 1: the previous attempt expired unseen) */
export type TxBuilder = (attempt: number) => Promise<BuiltTx>;

export interface TxSenderHealth {
  mode: "paper" | "live";
  inFlight: string | null;
  queued: number;
  sent: number;
  failed: number;
  lastSignature: string | null;
  lastError: string | null;
  lastSentAt: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Single-flight transaction sender: exactly ONE company-wallet transaction in flight at a time
 * (payouts AND launch/collapse mint steps AND privacy-ring deposits/registration share one mutex;
 * reconciliation snapshots take it too). Live payouts are CONFIDENTIAL TRANSFERS from the company shielded
 * address to the recipient's registered private wallet (proved via the Helius prover); a recipient without a
 * registered private wallet parks the payout as `awaiting_registration` (released by releaseAwaitingRegistration).
 * Live: priority fee, fresh blockhash per attempt, retries ONLY after the previous blockhash has
 * expired with the previous signature unseen (so it can never land later), and success is reported
 * only once the signature is FINALIZED. Payouts are marked paid only after finalization.
 */
export class TxSender {
  private mutex = new Mutex();
  private queuedIds = new Set<string>();
  private h: TxSenderHealth;
  private maxAttempts: number;
  private pollMs: number;
  constructor(private ctxRef: () => Ctx, opts: { maxAttempts?: number; pollMs?: number } = {}) {
    this.maxAttempts = opts.maxAttempts ?? 4;
    this.pollMs = opts.pollMs ?? 2000;
    this.h = { mode: "paper", inFlight: null, queued: 0, sent: 0, failed: 0, lastSignature: null, lastError: null, lastSentAt: null };
  }

  health(): TxSenderHealth { return { ...this.h, mode: this.ctxRef().config.mode, queued: this.queuedIds.size }; }

  /** run fn while no company transaction is in flight (used by reconciliation snapshots) */
  exclusive<T>(fn: () => Promise<T>): Promise<T> { return this.mutex.run(fn); }

  enqueue(payoutId: string): Promise<void> {
    if (this.queuedIds.has(payoutId)) return Promise.resolve();
    this.queuedIds.add(payoutId);
    const p = this.mutex.run(async () => {
      this.h.inFlight = payoutId;
      try { await this.process(payoutId); } finally { this.h.inFlight = null; this.queuedIds.delete(payoutId); }
    });
    this.ctxRef().track(p);
    return p;
  }

  /**
   * Send a company-signed transaction (launch / collapse mint steps) through the single-flight lane.
   * Resolves with the FINALIZED signature. Paper: deterministic paper signature, nothing sent.
   */
  sendCompany(label: string, ixs: TransactionInstruction[]): Promise<string> {
    return this.sendBuilt(label, () => this.legacyBuilder(this.ctxRef(), ixs));
  }

  /**
   * Send a pre-built company-signed transaction (privacy-ring deposit / registration) through the single-flight
   * lane; resolves with the FINALIZED signature. Paper: deterministic paper signature, nothing sent.
   */
  sendBuilt(label: string, build: TxBuilder, intendedSolOut = 0n): Promise<string> {
    return this.mutex.run(async () => {
      const ctx = this.ctxRef();
      if (ctx.config.mode === "paper") return paperSig("company", label);
      const st = liveMoneyStatus(ctx);
      if (!st.ok && !(label.startsWith("privacy-register") && ctx.privacy.available)) throw new Error(`live-money operation refused: ${st.reason}`);
      this.h.inFlight = label;
      try {
        const sig = await this.sendFinalized(ctx, build);
        await this.bookNetworkCost(ctx, sig, intendedSolOut);
        this.h.sent++; this.h.lastSignature = sig; this.h.lastSentAt = new Date().toISOString();
        return sig;
      } catch (e) {
        this.h.failed++; this.h.lastError = e instanceof Error ? e.message.slice(0, 500) : "unknown";
        throw e;
      } finally { this.h.inFlight = null; }
    });
  }

  private legacyBuilder(ctx: Ctx, ixs: TransactionInstruction[]): Promise<BuiltTx> {
    return (async () => {
      const { blockhash, lastValidBlockHeight } = await ctx.rpc.latestBlockhash();
      const tx = new Transaction({ feePayer: companyKey(ctx), blockhash, lastValidBlockHeight })
        .add(ComputeBudgetProgram.setComputeUnitLimit({ units: COMPANY_CU_LIMIT }))
        .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: COMPANY_PRIORITY_MICROLAMPORTS }))
        .add(...ixs);
      signWithCompany(tx);
      return { raw: tx.serialize(), signature: bs58.encode(tx.signature!), lastValidBlockHeight };
    })();
  }

  /** live: make sure the company shielded balance covers `amount` of `asset`, depositing the shortfall from public custody */
  private async topUpShielded(ctx: Ctx, backend: PrivacyBackend, p: PayoutRec): Promise<void> {
    const asset = ringAsset(p.asset, p.mint);
    const bal = (await backend.companyBalances()).get(asset) ?? 0n;
    if (bal >= p.amount) return;
    const short = p.amount - bal;
    let tokenAccount: string | undefined;
    if (p.asset === "token") {
      if (!p.mint) throw new Error("token payout without mint");
      const pub = await ctx.rpc.tokenBalance(ctx.config.companyWalletAddress, p.mint);
      if (pub < short) throw new Error(`insufficient custody for payout: shielded ${bal} + public ${pub} < ${p.amount}`);
      tokenAccount = ata(pk(p.mint, "mint"), companyKey(ctx)).toBase58();
    }
    const sig = await this.sendFinalized(ctx, () => backend.buildDeposit({ asset, amount: short, ...(tokenAccount ? { tokenAccount } : {}) }));
    // a deposit moves company custody public -> shielded (not an expense): only the network cost is booked
    await this.bookNetworkCost(ctx, sig, p.asset === "sol" ? short : 0n);
  }

  private async process(payoutId: string): Promise<void> {
    const ctx = this.ctxRef();
    const pending = await ctx.store.getPayout(payoutId);
    if (!pending || pending.status !== "pending") return;
    // Not allowed to move money right now: leave it PENDING (drained later) — never fail it.
    if ((await effective(ctx)).paused.payouts || (await effective(ctx)).paused.global) return;
    if (ctx.config.mode === "live" && !liveMoneyStatus(ctx).ok) return;
    if (ctx.config.mode === "live") {
      // private payouts need the recipient's registered private wallet; otherwise park it (never fail it)
      let key: string | null;
      try { key = await ctx.privacy.require().registeredViewingKey(pending.wallet); } catch { return; }
      if (!key) {
        await ctx.store.transitionPayout(payoutId, "pending", "awaiting_registration", { error: "recipient has no registered private wallet yet; paid automatically after registration" });
        return;
      }
    }
    // CAS: only one worker can move pending -> sending
    const p = await ctx.store.transitionPayout(payoutId, "pending", "sending", { attempts: pending.attempts + 1 });
    if (!p) return;
    try {
      let signature: string;
      if (ctx.config.mode === "paper") {
        signature = paperSig("payout", p.id);
      } else {
        const backend = ctx.privacy.require();
        await this.topUpShielded(ctx, backend, p);
        const asset = ringAsset(p.asset, p.mint);
        signature = await this.sendFinalized(ctx, (attempt) => backend.buildTransfer({ recipient: p.wallet, asset, amount: p.amount, releaseStale: attempt > 1 }));
      }
      await ctx.store.tx(async (s) => {
        const done = await s.transitionPayout(p.id, "sending", "paid", { signature, error: null });
        if (!done) return;
        if (done.asset === "sol") await post(s, `payout:${done.id}`, [cr(A.payable(done.wallet), done.amount, `payout:${done.kind}`), dr(A.user(done.wallet), done.amount, "received")], ctx.now());
        await afterPaid(s, done, signature);
      });
      // the SOL left the SHIELDED balance; the public wallet only paid the network fee
      if (ctx.config.mode === "live") await this.bookNetworkCost(ctx, signature, 0n);
      this.h.sent++;
      this.h.lastSignature = signature;
      this.h.lastSentAt = new Date().toISOString();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "unknown error";
      // failed payouts are NOT retried automatically (admin review) — prevents double payment
      await ctx.store.transitionPayout(p.id, "sending", "failed", { error: msg.slice(0, 500) });
      this.h.failed++;
      this.h.lastError = msg.slice(0, 500);
      ctx.alert(`payout ${p.id} failed: ${msg.slice(0, 200)}`, { payoutId: p.id });
    }
  }

  /**
   * Network fees + rent the company wallet spent on a tx (balance delta minus the intended SOL out),
   * booked company:ops -> expense:network so reconciliation keeps matching the real wallet balance.
   */
  private async bookNetworkCost(ctx: Ctx, sig: string, intendedSolOut: bigint): Promise<void> {
    let cost = BASE_FEE_PER_SIGNATURE + BigInt(Math.ceil((COMPANY_CU_LIMIT * COMPANY_PRIORITY_MICROLAMPORTS) / 1_000_000));
    try {
      const tx = await ctx.rpc.getTxInfo(sig);
      const idx = tx?.accountKeys.indexOf(ctx.config.companyWalletAddress) ?? -1;
      const pre = idx >= 0 ? tx?.preBalances[idx] : undefined;
      const postB = idx >= 0 ? tx?.postBalances[idx] : undefined;
      if (pre !== undefined && postB !== undefined) cost = BigInt(pre) - BigInt(postB) - intendedSolOut;
    } catch { /* estimate stands; recon tolerance absorbs the difference */ }
    if (cost > 0n) await post(ctx.store, `netcost:${sig}`, [cr(A.ops, cost, "network fees / rent"), dr(A.expense, cost)], ctx.now());
  }

  private async sendFinalized(ctx: Ctx, build: TxBuilder): Promise<string> {
    let prev: { sig: string; lastValid: number } | null = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      if (prev) {
        // never resend while the previous tx could still land
        const s0 = await ctx.rpc.signatureStatus(prev.sig);
        if (s0 && s0.err === null && s0.confirmationStatus === "finalized") return prev.sig;
        if (s0 && s0.err === null) { await sleep(this.pollMs); attempt--; continue; }
        if (s0?.err) throw new Error(`transaction failed: ${JSON.stringify(s0.err)}`);
        const height = await ctx.rpc.blockHeight();
        if (height <= prev.lastValid) { await sleep(this.pollMs); attempt--; continue; }
      }
      const built = await build(attempt);
      // unknown lifetime: assume the longest a blockhash fetched now can live (never retries early)
      const lastValid = built.lastValidBlockHeight ?? (await ctx.rpc.blockHeight()) + 300;
      const sig = await ctx.rpc.sendRaw(built.raw);
      prev = { sig, lastValid };
      // poll until finalized or blockhash expiry
      for (;;) {
        await sleep(this.pollMs);
        const s0 = await ctx.rpc.signatureStatus(sig);
        if (s0?.err) throw new Error(`transaction failed: ${JSON.stringify(s0.err)}`);
        if (s0?.confirmationStatus === "finalized") return sig;
        if (s0) continue; // processed/confirmed: keep waiting for finalized
        const height = await ctx.rpc.blockHeight();
        if (height > lastValid) break; // expired & unseen -> safe to retry with a freshly built tx
      }
    }
    throw new Error("transaction not finalized after retries");
  }
}

/** propagate a paid payout's signature to whatever it settles */
async function afterPaid(s: import("../store/store.js").Store, p: PayoutRec, signature: string): Promise<void> {
  if (!p.ref) return;
  const [kind, id] = [p.ref.slice(0, p.ref.indexOf(":")), p.ref.slice(p.ref.indexOf(":") + 1)];
  if (kind === "intent") {
    const i = await s.getIntent(id);
    if (i && !i.settlementSignatures.includes(signature)) await s.updateIntent(id, { settlementSignatures: [...i.settlementSignatures, signature] });
  } else if (kind === "withdrawal") {
    if (await s.getWithdrawal(id)) await s.updateWithdrawal(id, { signature });
  }
}

/** Scheduler tick: (re)enqueue every pending payout (after restarts, pauses, or recon recovery). */
export async function drainPayouts(ctx: Ctx): Promise<number> {
  const pending = await ctx.store.listPayouts({ status: ["pending"] });
  for (const p of pending) void ctx.txSender.enqueue(p.id);
  return pending.length;
}

/**
 * Release payouts parked as `awaiting_registration` whose recipient has now registered a private wallet
 * (scheduler tick + GET /v1/privacy/status). CAS awaiting_registration -> pending, so each is paid exactly once.
 */
export async function releaseAwaitingRegistration(ctx: Ctx, wallet?: string): Promise<number> {
  if (ctx.config.mode !== "live" || !ctx.privacy.available) return 0;
  const parked = await ctx.store.listPayouts({ status: ["awaiting_registration"], ...(wallet ? { wallet } : {}) });
  const backend = ctx.privacy.require();
  const registered = new Map<string, boolean>();
  let n = 0;
  for (const p of parked) {
    if (!registered.has(p.wallet)) {
      try { registered.set(p.wallet, (await backend.registeredViewingKey(p.wallet)) !== null); } catch { registered.set(p.wallet, false); }
    }
    if (!registered.get(p.wallet)) continue;
    const moved = await ctx.store.transitionPayout(p.id, "awaiting_registration", "pending", { error: null });
    if (moved) { n++; void ctx.txSender.enqueue(p.id); }
  }
  return n;
}
