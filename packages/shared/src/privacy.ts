/**
 * PRIVACY: every QUBIT payment and payout moves inside the Helius Solana Privacy Ring
 * (default confidential ring). Amounts + balances are encrypted on-chain; wallet addresses stay public.
 * SDK: @heliuslabs/spr (alpha). Docs: https://www.helius.dev/docs/privacy
 *
 * Shielded keypair derivation (per Helius wallet integration docs):
 *   seed = Ed25519 signature over the Solana off-chain message v0 envelope of "TSPP/derive/v1"
 *   (browser: wallet.signMessage; server: company keypair). Whoever holds it can decrypt that wallet's activity.
 *
 * Required for everyone (no public fallback):
 *  - User must have a registered Private Wallet (registry program) to pay or receive.
 *  - Paying: user's shielded balance must cover the amount; if not, the client first DEPOSITS
 *    from the public balance (that deposit is public on-chain — tell the user).
 *  - Intent flow is unchanged in shape (see intents.ts) but in live mode the user's payment is a
 *    CONFIDENTIAL TRANSFER to `companyShieldedAddress`, built + proved client-side, and the server
 *    verifies it by decrypting the transaction (signature → shielded tx → inbound, asset, amount,
 *    counterparty viewing key == the user's registered viewing key). Memos are not used for matching.
 *  - Payouts (tokens, SOL refunds, rewards, vault withdrawals) are confidential transfers from the
 *    company's shielded address to the user's shielded address. Users withdraw to public wallets
 *    themselves from Portfolio.
 *  - The site never publishes wallet-linked amounts: trades show side/amount/price without wallet;
 *    holders show only counts and concentration; profiles are visible only to their signed-in owner.
 *    Exception (anti-rug, deliberate): pending dev-vault withdrawals stay public with amounts.
 */
export const PRIVACY_DERIVE_MESSAGE = "TSPP/derive/v1";
export const PRIVACY_PROGRAM_ID = "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW";
export const PRIVACY_REGISTRY_PROGRAM_ID = "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ";
export const PRIVACY_STATE_TREE = "777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor";

export interface PrivacyConfig {
  enabled: boolean;              // true in live + paper (paper simulates the ring)
  required: true;
  ring: "default";
  programId: string;
  registryProgramId: string;
  /** company's shielded address (base58 Solana address of the registered company private wallet) */
  companyShieldedAddress: string | null;
  /** the browser talks to Helius RPC/indexer/prover ONLY through this API proxy (keeps the API key server-side) */
  rpcProxyPath: string;
  /** reason privacy is unavailable (e.g. HELIUS_API_KEY missing) — live payments are refused while set */
  unavailableReason: string | null;
}

/** Public trade row: no wallet. */
export interface PublicTrade {
  id: string;
  coinId: string;
  side: "buy" | "sell";
  solLamports: string;
  tokenAmount: string;
  priceSol: string;
  blockTime: string;
}

export interface HolderStats {
  holderCount: number | null;
  top10Pct: number | null;  // 0-1, computed server-side
  devVaultPct: number | null;
}

export interface PrivacyStatus {
  wallet: string;
  registered: boolean;
  /** server can't see the user's shielded balance; client decrypts it. Server reports what QUBIT owes / paid. */
  pendingPayouts: number;
}
