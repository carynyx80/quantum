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
  Trade,
  WsEvent,
} from "@qubit/shared";
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
// Runtime import from source (the dist ESM uses `export * as`, which the test transpiler rejects).
import { MEMO_PROGRAM_ID, memoForIntent } from "../../../packages/shared/src/intents";

export const API = "http://localhost:4999";
export const APP_ORIGIN = "http://localhost:3200";

// Deterministic test wallet: 32 bytes of 7.
export const WALLET_BYTES = Array.from({ length: 32 }, () => 7);
export const WALLET = bs58.encode(Uint8Array.from(WALLET_BYTES));
/** Company wallet used by the live-mode fixtures (32 bytes of 3). */
export const COMPANY_WALLET = bs58.encode(Uint8Array.from(Array.from({ length: 32 }, () => 3)));
/** Signature the fake wallet returns from signAndSendTransaction (64 bytes of 9). */
export const FAKE_SEND_SIG = bs58.encode(new Uint8Array(64).fill(9));
/** Dummy recent blockhash (32 zero bytes) — the tx is never broadcast. */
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
};

export interface MockState {
  config: PlatformConfig;
  session: SessionUser | null;
  coins: Coin[];
  batches: Record<string, SuperpositionBatch>;
  commits: { coinId: string; lamports: string; filledTokens: string | null; id: string; wallet: string; signature: string | null; createdAt: string }[];
  trades: Trade[];
  launches: number;
  holdings: { wallet: string; coinId: string; amount: string }[];
  ws: WebSocketRoute[];
  requests: { method: string; path: string; body: unknown }[];
  intents: Record<string, { intent: Intent; polls: number }>;
  balanceLamports: number;
}

/** Live-mode config: real (mocked) payments to the company wallet. */
export const LIVE_CONFIG: PlatformConfig = { ...CONFIG, mode: "live", companyWallet: COMPANY_WALLET };

/**
 * A real serialized legacy Transaction, shaped like the API's payment tx: priority fee + SOL transfer to the
 * company wallet + memo `qubit:v1:<intentId>`. Unsigned; dummy blockhash.
 */
export function buildPaymentTx(intentId: string, lamports: bigint, payer = WALLET): string {
  const tx = new Transaction({ feePayer: new PublicKey(payer), recentBlockhash: DUMMY_BLOCKHASH });
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }));
  tx.add(SystemProgram.transfer({ fromPubkey: new PublicKey(payer), toPubkey: new PublicKey(COMPANY_WALLET), lamports }));
  tx.add(new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from(memoForIntent(intentId), "utf8") }));
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

function makeIntent(over: Partial<Intent> & Pick<Intent, "id" | "kind" | "wallet" | "coinId" | "payAmount">): Intent {
  return {
    payAsset: "sol",
    minOut: null,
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
  "access-control-allow-headers": "content-type, accept",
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
          return json(route, []);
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
        // custodial: one payment tx (launch fee + dev buy) to the company wallet; the rest happens after confirm
        const steps: LaunchStep[] = (["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"] as const).map((id) => ({ id, status: id === "upload" ? "done" : "idle", signature: null, error: null }));
        const pay = BigInt(state.config.launchFeeLamports) + BigInt(r.devBuyLamports);
        const resp: CreateLaunchResponse = { launchId: "launch_new1", coin, steps, unsignedTxs: [buildPaymentTx("launch_new1", pay)] };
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
      const intent = existing?.intent ?? makeIntent({ ...base, id });
      state.intents[id] = existing ?? { intent, polls: 0 };
      const resp: IntentResponse = { intent, unsignedTx: buildPaymentTx(id, BigInt(b.amount)), simulated: false };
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
            signMessage: async (...inputs: { message: Uint8Array }[]) =>
              inputs.map((i) => ({ signedMessage: i.message, signature: new Uint8Array(64).fill(7) })),
          },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signTransaction: async (...inputs: { transaction: Uint8Array }[]) => inputs.map((i) => ({ signedTransaction: i.transaction })),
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
