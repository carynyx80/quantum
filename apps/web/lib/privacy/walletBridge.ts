"use client";
import type { Cluster } from "@qubit/shared";
import type { Adapter } from "@solana/wallet-adapter-base";
import type { RawTxSigner } from "./types";

/**
 * Bridge: SDK (@solana/kit, VERSION 1 transactions) -> browser wallet.
 *
 * The Privacy Rings SDK only emits version-1 transactions (up to 4096 bytes). @solana/web3.js 1.x can deserialize a
 * v1 message but throws "Serialization of version 1 transaction messages is not supported" on serialize(), so the
 * wallet-adapter `signTransaction(VersionedTransaction)` path is unusable. Instead we hand the raw wire bytes to the
 * Wallet Standard `solana:signTransaction` feature directly (which is what the adapter would do after serializing).
 * Legacy (non-Wallet-Standard) adapters cannot be supported.
 */

interface StandardAccountLike { address: string; features: readonly string[] }
interface SignTxInput { account: StandardAccountLike; transaction: Uint8Array; chain?: string }
interface SignTxFeature {
  supportedTransactionVersions?: readonly (string | number)[];
  signTransaction: (...inputs: SignTxInput[]) => Promise<readonly { signedTransaction: Uint8Array }[]>;
}
interface StandardWalletLike {
  accounts: readonly StandardAccountLike[];
  features: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function standardWallet(adapter: Adapter): StandardWalletLike | null {
  const a: unknown = adapter;
  if (!isObj(a) || a.standard !== true || !isObj(a.wallet)) return null;
  const w = a.wallet;
  if (!Array.isArray(w.accounts) || !isObj(w.features)) return null;
  return w as unknown as StandardWalletLike;
}

function signFeature(w: StandardWalletLike): SignTxFeature | null {
  const f = w.features["solana:signTransaction"];
  if (!isObj(f) || typeof f.signTransaction !== "function") return null;
  return f as unknown as SignTxFeature;
}

export class WalletBridgeError extends Error {
  readonly rejected: boolean;
  constructor(message: string, rejected = false) {
    super(message);
    this.name = "WalletBridgeError";
    this.rejected = rejected;
  }
}

/** Does the connected wallet advertise version-1 transaction support? (null = unknown / not a standard wallet) */
export function walletSupportsV1(adapter: Adapter | null | undefined): boolean | null {
  if (!adapter) return null;
  const w = standardWallet(adapter);
  const f = w ? signFeature(w) : null;
  if (!f) return null;
  const versions = f.supportedTransactionVersions;
  if (!versions) return null;
  return versions.some((v) => v === 1 || v === "1");
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The message bytes of a wire transaction.
 *  - legacy / v0: signatures first — compact-u16 count, count x 64-byte signatures, then the message.
 *  - v1 (first byte 0x81): MESSAGE FIRST — the message (byte 1 = number of required signatures), then
 *    count x 64-byte signatures at the end (see @solana/transactions getTransactionEncoderWithMessageFirst).
 */
export function wireMessage(wire: Uint8Array): Uint8Array {
  const first = wire[0];
  if (first === undefined) throw new WalletBridgeError("Malformed transaction");
  if (first & 0x80) {
    if ((first & 0x7f) !== 1) throw new WalletBridgeError("Unsupported transaction version");
    const count = wire[1];
    if (count === undefined || wire.length < count * 64 + 2) throw new WalletBridgeError("Malformed transaction");
    return wire.subarray(0, wire.length - count * 64);
  }
  let count = 0;
  let shift = 0;
  let i = 0;
  for (;;) {
    const b = wire[i++];
    if (b === undefined) throw new WalletBridgeError("Malformed transaction");
    count |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return wire.subarray(i + count * 64);
}

export function createRawSigner(adapter: Adapter | null | undefined, owner: string, cluster: Cluster): RawTxSigner {
  return async (transactions) => {
    if (!adapter) throw new WalletBridgeError("Connect your wallet first");
    const w = standardWallet(adapter);
    if (!w) throw new WalletBridgeError(`${adapter.name} isn't a Wallet Standard wallet. Private payments need a wallet that can sign raw (version 1) transactions, e.g. Phantom, Solflare or Backpack.`);
    const feature = signFeature(w);
    if (!feature) throw new WalletBridgeError(`${adapter.name} can't sign transactions.`);
    const account = w.accounts.find((a) => a.address === owner);
    if (!account) throw new WalletBridgeError("The connected wallet account changed. Reconnect and try again.");
    const chain = cluster === "devnet" ? "solana:devnet" : "solana:mainnet";
    let out: readonly { signedTransaction: Uint8Array }[];
    try {
      out = await feature.signTransaction(...transactions.map((transaction) => ({ account, transaction, chain })));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/reject|denied|cancel|declined/i.test(msg)) throw new WalletBridgeError("Transaction rejected in wallet", true);
      const v1 = walletSupportsV1(adapter) === false ? " Your wallet does not advertise version 1 transaction support, which Privacy Rings requires." : "";
      throw new WalletBridgeError(`Wallet could not sign the private transaction: ${msg || "unknown error"}.${v1}`);
    }
    if (out.length !== transactions.length) throw new WalletBridgeError("Wallet returned the wrong number of signed transactions");
    // Never accept a wallet that changed what we asked it to sign.
    return out.map(({ signedTransaction }, i) => {
      const asked = transactions[i]!;
      const signed = new Uint8Array(signedTransaction);
      if (!sameBytes(wireMessage(asked), wireMessage(signed))) {
        throw new WalletBridgeError("The wallet modified the transaction message; refusing to send it.");
      }
      return signed;
    });
  };
}
