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

/** Deserialize a base64 tx; versioned first (message version bit), legacy fallback. */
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
  // Never mutate a tx that is already partially signed (would invalidate the server/mint signature).
  if (hasBudget || hasSigs) return tx;
  tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
  return tx;
}

export class TxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TxError";
  }
}

/** Sign with the connected wallet, send with priority fee, confirm. Returns signature. */
export async function signSendConfirm(b64: string, wallet: WalletContextState, connection: Connection): Promise<string> {
  if (!wallet.publicKey || !wallet.connected) throw new TxError("Connect your wallet first");
  let tx = deserializeTx(b64);
  if (tx instanceof Transaction) tx = withPriorityFee(tx);
  const latest = await connection.getLatestBlockhash("confirmed");
  let signature: string;
  try {
    signature = await wallet.sendTransaction(tx, connection, { maxRetries: 5, skipPreflight: false, preflightCommitment: "confirmed" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new TxError(/reject|denied|cancel/i.test(msg) ? "Transaction rejected in wallet" : msg || "Failed to send transaction");
  }
  const blockhash = tx instanceof Transaction ? (tx.recentBlockhash ?? latest.blockhash) : tx.message.recentBlockhash;
  const res = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new TxError(`Transaction failed on-chain: ${JSON.stringify(res.value.err)}`);
  return signature;
}
