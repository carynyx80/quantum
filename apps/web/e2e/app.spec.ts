import { SystemProgram, Transaction } from "@solana/web3.js";
// Runtime import from source (the dist ESM uses `export * as`, which the test transpiler rejects).
import { SIDEBAR_ITEMS } from "../../../packages/shared/src/constants";
import { MEMO_PROGRAM_ID, memoForIntent } from "../../../packages/shared/src/intents";
import { COMPANY_WALLET, connectAndSignIn, expect, FAKE_SEND_SIG, LIVE_CONFIG, makeCoin, pushWs, test, TEST_PNG, type MockState } from "./fixtures";
import type { Page } from "@playwright/test";

/** Decode the txs the fake wallet was asked to sign + send. */
async function sentTxs(page: Page): Promise<Transaction[]> {
  const sent = await page.evaluate(() => (window as unknown as { __qubitSent?: string[] }).__qubitSent ?? []);
  return sent.map((b64) => Transaction.from(Buffer.from(b64, "base64")));
}

function expectPaymentTx(tx: Transaction, memo: string, lamports: bigint) {
  const m = tx.instructions.find((ix) => ix.programId.toBase58() === MEMO_PROGRAM_ID);
  expect(m?.data.toString("utf8")).toBe(memo);
  const transfer = tx.instructions.find((ix) => ix.programId.equals(SystemProgram.programId));
  expect(transfer?.keys[1]?.pubkey.toBase58()).toBe(COMPANY_WALLET);
  expect(transfer?.data.readBigUInt64LE(4)).toBe(lamports);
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
    await expect(page.getByText("THE FIRST QUANTUM LAUNCHPAD.").first()).toBeVisible();
  });

  test("/enter with the cinematic flag lands on /app", async ({ page, api }) => {
    void api;
    await page.addInitScript(() => window.sessionStorage.setItem("qubit:cinematic", "1"));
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
    expect(download.suggestedFilename()).toMatch(/^qubit-vault-qcat-key0\.json$/);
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
    await page.getByTestId("trade-amount").fill("0.1");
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

test.describe("live intents (custodial)", () => {
  test("live trade: sign payment tx -> intentConfirm -> poll -> settled", async ({ page, api }) => {
    goLive(api);
    await page.goto("/app/coin/live1");
    await expect(page.getByTestId("mode-pill")).toHaveText(/Live/i);
    const notice = page.getByTestId("trade-panel").getByTestId("custodial-notice");
    await expect(notice).toContainText("QUBIT runs off-chain");
    await expect(notice.getByRole("link")).toHaveAttribute("href", new RegExp(`solscan\\.io/account/${COMPANY_WALLET}`));
    await connectAndSignIn(page);
    await page.getByTestId("trade-amount").fill("0.1");
    await expect(page.getByTestId("quote-out")).toContainText("3,500,000 PHOT");

    // double-click must never create two intents
    await page.getByTestId("trade-submit").dblclick();
    const status = page.getByTestId("trade-intent");
    await expect(status).toHaveAttribute("data-status", "verifying");
    await expect(status).toContainText("Verifying on-chain (finalized)");
    await expect(status).toHaveAttribute("data-status", "settled", { timeout: 20_000 });
    await expect(status).toContainText("Settled");

    expect(api.requests.filter((r) => r.method === "POST" && r.path === "/v1/trade")).toHaveLength(1);
    const intentId = Object.keys(api.intents)[0]!;
    const confirm = api.requests.filter((r) => r.path === `/v1/intents/${intentId}/confirm`);
    expect(confirm).toHaveLength(1);
    expect(confirm[0]!.body).toEqual({ signature: FAKE_SEND_SIG });
    expect(api.requests.filter((r) => r.method === "GET" && r.path === `/v1/intents/${intentId}`).length).toBeGreaterThanOrEqual(2);

    // Solscan links for payment + settlement
    const links = status.getByRole("link");
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAttribute("href", `https://solscan.io/tx/${FAKE_SEND_SIG}?cluster=devnet`);
    await expect(links.nth(1)).toHaveAttribute("href", /solscan\.io\/tx\/SETTLE/);

    // the wallet signed exactly the server-built payment: SOL transfer to the company wallet + memo
    const txs = await sentTxs(page);
    expect(txs).toHaveLength(1);
    expectPaymentTx(txs[0]!, memoForIntent(intentId), 100_000_000n);
  });

  test("live launch: balance check blocks submit", async ({ page, api }) => {
    goLive(api);
    api.balanceLamports = 1_000_000; // 0.001 SOL
    await page.goto("/app/launch");
    await connectAndSignIn(page);
    await expect(page.getByTestId("insufficient-balance")).toBeVisible();
    await expect(page.getByTestId("launch-submit")).toBeDisabled();
  });

  test("live launch: mainnet confirmation, one payment, company wallet finishes setup", async ({ page, api }) => {
    goLive(api);
    await page.goto("/app/launch");
    await connectAndSignIn(page);
    await fillLaunchForm(page);
    await expect(page.getByTestId("cost-breakdown")).toContainText("0.03 SOL"); // 0.02 fee + 0.01 buffer
    await page.getByTestId("launch-submit").click();
    const confirmStep = page.getByTestId("launch-confirm-step");
    await expect(confirmStep).toContainText(`You are sending 0.02 SOL on devnet to ${COMPANY_WALLET.slice(0, 4)}…${COMPANY_WALLET.slice(-4)}`);
    expect(api.requests.some((r) => r.path === "/v1/launches")).toBe(false); // nothing sent before confirming
    await page.getByTestId("launch-confirm").click();

    await expect(page.getByTestId("launch-success")).toBeVisible({ timeout: 30_000 });
    for (const id of ["upload", "finalize", "create_mint", "init_curve", "init_vault", "dev_buy"]) {
      await expect(page.getByTestId(`step-${id}`)).toHaveAttribute("data-status", "done");
    }
    await expect(page.getByTestId("step-finalize").getByRole("link")).toHaveAttribute("href", `https://solscan.io/tx/${FAKE_SEND_SIG}?cluster=devnet`);
    const confirm = api.requests.find((r) => r.path === "/v1/launches/launch_new1/confirm");
    expect(confirm?.body).toEqual({ step: "finalize", signature: FAKE_SEND_SIG });
    const txs = await sentTxs(page);
    expect(txs).toHaveLength(1);
    expectPaymentTx(txs[0]!, memoForIntent("launch_new1"), 20_000_000n);
  });
});
