/**
 * OFF-CHAIN CUSTODIAL MODE (live). There is no custom on-chain program.
 * The company wallet (COMPANY_WALLET_ADDRESS) custodies curve tokens, batch SOL and dev vaults.
 * Every user action that moves value is a two-step "intent":
 *   1. POST the action (trade / commit / launch / vault deposit) -> server returns an IntentResponse
 *      with an unsigned tx: a plain SystemProgram SOL transfer or SPL token transfer TO the company
 *      wallet, plus an SPL Memo `qubit:v1:<intentId>` and compute-budget priority fee.
 *   2. The user signs + sends it, then POST API.intentConfirm(intentId) {signature}.
 *      The server fetches the tx at `finalized`, checks signer, destination, amount, memo, and that
 *      the signature was never used before; only then settles (fills tokens / SOL out via the
 *      single-flight sender). Intents expire after INTENT_TTL_SEC; late payments are refunded.
 * Paper mode skips step 2 and settles immediately with simulated signatures.
 */
export const INTENT_TTL_SEC = 120;
export const memoForIntent = (intentId: string) => `qubit:v1:${intentId}`;
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export type IntentKind = "launch" | "buy" | "sell" | "commit";
export type IntentStatus = "awaiting_payment" | "verifying" | "settled" | "expired" | "refunded" | "failed";

export interface Intent {
  id: string;
  kind: IntentKind;
  wallet: string;
  coinId: string;
  /** what the user pays: lamports (launch/buy/commit) or token base units (sell) */
  payAmount: string;
  payAsset: "sol" | "token";
  /** minimum the user accepts (slippage) — enforced at settlement, else refunded */
  minOut: string | null;
  /** coin mint for token payments (sells); null for SOL */
  mint: string | null;
  /** shielded address to pay (company private wallet) */
  payTo: string | null;
  status: IntentStatus;
  paymentSignature: string | null;
  settlementSignatures: string[];
  expiresAt: string;
  error: string | null;
}

export interface IntentResponse {
  intent: Intent;
  /** base64 unsigned tx for the user's wallet; absent in paper mode */
  unsignedTx?: string;
  simulated: boolean;
}
export interface IntentConfirmRequest { signature: string }
