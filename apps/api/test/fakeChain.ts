import { randomBytes } from "node:crypto";
import { Keypair, PublicKey, SystemProgram, Transaction, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import bs58 from "bs58";
import { MEMO_PROGRAM_ID, TOKEN_TOTAL_SUPPLY, memoForIntent, type Intent } from "@qubit/shared";
import type { Ctx } from "../src/context.js";
import { ata } from "../src/services/solana.js";

export const fakeSig = () => bs58.encode(randomBytes(64));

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
  constructor(public ctx: Ctx, public company: string) {
    const self = this;
    Object.assign(ctx.rpc, {
      async getParsedTransaction(sig: string) { return self.txs.get(sig) ?? null; },
      async latestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }; },
      async sendRaw(raw: Buffer) {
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
      async tokenBalance() { return self.companyTokens; },
      async signaturesForAddress() { return [...self.txs.keys()].reverse().map((signature) => ({ signature, slot: 1, err: null, blockTime: null })); },
    });
  }

  private nowSec() { return Math.floor(this.ctx.now().getTime() / 1000); }

  /** fabricate a finalized SOL payment for an intent */
  pay(intent: Intent, o: PayOpts = {}): string {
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
