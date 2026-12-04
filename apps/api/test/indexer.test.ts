import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import type { Intent, IntentResponse } from "@qubit/shared";
import { backfill } from "../src/indexer/indexer.js";
import { effective } from "../src/services/guards.js";
import { runRecon } from "../src/services/recon.js";
import { _resetCompanyWalletCache, companySecretEnvName } from "../src/wallet/company.js";
import { FakeChain } from "./fakeChain.js";
import { launchBody, makeApp, signIn } from "./helpers.js";

const COMPANY = Keypair.generate();

describe("company-wallet indexer + reconciliation", () => {
  beforeEach(() => { process.env[companySecretEnvName] = bs58.encode(COMPANY.secretKey); _resetCompanyWalletCache(); });
  afterEach(() => { delete process.env[companySecretEnvName]; _resetCompanyWalletCache(); });

  it("backfill settles a paid intent whose user closed the tab, books unidentified inflows, then recon detects drift and pauses", async () => {
    const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: COMPANY.publicKey.toBase58(), HELIUS_WEBHOOK_SECRET: "whsec-test-123" });
    const chain = new FakeChain(t.ctx, COMPANY.publicKey.toBase58());
    t.ctx.recon.healthy = true;
    const u = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: u.cookie }, payload: launchBody() });
    const intent = r.json<{ intent: Intent; coin: { id: string } }>().intent;
    chain.pay(intent); // paid, never confirmed by the client
    // a stray transfer with no memo
    const stray = chain.pay({ ...intent, id: randomUUID(), payAmount: "123456" } as Intent, { from: Keypair.generate().publicKey.toBase58(), memo: "hello" });

    // webhook: auth required, signature-only
    expect((await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", payload: [{ signature: stray }] })).statusCode).toBe(401);
    const wh = await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: "whsec-test-123" }, payload: [{ signature: stray }] });
    expect(wh.json()).toMatchObject({ processed: 1 });
    expect(await t.store.accountBalance("company:unidentified")).toBe(123456n);
    expect(t.ctx.recon.alerts.some((a) => a.message.includes("unexpected SOL inflow"))).toBe(true);

    expect(await backfill(t.ctx)).toBe(1); // the launch payment (stray already processed)
    await t.ctx.idle();
    expect((await t.store.getIntent(intent.id))?.status).toBe("settled");
    expect(await backfill(t.ctx)).toBe(0); // cursor + dedupe

    // recon: first run books the opening balance -> healthy
    await runRecon(t.ctx, { retries: 1 });
    expect(t.ctx.recon.healthy, t.ctx.recon.message).toBe(true);
    // a buy so the coin has custody to check
    const trade = (await t.app.inject({ method: "POST", url: "/v1/trade", cookies: { qubit_session: u.cookie }, payload: { coinId: r.json<{ coin: { id: string } }>().coin.id, side: "buy", amount: "100000000", slippageBps: 500, idempotencyKey: randomUUID() } })).json<IntentResponse>();
    expect(trade.intent.status).toBe("awaiting_payment");
    // SOL disappears from the wallet -> drift -> payouts + batches paused, alert raised
    chain.companySol -= 1_000_000_000n;
    await runRecon(t.ctx, { retries: 1 });
    expect(t.ctx.recon.healthy).toBe(false);
    expect(t.ctx.recon.message).toMatch(/SOL drift/);
    expect((await effective(t.ctx)).paused).toMatchObject({ payouts: true, batches: true });
    expect((await t.app.inject({ url: "/health" })).json()).toMatchObject({ live: false });
  });
});
