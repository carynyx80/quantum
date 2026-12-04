import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import type { Ctx } from "../context.js";
import { Mutex } from "../lib/mutex.js";
import { paperSig } from "../lib/util.js";
import { companyPublicKey, signWithCompany } from "../wallet/company.js";
import { assertLiveMoney } from "./guards.js";
import { bookPayout } from "./rewards.js";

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
 * Single-flight transaction sender: exactly one payout transaction in flight at a time.
 * Live: priority fee (ComputeBudgetProgram), fresh blockhash per attempt, retries ONLY after the
 * previous blockhash has expired with the previous signature unseen (so it can never land later),
 * and the payout is marked paid only after the signature is FINALIZED.
 */
export class TxSender {
  private mutex = new Mutex();
  private queuedIds = new Set<string>();
  private h: TxSenderHealth;
  constructor(private ctxRef: () => Ctx, opts: { maxAttempts?: number; priorityMicroLamports?: number } = {}) {
    this.maxAttempts = opts.maxAttempts ?? 4;
    this.priority = opts.priorityMicroLamports ?? 100_000;
    this.h = { mode: "paper", inFlight: null, queued: 0, sent: 0, failed: 0, lastSignature: null, lastError: null, lastSentAt: null };
  }
  private maxAttempts: number;
  private priority: number;

  health(): TxSenderHealth { return { ...this.h, mode: this.ctxRef().config.mode, queued: this.queuedIds.size }; }

  enqueue(payoutId: string): Promise<void> {
    if (this.queuedIds.has(payoutId)) return Promise.resolve();
    this.queuedIds.add(payoutId);
    return this.mutex.run(async () => {
      this.h.inFlight = payoutId;
      try { await this.process(payoutId); } finally { this.h.inFlight = null; this.queuedIds.delete(payoutId); }
    });
  }

  private async process(payoutId: string): Promise<void> {
    const ctx = this.ctxRef();
    const pending = (await ctx.store.listPayouts({ status: ["pending"] })).find((p) => p.id === payoutId);
    if (!pending) return;
    // CAS: only one worker can move pending -> sending
    const p = await ctx.store.transitionPayout(payoutId, "pending", "sending", { attempts: pending.attempts + 1 });
    if (!p) return;
    try {
      let signature: string;
      if (ctx.config.mode === "paper") {
        signature = paperSig("payout", p.id);
      } else {
        assertLiveMoney(ctx);
        signature = await this.sendLive(ctx, p.wallet, p.lamports);
      }
      await ctx.store.tx(async (s) => {
        const done = await s.transitionPayout(p.id, "sending", "paid", { signature });
        if (done) await bookPayout(ctx, s, done, ctx.now());
      });
      this.h.sent++;
      this.h.lastSignature = signature;
      this.h.lastSentAt = new Date().toISOString();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "unknown error";
      // failed payouts are NOT retried automatically (admin review) — prevents double payment
      await ctx.store.transitionPayout(p.id, "sending", "failed", { error: msg.slice(0, 500) });
      this.h.failed++;
      this.h.lastError = msg.slice(0, 500);
      ctx.log.error({ payoutId: p.id, err: msg }, "payout failed");
    }
  }

  private async sendLive(ctx: Ctx, wallet: string, lamports: bigint): Promise<string> {
    const from = companyPublicKey();
    if (!from) throw new Error("company wallet not configured");
    const to = new PublicKey(wallet);
    let prev: { sig: string; lastValid: number } | null = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      if (prev) {
        // never resend while the previous tx could still land
        const st = await ctx.rpc.call((c) => c.getSignatureStatuses([prev!.sig], { searchTransactionHistory: true }));
        const s0 = st.value[0];
        if (s0 && s0.err === null && s0.confirmationStatus === "finalized") return prev.sig;
        if (s0 && s0.err === null) { await sleep(2000); attempt--; continue; }
        const height = await ctx.rpc.call((c) => c.getBlockHeight("finalized"));
        if (height <= prev.lastValid && !s0) { await sleep(2000); attempt--; continue; }
      }
      const { blockhash, lastValidBlockHeight } = await ctx.rpc.call((c) => c.getLatestBlockhash("finalized"));
      const tx = new Transaction({ feePayer: from, blockhash, lastValidBlockHeight })
        .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 }))
        .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: this.priority }))
        .add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: lamports }));
      signWithCompany(tx);
      const sig = await ctx.rpc.call((c) => c.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 0 }));
      prev = { sig, lastValid: lastValidBlockHeight };
      // poll until finalized or blockhash expiry
      for (;;) {
        await sleep(2000);
        const st = await ctx.rpc.call((c) => c.getSignatureStatuses([sig], { searchTransactionHistory: true }));
        const s0 = st.value[0];
        if (s0?.err) throw new Error(`transaction failed: ${JSON.stringify(s0.err)}`);
        if (s0?.confirmationStatus === "finalized") return sig;
        const height = await ctx.rpc.call((c) => c.getBlockHeight("finalized"));
        if (height > lastValidBlockHeight && !s0) break; // expired & unseen -> safe to retry with fresh blockhash
      }
    }
    throw new Error("payout not finalized after retries");
  }
}
