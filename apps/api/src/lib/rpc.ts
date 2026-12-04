import { Connection, PublicKey, type Commitment } from "@solana/web3.js";

/** RPC with ordered fallbacks (SOLANA_RPC_URL -> Helius -> public). */
export class Rpc {
  private conns: Connection[];
  constructor(public readonly urls: string[], commitment: Commitment = "confirmed") {
    this.conns = urls.map((u) => new Connection(u, { commitment, disableRetryOnRateLimit: true }));
  }
  /** first configured connection (used by the Anchor Program provider) */
  get primary(): Connection {
    const c = this.conns[0];
    if (!c) throw new Error("no RPC configured");
    return c;
  }
  async call<T>(fn: (c: Connection) => Promise<T>): Promise<T> {
    let last: unknown;
    for (const c of this.conns) {
      try { return await fn(c); } catch (e) { last = e; }
    }
    throw last instanceof Error ? last : new Error("all RPC endpoints failed");
  }
  async getBalance(addr: string): Promise<bigint> {
    return BigInt(await this.call((c) => c.getBalance(new PublicKey(addr), "finalized")));
  }
  /** true only if every signature is finalized without error */
  async allFinalized(sigs: string[]): Promise<boolean> {
    const r = await this.call((c) => c.getSignatureStatuses(sigs, { searchTransactionHistory: true }));
    return r.value.every((s) => s !== null && s.err === null && s.confirmationStatus === "finalized");
  }
  /** $QUBIT balance (base units) held by owner across token accounts of mint */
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
}
