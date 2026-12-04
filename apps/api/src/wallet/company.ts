import { Keypair, type PublicKey, type Transaction, type VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";

/**
 * THE ONLY module that reads COMPANY_WALLET_SECRET_KEY. The secret is never logged,
 * serialized, or returned. Accepts base58 or a JSON byte array.
 */
const ENV_NAME = "COMPANY_WALLET_SECRET_KEY";
let cached: Keypair | null | undefined;

function load(): Keypair | null {
  if (cached !== undefined) return cached;
  const raw = process.env[ENV_NAME]?.trim();
  if (!raw) return (cached = null);
  try {
    const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : bs58.decode(raw);
    cached = Keypair.fromSecretKey(bytes);
  } catch {
    // never include the raw value in the error
    cached = null;
  }
  return cached;
}

/** Secret-derived strings that must be scrubbed from any log line. */
export function secretRedactionValues(): string[] {
  const raw = process.env[ENV_NAME]?.trim();
  return raw ? [raw] : [];
}

export const companySecretEnvName = ENV_NAME;
export const hasCompanySecret = (): boolean => load() !== null;
export const companyPublicKey = (): PublicKey | null => load()?.publicKey ?? null;

export function signWithCompany<T extends Transaction | VersionedTransaction>(tx: T): T {
  const kp = load();
  if (!kp) throw new Error("company wallet not configured");
  if ("version" in tx) tx.sign([kp]);
  else tx.partialSign(kp);
  return tx;
}

/** test hook */
export function _resetCompanyWalletCache(): void {
  cached = undefined;
}
