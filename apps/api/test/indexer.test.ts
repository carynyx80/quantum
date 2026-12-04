import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { Intent } from "@qubit/shared";
import { backfill, scanShieldedInbound } from "../src/indexer/indexer.js";
import { effective, setPaused } from "../src/services/guards.js";
import { ledgerCustodyLamports, runRecon } from "../src/services/recon.js";
import { post, cr, dr } from "../src/services/ledger.js";
import { RING_SOL } from "../src/services/privacy.js";
import { launchBody } from "./helpers.js";
import { auth, clearSecret, liveApp, liveLaunch, setSecret, tradeIntent } from "./liveHelpers.js";

describe("company-wallet indexer + shielded scanner + reconciliation", () => {
  beforeEach(setSecret);
  afterEach(clearSecret);

  it("a public memo payment does NOT settle (suspense + alert); the private payment is settled by the shielded scanner; recon includes shielded balances and detects drift", async () => {
    const l = await liveApp({ HELIUS_WEBHOOK_SECRET: "whsec-test-123" });
    const { t, chain, ring } = l;
    const u = await l.user();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody() });
    const { intent, coin } = r.json<{ intent: Intent; coin: { id: string } }>();

    // a PUBLIC transfer with the intent memo: no public fallback -> suspense + alert, intent stays open
    const pub = chain.payPublic(intent);
    // a stray public transfer with no memo
    const stray = chain.payPublic({ ...intent, id: randomUUID(), payAmount: "123456" } as Intent, { from: Keypair.generate().publicKey.toBase58(), memo: "hello" });
    expect((await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", payload: [{ signature: stray }] })).statusCode).toBe(401);
    const wh = await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: "whsec-test-123" }, payload: [{ signature: stray }, { signature: pub }] });
    expect(wh.json()).toMatchObject({ processed: 2 });
    expect(await t.store.accountBalance("company:unidentified")).toBe(123456n + BigInt(intent.payAmount));
    expect(t.ctx.recon.alerts.some((a) => a.message.includes(pub))).toBe(true);
    expect((await t.store.getIntent(intent.id))?.status).toBe("awaiting_payment");
    expect(await backfill(t.ctx)).toBe(0); // both already processed

    // the private payment (user closed the tab): settled by the scanner, exactly once
    chain.pay(intent);
    expect(await scanShieldedInbound(t.ctx)).toBe(1);
    await t.ctx.idle();
    expect((await t.store.getIntent(intent.id))?.status).toBe("settled");
    expect(await scanShieldedInbound(t.ctx)).toBe(0);
    expect(await backfill(t.ctx)).toBe(0);

    // a private inflow matching no intent -> alert, nothing settled
    ring.credit(RING_SOL, 777n);
    const strayPriv = chain.pay({ ...intent, id: randomUUID(), payAmount: "777", wallet: Keypair.generate().publicKey.toBase58() } as Intent);
    expect(await scanShieldedInbound(t.ctx)).toBe(0);
    expect(t.ctx.recon.alerts.some((a) => a.message.includes(strayPriv) && a.message.includes("matched 0"))).toBe(true);

    // recon: opening balance booked -> healthy; shielded balances are part of custody
    await runRecon(t.ctx, { retries: 1 });
    expect(t.ctx.recon.healthy, t.ctx.recon.message).toBe(true);
    expect(t.ctx.recon.shielded).toBeDefined();
    expect(BigInt(t.ctx.recon.shielded!.solLamports)).toBe(ring.balances.get(RING_SOL));
    expect((await tradeIntent(t, u, coin.id, "buy", "100000000")).intent.status).toBe("awaiting_payment");
    // shielded tokens disappear -> token drift
    const mint = (await t.store.getCoin(coin.id))!.mint!;
    ring.balances.set(mint, ring.balances.get(mint)! - 1000n);
    await runRecon(t.ctx, { retries: 1 });
    expect(t.ctx.recon.healthy).toBe(false);
    ring.balances.set(mint, ring.balances.get(mint)! + 1000n);
    // shielded SOL disappears -> SOL drift -> payouts + batches paused
    ring.balances.set(RING_SOL, ring.balances.get(RING_SOL)! - 1_000_000_000n);
    await runRecon(t.ctx, { retries: 1 });
    expect(t.ctx.recon.healthy).toBe(false);
    expect(t.ctx.recon.message).toMatch(/SOL drift/);
    expect((await effective(t.ctx)).paused).toMatchObject({ payouts: true, batches: true });
    expect((await t.app.inject({ url: "/health" })).json()).toMatchObject({ live: false });
  });

  it("recon refuses a live snapshot when the privacy ring is unavailable", async () => {
    const l = await liveApp();
    const dev = await l.user();
    await liveLaunch(l, dev);
    (l.t.ctx.privacy as unknown as { backend: null }).backend = null;
    await runRecon(l.t.ctx, { retries: 1 });
    expect(l.t.ctx.recon.healthy).toBe(false);
    expect(l.t.ctx.recon.message).toMatch(/privacy ring unavailable/);
  });

  it("pre-existing company-wallet history is not booked: the first backfill starts at the wallet tip", async () => {
    const l = await liveApp();
    const { t, chain } = l;
    // inflows from before the platform existed (another app used the same wallet)
    const old = { id: randomUUID(), wallet: Keypair.generate().publicKey.toBase58(), payAmount: "700000000" } as Intent;
    chain.payPublic(old, { memo: "sealed:x" });
    chain.payPublic({ ...old, payAmount: "400000000" } as Intent);
    expect(await backfill(t.ctx)).toBe(0);
    expect(await t.store.accountBalance("company:unidentified")).toBe(0n);
    // later strays (after the tip) are still booked to suspense
    const later = chain.payPublic({ ...old, payAmount: "123" } as Intent);
    await backfill(t.ctx);
    expect((await t.store.listLedger({ journalId: `inflow:${later}` })).length).toBeGreaterThan(0);
  });

  it("pre-launch ledger holding only old wallet history is re-based once to the real balance; never with platform activity", async () => {
    const l = await liveApp();
    const { t, chain } = l;
    const now = t.ctx.now();
    // what production had: old inflows booked, then an opening that matched an earlier read, then more old inflows
    await post(t.store, "inflow:old1", [dr("company:unidentified", 1_137_393_989n), cr("external:unidentified", 1_137_393_989n)], now);
    await post(t.store, "recon:opening", [cr("company:opening", 899_162_394n), dr("equity:opening", 899_162_394n)], now);
    await post(t.store, "netcost:reg1", [cr("company:ops", 5000n), dr("expense:network", 5000n)], now); // registration fee
    const u = await l.user();
    await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody() }); // abandoned, unpaid
    chain.companySol = 99_353_626n;
    await setPaused(t.ctx, { payouts: true, batches: true }); // left by the earlier failed runs
    await runRecon(t.ctx, { retryDelayMs: 0 });
    expect(t.ctx.recon.healthy, t.ctx.recon.message).toBe(true);
    expect(await ledgerCustodyLamports(t.ctx)).toBe(99_353_626n);
    expect(await t.store.accountBalance("company:unidentified")).toBe(0n);
    expect((await t.store.listLedger({ journalId: "recon:rebase:v1" })).length).toBeGreaterThan(0);
    expect((await effective(t.ctx)).paused).toMatchObject({ payouts: false, batches: false });
    // second drift after the rebase is a real problem: no further rebase
    chain.companySol -= 50_000_000n;
    await runRecon(t.ctx, { retryDelayMs: 0 });
    expect(t.ctx.recon.healthy).toBe(false);
  });

  it("no rebase once real platform activity exists", async () => {
    const l = await liveApp();
    const { t, chain } = l;
    const u = await l.user();
    const lr = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody() });
    await t.store.updateIntent(lr.json<{ intent: Intent }>().intent.id, { paymentSignature: "paid-sig" }); // a user paid
    await post(t.store, "inflow:old1", [dr("company:unidentified", 500_000_000n), cr("external:unidentified", 500_000_000n)], t.ctx.now());
    await post(t.store, "recon:opening", [dr("company:opening", 1n), cr("equity:opening", 1n)], t.ctx.now());
    chain.companySol = 1n;
    await runRecon(t.ctx, { retryDelayMs: 0 });
    expect(t.ctx.recon.healthy).toBe(false);
    expect((await t.store.listLedger({ journalId: "recon:rebase:v1" })).length).toBe(0);
  });
});
