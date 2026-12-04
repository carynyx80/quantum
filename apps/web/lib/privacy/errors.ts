const FRIENDLY: Record<string, string> = {
  WALLET_RECIPIENT_NOT_REGISTERED: "The recipient has no registered private wallet.",
  WALLET_INSUFFICIENT_BALANCE: "Your private balance is too low for this payment.",
  TRANSACTION_INSUFFICIENT_BALANCE: "Your private balance is too low for this payment.",
  WALLET_TOO_MANY_INPUTS: "Your private balance is split across too many notes. Try a smaller amount or wait for a merge.",
  WALLET_USER_RECORD_KEYS_MISMATCH: "This wallet is already registered with different private keys. Payments can't be made from this browser.",
  WALLET_REGISTERED_KEYPAIR_MISMATCH: "This wallet is already registered with different private keys.",
  TRANSACTION_INVALID_DERIVATION_SEED: "Your wallet's signature couldn't derive a private key. Your wallet must sign the exact Solana off-chain message.",
  KEYPAIR_INVALID_DERIVATION_SEED: "Your wallet's signature couldn't derive a private key. Your wallet must sign the exact Solana off-chain message.",
  CLIENT_TIMEOUT: "The privacy service timed out. Try again.",
  CLIENT_INVALID_CONFIG: "Privacy client misconfigured (check the API proxy URL; it must be https in production).",
  CLIENT_REQUEST: "Couldn't reach the privacy service through AGORAND. Make sure you're signed in, then try again.",
  CLIENT_INVALID_RPC_RESPONSE: "The privacy service returned an unexpected response. Try again shortly.",
  WALLET_UNRESOLVED_ASSET: "Your private balance holds an asset we couldn't identify yet. Try refreshing.",
};

/** Human message for SDK errors (which carry a `code` and deliberately no server text). Never includes key material. */
export function privacyErrorMessage(e: unknown): string {
  // SDK errors wrap their cause (e.g. WALLET_SYNC -> CLIENT_REQUEST): report the most specific known code.
  const chain: unknown[] = [];
  for (let c: unknown = e; c !== undefined && c !== null && chain.length < 8; c = typeof c === "object" && "cause" in c ? (c as { cause: unknown }).cause : undefined) chain.push(c);
  const codeOf = (x: unknown) => (typeof x === "object" && x !== null && "code" in x && typeof (x as { code: unknown }).code === "string" ? (x as { code: string }).code : null);
  for (const c of [...chain].reverse()) {
    const code = codeOf(c);
    if (code && FRIENDLY[code]) return FRIENDLY[code]!;
  }
  const msg = e instanceof Error ? e.message : String(e);
  const known = Object.keys(FRIENDLY).find((k) => msg.includes(k));
  if (known) return FRIENDLY[known]!;
  const code = codeOf(e);
  if (code) return `Privacy Rings error (${code}).`;
  return msg || "Privacy Rings error";
}
