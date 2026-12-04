/** REST routes served by apps/api (prefix: NEXT_PUBLIC_API_URL). WebSocket at /ws. */
export const API = {
  health: "/health",
  config: "/v1/config",
  stats: "/v1/stats",
  authNonce: "/v1/auth/nonce",            // POST {wallet} -> {nonce, message}
  authVerify: "/v1/auth/verify",          // POST {wallet, signature(base58), message} -> sets httpOnly cookie
  authMe: "/v1/auth/me",                  // GET -> SessionUser | 401
  authLogout: "/v1/auth/logout",          // POST
  upload: "/v1/upload",                   // POST multipart image + json metadata -> {imageUrl, metadataUri}
  coins: "/v1/coins",                     // GET ?tab=superposing|new|trending|score|entangled|migrated&q=&minScore=&cursor=
  coin: (id: string) => `/v1/coins/${id}`,
  coinTrades: (id: string) => `/v1/coins/${id}/trades`, // -> PublicTrade[] (no wallets)
  coinCandles: (id: string) => `/v1/coins/${id}/candles`, // ?res=1m|5m|1h
  coinHolders: (id: string) => `/v1/coins/${id}/holders`, // -> HolderStats (no wallets)
  coinVault: (id: string) => `/v1/coins/${id}/vault`,
  coinBatch: (id: string) => `/v1/coins/${id}/batch`,
  cloneCheck: "/v1/clones/check",         // GET ?ticker=&name=
  cloneRank: (ticker: string) => `/v1/clones/${encodeURIComponent(ticker)}`,
  launches: "/v1/launches",               // POST CreateLaunchRequest (auth, idempotent)
  launchConfirm: (id: string) => `/v1/launches/${id}/confirm`, // POST {step, signature}
  commit: "/v1/superposition/commit",     // POST CommitRequest
  intent: (id: string) => `/v1/intents/${id}`,               // GET Intent
  intentConfirm: (id: string) => `/v1/intents/${id}/confirm`, // POST IntentConfirmRequest -> Intent
  quote: "/v1/trade/quote",               // POST QuoteRequest
  trade: "/v1/trade",                     // POST TradeRequest (paper executes; live returns unsigned tx)
  pairs: "/v1/entangled",
  vaultRequest: (coinId: string) => `/v1/vaults/${coinId}/withdrawals`, // POST {amount, asset, wotsSignature(hex), nextPubkeyHash}
  vaultCancel: (coinId: string, wid: string) => `/v1/vaults/${coinId}/withdrawals/${wid}/cancel`,
  vaultExecute: (coinId: string, wid: string) => `/v1/vaults/${coinId}/withdrawals/${wid}/execute`,
  profile: (wallet: string) => `/v1/profiles/${wallet}`, // owner-only (session wallet must match)
  privacyStatus: "/v1/privacy/status",     // GET (auth) -> PrivacyStatus
  privacyRpc: "/v1/privacy/rpc",           // POST JSON-RPC proxy to Helius (allowlisted methods, rate-limited)
  privacySpr: (method: string) => `/v1/privacy/spr/${method}`, // proxy to Helius /v1/spr/{method} (indexer + prover)
  rewards: (wallet: string) => `/v1/rewards/${wallet}`,
  rewardsClaim: "/v1/rewards/claim",      // POST {idempotencyKey}
  admin: {
    config: "/v1/admin/config",           // GET/PATCH PlatformConfig parts
    coinFlag: (id: string) => `/v1/admin/coins/${id}`, // PATCH {hidden?, flagged?}
    recon: "/v1/admin/recon",
    payouts: "/v1/admin/payouts",
    txSender: "/v1/admin/tx-sender",
    faucet: "/v1/admin/faucet",           // POST {wallet} devnet only
  },
} as const;
