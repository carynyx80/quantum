"use client";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useCallback } from "react";
import { signSendConfirm } from "./tx";

export interface TxOutcome { signature: string | null; simulated: boolean }
/** Any API result that may carry a base64 unsigned tx (live) and/or a signature (paper/simulated). */
export interface TxLike { unsignedTx?: string; signature?: string | null; simulated?: boolean }

/**
 * Completes an API action: live -> sign the returned unsignedTx with the wallet, send with priority fee, confirm.
 * Paper -> already executed server-side; signature (if any) is simulated.
 */
export function useTxRunner(): (resp: TxLike, paper: boolean) => Promise<TxOutcome> {
  const wallet = useWallet();
  const { connection } = useConnection();
  return useCallback(
    async (resp: TxLike, paper: boolean) => {
      if (resp.unsignedTx) {
        const signature = await signSendConfirm(resp.unsignedTx, wallet, connection);
        return { signature, simulated: false };
      }
      return { signature: resp.signature ?? null, simulated: resp.simulated ?? paper };
    },
    [wallet, connection],
  );
}
