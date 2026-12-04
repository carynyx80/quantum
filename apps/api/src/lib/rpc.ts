import { Connection, PublicKey, type Commitment, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { scrub } from "./logger.js";

export interface SigInfo { signature: string; slot: number; err: unknown; blockTime: number | null }
export interface SigStatus { err: unknown; confirmationStatus: string | null }

/**
 * A FINALIZED transaction of any version (legacy / v0 / v1 — privacy-ring txs are v1, which web3.js's
 * parsed fetch rejects), decoded with @solana/kit. `feePayerSigned` = the fee payer's Ed25519 signature
 * is present AND verifies over the message bytes.
 */
export interface TxInfo {
  slot: number;
  blockTime: number | null;
  err: unknown;
  feePayer: string;
  feePayerSigned: boolean;
  /** static account keys, fee payer first */
  accountKeys: string[];
  preBalances: number[];
  postBalances: number[];
}

/**
 * RPC with ordered fallbacks (SOLANA_RPC_URL -> Helius -> public mainnet-beta).
 * Every chain read/write the API performs goes through a method here, so tests can stub them.
 * Errors are re-thrown with credentials scrubbed (RPC URLs may embed an API key).
 */
export class Rpc {
  private conns: Connection[];
  constructor(public readonly urls: string[], commitment: Commitment = "finalized") {
    this.conns = urls.map((u) => new Connection(u, { commitment, disableRetryOnRateLimit: true }));
  }
  async call<T>(fn: (c: Connection) => Promise<T>): Promise<T> {
    let last: unknown;
    for (const c of this.conns) {
      try { return await fn(c); } catch (e) { last = e; }
    }
    const msg = last instanceof Error ? last.message : "all RPC endpoints failed";
    let clean = scrub(msg);
    for (const u of this.urls) clean = clean.split(u).join("[rpc]");
    throw new Error(clean.replace(/api-key=[^&\s"']+/g, "api-key=***"));
  }
  async getBalance(addr: string): Promise<bigint> {
    return BigInt(await this.call((c) => c.getBalance(new PublicKey(addr), "finalized")));
  }
  /** true only if every signature is finalized without error */
  async allFinalized(sigs: string[]): Promise<boolean> {
    const r = await this.call((c) => c.getSignatureStatuses(sigs, { searchTransactionHistory: true }));
    return r.value.every((s) => s !== null && s.err === null && s.confirmationStatus === "finalized");
  }
  /** token balance (base units) held by owner across token accounts of mint, at finalized */
  async tokenBalance(owner: string, mint: string): Promise<bigint> {
    const r = await this.call((c) => c.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, "finalized"));
    let total = 0n;
    for (const a of r.value) {
      const data: unknown = a.account.data;
      if (data && typeof data === "object" && "parsed" in data) {
        const parsed = (data as { parsed: { info?: { tokenAmount?: { amount?: string } } } }).parsed;
        const amt = parsed.info?.tokenAmount?.amount;
        if (amt && /^\d+$/.test(amt)) total += BigInt(amt);
      }
    }
    return total;
  }
  async latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return this.call((c) => c.getLatestBlockhash("finalized"));
  }
  async sendRaw(raw: Buffer | Uint8Array): Promise<string> {
    return this.call((c) => c.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0, preflightCommitment: "confirmed" }));
  }
  async signatureStatus(sig: string): Promise<SigStatus | null> {
    const r = await this.call((c) => c.getSignatureStatuses([sig], { searchTransactionHistory: true }));
    const s = r.value[0];
    return s ? { err: s.err, confirmationStatus: s.confirmationStatus ?? null } : null;
  }
  async blockHeight(): Promise<number> {
    return this.call((c) => c.getBlockHeight("finalized"));
  }
  /** any-version transaction at FINALIZED, decoded + fee-payer signature verified (null = unknown / not finalized yet) */
  async getTxInfo(sig: string): Promise<TxInfo | null> {
    const res = await this.call(async (c) => {
      const rpcReq = (c as unknown as { _rpcRequest(m: string, a: unknown[]): Promise<{ result?: unknown; error?: { message?: string } }> })._rpcRequest;
      const r = await rpcReq.call(c, "getTransaction", [sig, { commitment: "finalized", encoding: "base64", maxSupportedTransactionVersion: 1 }]);
      if (r.error) throw new Error(r.error.message ?? "getTransaction failed");
      return r.result;
    });
    return decodeTxInfo(res);
  }
  /** jsonParsed transaction at FINALIZED (null = unknown / not finalized yet) */
  async getParsedTransaction(sig: string): Promise<ParsedTransactionWithMeta | null> {
    return this.call((c) => c.getParsedTransaction(sig, { commitment: "finalized", maxSupportedTransactionVersion: 0 }));
  }
  async signaturesForAddress(addr: string, opts: { before?: string; until?: string; limit: number }): Promise<SigInfo[]> {
    const r = await this.call((c) => c.getSignaturesForAddress(new PublicKey(addr), opts, "finalized"));
    return r.map((s) => ({ signature: s.signature, slot: s.slot, err: s.err, blockTime: s.blockTime ?? null }));
  }
  async accountExists(addr: string): Promise<boolean> {
    return (await this.call((c) => c.getAccountInfo(new PublicKey(addr), "finalized"))) !== null;
  }
  /** parsed SPL mint authorities (null = revoked). Throws if the mint does not exist. */
  async mintAuthorities(mint: string): Promise<{ mintAuthority: string | null; freezeAuthority: string | null; supply: string }> {
    const r = await this.call((c) => c.getParsedAccountInfo(new PublicKey(mint), "finalized"));
    const data: unknown = r.value?.data;
    if (!data || typeof data !== "object" || !("parsed" in data)) throw new Error("mint account not found or not parsable");
    const info = (data as { parsed: { info?: { mintAuthority?: string | null; freezeAuthority?: string | null; supply?: string } } }).parsed.info ?? {};
    return { mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null, supply: info.supply ?? "0" };
  }
}

/** decode a getTransaction(encoding: base64) result into TxInfo (exported for tests) */
export function decodeTxInfo(result: unknown): TxInfo | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { slot?: number; blockTime?: number | null; meta?: { err?: unknown; preBalances?: number[]; postBalances?: number[] } | null; transaction?: unknown };
  if (!r.meta || typeof r.slot !== "number") return null;
  const enc = Array.isArray(r.transaction) ? r.transaction[0] : null;
  if (typeof enc !== "string") return null;
  const wire = Buffer.from(enc, "base64");
  const tx = getTransactionDecoder().decode(wire);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as { staticAccounts: string[] };
  const keys = msg.staticAccounts.map(String);
  const feePayer = keys[0] ?? "";
  const sigBytes = (tx.signatures as Record<string, Uint8Array | null>)[feePayer];
  let signed = false;
  try { signed = !!sigBytes && nacl.sign.detached.verify(Uint8Array.from(tx.messageBytes as unknown as Uint8Array), Uint8Array.from(sigBytes), bs58.decode(feePayer)); } catch { signed = false; }
  return {
    slot: r.slot, blockTime: r.blockTime ?? null, err: r.meta.err ?? null, feePayer, feePayerSigned: signed, accountKeys: keys,
    preBalances: r.meta.preBalances ?? [], postBalances: r.meta.postBalances ?? [],
  };
}
