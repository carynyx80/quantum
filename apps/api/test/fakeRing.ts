import { randomBytes } from "node:crypto";
import bs58 from "bs58";
import type { BuiltTx, PrivacyBackend, ShieldedEvent } from "../src/services/privacy.js";
import { RING_SOL } from "../src/services/privacy.js";

const RING_MARK = Buffer.from("FAKE-RING-TX:");
export const isRingRaw = (raw: Uint8Array): boolean => Buffer.from(raw).subarray(0, RING_MARK.length).equals(RING_MARK);
export const ringRawSig = (raw: Uint8Array): string => Buffer.from(raw).subarray(RING_MARK.length).toString("utf8");
const ringRaw = (sig: string): Uint8Array => Buffer.concat([RING_MARK, Buffer.from(sig, "utf8")]);

/**
 * In-memory stand-in for the Helius privacy ring (PrivacyBackend). Holds the registry, the company's decrypted
 * shielded history per signature, and the company shielded balances. Company transfers/deposits are "built" as
 * marker bytes that FakeChain.sendRaw recognises.
 */
export class FakeRing implements PrivacyBackend {
  readonly kind = "fake" as const;
  registry = new Map<string, string>();
  events = new Map<string, ShieldedEvent[]>();
  balances = new Map<string, bigint>();
  transfers: { signature: string; recipient: string; asset: string; amount: bigint }[] = [];
  deposits: { signature: string; asset: string; amount: bigint }[] = [];
  registrations: string[] = [];
  companyRegistered = true;
  /** called when a deposit moves public custody into the ring (FakeChain adjusts public balances) */
  onDeposit: (asset: string, amount: bigint) => void = () => undefined;
  constructor(readonly companyShieldedAddress: string) {}

  register(wallet: string): void { this.registry.set(wallet, `vk:${wallet}`); }
  vk(wallet: string): string { return `vk:${wallet}`; }
  credit(asset: string, amount: bigint): void { this.balances.set(asset, (this.balances.get(asset) ?? 0n) + amount); }

  async registeredViewingKey(owner: string) { return this.registry.get(owner) ?? null; }
  async eventsBySignature(signature: string) { return this.events.get(signature) ?? []; }
  async companyHistory() { return [...this.events.values()].flat(); }
  async companyBalances() { return new Map(this.balances); }
  async buildCompanyRegistration() {
    if (this.companyRegistered) return [];
    return [async (): Promise<BuiltTx> => { const s = bs58.encode(randomBytes(64)); this.registrations.push(s); this.companyRegistered = true; return { raw: ringRaw(s), signature: s, lastValidBlockHeight: 100 }; }];
  }
  async buildTransfer(p: { recipient: string; asset: string; amount: bigint }): Promise<BuiltTx> {
    if (!this.registry.has(p.recipient)) throw new Error("WALLET_RECIPIENT_NOT_REGISTERED");
    const bal = this.balances.get(p.asset) ?? 0n;
    if (bal < p.amount) throw new Error(`WALLET_INSUFFICIENT_BALANCE ${bal} < ${p.amount}`);
    this.balances.set(p.asset, bal - p.amount);
    const signature = bs58.encode(randomBytes(64));
    this.transfers.push({ signature, recipient: p.recipient, asset: p.asset, amount: p.amount });
    return { raw: ringRaw(signature), signature, lastValidBlockHeight: 100 };
  }
  async buildDeposit(p: { asset: string; amount: bigint }): Promise<BuiltTx> {
    this.credit(p.asset, p.amount);
    this.onDeposit(p.asset, p.amount);
    const signature = bs58.encode(randomBytes(64));
    this.deposits.push({ signature, asset: p.asset, amount: p.amount });
    return { raw: ringRaw(signature), signature, lastValidBlockHeight: 100 };
  }
}
export { RING_SOL };
