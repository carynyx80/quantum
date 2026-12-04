"use client";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useCallback } from "react";
import { signSendConfirm } from "./tx";

export interface TxOutcome { signature: string | null; simulated: boolean }
/** Any API result that may carry a base64 unsigned tx (live) and/or a signature (paper/simulated). */
export interface TxLike { unsignedTx?: string; signature?: string | null; simulated?: boolean }

/**
 * Legacy helper for non-intent actions (vault execute): if the API returns an unsignedTx, sign + send it;
 * otherwise the action was executed server-side by the company wallet (or simulated in paper mode).
 * Value-moving user actions (trade / commit) use useIntentFlow instead.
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
