import {
  API,
  type Candle,
  type ClaimResponse,
  type CloneCheckResult,
  type CloneRankEntry,
  type Coin,
  type CoinListResponse,
  type Commit,
  type CommitRequest,
  type CreateLaunchRequest,
  type CreateLaunchResponse,
  type EntangledPair,
  type HolderStats,
  type Intent,
  type IntentResponse,
  type LaunchStepId,
  type PlatformConfig,
  type PlatformStats,
  type PrivacyStatus,
  type PublicTrade,
  type Profile as SharedProfile,
  type QuoteRequest,
  type QuoteResponse,
  type RewardsSummary,
  type SessionUser,
  type SuperpositionBatch,
  type TradeRequest,
  type TxResponse,
  type Vault,
  type VaultWithdrawal,
} from "@qubit/shared";
import { API_URL } from "./env";

/** Typed API error. status 0 = network failure / API offline; 408 = client timeout. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
  get offline(): boolean {
    return this.status === 0 || this.status === 408;
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOpts {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Query;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function buildUrl(path: string, query?: Query): string {
  const url = new URL(`${API_URL}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function request<T>(path: string, opts: RequestOpts = {}): Promise<T> {
  const { method = "GET", body, query, timeoutMs = 15_000, signal } = opts;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      credentials: "include",
      headers: body !== undefined && !isForm ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: ctrl.signal,
      cache: "no-store",
    });
  } catch (e) {
    if (signal?.aborted) throw new ApiError("Request cancelled", 499, "cancelled");
    if (timedOut) throw new ApiError("API request timed out", 408, "timeout");
    throw new ApiError(e instanceof Error ? `API offline: ${e.message}` : "API offline", 0, "offline");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg = isRecord(data) && typeof data.error === "string" ? data.error : `Request failed (${res.status})`;
    const code = isRecord(data) && typeof data.code === "string" ? data.code : `http_${res.status}`;
    throw new ApiError(msg, res.status, code);
  }
  return data as T;
}

export const isAbort = (e: unknown) => e instanceof ApiError && e.code === "cancelled";
/** API error codes with a friendlier message than the server text. */
const API_FRIENDLY: Record<string, string> = {
  privacy_unavailable: "Private payments are temporarily unavailable. Nothing was charged; try again shortly.",
  privacy_not_registered: "Enable your private wallet first: AGORAND only pays and accepts registered private wallets.",
  privacy_simulated: "Paper mode: Privacy Rings are simulated, so there is no on-chain private wallet.",
  upstream_unavailable: "The privacy network is unreachable right now. Try again shortly.",
  method_not_allowed: "That request isn't allowed through AGORAND's privacy proxy.",
  batch_not_allowed: "That request isn't allowed through AGORAND's privacy proxy.",
};
export const errorMessage = (e: unknown) =>
  e instanceof ApiError && API_FRIENDLY[e.code] ? API_FRIENDLY[e.code]! : e instanceof Error ? e.message : "Something went wrong";

/** Accept either a bare array or a paged envelope ({items|data|coins|...}). */
function list<T>(v: unknown, ...keys: string[]): T[] {
  if (Array.isArray(v)) return v as T[];
  if (isRecord(v)) {
    for (const k of [...keys, "items", "data", "results"]) {
      const x = v[k];
      if (Array.isArray(x)) return x as T[];
    }
  }
  return [];
}
function unwrap<T>(v: unknown, key: string): T {
  if (isRecord(v) && key in v && isRecord(v[key])) return v[key] as T;
  return v as T;
}

// ---------- Response shapes not pinned in @qubit/shared (normalized here) ----------
export type CoinTab = "superposing" | "new" | "trending" | "score" | "entangled" | "migrated";
export interface BatchView { batch: SuperpositionBatch }
export type Profile = SharedProfile;
/** Vault as served by the API (custodial; withdrawalNonce tracked by the service). */
export type VaultView = Vault;
export type WithUnsigned<T> = T & { unsignedTx?: string };
export interface UploadResponse { imageUrl: string; metadataUri: string }
export type AdminBlob = Record<string, unknown>;

function normalizeIntentResponse(v: IntentResponse): IntentResponse {
  if (!isRecord(v) || !isRecord(v.intent) || typeof v.intent.id !== "string") throw new ApiError("Unexpected intent response from API", 502, "bad_intent");
  const settlementSignatures = Array.isArray(v.intent.settlementSignatures) ? v.intent.settlementSignatures : [];
  return { ...v, intent: { ...v.intent, settlementSignatures }, simulated: v.simulated === true };
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : typeof v === "number" ? String(v) : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Normalize a trade row to the public shape. Any wallet field the server (or a WS event) carries is dropped. */
export function toPublicTrade(v: unknown): PublicTrade | null {
  if (!isRecord(v)) return null;
  const id = str(v.id) ?? str(v.signature);
  const side = v.side === "buy" || v.side === "sell" ? v.side : null;
  const coinId = str(v.coinId);
  if (!id || !side || !coinId) return null;
  return {
    id,
    coinId,
    side,
    solLamports: str(v.solLamports) ?? "0",
    tokenAmount: str(v.tokenAmount) ?? "0",
    priceSol: str(v.priceSol) ?? "0",
    blockTime: str(v.blockTime) ?? new Date(0).toISOString(),
  };
}

function toHolderStats(v: unknown): HolderStats {
  const r = isRecord(v) ? (isRecord(v.stats) ? v.stats : v) : {};
  return { holderCount: numOrNull(r.holderCount), top10Pct: numOrNull(r.top10Pct), devVaultPct: numOrNull(r.devVaultPct) };
}

export const api = {
  health: () => request<unknown>(API.health, { timeoutMs: 5000 }),
  config: () => request<PlatformConfig>(API.config).then((v) => unwrap<PlatformConfig>(v, "config")),
  stats: () => request<PlatformStats>(API.stats),

  authNonce: (wallet: string) => request<{ nonce: string; message: string }>(API.authNonce, { method: "POST", body: { wallet } }),
  authVerify: (wallet: string, signature: string, message: string) =>
    request<SessionUser | { user: SessionUser }>(API.authVerify, { method: "POST", body: { wallet, signature, message } }).then((v) =>
      unwrap<SessionUser>(v, "user"),
    ),
  async me(): Promise<SessionUser | null> {
    try {
      const v = await request<SessionUser | { user: SessionUser | null }>(API.authMe);
      const u = unwrap<SessionUser | null>(v, "user");
      return u && typeof u.wallet === "string" ? u : null;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return null;
      throw e;
    }
  },
  logout: () => request<unknown>(API.authLogout, { method: "POST", body: {} }),

  upload: (image: Blob, metadata: Record<string, unknown>) => {
    const fd = new FormData();
    fd.append("image", image, "image.png");
    fd.append("metadata", JSON.stringify(metadata));
    return request<UploadResponse>(API.upload, { method: "POST", body: fd, timeoutMs: 60_000 });
  },

  async coins(params: { tab: CoinTab; q?: string; minScore?: number; cursor?: string; sort?: string }, signal?: AbortSignal): Promise<CoinListResponse> {
    const v = await request<unknown>(API.coins, { query: params, signal });
    const nextCursor = isRecord(v) && typeof v.nextCursor === "string" ? v.nextCursor : null;
    return { items: list<Coin>(v, "coins"), nextCursor };
  },
  coin: (id: string) => request<Coin | { coin: Coin }>(API.coin(id)).then((v) => unwrap<Coin>(v, "coin")),
  /** Public trade feed: no wallet addresses (privacy). */
  coinTrades: (id: string) => request<unknown>(API.coinTrades(id)).then((v) => list<unknown>(v, "trades").map(toPublicTrade).filter((t): t is PublicTrade => t !== null)),
  coinCandles: (id: string, res: "1m" | "5m" | "1h") => request<unknown>(API.coinCandles(id), { query: { res } }).then((v) => list<Candle>(v, "candles")),
  /** Aggregate holder stats only (no address list). */
  coinHolders: (id: string) => request<unknown>(API.coinHolders(id)).then(toHolderStats),
  async coinVault(id: string): Promise<VaultView | null> {
    try {
      return unwrap<VaultView>(await request<unknown>(API.coinVault(id)), "vault");
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  async coinBatch(id: string): Promise<BatchView | null> {
    try {
      const v = await request<unknown>(API.coinBatch(id));
      return { batch: unwrap<SuperpositionBatch>(v, "batch") };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  cloneCheck: (ticker: string, name: string, signal?: AbortSignal) =>
    request<CloneCheckResult>(API.cloneCheck, { query: { ticker, name }, signal }),
  /** Returns CloneCheckResult; `matches` are ranked oldest-first. */
  cloneRank: (ticker: string) => request<CloneCheckResult | CloneRankEntry[]>(API.cloneRank(ticker)).then((v) => list<CloneRankEntry>(v, "matches")),

  launch: (body: CreateLaunchRequest) => request<CreateLaunchResponse>(API.launches, { method: "POST", body, timeoutMs: 60_000 }),
  /** `id` is the launch id (falls back to coin id if the API doesn't expose one). */
  launchConfirm: (id: string, step: LaunchStepId, signature: string) =>
    request<Partial<CreateLaunchResponse>>(API.launchConfirm(id), { method: "POST", body: { step, signature }, timeoutMs: 60_000 }),

  /** Paper: intent already settled (simulated). Live: unsignedTx payment to the company wallet. */
  commit: (body: CommitRequest) => request<IntentResponse>(API.commit, { method: "POST", body, timeoutMs: 30_000 }).then(normalizeIntentResponse),
  quote: (body: QuoteRequest, signal?: AbortSignal) => request<QuoteResponse>(API.quote, { method: "POST", body, signal }),
  /** Paper: intent already settled (simulated). Live: unsignedTx payment to the company wallet. */
  trade: (body: TradeRequest) => request<IntentResponse>(API.trade, { method: "POST", body, timeoutMs: 30_000 }).then(normalizeIntentResponse),
  intent: (id: string, signal?: AbortSignal) => request<Intent | { intent: Intent }>(API.intent(id), { signal }).then((v) => unwrap<Intent>(v, "intent")),
  intentConfirm: (id: string, signature: string) =>
    request<Intent | { intent: Intent }>(API.intentConfirm(id), { method: "POST", body: { signature }, timeoutMs: 60_000 }).then((v) => unwrap<Intent>(v, "intent")),

  pairs: () => request<unknown>(API.pairs).then((v) => list<EntangledPair>(v, "pairs")),

  vaultRequest: (coinId: string, body: { amount: string; asset: "token" | "sol"; wotsSignature: string; nextPubkeyHash: string }) =>
    request<VaultWithdrawal | { withdrawal: VaultWithdrawal }>(API.vaultRequest(coinId), { method: "POST", body, timeoutMs: 60_000 }).then((v) =>
      unwrap<VaultWithdrawal>(v, "withdrawal"),
    ),
  vaultCancel: (coinId: string, wid: string) => request<unknown>(API.vaultCancel(coinId, wid), { method: "POST", body: {} }),
  vaultExecute: (coinId: string, wid: string) => request<WithUnsigned<VaultWithdrawal>>(API.vaultExecute(coinId, wid), { method: "POST", body: {} }),

  async profile(wallet: string): Promise<Profile> {
    const v = await request<unknown>(API.profile(wallet));
    const r = isRecord(v) ? v : {};
    return {
      wallet,
      created: list<Coin>(r.created ?? []),
      holdings: list<Profile["holdings"][number]>(r.holdings ?? []),
      trades: list<Profile["trades"][number]>(r.trades ?? []),
      openCommits: list<Commit>(r.openCommits ?? []),
    };
  },
  privacyStatus: () => request<PrivacyStatus>(API.privacyStatus),
  rewards: (wallet: string) => request<RewardsSummary>(API.rewards(wallet)),
  rewardsClaim: (idempotencyKey: string) => request<ClaimResponse>(API.rewardsClaim, { method: "POST", body: { idempotencyKey } }),

  admin: {
    config: () => request<PlatformConfig & AdminBlob>(API.admin.config).then((v) => unwrap<PlatformConfig & AdminBlob>(v, "config")),
    patchConfig: (patch: Partial<PlatformConfig> & AdminBlob) => request<PlatformConfig & AdminBlob>(API.admin.config, { method: "PATCH", body: patch }),
    coinFlag: (id: string, body: { hidden?: boolean; flagged?: boolean }) => request<unknown>(API.admin.coinFlag(id), { method: "PATCH", body }),
    recon: () => request<AdminBlob>(API.admin.recon),
    payouts: () => request<unknown>(API.admin.payouts),
    txSender: () => request<AdminBlob>(API.admin.txSender),
    faucet: (wallet: string) => request<TxResponse>(API.admin.faucet, { method: "POST", body: { wallet } }),
  },
};
