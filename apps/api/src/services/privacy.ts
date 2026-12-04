/**
 * Helius Solana Privacy Rings (spec: packages/shared/src/privacy.ts). Every QUBIT payment INTO the company and
 * every payout OUT of it is a confidential transfer inside the default ring. No public fallback.
 *
 * Company shielded identity: `ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(companySeed))`.
 * In SDK 0.9.0-alpha that constructor IS the documented derivation: the signing key signs the Solana
 * off-chain-message-v0 envelope of PRIVACY_DERIVE_MESSAGE ("TSPP/derive/v1"); the 64-byte signature is the
 * seed; HKDF-SHA256 extract + expand ("TSPP/nf_key/ed25519/v1", "TSPP/view_key/ed25519/x25519/v1") give the
 * nullifier + viewing keys. `selfCheckDerivation` re-derives the viewing key from an explicit envelope signature
 * (ViewingKey.fromDerivationSeed) at boot and refuses to start privacy if they differ. The shielded signing key
 * is the company's Solana key, so `companyShieldedAddress` == COMPANY_WALLET_ADDRESS.
 *
 * Everything that talks to Helius / the SDK sits behind `PrivacyBackend` so tests stub it (FakeRing).
 * Backends only BUILD transactions; the single-flight TxSender signs (company key), sends and finalizes them.
 */
import { getTransactionEncoder, type Transaction } from "@solana/kit";
import bs58 from "bs58";
import { PRIVACY_PROGRAM_ID, PRIVACY_REGISTRY_PROGRAM_ID, type PrivacyConfig } from "@qubit/shared";
import { heliusRpcUrl, type AppConfig } from "../config.js";
import type { Ctx } from "../context.js";
import { scrub } from "../lib/logger.js";
import { Mutex } from "../lib/mutex.js";
import { HttpError } from "../lib/util.js";
import { companyIdentity, signBytesWithCompany, withCompanySeed } from "../wallet/company.js";
import { ata, companyKey, pk } from "./solana.js";

/** asset id used by the ring for native SOL (SDK SOL_MINT) */
export const RING_SOL = "11111111111111111111111111111111";
export const ringAsset = (asset: "sol" | "token", mint: string | null): string => (asset === "sol" ? RING_SOL : mint ?? "");

/** one decrypted history row of the COMPANY shielded wallet */
export interface ShieldedEvent {
  signature: string;
  slot: number;
  kind: string; // deposit | privateTransfer | ringEntry | publicWithdrawal | split | merge
  direction: "inbound" | "outbound" | "selfTransfer";
  /** RING_SOL or the SPL mint */
  asset: string;
  amount: bigint;
  /** hex viewing-key index (SDK viewingKeyIndex) of the counterparty; null when the ring does not reveal one */
  counterpartyViewingKey: string | null;
}

/** a built + company-signed wire transaction */
export interface BuiltTx { raw: Uint8Array; signature: string; lastValidBlockHeight: number | null }

export interface PrivacyBackend {
  readonly kind: "helius" | "fake";
  readonly companyShieldedAddress: string;
  /** hex viewing-key index of `owner`'s registry record, null = not registered */
  registeredViewingKey(owner: string): Promise<string | null>;
  /** company-decrypted rows of the shielded events in `signature` (requires the indexer at >= slot); [] = no shielded event */
  eventsBySignature(signature: string, slot: number): Promise<ShieldedEvent[]>;
  /** full company history (synced incrementally) — used by the inbound scanner */
  companyHistory(): Promise<ShieldedEvent[]>;
  /** company spendable shielded balance per asset (RING_SOL / mint) */
  companyBalances(): Promise<Map<string, bigint>>;
  /** registration (+ merge opt-in) txs still needed for the company private wallet; [] when done */
  buildCompanyRegistration(): Promise<(() => Promise<BuiltTx>)[]>;
  /** confidential transfer company -> registered `recipient`. releaseStale: previous attempt expired unseen. */
  buildTransfer(p: { recipient: string; asset: string; amount: bigint; releaseStale: boolean }): Promise<BuiltTx>;
  /** deposit from the company's PUBLIC balance (SOL or its ATA) into its shielded balance (creates the mint's ring interface if missing) */
  buildDeposit(p: { asset: string; amount: bigint; tokenAccount?: string }): Promise<BuiltTx>;
}

/** runtime privacy state (ctx.privacy) */
export class PrivacyService {
  companyRegistered: boolean | null = null;
  registrationError: string | null = null;
  constructor(readonly mode: "paper" | "live", readonly backend: PrivacyBackend | null, readonly unavailableReason: string | null, private companyWallet: string) {}
  get available(): boolean { return this.mode === "paper" || (this.backend !== null && this.unavailableReason === null); }
  get companyShieldedAddress(): string | null { return this.mode === "paper" ? this.companyWallet : this.backend?.companyShieldedAddress ?? null; }
  /** live backend or 503 privacy_unavailable */
  require(): PrivacyBackend {
    if (!this.backend || this.unavailableReason) throw new HttpError(503, "privacy_unavailable", `private payments unavailable: ${this.unavailableReason ?? "not initialized"}`);
    return this.backend;
  }
  /** intake: the company must be able to RECEIVE (registered) */
  requireReceiving(): PrivacyBackend {
    const b = this.require();
    if (this.companyRegistered === false) throw new HttpError(503, "privacy_unavailable", `private payments unavailable: company private wallet not registered yet${this.registrationError ? ` (${this.registrationError})` : ""}`);
    return b;
  }
}

export function privacyConfig(ctx: Ctx): PrivacyConfig {
  const p = ctx.privacy;
  return {
    enabled: p.available, required: true, ring: "default", programId: PRIVACY_PROGRAM_ID, registryProgramId: PRIVACY_REGISTRY_PROGRAM_ID,
    companyShieldedAddress: p.companyShieldedAddress, rpcProxyPath: "/v1/privacy",
    unavailableReason: ctx.config.mode === "paper" ? null : p.unavailableReason ?? (p.backend ? null : "privacy not initialized"),
  };
}

/**
 * Documented derivation, computed independently of the SDK constructor: the wallet's PLAIN Ed25519 signature
 * (here via tweetnacl, i.e. what a browser wallet's signMessage returns) over the off-chain envelope
 * `ed25519DerivationMessage(pubkey32)` seeds ViewingKey.fromDerivationSeed. (SigningKey.sign deliberately refuses
 * derivation envelopes, so the signature must come from the raw key.) True iff it matches `keypair`.
 */
export function selfCheckDerivation(
  sdk: { ViewingKey: { fromDerivationSeed(seed: Uint8Array): { publicKey(): { equals(o: unknown): boolean }; destroy(): void } } },
  keypairMod: { ed25519DerivationMessage(pub: Uint8Array): Uint8Array },
  keypair: { viewingPublicKey(): unknown },
  pubkey32: Uint8Array,
  sign: (message: Uint8Array) => Uint8Array,
): boolean {
  const sig = sign(keypairMod.ed25519DerivationMessage(pubkey32 as never));
  try {
    const vk = sdk.ViewingKey.fromDerivationSeed(sig as never);
    try { return vk.publicKey().equals(keypair.viewingPublicKey()); } finally { vk.destroy(); }
  } finally { sig.fill(0); }
}

/** Build ctx.privacy. Paper: simulated ring. Live: Helius backend, or unavailableReason (reads keep working). */
export async function initPrivacy(config: AppConfig, injected?: PrivacyBackend | null): Promise<PrivacyService> {
  const company = config.companyWalletAddress;
  if (config.mode === "paper") return new PrivacyService("paper", null, null, company);
  if (injected) return new PrivacyService("live", injected, null, company);
  if (!config.heliusApiKey) return new PrivacyService("live", null, "HELIUS_API_KEY not configured", company);
  const id = companyIdentity(company);
  if (!id.ok) return new PrivacyService("live", null, `company private wallet unavailable: ${id.reason}`, company);
  try {
    const backend = await createHeliusBackend(config);
    return new PrivacyService("live", backend, null, company);
  } catch (e) {
    const msg = scrubKey(e instanceof Error ? e.message : String(e), config);
    return new PrivacyService("live", null, `privacy SDK init failed: ${msg.slice(0, 200)}`, company);
  }
}

export const scrubKey = (s: string, config: AppConfig): string => {
  let out = scrub(s);
  if (config.heliusApiKey) out = out.split(config.heliusApiKey).join("[REDACTED]");
  return out.replace(/api-key=[^&\s"']+/g, "api-key=***");
};

/** sign every required signature slot that belongs to the company; refuses if another signer is missing */
export function signAndEncode(tx: Transaction, company: string): BuiltTx {
  const sigs: Record<string, Uint8Array | null> = { ...(tx.signatures as Record<string, Uint8Array | null>) };
  if (!(company in sigs)) throw new Error("company is not a signer of the built transaction");
  sigs[company] = signBytesWithCompany(Uint8Array.from(tx.messageBytes as unknown as Uint8Array));
  for (const [k, v] of Object.entries(sigs)) if (!v) throw new Error(`built transaction needs a signature from ${k}`);
  const signed = { ...tx, signatures: sigs } as unknown as Transaction;
  const raw = Uint8Array.from(getTransactionEncoder().encode(signed) as unknown as Uint8Array);
  const feePayer = Object.keys(sigs)[0]!;
  const lvb = (tx as unknown as { lifetimeConstraint?: { lastValidBlockHeight?: bigint } }).lifetimeConstraint?.lastValidBlockHeight;
  return { raw, signature: bs58.encode(sigs[feePayer]!), lastValidBlockHeight: lvb === undefined ? null : Number(lvb) };
}

// ---------------------------------------------------------------- Helius backend (SDK)
/** SDK surface used here, typed loosely: the package is alpha and loaded lazily so paper mode / tests never touch it. */
type Sdk = typeof import("@heliuslabs/spr");

async function createHeliusBackend(config: AppConfig): Promise<PrivacyBackend> {
  const sdk: Sdk = await import("@heliuslabs/spr");
  const clientMod = await import("@heliuslabs/spr/client");
  const walletMod = await import("@heliuslabs/spr/wallet");
  const keypairMod = await import("@heliuslabs/spr/keypair");
  const url = heliusRpcUrl(config);
  if (!url) throw new Error("HELIUS_API_KEY not configured");
  const company = config.companyWalletAddress;
  const client = await sdk.createSprClient({
    solanaRpcUrl: url,
    proverTee: clientMod.SignedTeePolicy.forNetwork(config.cluster === "devnet" ? "devnet" : "mainnet"),
    commitment: "finalized",
  });
  const keypair = withCompanySeed((seed) => sdk.ShieldedKeypair.fromKeypair(sdk.SigningKey.fromEd25519Bytes(seed as never)));
  // self-check: the SDK constructor must equal the documented envelope-signature derivation
  if (!selfCheckDerivation(sdk, keypairMod, keypair, bs58.decode(company), signBytesWithCompany)) throw new Error("shielded key derivation self-check failed");
  const address = keypair.shieldedAddress();
  if (String(address.solanaAddress()) !== company) throw new Error("company shielded address does not match COMPANY_WALLET_ADDRESS");

  const shieldedKeys = sdk.LocalShieldedKeys.fromKeypair(keypair);
  const proofKeys = sdk.LocalKeys.fromKeypair(keypair, client.proofService);
  const wallet = new sdk.Wallet({ identity: address });
  const walletLock = new Mutex();
  const vkIndex = (k: unknown) => walletMod.viewingKeyIndex(k as Uint8Array);
  const addr = (s: string) => s as never;

  const sync = async () => { await sdk.syncWallet({ wallet, keys: shieldedKeys, client }); };
  const rowsOf = (w: InstanceType<Sdk["Wallet"]>): ShieldedEvent[] => w.privateTransactions().map((r) => ({
    signature: String(r.id.signature), slot: Number(r.id.slot), kind: r.kind, direction: r.direction, asset: String(r.asset), amount: r.amount,
    counterpartyViewingKey: r.counterpartyViewingPublicKey ? vkIndex(r.counterpartyViewingPublicKey) : null,
  }));

  return {
    kind: "helius",
    companyShieldedAddress: company,
    async registeredViewingKey(owner) {
      const rec = await walletMod.fetchUserRecord({ rpc: client, owner: addr(owner) });
      return rec ? vkIndex(rec.viewingPublicKey) : null;
    },
    async eventsBySignature(signature, slot) {
      const resp = await client.getShieldedTransactionsBySignature(signature as never, clientMod.atSlot(BigInt(slot)));
      const txs = resp.transactions.map((t) => t.transaction);
      if (txs.length === 0) return [];
      const decrypt = async (registry?: InstanceType<typeof import("@heliuslabs/spr/transaction").AssetRegistry>) => {
        const w = new sdk.Wallet({ identity: address, ...(registry ? { registry } : {}) });
        const report = await (await import("@heliuslabs/spr/transaction")).decryptTransactions({ wallet: w, keys: shieldedKeys, transactions: txs });
        return { w, report };
      };
      let { w, report } = await decrypt(wallet.registry.clone());
      if (report.unknownAssetIds.length || report.unknownAssetFields.length) {
        await walletMod.backfillAssetRegistry(w, client);
        ({ w, report } = await decrypt(w.registry.clone()));
      }
      return rowsOf(w).filter((r) => r.signature === signature);
    },
    async companyHistory() { return walletLock.run(async () => { await sync(); return rowsOf(wallet); }); },
    async companyBalances() {
      return walletLock.run(async () => {
        await sync();
        return new Map(wallet.balances(true).map((b) => [String(b.mint), b.amount] as const));
      });
    },
    async buildCompanyRegistration() {
      const out: (() => Promise<BuiltTx>)[] = [];
      const rec = await walletMod.fetchUserRecord({ rpc: client, owner: addr(company) });
      if (!rec) out.push(async () => {
        const tx = await walletMod.buildRegistrationTransaction({ client, owner: addr(company), address, payer: addr(company) });
        if (!tx) throw new Error("registration no longer needed");
        return signAndEncode(tx, company);
      });
      if (!rec || rec.mergeEncryption !== sdk.MergeEncryptionScheme.PoseidonCtrV1) out.push(async () => signAndEncode(
        await walletMod.buildSetMergeEncryptionTransaction({ client, owner: addr(company), scheme: sdk.MergeEncryptionScheme.PoseidonCtrV1 }), company));
      return out;
    },
    async buildTransfer(p) {
      return walletLock.run(async () => {
        if (p.releaseStale) {
          // the previous attempt's blockhash expired with its signature unseen: its UTXO reservation is stale
          const w = wallet as unknown as { _activeReservations?(now: bigint): { id: string }[]; _releaseReservation?(id: string): void };
          for (const r of w._activeReservations?.(BigInt(Date.now())) ?? []) w._releaseReservation?.(r.id);
        }
        await sync();
        const tx = await sdk.buildTransferTransaction({
          client, wallet, keys: proofKeys, feePayer: addr(company), recipient: addr(p.recipient), asset: addr(p.asset), amount: p.amount,
        });
        return signAndEncode(tx, company);
      });
    },
    async buildDeposit(p) {
      const tx = await sdk.buildDepositTransaction({
        client, feePayer: addr(company), depositor: addr(company), recipient: address, asset: addr(p.asset), amount: p.amount,
        ...(p.tokenAccount ? { splTokenAccount: addr(p.tokenAccount) } : {}), createSplInterface: true,
      });
      return signAndEncode(tx, company);
    },
  };
}

// ---------------------------------------------------------------- payment verification
export type ConfidentialVerification =
  | { ok: true; slot: number; blockTime: number | null }
  | { ok: false; transient: boolean; reason: string };

/**
 * Verify a user's confidential payment for an intent (pure read):
 *  - the Solana tx is FINALIZED, succeeded, and its fee payer is the intent wallet with a valid signature
 *  - company-decrypted shielded events of that signature contain EXACTLY ONE inbound private transfer of
 *    `payAmount` of the right asset (SOL or the coin mint); the intent wallet must be registered (registry PDA) and,
 *    when the decrypted row discloses the counterparty viewing key, it must equal that registered key.
 *    Uniqueness of the signature is enforced by the caller (DB).
 */
export async function verifyConfidentialPayment(
  ctx: Ctx, r: { wallet: string; payAmount: bigint; payAsset: "sol" | "token"; mint: string | null }, signature: string,
): Promise<ConfidentialVerification> {
  const backend = ctx.privacy.require();
  let tx: Awaited<ReturnType<Ctx["rpc"]["getTxInfo"]>>;
  try { tx = await ctx.rpc.getTxInfo(signature); } catch { return { ok: false, transient: true, reason: "RPC unavailable" }; }
  if (!tx) return { ok: false, transient: true, reason: "transaction not found at finalized commitment (yet)" };
  if (tx.err) return { ok: false, transient: false, reason: "transaction failed on-chain" };
  if (tx.feePayer !== r.wallet || !tx.feePayerSigned) return { ok: false, transient: false, reason: "fee payer / signer is not the intent wallet" };
  const asset = ringAsset(r.payAsset, r.mint);
  if (!asset) return { ok: false, transient: false, reason: "intent has no mint" };
  let events: ShieldedEvent[];
  let userKey: string | null;
  try {
    events = await backend.eventsBySignature(signature, tx.slot);
    userKey = await backend.registeredViewingKey(r.wallet);
  } catch (e) {
    ctx.log.warn({ signature, err: scrubKey(e instanceof Error ? e.message : "error", ctx.config) }, "privacy: shielded lookup failed");
    return { ok: false, transient: true, reason: "privacy indexer unavailable or behind; retry" };
  }
  if (!userKey) return { ok: false, transient: false, reason: "paying wallet has no registered private wallet" };
  if (events.length === 0) return { ok: false, transient: false, reason: "no confidential transfer to the company in this transaction" };
  const inbound = events.filter((e) => e.direction === "inbound" && e.kind === "privateTransfer");
  if (inbound.length === 0) return { ok: false, transient: false, reason: "no INBOUND confidential transfer to the company in this transaction" };
  if (inbound.length !== 1) return { ok: false, transient: false, reason: "expected exactly one inbound confidential transfer" };
  const e = inbound[0]!;
  if (e.asset !== asset) return { ok: false, transient: false, reason: `wrong asset: expected ${r.payAsset === "sol" ? "SOL" : asset}` };
  if (e.amount !== r.payAmount) return { ok: false, transient: false, reason: `amount mismatch: expected ${r.payAmount}` };
  // SDK 0.9.0-alpha only reports counterpartyViewingPublicKey on OUTBOUND rows (received outputs do not disclose the
  // sender). When the ring reports it, it must equal the payer's registered key; when it does not, sender binding
  // rests on the verified fee-payer signature above (the default transfer also requires the input owner's signature).
  if (e.counterpartyViewingKey !== null && e.counterpartyViewingKey !== userKey) return { ok: false, transient: false, reason: "sender viewing key does not match the paying wallet's registered private wallet" };
  return { ok: true, slot: tx.slot, blockTime: tx.blockTime };
}

// ---------------------------------------------------------------- company-side ring operations
/**
 * Boot (live): make sure the company private wallet is registered (+ merge encryption opted in), each tx through
 * the single-flight sender. Sets ctx.privacy.companyRegistered. Safe to call repeatedly.
 */
export async function ensureCompanyRegistered(ctx: Ctx): Promise<boolean> {
  if (ctx.config.mode !== "live" || !ctx.privacy.available) return false;
  const backend = ctx.privacy.require();
  try {
    const steps = await backend.buildCompanyRegistration();
    for (const [i, build] of steps.entries()) await ctx.txSender.sendBuilt(`privacy-register:${i}`, () => build());
    ctx.privacy.companyRegistered = true;
    ctx.privacy.registrationError = null;
    return true;
  } catch (e) {
    ctx.privacy.registrationError = scrubKey(e instanceof Error ? e.message : "unknown", ctx.config).slice(0, 300);
    ctx.alert(`company private wallet registration failed: ${ctx.privacy.registrationError}`);
    return false;
  }
}

class NothingToShield extends Error {}

/**
 * After a coin's mint is created and its authorities revoked: DEPOSIT the custodied supply from the company ATA into
 * the company shielded balance (the SDK prepends the permissionless SPL-interface creation when the mint has none),
 * so token payouts move privately. Balance-driven and idempotent (an empty ATA = done). Returns the signature or null.
 */
export async function shieldCustody(ctx: Ctx, mint: string): Promise<string | null> {
  if (ctx.config.mode !== "live") return null;
  const backend = ctx.privacy.require();
  const company = ctx.config.companyWalletAddress;
  const tokenAccount = ata(pk(mint, "mint"), companyKey(ctx)).toBase58();
  try {
    return await ctx.txSender.sendBuilt(`shield:${mint}`, async () => {
      const pub = await ctx.rpc.tokenBalance(company, mint); // read inside the lane: nothing else moves it meanwhile
      if (pub === 0n) throw new NothingToShield();
      return backend.buildDeposit({ asset: mint, amount: pub, tokenAccount });
    });
  } catch (e) {
    if (e instanceof NothingToShield) return null;
    throw e;
  }
}
