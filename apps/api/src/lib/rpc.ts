import { Connection, PublicKey, type Commitment, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { scrub } from "./logger.js";

export interface SigInfo { signature: string; slot: number; err: unknown; blockTime: number | null }
export interface SigStatus { err: unknown; confirmationStatus: string | null }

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
