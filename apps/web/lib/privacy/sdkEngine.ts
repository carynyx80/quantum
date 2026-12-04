"use client";
import { API, type Cluster } from "@qubit/shared";
import bs58 from "bs58";
import { API_URL } from "../env";
import type { OpenSessionParams, PrivacyEngine, PrivacyEngineSession, PrivacyProgress, PrivateBalance, RawTxSigner } from "./types";

/**
 * Real Helius Privacy Rings engine (@heliuslabs/spr 0.9.0-alpha), loaded on demand so the SDK + its Poseidon wasm
 * never ship in the initial bundle.
 *
 * Endpoints: the browser only talks to OUR API proxy (no Helius key in the browser):
 *   - Solana JSON-RPC       -> `${API_URL}/v1/privacy/rpc`
 *   - Photon indexer        -> `${API_URL}/v1/privacy/spr/{method}`          (POST JSON-RPC, method == path)
 *   - Prover (TEE, HPKE)    -> `${API_URL}/v1/privacy/spr/attestation`, `/prove/<key>`, `/prove/<key>/status`,
 *                              `/prove/<key>/indexed`, `/proving-keys` (GET+POST, octet-stream bodies, Spr-Tee* headers)
 * Prover requests are end-to-end encrypted to an attested Nitro enclave (SignedTeePolicy, pinned signers), so the
 * proxy only ever sees ciphertext. The TEE policy file itself is fetched from Helius' public CDN (CORS: *, no key).
 */

const SPR_BASE = `${API_URL}${API.privacySpr("")}`.replace(/\/+$/, "");
const RPC_URL = `${API_URL}${API.privacyRpc}`;
const API_ORIGIN = new URL(API_URL).origin;

/** Adds the session cookie to calls to our own API (the proxy may require auth); third-party URLs are left alone. */
const proxyFetch: typeof globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let sameApi = false;
  try {
    sameApi = new URL(url).origin === API_ORIGIN;
  } catch {
    sameApi = false;
  }
  return globalThis.fetch(input, sameApi ? { ...init, credentials: "include" } : init);
};

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

async function loadSdk() {
  const [spr, client, keypair, wallet, addresses, kit] = await Promise.all([
    import("@heliuslabs/spr"),
    import("@heliuslabs/spr/client"),
    import("@heliuslabs/spr/keypair"),
    import("@heliuslabs/spr/wallet"),
    import("@heliuslabs/spr/addresses"),
    import("@solana/kit"),
  ]);
  return { spr, client, keypair, wallet, addresses, kit };
}
type Sdk = Awaited<ReturnType<typeof loadSdk>>;
let sdkPromise: Promise<Sdk> | null = null;
const sdk = () => (sdkPromise ??= loadSdk().catch((e: unknown) => {
  sdkPromise = null;
  throw e;
}));

async function createClient(s: Sdk, cluster: Cluster) {
  const wsBase = API_URL.replace(/^http/, "ws");
  return s.spr.createSprClient({
    solanaRpcUrl: RPC_URL,
    // never used by the flows below (confirmation polls over HTTP); set so kit doesn't guess port+1
    solanaRpcSubscriptionsUrl: `${wsBase}${API.privacyRpc}`,
    indexerUrl: SPR_BASE,
    proverUrl: SPR_BASE,
    proverTee: s.client.SignedTeePolicy.forNetwork(cluster === "mainnet-beta" ? "mainnet" : "devnet"),
    commitment: "confirmed",
    fetch: proxyFetch,
  });
}

class SdkSession implements PrivacyEngineSession {
  readonly owner: string;
  readonly fingerprint: string;
  #destroyed = false;
  #lastSlot: bigint | undefined;

  constructor(
    private readonly s: Sdk,
    private readonly client: Awaited<ReturnType<typeof createClient>>,
    private readonly keys: ReturnType<Sdk["spr"]["LocalKeys"]["fromDerivationSeed"]>,
    private readonly wallet: InstanceType<Sdk["spr"]["Wallet"]>,
    owner: string,
  ) {
    this.owner = owner;
    this.fingerprint = hex(keys.address().ownerHash().slice(0, 6));
  }

  private get ownerAddress() {
    return this.s.kit.address(this.owner);
  }

  private alive() {
    if (this.#destroyed) throw new Error("Private wallet was locked. Enable it again.");
  }

  /** sign (wallet) -> send (proxy RPC) -> confirm. Returns signatures in order. */
  private async submit(txs: Awaited<ReturnType<Sdk["spr"]["buildDepositTransaction"]>>[], sign: RawTxSigner, progress?: PrivacyProgress): Promise<string[]> {
    const { kit } = this.s;
    const dec = kit.getTransactionDecoder();
    progress?.("Approve in wallet…");
    const signed = await sign(txs.map((t) => b64ToBytes(kit.getBase64EncodedWireTransaction(t))));
    const sigs: string[] = [];
    for (const wire of signed) {
      this.alive();
      const tx = dec.decode(wire);
      progress?.("Sending…");
      const sig = await this.client.solanaRpc
        .sendTransaction(kit.getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" })
        .send();
      progress?.("Confirming…");
      this.#lastSlot = await this.client.confirmTransaction(sig);
      sigs.push(sig);
    }
    return sigs;
  }

  async isRegistered(): Promise<boolean> {
    this.alive();
    const registered = await this.s.wallet.isWalletRegistered({ rpc: this.client, owner: this.ownerAddress });
    if (!registered) return false;
    // Same keys? buildRegistrationTransaction returns undefined for an identical record and rejects
    // (WALLET_USER_RECORD_KEYS_MISMATCH) when the record publishes other keys.
    const tx = await this.s.spr.buildRegistrationTransaction({ client: this.client, owner: this.ownerAddress, address: this.keys.address() });
    return tx === undefined;
  }

  async register(sign: RawTxSigner, progress?: PrivacyProgress): Promise<string[]> {
    this.alive();
    progress?.("Building registration…");
    const reg = await this.s.spr.buildRegistrationTransaction({ client: this.client, owner: this.ownerAddress, address: this.keys.address() });
    const sigs: string[] = [];
    if (reg) sigs.push(...(await this.submit([reg], sign, progress)));
    const record = await this.s.wallet.fetchUserRecord({ rpc: this.client, owner: this.ownerAddress });
    if (!record || record.mergeEncryption !== this.s.spr.MergeEncryptionScheme.PoseidonCtrV1) {
      progress?.("Enabling merge encryption…");
      const merge = await this.s.spr.buildSetMergeEncryptionTransaction({ client: this.client, owner: this.ownerAddress, scheme: this.s.spr.MergeEncryptionScheme.PoseidonCtrV1 });
      sigs.push(...(await this.submit([merge], sign, progress)));
    }
    return sigs;
  }

  async refresh(): Promise<PrivateBalance[]> {
    this.alive();
    await this.s.spr.syncWallet({
      client: this.client,
      wallet: this.wallet,
      keys: this.keys,
      ...(this.#lastSlot !== undefined ? { config: { requireSlot: this.#lastSlot } } : {}),
    });
    const sol = this.s.spr.SOL_MINT;
    return this.wallet.balances(true).map((b) => ({ mint: b.mint === sol ? null : b.mint, amount: b.amount }));
  }

  async deposit(p: { mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string> {
    this.alive();
    progress?.("Building deposit…");
    const { kit, spr, addresses } = this.s;
    const tx = p.mint
      ? await spr.buildDepositTransaction({
          client: this.client,
          feePayer: this.ownerAddress,
          recipient: this.keys.address(),
          asset: kit.address(p.mint),
          splTokenAccount: await addresses.getAssociatedTokenAddress(this.ownerAddress, kit.address(p.mint)),
          amount: p.amount,
        })
      : await spr.buildDepositTransaction({ client: this.client, feePayer: this.ownerAddress, recipient: this.keys.address(), amount: p.amount });
    const [sig] = await this.submit([tx], sign, progress);
    return sig!;
  }

  async transfer(p: { recipient: string; mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string> {
    this.alive();
    const { kit, spr } = this.s;
    await this.refresh(); // never build a spend on a stale wallet
    progress?.("Proving private transfer…");
    const tx = await spr.buildTransferTransaction({
      client: this.client,
      wallet: this.wallet,
      keys: this.keys,
      feePayer: this.ownerAddress,
      recipient: kit.address(p.recipient),
      ...(p.mint ? { asset: kit.address(p.mint) } : {}),
      amount: p.amount,
    });
    const [sig] = await this.submit([tx], sign, progress);
    return sig!;
  }

  async withdraw(p: { mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string> {
    this.alive();
    const { kit, spr } = this.s;
    await this.refresh();
    progress?.("Proving withdrawal…");
    const tx = await spr.buildWithdrawalTransaction({
      client: this.client,
      wallet: this.wallet,
      keys: this.keys,
      feePayer: this.ownerAddress,
      recipient: this.ownerAddress,
      ...(p.mint ? { asset: kit.address(p.mint) } : {}),
      amount: p.amount,
    });
    const [sig] = await this.submit([tx], sign, progress);
    return sig!;
  }

  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.keys.destroy();
  }
}

export const sdkEngine: PrivacyEngine = {
  kind: "sdk",
  async open({ owner, cluster, signMessage }: OpenSessionParams): Promise<PrivacyEngineSession> {
    const s = await sdk();
    const client = await createClient(s, cluster);
    const ownerBytes = bs58.decode(owner);
    // Solana off-chain message v0 envelope of "TSPP/derive/v1" bound to this wallet (exact bytes the SDK verifies).
    const message = s.keypair.ed25519DerivationMessage(s.keypair.bytes32(ownerBytes));
    const seed = await signMessage(message);
    try {
      // verifies the Ed25519 signature over the derivation message, then expands nullifier + viewing keys
      const keys = s.spr.LocalKeys.fromDerivationSeed({ solanaPublicKey: s.kit.address(owner), derivationSeed: seed }, client.proofService);
      const wallet = new s.spr.Wallet({ identity: keys.address() });
      return new SdkSession(s, client, keys, wallet, owner);
    } finally {
      seed.fill(0); // the signature IS key material: never keep or persist it
    }
  },
};
