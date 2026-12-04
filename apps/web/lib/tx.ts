"use client";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import { ComputeBudgetProgram, type Connection, Transaction, VersionedTransaction } from "@solana/web3.js";

/** Default priority fee (micro-lamports per CU) added to server-built unsigned legacy txs that lack one. */
export const PRIORITY_MICROLAMPORTS = 50_000;
export const EST_CU_PER_TX = 200_000;
export const EST_BASE_FEE_LAMPORTS = 5_000n;
export const estPriorityFeeLamports = (txCount: number) =>
  BigInt(Math.ceil((PRIORITY_MICROLAMPORTS * EST_CU_PER_TX) / 1_000_000)) * BigInt(txCount);

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Deserialize a base64 tx: VersionedTransaction first, legacy Transaction fallback. */
export function deserializeTx(b64: string): Transaction | VersionedTransaction {
  const bytes = b64ToBytes(b64);
  try {
    const vtx = VersionedTransaction.deserialize(bytes);
    if (vtx.version !== "legacy") return vtx;
  } catch {
    /* fall through to legacy */
  }
  return Transaction.from(bytes);
}

function withPriorityFee(tx: Transaction): Transaction {
  const hasBudget = tx.instructions.some((ix) => ix.programId.equals(ComputeBudgetProgram.programId));
  const hasSigs = tx.signatures.some((s) => s.signature !== null);
  // Never mutate a tx that already carries a priority fee or any signature.
  if (hasBudget || hasSigs) return tx;
  tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
  return tx;
}

export class TxError extends Error {
  readonly rejected: boolean;
  constructor(message: string, rejected = false) {
    super(message);
    this.name = "TxError";
    this.rejected = rejected;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sign with the connected wallet and broadcast. The adapter uses the wallet's signAndSendTransaction when
 * available, otherwise signTransaction + sendRawTransaction. Returns the base58 signature.
 */
export async function signAndSend(b64: string, wallet: WalletContextState, connection: Connection): Promise<string> {
  if (!wallet.publicKey || !wallet.connected) throw new TxError("Connect your wallet first");
  let tx = deserializeTx(b64);
  if (tx instanceof Transaction) tx = withPriorityFee(tx);
  try {
    return await wallet.sendTransaction(tx, connection, { maxRetries: 5, skipPreflight: false, preflightCommitment: "confirmed" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/reject|denied|cancel|declined/i.test(msg)) throw new TxError("Transaction rejected in wallet", true);
    throw new TxError(msg || "Failed to send transaction");
  }
}

/**
 * Best-effort client-side wait for `confirmed` via HTTP polling (no RPC websocket). Throws only if the tx
 * landed with an error. Resolves false on timeout: the AGORAND service still verifies at `finalized`.
 */
export async function waitForConfirmation(connection: Connection, signature: string, timeoutMs = 60_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const { value } = await connection.getSignatureStatuses([signature]);
      const st = value[0];
      if (st?.err) throw new TxError(`Transaction failed on-chain: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return true;
    } catch (e) {
      if (e instanceof TxError) throw e;
      /* transient RPC error: keep polling */
    }
    await sleep(1500);
  }
  return false;
}

/** Sign, send and wait for `confirmed`. Returns the signature. */
export async function signSendConfirm(b64: string, wallet: WalletContextState, connection: Connection): Promise<string> {
  const signature = await signAndSend(b64, wallet, connection);
  await waitForConfirmation(connection, signature);
  return signature;
}
