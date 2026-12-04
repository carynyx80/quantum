import { verify } from "node:crypto";
import bs58 from "bs58";
// Runtime import from source (the dist ESM uses `export * as`, which the test transpiler rejects).
import { SIDEBAR_ITEMS } from "../../../packages/shared/src/constants";
import {
  API,
  APP_ORIGIN,
  COMPANY_WALLET,
  connectAndSignIn,
  enablePrivateWallet,
  expect,
  FAKE_SEND_SIG,
  injectPrivacyDouble,
  LIVE_CONFIG,
  makeCoin,
  privacyDoubleCalls,
  pushWs,
  test,
  TEST_PNG,
  WALLET,
  WALLET_PUBLIC_KEY,
  type MockState,
} from "./fixtures";
import type { Page } from "@playwright/test";

/** Wire txs (base64) the fake wallet was asked to sign. */
const signedTxs = (page: Page) => page.evaluate(() => (window as unknown as { __qubitSigned?: string[] }).__qubitSigned ?? []);

/**
 * Parse a v1 wire tx (message first, signatures last). Message layout (kit decodePartiallyDecodedV1Transaction):
 * [0]=0x81 prefix, [1]=numRequiredSignatures, [2..3] header, [4..7] config mask, [8..39] blockhash,
 * [40] numInstructions, [41] numAddresses, [42..] static addresses (fee payer first).
 */
function parseWire(b64: string): { version: number | "legacy"; feePayer: string; message: Buffer; signature: Buffer } {
  const wire = Buffer.from(b64, "base64");
  const prefix = wire[0]!;
  if (!(prefix & 0x80)) return { version: "legacy", feePayer: "", message: wire, signature: Buffer.alloc(0) };
  const count = wire[1]!;
  const message = wire.subarray(0, wire.length - count * 64);
  return { version: prefix & 0x7f, feePayer: bs58.encode(wire.subarray(42, 74)), message, signature: wire.subarray(message.length, message.length + 64) };
}

async function fillLaunchForm(page: Page) {
  await page.getByLabel("Name", { exact: true }).fill("Quantum Cat");
  await page.getByLabel("Ticker", { exact: true }).fill("QCAT");
  await expect(page.getByText("$QCAT looks original.")).toBeVisible();
  await page.getByTestId("image-input").setInputFiles({ name: "cat.png", mimeType: "image/png", buffer: TEST_PNG });
  await page.getByTestId("crop-confirm").click();
  await expect(page.getByAltText("Coin image preview")).toBeVisible();
  await Promise.all([page.waitForEvent("download"), page.getByTestId("download-keyfile").click()]);
}

const goLive = (api: MockState) => {
  api.config = LIVE_CONFIG;
};

test.describe("marketing entry", () => {
  test("homepage shows the headline", async ({ page, api }) => {
    void api;
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "THE FIRST PRIVACY QUANTUM LAUNCHPAD POWERED BY HELIUS PRIVACY RINGS." })).toBeVisible();
  });

  test("/enter with the cinematic flag lands on /app", async ({ page, api }) => {
    void api;
    await page.addInitScript(() => window.sessionStorage.setItem("agorand:cinematic", "1"));
    await page.goto("/enter");
    await page.waitForURL(/\/app$/);
    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
  });
});

test.describe("wallet + session", () => {
  test("connect, sign in, disconnect, reconnect", async ({ page, api }) => {
    await page.goto("/app");
    await expect(page.getByTestId("mode-pill")).toHaveText(/Paper.*devnet/i);
    await connectAndSignIn(page);
    expect(api.session?.wallet).toBeTruthy();
    expect(api.requests.some((r) => r.path === "/v1/auth/verify")).toBe(true);

    // disconnect -> logout API
    await page.getByTestId("wallet-menu").click();
    await page.getByTestId("disconnect").click();
    await expect(page.getByTestId("connect-wallet")).toBeVisible();
    await expect.poll(() => api.session).toBeNull();
    expect(api.requests.some((r) => r.path === "/v1/auth/logout")).toBe(true);

    // reconnect -> signs in again
    await connectAndSignIn(page);

    // reload -> autoConnect + cookie session persists without a new signature
    const verifies = api.requests.filter((r) => r.path === "/v1/auth/verify").length;
    await page.reload();
    await expect(page.getByTestId("session-authed")).toBeVisible();
    expect(api.requests.filter((r) => r.path === "/v1/auth/verify").length).toBe(verifies);
  });
});

test.describe("shell", () => {
  test("sidebar lists every menu (admin hidden for non-admin)", async ({ page, api, isMobile }) => {
    void api;
    await page.goto("/app");
    if (isMobile) await page.getByTestId("hamburger").click();
    const nav = page.getByRole("navigation", { name: "App" }).first();
    for (const item of SIDEBAR_ITEMS) {
      const link = nav.getByRole("link", { name: item.label, exact: true });
      if ("adminOnly" in item && item.adminOnly) await expect(link).toHaveCount(0);
      else await expect(link).toBeVisible();
    }
    await expect(page.getByTestId("beta-badge").first()).toBeAttached();
  });

  test("mobile drawer opens, traps Esc, navigates", async ({ page, api }) => {
    void api;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app");
    await expect(page.getByTestId("sidebar")).toBeHidden();
    const burger = page.getByTestId("hamburger");
    const box = await burger.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
    await burger.click();
    const drawer = page.getByTestId("mobile-drawer");
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await burger.click();
    await drawer.getByRole("link", { name: "Docs", exact: true }).click();
    await page.waitForURL(/\/app\/docs$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByRole("heading", { name: "Docs", level: 1 })).toBeVisible();
  });

  test("$qAGORAND token page; legacy /app/qubit redirects", async ({ page, api }) => {
    void api;
    await page.goto("/app/qubit");
    await page.waitForURL(/\/app\/agorand$/);
    await expect(page.getByRole("heading", { name: "$qAGORAND", level: 1 })).toBeVisible();
    await expect(page.getByTestId("agorand-mint")).toBeVisible();
  });
});

test.describe("discover", () => {
  test("renders coins from the API and live WS inserts", async ({ page, api }) => {
    await page.goto("/app");
    await expect(page.getByTestId("coin-card")).toHaveCount(1); // superposing tab
    await expect(page.getByTestId("status-superposition").first()).toBeVisible();
    await expect(page.getByTestId("ws-status")).toHaveText(/Live updates/);
    pushWs(api, {
      type: "coin.created",
      coin: makeCoin({ id: "ws1", name: "Wave Function", ticker: "WAVE", status: "superposition", launchType: "superposition" }),
    });
    await expect(page.getByTestId("coin-card")).toHaveCount(2);
    await page.getByRole("tab", { name: "New" }).click();
    await expect(page.getByText("Photon")).toBeVisible();
  });
});

test.describe("launch", () => {
  test("paper launch: crop, keyfile, stepper completes", async ({ page, api }) => {
    await page.goto("/app/launch");
    await connectAndSignIn(page);
    await expect(page.getByTestId("launch-submit")).toBeDisabled(); // gated until the private wallet is on
    await enablePrivateWallet(page);

    await page.getByLabel("Name", { exact: true }).fill("Quantum Cat");
    await page.getByLabel("Ticker", { exact: true }).fill("pepe");
    await expect(page.getByTestId("copy-warning")).toBeVisible();
    await expect(page.getByText(/DexScreener\) is unavailable/)).toBeVisible();
    await page.getByLabel("Ticker", { exact: true }).fill("QCAT");
    await expect(page.getByText("$QCAT looks original.")).toBeVisible();

    await page.getByTestId("image-input").setInputFiles({ name: "cat.png", mimeType: "image/png", buffer: TEST_PNG });
    await page.getByTestId("crop-confirm").click();
    await expect(page.getByAltText("Coin image preview")).toBeVisible();

    await expect(page.getByTestId("cost-breakdown")).toContainText("0.02 SOL");

    // must download the vault keyfile first
    await page.getByTestId("launch-submit").click();
    await expect(page.getByTestId("launch-error")).toContainText("keyfile");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-keyfile").click()]);
    expect(download.suggestedFilename()).toMatch(/^agorand-vault-qcat-key0\.json$/);
    const keyfile = JSON.parse(await (await import("node:fs/promises")).readFile((await download.path())!, "utf8")) as { seedHex: string; keyIndex: number };
    expect(keyfile.seedHex).toMatch(/^[0-9a-f]{64}$/);
    expect(keyfile.keyIndex).toBe(0);

    await page.getByTestId("launch-submit").click();
    await expect(page.getByTestId("launch-success")).toBeVisible();
    for (const id of ["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"]) {
      await expect(page.getByTestId(`step-${id}`)).toHaveAttribute("data-status", "done");
    }
    await expect(page.getByTestId("launch-stepper")).toContainText("simulated");

    const launch = api.requests.find((r) => r.path === "/v1/launches")?.body as Record<string, unknown>;
    expect(launch.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(launch.wotsPubkeyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(launch.seedCommitment).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(launch)).not.toContain(keyfile.seedHex); // WOTS seed never leaves the browser
    await page.getByTestId("view-coin").click();
    await page.waitForURL(/\/app\/coin\/new1$/);
  });
});

test.describe("superposition", () => {
  test("commit then collapse shows exactly one clearing price", async ({ page, api }) => {
    await page.goto("/app/coin/sp1");
    await expect(page.getByTestId("coin-mint")).toContainText("sealed in superposition");
    await expect(page.getByTestId("collapse-window")).toHaveText("Collapse between T+5m and T+15m");
    await connectAndSignIn(page);
    await expect(page.getByTestId("private-wallet-required")).toBeVisible();
    await enablePrivateWallet(page);
    await page.getByLabel("Commit SOL").fill("0.5");
    await page.getByTestId("commit-submit").click();
    await expect(page.getByTestId("commit-total")).toHaveText("3.5 SOL");
    await expect(page.getByTestId("commit-intent")).toHaveAttribute("data-status", "settled");

    const batch = { ...api.batches.sp1!, collapsedAt: new Date().toISOString(), clearingPriceSol: "0.0000000312" };
    api.batches.sp1 = batch;
    api.holdings.push({ wallet: api.session!.wallet, coinId: "sp1", amount: "16025641025641" });
    pushWs(api, { type: "batch.collapsed", batch, mint: "So11111111111111111111111111111111111111112" });
    await expect(page.getByTestId("clearing-price")).toHaveCount(1);
    await expect(page.getByTestId("clearing-price")).toContainText("3.120e-8");
    await expect(page.getByTestId("my-fill")).toContainText("SCAT");
  });
});

test.describe("trading", () => {
  test("quote then trade (paper)", async ({ page, api }) => {
    await page.goto("/app/coin/live1");
    await expect(page.getByTestId("chart-empty")).toHaveText("No trades indexed yet");
    await connectAndSignIn(page);
    await expect(page.getByTestId("private-wallet-required")).toBeVisible();
    await page.getByTestId("trade-amount").fill("0.1");
    await expect(page.getByTestId("trade-submit")).toBeDisabled();
    await enablePrivateWallet(page);
    await expect(page.getByTestId("quote-out")).toContainText("3,500,000 PHOT");
    await expect(page.getByTestId("impact-warning")).toHaveCount(0);
    await page.getByTestId("trade-submit").click();
    await expect(page.getByTestId("trade-result")).toContainText("simulated");
    await expect(page.getByTestId("trade-intent")).toHaveAttribute("data-status", "settled");
    await expect(page.getByTestId("trade-intent")).toContainText("paper · simulated");
    await expect(page.getByTestId("custodial-notice").first()).toContainText("held by the company wallet");
    const trade = api.requests.find((r) => r.path === "/v1/trade")?.body as Record<string, unknown>;
    expect(trade).toMatchObject({ coinId: "live1", side: "buy", amount: "100000000", slippageBps: 100 });

    await page.getByTestId("trade-amount").fill("6");
    await expect(page.getByTestId("impact-warning")).toBeVisible();
  });
});

test.describe("live intents (private)", () => {
  test("live trade: private payment -> intentConfirm -> poll -> settled", async ({ page, api }) => {
    goLive(api);
    await injectPrivacyDouble(page, { registered: true, balances: { sol: "500000000" } });
    await page.goto("/app/coin/live1");
    await expect(page.getByTestId("mode-pill")).toHaveText(/Live/i);
    const notice = page.getByTestId("trade-panel").getByTestId("custodial-notice");
    await expect(notice).toContainText("AGORAND runs off-chain");
    await connectAndSignIn(page);
    await enablePrivateWallet(page);
    await page.getByTestId("trade-amount").fill("0.1");
    await expect(page.getByTestId("quote-out")).toContainText("3,500,000 PHOT");

    // double-click must never create two intents
    await page.getByTestId("trade-submit").dblclick();
    const status = page.getByTestId("trade-intent");
    await expect(status).toHaveAttribute("data-status", "settled", { timeout: 20_000 });
    await expect(status).toContainText("Settled");

    expect(api.requests.filter((r) => r.method === "POST" && r.path === "/v1/trade")).toHaveLength(1);
    const intentId = Object.keys(api.intents)[0]!;
    const confirm = api.requests.filter((r) => r.path === `/v1/intents/${intentId}/confirm`);
    expect(confirm).toHaveLength(1);
    expect(confirm[0]!.body).toEqual({ signature: FAKE_SEND_SIG });
    expect(api.requests.filter((r) => r.method === "GET" && r.path === `/v1/intents/${intentId}`).length).toBeGreaterThanOrEqual(1);

    // exactly one confidential transfer of payAmount to AGORAND's shielded address; no public deposit needed
    const calls = await privacyDoubleCalls(page);
    expect(calls).toEqual([{ op: "transfer", mint: null, amount: "100000000", recipient: COMPANY_WALLET }]);
    await expect(page.getByTestId("deposit-consent")).toHaveCount(0);
  });

  test("live trade: short private balance asks consent for a public deposit first", async ({ page, api }) => {
    goLive(api);
    await injectPrivacyDouble(page, { registered: true, balances: { sol: "40000000" } });
    await page.goto("/app/coin/live1");
    await connectAndSignIn(page);
    await enablePrivateWallet(page);
    await page.getByTestId("trade-amount").fill("0.1");
    await expect(page.getByTestId("quote-out")).toContainText("3,500,000 PHOT");
    await page.getByTestId("trade-submit").click();
    const consent = page.getByTestId("deposit-consent");
    await expect(consent).toBeVisible();
    await expect(page.getByTestId("deposit-public-note")).toContainText("This deposit is public on-chain; the payment after it is private");
    await expect(consent).toContainText("0.06");
    await page.getByTestId("deposit-confirm").click();
    await expect(page.getByTestId("trade-intent")).toHaveAttribute("data-status", "settled", { timeout: 20_000 });
    expect(await privacyDoubleCalls(page)).toEqual([
      { op: "deposit", mint: null, amount: "60000000" },
      { op: "transfer", mint: null, amount: "100000000", recipient: COMPANY_WALLET },
    ]);
  });

  test("live trade: cancelling the deposit sends nothing", async ({ page, api }) => {
    goLive(api);
    await injectPrivacyDouble(page, { registered: true, balances: {} });
    await page.goto("/app/coin/live1");
    await connectAndSignIn(page);
    await enablePrivateWallet(page);
    await page.getByTestId("trade-amount").fill("0.1");
    await expect(page.getByTestId("quote-out")).toContainText("3,500,000 PHOT");
    await page.getByTestId("trade-submit").click();
    await page.getByTestId("deposit-cancel").click();
    await expect(page.getByTestId("deposit-consent")).toHaveCount(0);
    expect(await privacyDoubleCalls(page)).toEqual([]);
    expect(api.requests.some((r) => r.path.endsWith("/confirm"))).toBe(false);
  });

  test("live launch: balance check blocks submit", async ({ page, api }) => {
    goLive(api);
    await injectPrivacyDouble(page, { registered: true, balances: {} });
    api.balanceLamports = 1_000_000; // 0.001 SOL
    await page.goto("/app/launch");
    await connectAndSignIn(page);
    await enablePrivateWallet(page);
    await expect(page.getByTestId("insufficient-balance")).toBeVisible();
    await expect(page.getByTestId("launch-submit")).toBeDisabled();
  });

  test("live launch: confirmation, one private payment, company wallet finishes setup", async ({ page, api }) => {
    goLive(api);
    await injectPrivacyDouble(page, { registered: false, balances: { sol: "20000000" } });
    await page.goto("/app/launch");
    await connectAndSignIn(page);
    await enablePrivateWallet(page); // not registered -> the double's register runs through the real wallet bridge
    await fillLaunchForm(page);
    await expect(page.getByTestId("cost-breakdown")).toContainText("0.01 SOL"); // private covers the fee: only the buffer is public
    await page.getByTestId("launch-submit").click();
    const confirmStep = page.getByTestId("launch-confirm-step");
    await expect(confirmStep).toContainText(`You are paying 0.02 SOL privately on devnet to ${COMPANY_WALLET.slice(0, 4)}…${COMPANY_WALLET.slice(-4)}`);
    expect(api.requests.some((r) => r.path === "/v1/launches")).toBe(false); // nothing sent before confirming
    await page.getByTestId("launch-confirm").click();

    await expect(page.getByTestId("launch-success")).toBeVisible({ timeout: 30_000 });
    for (const id of ["upload", "finalize", "create_mint", "init_curve", "init_vault", "dev_buy"]) {
      await expect(page.getByTestId(`step-${id}`)).toHaveAttribute("data-status", "done");
    }
    const confirm = api.requests.find((r) => r.path === "/v1/launches/launch_new1/confirm");
    expect(confirm?.body).toEqual({ step: "finalize", signature: FAKE_SEND_SIG });
    expect(await privacyDoubleCalls(page)).toEqual([
      { op: "register", mint: null, amount: "0" },
      { op: "transfer", mint: null, amount: "20000000", recipient: COMPANY_WALLET },
    ]);
    // the wallet signed through the raw Wallet Standard bridge (register + transfer)
    expect(await signedTxs(page)).toHaveLength(2);
  });
});

test.describe("private wallet (real SDK, mocked proxy)", () => {
  test("already registered: derives keys from one signature, sends nothing, shows 0 SOL", async ({ page, api }) => {
    goLive(api);
    api.privacy.record = "full";
    await page.goto("/app/portfolio");
    await connectAndSignIn(page);
    await page.getByTestId("enable-private-wallet").first().click();
    await expect(page.getByTestId("private-wallet-ready")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("private-sol")).toContainText("0 SOL", { timeout: 30_000 });
    expect(api.privacy.sent).toHaveLength(0);
    expect(await signedTxs(page)).toHaveLength(0);
    // the derivation signature is over the Solana off-chain message envelope (0xff "solana offchain")
    const msgs = await page.evaluate(() => (window as unknown as { __qubitSignedMessages?: number[][] }).__qubitSignedMessages ?? []);
    const derive = msgs.map((m) => Buffer.from(m)).find((b) => b[0] === 0xff);
    expect(derive?.subarray(1, 16).toString("latin1")).toBe("solana offchain");
    // only our proxy was used; never Helius directly
    expect(api.privacy.rpcMethods).toContain("getAccountInfo");
    expect(api.privacy.sprMethods.length).toBeGreaterThan(0);
  });

  test("not registered: registers + enables merge encryption via the proxy RPC (v1 txs, wallet pays)", async ({ page, api }) => {
    goLive(api);
    api.privacy.record = "none";
    await page.goto("/app/portfolio");
    await connectAndSignIn(page);
    await page.getByTestId("enable-private-wallet").first().click();
    await expect(page.getByTestId("private-wallet-ready")).toBeVisible({ timeout: 60_000 });
    expect(api.privacy.sent).toHaveLength(2);
    for (const tx of api.privacy.sent) {
      const parsed = parseWire(tx);
      expect(parsed.version).toBe(1);
      expect(parsed.feePayer).toBe(WALLET); // the user's wallet pays (the API attributes payments by fee payer)
      expect(verify(null, parsed.message, WALLET_PUBLIC_KEY, parsed.signature)).toBe(true); // wallet really signed v1 bytes
    }
    expect(api.privacy.record).toBe("full");
  });
});

test.describe("site privacy", () => {
  test("trades feed shows no wallets; holders show stats only", async ({ page, api }) => {
    api.trades = [
      { id: "t1", coinId: "live1", side: "buy", solLamports: "100000000", tokenAmount: "3500000000000", priceSol: "0.0000000285", blockTime: new Date().toISOString() },
    ];
    await page.goto("/app/coin/live1");
    await expect(page.getByTestId("trade-row")).toHaveCount(1);
    await expect(page.getByText("Wallets private").first()).toBeVisible();
    const holders = page.getByTestId("holder-stats");
    await expect(holders).toContainText("Individual holders and amounts are private");
    await expect(page.getByTestId("holder-count")).toContainText("42");
    await expect(page.getByTestId("holder-top10")).toContainText("37.1");
  });

  test("portfolios are owner-only: a 403 from the API shows Private", async ({ page, api, consoleErrors }) => {
    void api;
    // the API answers 403 for anyone but the signed-in owner
    await page.route(`${API}/v1/profiles/**`, (route) =>
      route.fulfill({ status: 403, contentType: "application/json", headers: { "access-control-allow-origin": APP_ORIGIN, "access-control-allow-credentials": "true" }, body: JSON.stringify({ error: "profile is private", code: "forbidden" }) }),
    );
    await page.goto("/app/portfolio");
    await connectAndSignIn(page);
    await expect(page.getByText("Private", { exact: true })).toBeVisible();
    await expect(page.getByText("only visible to its signed-in owner")).toBeVisible();
    // the browser logs the (expected) 403 resource load; nothing else may error
    expect(consoleErrors.every((e) => e.includes("status of 403") && e.includes("/v1/profiles/"))).toBe(true);
    consoleErrors.splice(0);
  });

  test("docs explain Privacy Rings; homepage has Private by default", async ({ page, api }) => {
    void api;
    await page.goto("/app/docs");
    const sec = page.locator("#privacy");
    await expect(sec).toContainText("Private by Helius Privacy Rings");
    await expect(sec.getByRole("link", { name: /helius/i }).first()).toHaveAttribute("href", "https://www.helius.dev/docs/privacy");
    await page.goto("/");
    const home = page.getByTestId("home-privacy");
    await expect(home).toContainText("Private by default");
    await expect(home).toContainText("Beta, unaudited");
  });

  test("paper portfolio: private wallet card enables (simulated)", async ({ page, api }) => {
    api.privacy.pendingPayouts = 2;
    await page.goto("/app/portfolio");
    await connectAndSignIn(page);
    await expect(page.getByTestId("private-wallet-card")).toBeVisible();
    await expect(page.getByTestId("pending-payouts")).toContainText("2 payouts");
    await page.getByTestId("private-wallet-card").getByTestId("enable-private-wallet").click();
    await expect(page.getByTestId("private-wallet-ready")).toContainText("paper (simulated)");
  });
});
