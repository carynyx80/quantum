import { test as base, expect, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import type {
  Coin,
  CreateLaunchRequest,
  CreateLaunchResponse,
  Intent,
  IntentResponse,
  LaunchStep,
  PlatformConfig,
  QuantumScoreBreakdown,
  QuoteRequest,
  QuoteResponse,
  SessionUser,
  SuperpositionBatch,
  HolderStats,
  PublicTrade,
  WsEvent,
} from "@qubit/shared";
import type { PrivacyDoubleConfig as PrivacyDoubleConfigShape } from "../lib/privacy/types";
import bs58 from "bs58";
import { createPrivateKey, createPublicKey, sign as edSign } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";

export const API = "http://localhost:4999";
export const APP_ORIGIN = "http://localhost:3200";

// Deterministic REAL Ed25519 test wallet (seed = 32 bytes of 7): Privacy Rings verifies the derivation signature.
export const WALLET_SEED_HEX = "07".repeat(32);
const WALLET_KEY = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(WALLET_SEED_HEX, "hex")]), format: "der", type: "pkcs8" });
export const WALLET_BYTES = Array.from(createPublicKey(WALLET_KEY).export({ format: "der", type: "spki" }).subarray(12));
export const WALLET = bs58.encode(Uint8Array.from(WALLET_BYTES));
export const WALLET_PUBLIC_KEY = createPublicKey(WALLET_KEY);
export const signWithWallet = (message: Uint8Array) => Array.from(edSign(null, Buffer.from(message), WALLET_KEY));
/** Company wallet used by the live-mode fixtures (32 bytes of 3). */
export const COMPANY_WALLET = bs58.encode(Uint8Array.from(Array.from({ length: 32 }, () => 3)));
/** Signature returned by the mocked privacy RPC / test double for sent transactions (64 bytes of 9). */
export const FAKE_SEND_SIG = bs58.encode(new Uint8Array(64).fill(9));
/** Dummy recent blockhash — nothing is ever broadcast. */
const DUMMY_BLOCKHASH = "11111111111111111111111111111111";

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64",
);
export const TEST_PNG = PNG_1x1;

const score = (total: number): QuantumScoreBreakdown => ({
  sealedDevFunds: 20,
  lockedLiquidity: 20,
  revokedAuthorities: 20,
  cloneStatus: 15,
  holderConcentration: Math.min(15, Math.max(0, total - 85)),
  sniperShare: 10,
  total,
});

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

export function makeCoin(over: Partial<Coin> & Pick<Coin, "id" | "name" | "ticker">): Coin {
  return {
    mint: null,
    description: "A test coin.",
    imageUrl: `${API}/img/${over.id}.png`,
    metadataUri: `${API}/meta/${over.id}.json`,
    socials: {},
    creator: WALLET,
    launchType: "standard",
    status: "live",
    createdAt: iso(-60_000),
    liveAt: iso(-30_000),
    revealWindowStart: null,
    revealWindowEnd: null,
    seedCommitment: null,
    revealedSeed: null,
    priceSol: null,
    marketCapSol: null,
    volume24hSol: null,
    holders: null,
    curveProgressBps: null,
    cloneStatus: "original",
    score: score(90),
    entangledWith: null,
    hidden: false,
    flagged: false,
    ...over,
  };
}

export const CONFIG: PlatformConfig = {
  mode: "paper",
  cluster: "devnet",
  programId: "11111111111111111111111111111111",
  audited: false,
  launchFeeLamports: "20000000",
  holderShareBps: 5000,
  buybackBps: 3000,
  reserveBps: 2000,
  superpositionMinWindowSec: 300,
  superpositionMaxWindowSec: 900,
  vaultTimelockSec: 86400,
  perWalletCommitCapLamports: "2000000000",
  paused: { global: false, launches: false, payouts: false, batches: false },
  companyWallet: null,
  tokenMint: null,
  privacy: {
    enabled: true,
    required: true,
    ring: "default",
    programId: "ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW",
    registryProgramId: "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ",
    companyShieldedAddress: null,
    rpcProxyPath: "/v1/privacy/rpc",
    unavailableReason: null,
  },
};

export interface PrivacyMock {
  /** registry record of the test wallet: none | registered without merge encryption | fully registered */
  record: "none" | "merge0" | "full";
  /** wire txs (base64) sent through the privacy RPC proxy */
  sent: string[];
  rpcMethods: string[];
  sprMethods: string[];
  pendingPayouts: number;
}

export interface MockState {
  privacy: PrivacyMock;
  config: PlatformConfig;
  session: SessionUser | null;
  coins: Coin[];
  batches: Record<string, SuperpositionBatch>;
  commits: { coinId: string; lamports: string; filledTokens: string | null; id: string; wallet: string; signature: string | null; createdAt: string }[];
  trades: PublicTrade[];
  holderStats: HolderStats;
  launches: number;
  holdings: { wallet: string; coinId: string; amount: string }[];
  ws: WebSocketRoute[];
  requests: { method: string; path: string; body: unknown }[];
  intents: Record<string, { intent: Intent; polls: number }>;
  balanceLamports: number;
}

/** Live-mode config: private (mocked) payments to the company's shielded address. */
export const LIVE_CONFIG: PlatformConfig = { ...CONFIG, mode: "live", companyWallet: COMPANY_WALLET, privacy: { ...CONFIG.privacy, companyShieldedAddress: COMPANY_WALLET } };

/** The registry record the test wallet's derived keys produce (computed with the real SDK in an ESM helper). */
let recordCache: { owner: string; pda: string; data: string } | null = null;
export function walletRecord(): { owner: string; pda: string; data: string } {
  recordCache ??= JSON.parse(
    execFileSync(process.execPath, [path.join(__dirname, "helpers", "privacy-record.mjs"), WALLET_SEED_HEX], { cwd: path.join(__dirname, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
  ) as { owner: string; pda: string; data: string };
  return recordCache;
}

function makeIntent(over: Partial<Intent> & Pick<Intent, "id" | "kind" | "wallet" | "coinId" | "payAmount">): Intent {
  return {
    payAsset: "sol",
    minOut: null,
    mint: null,
    payTo: null,
    status: "awaiting_payment",
    paymentSignature: null,
    settlementSignatures: [],
    expiresAt: iso(120_000),
    error: null,
    ...over,
  };
}

export function defaultState(): MockState {
  const createdAt = iso(-60_000);
  const sp = makeCoin({
    id: "sp1",
    name: "Schrodinger Cat",
    ticker: "SCAT",
    launchType: "superposition",
    status: "superposition",
    createdAt,
    liveAt: null,
    revealWindowStart: new Date(Date.parse(createdAt) + 5 * 60_000).toISOString(),
    revealWindowEnd: new Date(Date.parse(createdAt) + 15 * 60_000).toISOString(),
    seedCommitment: "ab".repeat(32),
    score: score(88),
  });
  const live = makeCoin({ id: "live1", name: "Photon", ticker: "PHOT", mint: "So11111111111111111111111111111111111111112", priceSol: "0.0000000281", marketCapSol: "28.1", volume24hSol: "12.5", holders: 42, curveProgressBps: 1234 });
  return {
    config: CONFIG,
    session: null,
    coins: [sp, live],
    batches: {
      sp1: {
        coinId: "sp1",
        totalCommittedLamports: "3000000000",
        commitCount: 4,
        perWalletCapLamports: "2000000000",
        windowStart: sp.revealWindowStart!,
        windowEnd: sp.revealWindowEnd!,
        collapsedAt: null,
        clearingPriceSol: null,
        earlyAccessUntil: null,
      },
    },
    commits: [],
    trades: [],
    holderStats: { holderCount: 42, top10Pct: 0.3712, devVaultPct: 0.05 },
    privacy: { record: "none", sent: [], rpcMethods: [], sprMethods: [], pendingPayouts: 0 },
    launches: 0,
    holdings: [],
    ws: [],
    requests: [],
    intents: {},
    balanceLamports: 5_000_000_000,
  };
}

const cors = {
  "access-control-allow-origin": APP_ORIGIN,
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type, accept, spr-tee, spr-tee-enc, spr-tee-ciphertext",
  "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(body) });
}

function rpc(route: Route, state: MockState) {
  const req = route.request().postDataJSON() as { id: number | string; method: string } | { id: number | string; method: string }[];
  const one = (r: { id: number | string; method: string }) => {
    const ctx = { context: { slot: 1, apiVersion: "2.0.0" } };
    switch (r.method) {
      case "getMinimumBalanceForRentExemption":
        return { jsonrpc: "2.0", id: r.id, result: 2_039_280 };
      case "getBalance":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: state.balanceLamports } };
      case "getLatestBlockhash":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: { blockhash: DUMMY_BLOCKHASH, lastValidBlockHeight: 100 } } };
      case "getSignatureStatuses":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: [{ slot: 1, confirmations: null, err: null, confirmationStatus: "finalized" }] } };
      default:
        return { jsonrpc: "2.0", id: r.id, result: null };
    }
  };
  return json(route, Array.isArray(req) ? req.map(one) : one(req));
}

type RpcReq = { id: number | string; method: string; params?: unknown[] };

/** Privacy Rings JSON-RPC proxy (`/v1/privacy/rpc`): registry reads, blockhash, send + confirm. */
function privacyRpc(route: Route, state: MockState) {
  const req = route.request().postDataJSON() as RpcReq | RpcReq[];
  const ctx = { context: { slot: 100, apiVersion: "2.0.0" } };
  const one = (r: RpcReq) => {
    state.privacy.rpcMethods.push(r.method);
    switch (r.method) {
      case "getAccountInfo": {
        const addr = Array.isArray(r.params) ? r.params[0] : null;
        if (state.privacy.record === "none" || addr !== walletRecord().pda) return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: null } };
        const data = Buffer.from(walletRecord().data, "base64");
        if (state.privacy.record === "merge0") data[99] = 0;
        return {
          jsonrpc: "2.0",
          id: r.id,
          result: { ...ctx, value: { data: [data.toString("base64"), "base64"], executable: false, lamports: 1_500_000, owner: CONFIG.privacy.registryProgramId, rentEpoch: 0, space: 100 } },
        };
      }
      case "getMultipleAccounts":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: (Array.isArray(r.params?.[0]) ? (r.params[0] as unknown[]) : []).map(() => null) } };
      case "getProgramAccounts":
        return { jsonrpc: "2.0", id: r.id, result: [] };
      case "getLatestBlockhash":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: { blockhash: DUMMY_BLOCKHASH, lastValidBlockHeight: 1000 } } };
      case "getSlot":
        return { jsonrpc: "2.0", id: r.id, result: 100 };
      case "sendTransaction": {
        state.privacy.sent.push(String(r.params?.[0] ?? ""));
        // the registry "lands": first tx registers (merge disabled), the next enables merge encryption
        state.privacy.record = state.privacy.record === "none" ? "merge0" : "full";
        return { jsonrpc: "2.0", id: r.id, result: FAKE_SEND_SIG };
      }
      case "getSignatureStatuses":
        return { jsonrpc: "2.0", id: r.id, result: { ...ctx, value: [{ slot: 100, confirmations: null, err: null, confirmationStatus: "finalized" }] } };
      default:
        return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: `unmocked ${r.method}` } };
    }
  };
  return json(route, Array.isArray(req) ? req.map(one) : one(req));
}

/** Privacy Rings indexer proxy (`/v1/privacy/spr/{method}`): an empty history (nothing received yet). */
function privacySpr(route: Route, state: MockState, method: string) {
  state.privacy.sprMethods.push(method);
  const req = route.request().postDataJSON() as RpcReq;
  return json(route, { jsonrpc: "2.0", id: req.id, result: { context: { slot: 100, blockTime: 1_700_000_000 }, data: [], paginationToken: null } });
}

export async function mockApi(page: Page, state: MockState) {
  await page.routeWebSocket("ws://localhost:4999/ws", (ws) => {
    state.ws.push(ws);
  });
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const method = req.method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    const path = url.pathname;
    let body: unknown = null;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    state.requests.push({ method, path, body });

    if (path === "/rpc") return rpc(route, state);
    if (path === "/v1/privacy/rpc") return privacyRpc(route, state);
    if (path.startsWith("/v1/privacy/spr/")) return privacySpr(route, state, path.slice("/v1/privacy/spr/".length));
    if (path === "/v1/privacy/status") {
      if (!state.session) return json(route, { error: "unauthorized", code: "unauthorized" }, 401);
      return json(route, { wallet: state.session.wallet, registered: state.privacy.record !== "none", pendingPayouts: state.privacy.pendingPayouts });
    }
    if (path.startsWith("/img/")) return route.fulfill({ status: 200, headers: { ...cors, "content-type": "image/png" }, body: PNG_1x1 });
    if (path === "/health") return json(route, { ok: true });
    if (path === "/v1/config") return json(route, state.config);
    if (path === "/v1/stats") return json(route, { launches: null, sniperBuysBlocked: null, fundsSealedLamports: null, source: "down" });
    if (path === "/v1/auth/me") return json(route, state.session ?? null);
    if (path === "/v1/auth/nonce") return json(route, { nonce: "n1", message: `QUBIT wants you to sign in with your Solana account:\n${(body as { wallet: string }).wallet}\n\nNonce: n1` });
    if (path === "/v1/auth/verify") {
      const b = body as { wallet: string; signature: string };
      if (!b.signature) return json(route, { error: "bad signature", code: "bad_sig" }, 401);
      state.session = { wallet: b.wallet, isAdmin: false };
      return json(route, state.session);
    }
    if (path === "/v1/auth/logout") {
      state.session = null;
      return json(route, { ok: true });
    }
    if (path === "/v1/coins") {
      const tab = url.searchParams.get("tab");
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      let items = state.coins.filter((c) => !c.hidden);
      if (tab === "superposing") items = items.filter((c) => c.status === "superposition");
      if (tab === "migrated") items = items.filter((c) => c.status === "migrated");
      if (tab === "entangled") items = items.filter((c) => c.entangledWith);
      if (q) items = items.filter((c) => `${c.name} ${c.ticker}`.toLowerCase().includes(q));
      return json(route, { items, nextCursor: null });
    }
    const coinM = path.match(/^\/v1\/coins\/([^/]+)(?:\/(\w+))?$/);
    if (coinM) {
      const coin = state.coins.find((c) => c.id === coinM[1]);
      if (!coin) return json(route, { error: "not found", code: "not_found" }, 404);
      switch (coinM[2]) {
        case undefined:
          return json(route, coin);
        case "trades":
          return json(route, state.trades.filter((t) => t.coinId === coin.id));
        case "candles":
          return json(route, []);
        case "holders":
          return json(route, state.holderStats);
        case "vault":
          return json(route, {
            coinId: coin.id,
            address: WALLET,
            owner: WALLET,
            tokenBalance: "50000000000000",
            solBalanceLamports: "0",
            timelockSeconds: 86400,
            wotsPubkeyHash: "00".repeat(32),
            withdrawalNonce: 0,
            pendingWithdrawals: [],
          });
        case "batch": {
          const batch = state.batches[coin.id];
          if (!batch) return json(route, { error: "no batch", code: "not_found" }, 404);
          return json(route, batch);
        }
      }
    }
    if (path.startsWith("/v1/clones/check")) {
      const t = (url.searchParams.get("ticker") ?? "").toUpperCase();
      const isCopy = t === "PEPE";
      return json(route, {
        ticker: t,
        name: url.searchParams.get("name") ?? "",
        isCopy,
        matches: isCopy ? [{ coinId: "x", mint: null, name: "Pepe", ticker: "PEPE", createdAt: iso(-86400_000 * 400), liquiditySol: null, holders: null, cloneStatus: "original", source: "dexscreener" }] : [],
        dexscreenerAvailable: !isCopy,
      });
    }
    if (path.startsWith("/v1/clones/")) return json(route, { ticker: "", name: "", isCopy: false, matches: [], dexscreenerAvailable: true });
    if (path === "/v1/upload") return json(route, { imageUrl: `${API}/img/new.png`, metadataUri: `${API}/meta/new.json` });
    if (path === "/v1/launches") {
      if (!state.session) return json(route, { error: "unauthorized", code: "unauthorized" }, 401);
      const r = body as CreateLaunchRequest;
      state.launches += 1;
      const finalStatus = r.launchType === "superposition" ? "superposition" : "live";
      const live = state.config.mode === "live";
      const existing = state.coins.find((c) => c.id === "new1");
      const coin = existing ?? makeCoin({ id: "new1", name: r.name, ticker: r.ticker, launchType: r.launchType, status: live ? "pending" : finalStatus });
      if (!existing) state.coins.push(coin);
      if (live) {
        // custodial + private: the client pays launch fee + dev buy privately (no unsignedTxs); the rest happens after confirm
        const steps: LaunchStep[] = (["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"] as const).map((id) => ({ id, status: id === "upload" ? "done" : "idle", signature: null, error: null }));
        const resp: CreateLaunchResponse = { launchId: "launch_new1", coin, steps, unsignedTxs: [] };
        return json(route, resp);
      }
      const steps: LaunchStep[] = (["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"] as const).map((id, i) => ({
        id,
        status: "done",
        signature: id === "upload" ? null : `SIM${i}${"x".repeat(40)}`,
        error: null,
      }));
      const resp: CreateLaunchResponse = { launchId: `launch_${coin.id}`, coin, steps, unsignedTxs: [] };
      return json(route, resp);
    }
    const launchConfirmM = path.match(/^\/v1\/launches\/([^/]+)\/confirm$/);
    if (launchConfirmM) {
      const b = body as { step: string; signature: string };
      const coin = state.coins.find((c) => c.id === "new1");
      // the company wallet "finishes" the coin asynchronously
      setTimeout(() => {
        if (coin) coin.status = coin.launchType === "superposition" ? "superposition" : "live";
      }, 1500);
      const steps: LaunchStep[] = (["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"] as const).map((id) => ({
        id,
        status: id === "upload" || id === "finalize" ? "done" : "running",
        signature: id === "finalize" ? b.signature : null,
        error: null,
      }));
      return json(route, { launchId: launchConfirmM[1], steps });
    }
    if (path === "/v1/superposition/commit") {
      if (!state.session) return json(route, { error: "unauthorized", code: "unauthorized" }, 401);
      const b = body as { coinId: string; lamports: string };
      const batch = state.batches[b.coinId]!;
      batch.totalCommittedLamports = (BigInt(batch.totalCommittedLamports) + BigInt(b.lamports)).toString();
      batch.commitCount += 1;
      const c = { id: `c${state.commits.length}`, coinId: b.coinId, wallet: state.session.wallet, lamports: b.lamports, filledTokens: null, signature: "SIMCOMMIT" + "c".repeat(40), createdAt: iso(0) };
      state.commits.push(c);
      // paper: intent already settled, no unsignedTx
      const resp: IntentResponse = {
        intent: makeIntent({ id: `int_commit_${c.id}`, kind: "commit", wallet: c.wallet, coinId: b.coinId, payAmount: b.lamports, status: "settled", paymentSignature: c.signature, settlementSignatures: [] }),
        simulated: true,
      };
      return json(route, resp);
    }
    if (path === "/v1/trade/quote") {
      const b = body as QuoteRequest;
      const big = BigInt(b.amount) >= 5_000_000_000n;
      const resp: QuoteResponse = {
        side: b.side,
        amountIn: b.amount,
        amountOut: b.side === "buy" ? "3500000000000" : "100000000",
        priceImpactBps: big ? 800 : 120,
        feeLamports: "1000000",
        newPriceSol: "0.0000000290",
      };
      return json(route, resp);
    }
    if (path === "/v1/trade") {
      if (!state.session) return json(route, { error: "unauthorized", code: "unauthorized" }, 401);
      const b = body as { coinId: string; side: "buy" | "sell"; amount: string; idempotencyKey: string };
      const base = { kind: b.side, wallet: state.session.wallet, coinId: b.coinId, payAmount: b.amount, payAsset: b.side === "buy" ? ("sol" as const) : ("token" as const), minOut: "1" };
      if (state.config.mode !== "live") {
        const resp: IntentResponse = {
          intent: makeIntent({ ...base, id: `int_${b.idempotencyKey}`, status: "settled", paymentSignature: null, settlementSignatures: ["SIMTRADE" + "z".repeat(40)] }),
          simulated: true,
        };
        return json(route, resp);
      }
      const id = `int_${b.idempotencyKey.slice(0, 8)}`;
      const existing = state.intents[id];
      const coinMint = state.coins.find((c) => c.id === b.coinId)?.mint ?? null;
      const intent = existing?.intent ?? makeIntent({ ...base, id, mint: b.side === "sell" ? coinMint : null, payTo: state.config.privacy?.companyShieldedAddress ?? null });
      state.intents[id] = existing ?? { intent, polls: 0 };
      // live: no unsignedTx — the client pays privately (confidential transfer of payAmount to the company)
      const resp: IntentResponse = { intent, simulated: false };
      return json(route, resp);
    }
    const intentM = path.match(/^\/v1\/intents\/([^/]+)(\/confirm)?$/);
    if (intentM) {
      const rec = state.intents[intentM[1]!];
      if (!rec) return json(route, { error: "intent not found", code: "not_found" }, 404);
      if (intentM[2]) {
        const sig = (body as { signature?: string }).signature ?? null;
        rec.intent = { ...rec.intent, status: "verifying", paymentSignature: sig };
        return json(route, rec.intent);
      }
      rec.polls += 1;
      if (rec.intent.status === "verifying" && rec.polls >= 2) {
        rec.intent = { ...rec.intent, status: "settled", settlementSignatures: ["SETTLE" + "s".repeat(60)] };
      }
      return json(route, rec.intent);
    }
    if (path === "/v1/entangled") return json(route, []);
    if (path.startsWith("/v1/profiles/")) {
      const wallet = path.split("/").pop() ?? "";
      // owner-only
      if (!state.session || state.session.wallet !== wallet) return json(route, { error: "profile is private", code: "forbidden" }, 403);
      const batchOpen = (id: string) => state.batches[id]?.collapsedAt === null;
      return json(route, {
        wallet,
        created: state.coins.filter((c) => c.creator === wallet && c.id === "new1"),
        holdings: state.holdings.filter((h) => h.wallet === wallet).map(({ coinId, amount }) => ({ coinId, amount })),
        trades: [],
        openCommits: state.commits.filter((c) => c.wallet === wallet && batchOpen(c.coinId)),
      });
    }
    if (path.startsWith("/v1/rewards/")) return json(route, { wallet: WALLET, qubitBalance: "0", tier: "none", accruedLamports: "0", claimedLamports: "0", claimableLamports: "0" });
    return json(route, { error: `unmocked ${method} ${path}`, code: "unmocked" }, 404);
  });
}

export function pushWs(state: MockState, e: WsEvent) {
  for (const ws of state.ws) ws.send(JSON.stringify(e));
}

/** Fake Wallet Standard wallet injected before any page script runs. */
export async function injectWallet(page: Page) {
  // real Ed25519 signatures from Node (the page never sees the secret key)
  await page.exposeFunction("__qubitSign", (message: number[]) => signWithWallet(Uint8Array.from(message)));
  await page.addInitScript(
    ({ address, bytes }: { address: string; bytes: number[] }) => {
      type Listener = (props: { accounts?: unknown[] }) => void;
      const listeners: Record<string, Listener[]> = { change: [] };
      const chains = ["solana:devnet", "solana:mainnet", "solana:testnet", "solana:localnet"] as const;
      const featureNames = ["solana:signMessage", "solana:signTransaction", "solana:signAndSendTransaction"];
      const account = { address, publicKey: new Uint8Array(bytes), chains, features: featureNames, label: "Test" };
      let accounts: (typeof account)[] = [];
      const emit = () => listeners.change!.forEach((l) => l({ accounts }));
      const icon =
        "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#EDEDED"/></svg>');
      const wallet = {
        version: "1.0.0" as const,
        name: "Qubit Test Wallet",
        icon,
        chains,
        get accounts() {
          return accounts;
        },
        features: {
          "standard:connect": {
            version: "1.0.0",
            connect: async () => {
              accounts = [account];
              emit();
              return { accounts };
            },
          },
          "standard:disconnect": {
            version: "1.0.0",
            disconnect: async () => {
              accounts = [];
              emit();
            },
          },
          "standard:events": {
            version: "1.0.0",
            on: (event: string, l: Listener) => {
              (listeners[event] ??= []).push(l);
              return () => {
                listeners[event] = (listeners[event] ?? []).filter((x) => x !== l);
              };
            },
          },
          "solana:signMessage": {
            version: "1.0.0",
            signMessage: async (...inputs: { message: Uint8Array }[]) => {
              const w = window as unknown as { __qubitSign: (m: number[]) => Promise<number[]>; __qubitSignedMessages?: number[][] };
              const out = [];
              for (const i of inputs) {
                (w.__qubitSignedMessages ??= []).push(Array.from(i.message));
                out.push({ signedMessage: i.message, signature: Uint8Array.from(await w.__qubitSign(Array.from(i.message))) });
              }
              return out;
            },
          },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0, 1],
            // records what it was asked to sign, then really signs as the fee payer (signature slot 0).
            // v1 wire = message first, signatures last; legacy/v0 = compact-u16 count + signatures first.
            signTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
              const w = window as unknown as { __qubitSigned?: string[]; __qubitSign: (m: number[]) => Promise<number[]> };
              const out = [];
              for (const i of inputs) {
                const tx = new Uint8Array(i.transaction);
                (w.__qubitSigned ??= []).push(btoa(String.fromCharCode(...tx)));
                const v1 = (tx[0]! & 0x80) !== 0;
                const count = v1 ? tx[1]! : tx[0]!; // tests only use < 128 signatures
                const msgStart = v1 ? 0 : 1 + count * 64;
                const msgEnd = v1 ? tx.length - count * 64 : tx.length;
                const sigAt = v1 ? msgEnd : 1;
                const sig = await w.__qubitSign(Array.from(tx.subarray(msgStart, msgEnd)));
                tx.set(sig, sigAt);
                out.push({ signedTransaction: tx });
              }
              return out;
            },
          },
          "solana:signAndSendTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signAndSendTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
              const w = window as unknown as { __qubitSent?: string[] };
              for (const i of inputs) (w.__qubitSent ??= []).push(btoa(String.fromCharCode(...i.transaction)));
              return inputs.map(() => ({ signature: new Uint8Array(64).fill(9) }));
            },
          },
        },
      };
      const register = (api: { register: (w: unknown) => unknown }) => api.register(wallet);
      try {
        window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
      } catch {
        /* ignore */
      }
      window.addEventListener("wallet-standard:app-ready", (e) => register((e as CustomEvent<{ register: (w: unknown) => unknown }>).detail));
    },
    { address: WALLET, bytes: WALLET_BYTES },
  );
}

/**
 * Replace the Privacy Rings SDK boundary with the e2e test double (only honored by NEXT_PUBLIC_E2E=1 builds).
 * The double still drives the real wallet bridge (signMessage + raw signTransaction).
 */
export async function injectPrivacyDouble(page: Page, cfg: Partial<PrivacyDoubleConfigShape> = {}) {
  const full: PrivacyDoubleConfigShape = { registered: true, balances: {}, signature: FAKE_SEND_SIG, calls: [], ...cfg };
  await page.addInitScript((c: PrivacyDoubleConfigShape) => {
    (window as unknown as { __QUBIT_PRIVACY_DOUBLE__: PrivacyDoubleConfigShape }).__QUBIT_PRIVACY_DOUBLE__ = c;
  }, full);
}

export async function privacyDoubleCalls(page: Page): Promise<PrivacyDoubleConfigShape["calls"]> {
  return page.evaluate(() => (window as unknown as { __QUBIT_PRIVACY_DOUBLE__?: { calls: PrivacyDoubleConfigShape["calls"] } }).__QUBIT_PRIVACY_DOUBLE__?.calls ?? []);
}

/** Enable the private wallet from the first gate on the page. */
export async function enablePrivateWallet(page: Page) {
  await page.getByTestId("enable-private-wallet").first().click();
  await expect(page.getByTestId("private-wallet-required")).toHaveCount(0);
}

/** Connect the fake wallet through the custom modal; SIWS runs automatically. */
export async function connectAndSignIn(page: Page) {
  await page.getByTestId("connect-wallet").click();
  await page.getByRole("dialog", { name: "Connect a wallet" }).getByRole("button", { name: /Qubit Test Wallet/ }).click();
  await expect(page.getByTestId("session-authed")).toBeVisible();
}

type Fixtures = { consoleErrors: string[]; api: MockState; autoGuard: void };

export const test = base.extend<Fixtures>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      errors.push(`console: ${m.text()} @ ${m.location().url}`);
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    await use(errors);
  },
  api: async ({ page }, use) => {
    const state = defaultState();
    await mockApi(page, state);
    await injectWallet(page);
    await use(state);
  },
  autoGuard: [
    async ({ consoleErrors }, use) => {
      await use();
      expect(consoleErrors, "no console errors / page errors").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
