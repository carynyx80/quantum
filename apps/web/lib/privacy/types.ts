import type { Cluster } from "@qubit/shared";

/**
 * The boundary between the app and Helius Privacy Rings. Everything SDK-specific lives behind `PrivacyEngine`
 * (lib/privacy/sdkEngine.ts). Paper mode uses a simulated engine; e2e builds may use a test double.
 *
 * Amounts are integer base units (lamports for SOL). `mint: null` means SOL.
 */
export interface PrivateBalance {
  /** base58 mint; SOL is reported as null */
  mint: string | null;
  amount: bigint;
}

/** Signs Solana off-chain message bytes with the connected wallet (wallet-adapter `signMessage`). */
export type MessageSigner = (message: Uint8Array) => Promise<Uint8Array>;

/** Signs one or more wire-format transactions (raw bytes, any version) and returns the signed wire bytes. */
export type RawTxSigner = (transactions: Uint8Array[]) => Promise<Uint8Array[]>;

export type PrivacyProgress = (step: string) => void;

export interface PrivacyEngineSession {
  readonly owner: string;
  /** short, non-secret fingerprint of the shielded address (for display) */
  readonly fingerprint: string;
  /** true when the on-chain registry maps `owner` to this session's keys. Throws if it maps to OTHER keys. */
  isRegistered(): Promise<boolean>;
  /** register + enable merge encryption. Returns the transaction signatures. */
  register(sign: RawTxSigner, progress?: PrivacyProgress): Promise<string[]>;
  /** sync from the indexer and decrypt client-side */
  refresh(): Promise<PrivateBalance[]>;
  /** public -> private (this deposit is visible on-chain) */
  deposit(p: { mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string>;
  /** private -> private: confidential transfer to a registered Solana address */
  transfer(p: { recipient: string; mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string>;
  /** private -> the owner's public wallet (visible on-chain) */
  withdraw(p: { mint: string | null; amount: bigint }, sign: RawTxSigner, progress?: PrivacyProgress): Promise<string>;
  destroy(): void;
}

export interface OpenSessionParams {
  owner: string;
  cluster: Cluster;
  signMessage: MessageSigner;
}

export interface PrivacyEngine {
  readonly kind: "sdk" | "paper" | "test";
  open(p: OpenSessionParams): Promise<PrivacyEngineSession>;
}

/**
 * E2E-only test double configuration, read from `window.__QUBIT_PRIVACY_DOUBLE__` ONLY when the bundle was built
 * with NEXT_PUBLIC_E2E=1 (the branch is compiled out of production builds).
 */
export interface PrivacyDoubleConfig {
  registered: boolean;
  /** mint (or "sol") -> base units as a decimal string */
  balances: Record<string, string>;
  /** signature returned for every transaction (base58) */
  signature: string;
  /** calls recorded by the double, for assertions */
  calls: { op: string; mint: string | null; amount: string; recipient?: string }[];
}
