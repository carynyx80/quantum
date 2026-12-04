import { Keypair, type PublicKey, type Transaction, type VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";

/**
 * THE ONLY module that reads COMPANY_WALLET_SECRET_KEY. The secret is never logged,
 * serialized, stored, or returned. Accepts base58 or a JSON byte array.
 */
const ENV_NAME = "COMPANY_WALLET_SECRET_KEY";
let cached: { kp: Keypair | null; status: SecretStatus } | undefined;

export type SecretStatus = "missing" | "invalid" | "ok";

function load(): { kp: Keypair | null; status: SecretStatus } {
  if (cached !== undefined) return cached;
  const raw = process.env[ENV_NAME]?.trim();
  if (!raw) return (cached = { kp: null, status: "missing" });
  try {
    const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw);
    cached = { kp: Keypair.fromSecretKey(bytes), status: "ok" };
  } catch {
    // never include the raw value (or parse error text, which may echo it) in any error
    cached = { kp: null, status: "invalid" };
  }
  return cached;
}

/** Secret-derived strings that must be scrubbed from any log line. */
export function secretRedactionValues(): string[] {
  const raw = process.env[ENV_NAME]?.trim();
  if (!raw) return [];
  const out = [raw];
  const kp = load().kp;
  if (kp) out.push(bs58.encode(kp.secretKey), JSON.stringify(Array.from(kp.secretKey)));
  return out;
}

export const companySecretEnvName = ENV_NAME;
export const companySecretStatus = (): SecretStatus => load().status;
export const hasCompanySecret = (): boolean => load().kp !== null;
export const companyPublicKey = (): PublicKey | null => load().kp?.publicKey ?? null;

/**
 * Live-mode identity guard: the secret must be present, parse, and derive EXACTLY the configured
 * COMPANY_WALLET_ADDRESS. Anything else refuses live mode.
 */
export function companyIdentity(expectedAddress: string): { ok: boolean; reason: string } {
  const st = load();
  if (st.status === "missing") return { ok: false, reason: `${ENV_NAME} not configured` };
  if (st.status === "invalid" || !st.kp) return { ok: false, reason: `${ENV_NAME} is not a valid base58 / JSON-array secret key` };
  const derived = st.kp.publicKey.toBase58();
  if (derived !== expectedAddress) return { ok: false, reason: `company secret derives ${derived}, which does not match COMPANY_WALLET_ADDRESS ${expectedAddress}` };
  return { ok: true, reason: "ok" };
}

export function signWithCompany<T extends Transaction | VersionedTransaction>(tx: T, extra: Keypair[] = []): T {
  const kp = load().kp;
  if (!kp) throw new Error("company wallet not configured");
  if ("version" in tx) tx.sign([kp, ...extra]);
  else tx.partialSign(kp, ...extra);
  return tx;
}

/**
 * Run `fn` with the company's 32-byte Ed25519 seed (privacy-ring key derivation). The seed is copied
 * into a scratch buffer that is zeroed when `fn` returns; callers must not retain it.
 */
export function withCompanySeed<T>(fn: (seed: Uint8Array) => T): T {
  const kp = load().kp;
  if (!kp) throw new Error("company wallet not configured");
  const seed = Uint8Array.from(kp.secretKey.subarray(0, 32));
  try { return fn(seed); } finally { seed.fill(0); }
}

/** Ed25519-sign raw message bytes (a compiled Solana transaction message) with the company key. */
export function signBytesWithCompany(message: Uint8Array): Uint8Array {
  const kp = load().kp;
  if (!kp) throw new Error("company wallet not configured");
  return nacl.sign.detached(message, kp.secretKey);
}

/** test hook */
export function _resetCompanyWalletCache(): void {
  cached = undefined;
}
