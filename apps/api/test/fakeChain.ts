import { randomBytes } from "node:crypto";
import { Keypair, PublicKey, SystemProgram, Transaction, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import bs58 from "bs58";
import { MEMO_PROGRAM_ID, TOKEN_TOTAL_SUPPLY, memoForIntent, type Intent } from "@qubit/shared";
import type { Ctx } from "../src/context.js";
import { ata } from "../src/services/solana.js";
import type { TxInfo } from "../src/lib/rpc.js";
import { FakeRing, RING_SOL, isRingRaw, ringRawSig } from "./fakeRing.js";

export const fakeSig = () => bs58.encode(randomBytes(64));

export interface PrivatePayOpts {
  from?: string;          // fee payer / signer (default intent wallet)
  signed?: boolean;       // fee payer signature valid (default true)
  amount?: bigint;        // default intent.payAmount
  asset?: string;         // RING_SOL or mint (default from intent)
  direction?: "inbound" | "outbound" | "selfTransfer";
  kind?: string;          // default privateTransfer
  /** counterparty viewing key disclosed on the decrypted row (default: none, like SDK 0.9.0-alpha inbound rows) */
  counterparty?: string | null;
  failed?: boolean;
  /** not finalized yet: the RPC does not return it */
  pending?: boolean;
  /** no shielded event (a plain public tx) */
  noShieldedEvent?: boolean;
  blockTime?: number;
}

export interface PayOpts {
  from?: string;          // fee payer / signer (default intent wallet)
  to?: string;            // SOL destination (default company)
  amount?: bigint;        // default intent.payAmount
  memo?: string;          // default memoForIntent(intent.id)
  failed?: boolean;
  blockTime?: number;     // unix seconds (default "now" from ctx)
}

/**
 * In-memory stand-in for the Solana RPC (the API's Rpc methods are stubbed).
 * - user payments are fabricated as jsonParsed finalized txs (pay / payTokens)
 * - company txs sent through the TxSender are decoded and recorded (sent[])
 */
export class FakeChain {
  txs = new Map<string, ParsedTransactionWithMeta>();
  sent: { sig: string; tx: Transaction }[] = [];
  revoked = false;
  companySol = 1_000_000_000_000n;
  companyTokens = TOKEN_TOTAL_SUPPLY;
  /** private (v1) txs: only TxInfo is available, like the real RPC */
  ringTxs = new Map<string, TxInfo>();
  ringSent: string[] = [];
  tokenBalances = new Map<string, bigint>();
  constructor(public ctx: Ctx, public company: string, public ring: FakeRing | null = null) {
    const self = this;
    if (ring) ring.onDeposit = (asset, amount) => {
      if (asset === RING_SOL) self.companySol -= amount;
      else self.tokenBalances.set(asset, (self.tokenBalances.get(asset) ?? TOKEN_TOTAL_SUPPLY) - amount);
    };
    Object.assign(ctx.rpc, {
      async getParsedTransaction(sig: string) { return self.txs.get(sig) ?? null; },
      async getTxInfo(sig: string): Promise<TxInfo | null> {
        const r = self.ringTxs.get(sig);
        if (r) return r;
        const t = self.txs.get(sig);
        if (!t || !t.meta) return null;
        const keys = t.transaction.message.accountKeys;
        return {
          slot: t.slot, blockTime: t.blockTime ?? null, err: t.meta.err, feePayer: keys[0]!.pubkey.toBase58(), feePayerSigned: keys[0]!.signer,
          accountKeys: keys.map((k) => k.pubkey.toBase58()), preBalances: t.meta.preBalances, postBalances: t.meta.postBalances,
        };
      },
      async latestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }; },
      async sendRaw(raw: Buffer) {
        if (isRingRaw(raw)) { const sig = ringRawSig(raw); self.ringSent.push(sig); return sig; }
        const tx = Transaction.from(raw);
        const sig = bs58.encode(tx.signature!);
        self.sent.push({ sig, tx });
        // SetAuthority (spl-token ix 6) => authorities revoked
        if (tx.instructions.some((ix) => ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 6)) self.revoked = true;
        return sig;
      },
      async signatureStatus() { return { err: null, confirmationStatus: "finalized" }; },
      async blockHeight() { return 1; },
      async accountExists() { return false; },
      async mintAuthorities() {
        return self.revoked ? { mintAuthority: null, freezeAuthority: null, supply: TOKEN_TOTAL_SUPPLY.toString() } : { mintAuthority: company, freezeAuthority: company, supply: TOKEN_TOTAL_SUPPLY.toString() };
      },
      async getBalance() { return self.companySol; },
      async tokenBalance(_owner: string, mint: string) { return self.ring ? self.tokenBalances.get(mint) ?? TOKEN_TOTAL_SUPPLY : self.companyTokens; },
      async signaturesForAddress() { return [...self.txs.keys()].reverse().map((signature) => ({ signature, slot: 1, err: null, blockTime: null })); },
    });
  }

  private nowSec() { return Math.floor(this.ctx.now().getTime() / 1000); }

  /**
   * fabricate a CONFIDENTIAL payment for an intent: a finalized v1 tx (fee payer = payer) whose company-decrypted
   * shielded events contain one inbound private transfer (unless overridden). Credits the company ring balance.
   */
  pay(intent: Intent, o: PrivatePayOpts = {}): string {
    if (!this.ring) throw new Error("FakeChain.pay needs a FakeRing (use payPublic for public transfers)");
    const sig = fakeSig();
    const from = o.from ?? intent.wallet;
    const mint = (intent as Intent & { mint?: string | null }).mint ?? null;
    const asset = o.asset ?? (intent.payAsset === "sol" ? RING_SOL : mint ?? "");
    const amount = o.amount ?? BigInt(intent.payAmount);
    if (!o.pending) {
      this.ringTxs.set(sig, {
        slot: 2000, blockTime: o.blockTime ?? this.nowSec(), err: o.failed ? { InstructionError: [0, "Custom"] } : null,
        feePayer: from, feePayerSigned: o.signed ?? true, accountKeys: [from], preBalances: [1e10], postBalances: [1e10 - 5000],
      });
    }
    if (!o.noShieldedEvent) {
      const direction = o.direction ?? "inbound";
      this.ring.events.set(sig, [{
        signature: sig, slot: 2000, kind: o.kind ?? "privateTransfer", direction, asset, amount, counterpartyViewingKey: o.counterparty === undefined ? null : o.counterparty,
      }]);
      if (direction === "inbound" && !o.failed) this.ring.credit(asset, amount);
    }
    return sig;
  }

  /** fabricate a finalized PUBLIC SOL transfer + memo (the pre-privacy flow; must never settle an intent) */
  payPublic(intent: Intent, o: PayOpts = {}): string {
    const sig = fakeSig();
    const from = o.from ?? intent.wallet;
    const to = o.to ?? this.company;
    const amount = o.amount ?? BigInt(intent.payAmount);
    const keys = [from, this.company, ...(to !== this.company ? [to] : [])];
    const toIdx = keys.indexOf(to);
    const pre = keys.map(() => 10_000_000_000);
    const post = keys.map((_, i) => (i === 0 ? pre[0]! - Number(amount) - 5000 : i === toIdx ? pre[i]! + Number(amount) : pre[i]!));
    this.txs.set(sig, {
      slot: 1000, blockTime: o.blockTime ?? this.nowSec(),
      meta: { err: o.failed ? { InstructionError: [0, "Custom"] } : null, fee: 5000, preBalances: pre, postBalances: post, preTokenBalances: [], postTokenBalances: [], innerInstructions: [], logMessages: [] },
      transaction: {
        signatures: [sig],
        message: {
          accountKeys: keys.map((k, i) => ({ pubkey: new PublicKey(k), signer: i === 0, writable: true, source: "transaction" as const })),
          recentBlockhash: "x",
          instructions: [
            { programId: SystemProgram.programId, program: "system", parsed: { type: "transfer", info: { source: from, destination: to, lamports: Number(amount) } } },
            { programId: new PublicKey(MEMO_PROGRAM_ID), program: "spl-memo", parsed: o.memo ?? memoForIntent(intent.id) },
          ],
        },
      },
    } as unknown as ParsedTransactionWithMeta);
    return sig;
  }

  /** fabricate a finalized SPL transferChecked payment (sell intent) */
  payTokens(intent: Intent, mint: string, o: { amount?: bigint } = {}): string {
    const sig = fakeSig();
    const amount = o.amount ?? BigInt(intent.payAmount);
    const m = new PublicKey(mint);
    const userAta = ata(m, new PublicKey(intent.wallet)).toBase58();
    const companyAta = ata(m, new PublicKey(this.company)).toBase58();
    const keys = [intent.wallet, userAta, companyAta, mint];
    const tb = (idx: number, owner: string, amt: bigint) => ({ accountIndex: idx, mint, owner, uiTokenAmount: { amount: amt.toString(), decimals: 6, uiAmount: null, uiAmountString: "" } });
    this.txs.set(sig, {
      slot: 1001, blockTime: this.nowSec(),
      meta: {
        err: null, fee: 5000, preBalances: [1e10, 0, 0, 0], postBalances: [1e10 - 5000, 0, 0, 0], innerInstructions: [], logMessages: [],
        preTokenBalances: [tb(1, intent.wallet, amount), tb(2, this.company, 1000n)], postTokenBalances: [tb(1, intent.wallet, 0n), tb(2, this.company, 1000n + amount)],
      },
      transaction: {
        signatures: [sig],
        message: {
          accountKeys: keys.map((k, i) => ({ pubkey: new PublicKey(k), signer: i === 0, writable: true, source: "transaction" as const })),
          recentBlockhash: "x",
          instructions: [
            { programId: TOKEN_PROGRAM_ID, program: "spl-token", parsed: { type: "transferChecked", info: { source: userAta, destination: companyAta, authority: intent.wallet, mint, tokenAmount: { amount: amount.toString(), decimals: 6 } } } },
            { programId: new PublicKey(MEMO_PROGRAM_ID), program: "spl-memo", parsed: memoForIntent(intent.id) },
          ],
        },
      },
    } as unknown as ParsedTransactionWithMeta);
    return sig;
  }
}
