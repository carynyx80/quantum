import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bs58 from "bs58";
import { INTENT_TTL_SEC, TOKEN_TOTAL_SUPPLY, type Intent, type IntentResponse } from "@qubit/shared";
import { scanShieldedInbound } from "../src/indexer/indexer.js";
import { collapseDue } from "../src/services/superposition.js";
import { minLaunchCostLamports } from "../src/services/solana.js";
import { RING_SOL } from "../src/services/privacy.js";
import { launchBody, makeApp, signIn } from "./helpers.js";
import { COMPANY, SECRET, auth, clearSecret, confirm, liveApp, liveLaunch, setSecret, tradeIntent } from "./liveHelpers.js";

type PrivIntent = Intent & { mint: string | null; payTo: string | null };

describe("live custodial mode (private payments via the privacy ring)", () => {
  beforeEach(setSecret);
  afterEach(clearSecret);

  it("live guard refuses when the secret's pubkey != COMPANY_WALLET_ADDRESS (and when unset); secret never leaks", async () => {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk: Buffer, _e, cb) { lines.push(chunk.toString()); cb(); } });
    const t = await makeApp({ MODE: "live" }, { logger: { stream } }); // default address DDhV…, secret is a different key
    t.ctx.recon.healthy = true;
    const h = (await t.app.inject({ url: "/health" })).json<{ ok: boolean; live: boolean; liveReason: string }>();
    expect(h.ok).toBe(true);
    expect(h.live).toBe(false);
    expect(h.liveReason).toMatch(/does not match/);
    const cfg = await t.app.inject({ url: "/v1/config" });
    expect(cfg.json()).toMatchObject({ live: false, companyWallet: "DDhVBh8HSwvYmCmXRowowUdDLcCc5vA9BM3GJMR3hm1j", cluster: "mainnet-beta" });
    expect(cfg.json<{ privacy: { unavailableReason: string | null; required: boolean } }>().privacy).toMatchObject({ required: true, enabled: false });
    expect(cfg.json<{ privacy: { unavailableReason: string } }>().privacy.unavailableReason).toBeTruthy();
    const u = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody() });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ code: string }>().code).toBe("privacy_unavailable");
    t.app.log.info({ COMPANY_WALLET_SECRET_KEY: SECRET, nested: { s: `x ${SECRET}` } }, "probe");
    const everything = lines.join("") + cfg.body + JSON.stringify(h) + JSON.stringify(t.ctx.recon);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(JSON.stringify(Array.from(COMPANY.secretKey)));

    clearSecret();
    const h2 = (await t.app.inject({ url: "/health" })).json<{ ok: boolean; live: boolean; liveReason: string }>();
    expect(h2).toMatchObject({ ok: true, live: false });
    expect(h2.liveReason).toMatch(/not configured/);
    expect((await t.app.inject({ url: "/v1/coins" })).statusCode).toBe(200); // read endpoints still served
  });

  it("live:true; launch fee floored; payment is a confidential transfer (no unsignedTx); pipeline mints, revokes, shields supply", async () => {
    const l = await liveApp({ LAUNCH_FEE_SOL: "0.001" });
    const { t, chain, ring } = l;
    expect((await t.app.inject({ url: "/health" })).json()).toMatchObject({ live: true });
    const cfg = (await t.app.inject({ url: "/v1/config" })).json<{ launchFeeLamports: string; migration: { automated: boolean }; privacy: Record<string, unknown> }>();
    expect(BigInt(cfg.launchFeeLamports)).toBe(minLaunchCostLamports());
    expect(cfg.privacy).toMatchObject({ enabled: true, required: true, ring: "default", rpcProxyPath: "/v1/privacy", companyShieldedAddress: COMPANY.publicKey.toBase58(), unavailableReason: null });
    const dev = await l.user();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: launchBody({ devBuyLamports: "100000000" }) });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json<{ launchId: string; coin: { id: string; status: string; mint: string | null }; unsignedTxs: string[]; intent: PrivIntent }>();
    expect(body.coin.status).toBe("pending");
    expect(body.unsignedTxs).toEqual([]); // the client builds + proves the confidential transfer itself
    expect(body.intent).toMatchObject({ payAsset: "sol", payTo: COMPANY.publicKey.toBase58() });
    expect(BigInt(body.intent.payAmount)).toBe(minLaunchCostLamports() + 100_000_000n);
    expect(chain.sent).toHaveLength(0);
    // not finalized yet -> 409 not_finalized
    const nf = await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: chain.pay(body.intent, { pending: true }) } });
    expect(nf.statusCode).toBe(409);
    expect(nf.json<{ code: string }>().code).toBe("not_finalized");
    const sig = chain.pay(body.intent);
    const ok = await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: sig } });
    expect(ok.json<{ steps: { id: string; status: string; signature: string | null }[] }>().steps.find((s) => s.id === "finalize")).toMatchObject({ status: "done", signature: sig });
    await t.ctx.idle();
    expect(chain.sent).toHaveLength(3); // create_mint, metadata+supply, revoke (public company txs)
    const coin = (await t.store.getCoin(body.coin.id))!;
    expect(coin.status).toBe("live");
    // custodied supply deposited into the company shielded balance
    expect(ring.deposits).toHaveLength(1);
    expect(ring.deposits[0]).toMatchObject({ asset: coin.mint, amount: TOKEN_TOTAL_SUPPLY });
    expect(chain.ringSent).toEqual([ring.deposits[0]!.signature]);
    const again = (await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: { ...launchBody(), idempotencyKey: (await t.store.getLaunch(body.launchId))!.idempotencyKey } })).json<{ coin: { status: string; mint: string; score: { revokedAuthorities: number } }; steps: { status: string }[]; unsignedTxs: string[] }>();
    expect(again.coin.score.revokedAuthorities).toBe(20);
    expect(again.unsignedTxs).toEqual([]);
    expect(again.steps.every((s) => s.status === "done")).toBe(true);
    const v = (await t.app.inject({ url: `/v1/coins/${body.coin.id}/vault` })).json<{ tokenBalance: string }>();
    expect(BigInt(v.tokenBalance)).toBeGreaterThan(0n);
  });

  it("confidential payment verification rejects wrong amount / asset / counterparty / direction / signer / failed / public / pending / reused; late payment is refunded privately", async () => {
    const l = await liveApp();
    const { t, chain, ring } = l;
    const dev = await l.user();
    const { coin, paySig } = await liveLaunch(l, dev);
    const mint = (await t.store.getCoin(coin.id))!.mint!;
    // an unregistered payer can't even open an intent
    const anon = await signIn(t.app);
    const nr = await t.app.inject({ method: "POST", url: "/v1/trade", cookies: auth(anon), payload: { coinId: coin.id, side: "buy", amount: "100000000", slippageBps: 500, idempotencyKey: randomUUID() } });
    expect(nr.statusCode).toBe(409);
    expect(nr.json<{ code: string }>().code).toBe("privacy_not_registered");

    const u = await l.user();
    const res = await tradeIntent(t, u, coin.id, "buy", "100000000");
    expect(res.unsignedTx).toBeUndefined();
    const i = res.intent as PrivIntent;
    expect(i).toMatchObject({ payAsset: "sol", payAmount: "100000000", mint, payTo: COMPANY.publicKey.toBase58() });
    const bad = async (sig: string, code: string, re?: RegExp) => {
      const r = await confirm(t, u, i.id, sig);
      expect(r.statusCode, r.body).toBeGreaterThanOrEqual(400);
      expect(r.json<{ code: string }>().code, r.body).toBe(code);
      if (re) expect(r.json<{ error: string }>().error).toMatch(re);
    };
    await bad(chain.pay(i, { amount: 99_999_999n }), "payment_invalid", /amount/);
    await bad(chain.pay(i, { asset: mint }), "payment_invalid", /asset/);
    await bad(chain.pay(i, { counterparty: ring.vk(dev.wallet) }), "payment_invalid", /viewing key/);
    await bad(chain.pay(i, { direction: "outbound" }), "payment_invalid", /INBOUND/);
    await bad(chain.pay(i, { kind: "deposit" }), "payment_invalid", /INBOUND/);
    await bad(chain.pay(i, { from: dev.wallet }), "payment_invalid", /fee payer/);
    await bad(chain.pay(i, { signed: false }), "payment_invalid", /fee payer/);
    await bad(chain.pay(i, { failed: true }), "payment_invalid", /failed/);
    await bad(chain.pay(i, { noShieldedEvent: true }), "payment_invalid", /no confidential transfer/);
    await bad(chain.payPublic(i), "payment_invalid"); // a public SOL transfer + memo is NOT accepted (no public fallback)
    await bad(chain.pay(i, { pending: true }), "not_finalized");
    await bad(paySig, "signature_reused"); // the launch payment can't settle a second intent
    // someone else's session can't confirm
    expect((await confirm(t, dev, i.id, chain.pay(i))).statusCode).toBe(403);
    // matching disclosed counterparty key is accepted
    const okSig = chain.pay(i, { counterparty: ring.vk(u.wallet) });
    expect((await confirm(t, u, i.id, okSig)).json<Intent>().status).toBe("settled");
    // the same signature can never settle another intent
    const i2 = (await tradeIntent(t, u, coin.id, "buy", "100000000")).intent;
    expect((await confirm(t, u, i2.id, okSig)).json<{ code: string }>().code).toBe("signature_reused");

    // expired: sweeper marks it, a later payment is refunded in full (confidential transfer back)
    const late = (await tradeIntent(t, u, coin.id, "buy", "50000000")).intent;
    t.clock.advance(INTENT_TTL_SEC + 200);
    const { sweepIntents } = await import("../src/services/intents.js");
    expect((await sweepIntents(t.ctx)).expired).toBeGreaterThanOrEqual(1);
    const r = await confirm(t, u, late.id, chain.pay(late));
    expect(r.json<Intent>()).toMatchObject({ status: "refunded" });
    expect(r.json<Intent>().error).toMatch(/expired/);
    await t.ctx.idle();
    const refunds = (await t.store.listPayouts({ wallet: u.wallet })).filter((p) => p.kind === "refund");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ status: "paid", amount: 50_000_000n, asset: "sol" });
    expect(ring.transfers.find((x) => x.signature === refunds[0]!.signature)).toMatchObject({ recipient: u.wallet, asset: RING_SOL, amount: 50_000_000n });
  });

  it("buy settles exactly once under concurrent confirms + the shielded scanner; tokens paid privately from the shielded balance", async () => {
    const l = await liveApp();
    const { t, chain, ring } = l;
    const dev = await l.user();
    const { coin } = await liveLaunch(l, dev);
    t.clock.advance(60);
    const u = await l.user();
    const res = await tradeIntent(t, u, coin.id, "buy", "1000000000");
    expect(res.simulated).toBe(false);
    expect(res.intent.status).toBe("awaiting_payment");
    const sent0 = chain.ringSent.length;
    const sig = chain.pay(res.intent);
    const rs = await Promise.all([confirm(t, u, res.intent.id, sig), confirm(t, u, res.intent.id, sig), scanShieldedInbound(t.ctx), confirm(t, u, res.intent.id, sig)]);
    for (const r of rs) if (typeof r !== "number") expect(r.statusCode, r.body).toBe(200);
    await t.ctx.idle();
    expect(await scanShieldedInbound(t.ctx)).toBe(0);
    const trades = (await t.store.listTrades(coin.id)).filter((x) => x.wallet === u.wallet);
    expect(trades).toHaveLength(1);
    const payouts = await t.store.listPayouts({ wallet: u.wallet });
    expect(payouts).toHaveLength(1);
    const mint = (await t.store.getCoin(coin.id))!.mint!;
    expect(payouts[0]).toMatchObject({ kind: "buy_fill", asset: "token", status: "paid", amount: trades[0]!.tokenAmount, mint });
    expect(chain.ringSent.length - sent0).toBe(1);
    expect(ring.transfers.at(-1)).toMatchObject({ recipient: u.wallet, asset: mint, amount: trades[0]!.tokenAmount, signature: payouts[0]!.signature });
    const i = (await t.app.inject({ url: `/v1/intents/${res.intent.id}`, cookies: auth(u) })).json<Intent>();
    expect(i).toMatchObject({ status: "settled", paymentSignature: sig });
    expect(i.settlementSignatures).toEqual([payouts[0]!.signature]);

    // sell the tokens back: confidential token transfer in -> confidential SOL payout
    const s = await tradeIntent(t, u, coin.id, "sell", trades[0]!.tokenAmount.toString());
    expect(s.intent.payAsset).toBe("token");
    expect((s.intent as PrivIntent).mint).toBe(mint);
    const ss = await confirm(t, u, s.intent.id, chain.pay(s.intent));
    expect(ss.json<Intent>().status, ss.body).toBe("settled");
    await t.ctx.idle();
    const proceeds = (await t.store.listPayouts({ wallet: u.wallet })).find((p) => p.kind === "sell_proceeds");
    expect(proceeds).toMatchObject({ asset: "sol", status: "paid" });
    expect(ring.transfers.at(-1)).toMatchObject({ recipient: u.wallet, asset: RING_SOL, amount: proceeds!.amount });
    expect(await t.store.accountBalance(`company:payable:${u.wallet}`)).toBe(0n);
  });

  it("a user who paid privately but never confirmed is settled by the shielded scanner", async () => {
    const l = await liveApp();
    const dev = await l.user();
    const { coin } = await liveLaunch(l, dev);
    const u = await l.user();
    const res = await tradeIntent(l.t, u, coin.id, "buy", "200000000");
    l.chain.pay(res.intent);
    expect(await scanShieldedInbound(l.t.ctx)).toBe(1);
    await l.t.ctx.idle();
    expect((await l.t.store.getIntent(res.intent.id))?.status).toBe("settled");
    expect(await scanShieldedInbound(l.t.ctx)).toBe(0);
  });

  it("slippage: if the price moved past minOut the SOL is refunded in full (no tokens)", async () => {
    const l = await liveApp();
    const { t, chain } = l;
    const dev = await l.user();
    const { coin } = await liveLaunch(l, dev);
    t.clock.advance(60);
    const a = await l.user();
    const b = await l.user();
    const ia = (await tradeIntent(t, a, coin.id, "buy", "1000000000", 10)).intent;
    const ib = (await tradeIntent(t, b, coin.id, "buy", "20000000000", 500)).intent;
    expect((await confirm(t, b, ib.id, chain.pay(ib))).json<Intent>().status).toBe("settled");
    const ra = (await confirm(t, a, ia.id, chain.pay(ia))).json<Intent>();
    expect(ra.status).toBe("refunded");
    expect(ra.error).toMatch(/slippage/);
    await t.ctx.idle();
    const pa = await t.store.listPayouts({ wallet: a.wallet });
    expect(pa).toHaveLength(1);
    expect(pa[0]).toMatchObject({ kind: "refund", asset: "sol", amount: 1_000_000_000n, status: "paid" });
    expect((await t.store.listTrades(coin.id)).some((x) => x.wallet === a.wallet)).toBe(false);
  });

  it("superposition: mint created only at collapse; each committer paid exactly once (privately)", async () => {
    const l = await liveApp();
    const { t, chain, ring } = l;
    const dev = await l.user();
    const sp = await liveLaunch(l, dev, { launchType: "superposition", windowMinSec: 300, windowMaxSec: 600, devBuyLamports: "100000000" });
    expect(chain.sent).toHaveLength(0);
    const c0 = (await t.app.inject({ url: `/v1/coins/${sp.coin.id}` })).json<{ status: string; mint: string | null; revealedSeed: string | null }>();
    expect(c0).toMatchObject({ status: "superposition", mint: null, revealedSeed: null });
    const users = [await l.user(), await l.user()];
    for (const [k, u] of users.entries()) {
      const r = await t.app.inject({ method: "POST", url: "/v1/superposition/commit", cookies: auth(u), payload: { coinId: sp.coin.id, lamports: String((k + 1) * 1_000_000_000), idempotencyKey: randomUUID() } });
      const ir = r.json<IntentResponse>();
      expect(ir.unsignedTx).toBeUndefined();
      expect((await confirm(t, u, ir.intent.id, chain.pay(ir.intent))).json<Intent>().status).toBe("settled");
    }
    expect((await t.app.inject({ url: `/v1/coins/${sp.coin.id}/batch` })).json()).toMatchObject({ commitCount: 3 });
    expect(chain.sent).toHaveLength(0);
    t.clock.advance(601);
    expect(await collapseDue(t.ctx)).toBe(1);
    await t.ctx.idle();
    expect(await collapseDue(t.ctx)).toBe(0);
    await t.ctx.idle();
    const coin = (await t.app.inject({ url: `/v1/coins/${sp.coin.id}` })).json<{ status: string; mint: string; revealedSeed: string }>();
    expect(coin.status).toBe("live");
    expect(coin.revealedSeed).toMatch(/^[0-9a-f]{64}$/);
    expect(chain.sent).toHaveLength(3); // public mint txs
    expect(ring.deposits.filter((d) => d.asset === coin.mint)).toHaveLength(1); // supply shielded once
    for (const u of users) {
      const ps = await t.store.listPayouts({ wallet: u.wallet });
      expect(ps).toHaveLength(1);
      expect(ps[0]).toMatchObject({ kind: "superposition_fill", asset: "token", status: "paid", mint: coin.mint });
      expect(ring.transfers.filter((x) => x.recipient === u.wallet)).toHaveLength(1);
    }
  });

  it("vault execute pays out privately via the sender, no unsignedTx", async () => {
    const l = await liveApp();
    const { t, chain } = l;
    const dev = await l.user();
    const { wots, coinIdBytes } = await import("@qubit/shared");
    const { devSeed } = await import("./helpers.js");
    const seed = devSeed();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: launchBody({ devBuyLamports: "100000000" }, seed) });
    const body = r.json<{ launchId: string; coin: { id: string }; intent: Intent }>();
    await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: chain.pay(body.intent) } });
    await t.ctx.idle();
    const v = (await t.app.inject({ url: `/v1/coins/${body.coin.id}/vault` })).json<{ address: string; tokenBalance: string; timelockSeconds: number }>();
    const next = wots.pubkeyHash(seed, 1);
    const amount = BigInt(v.tokenBalance);
    const msg = wots.withdrawalMessage(coinIdBytes(body.coin.id), 0n, amount, 0, next);
    const w = await t.app.inject({ method: "POST", url: `/v1/vaults/${body.coin.id}/withdrawals`, cookies: auth(dev), payload: { amount: amount.toString(), asset: "token", wotsSignature: wots.toHex(wots.sign(seed, 0, msg)), nextPubkeyHash: wots.toHex(next) } });
    expect(w.statusCode, w.body).toBe(200);
    const wid = w.json<{ id: string }>().id;
    t.clock.advance(v.timelockSeconds + 1);
    const ex = await t.app.inject({ method: "POST", url: `/v1/vaults/${body.coin.id}/withdrawals/${wid}/execute`, cookies: auth(dev) });
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json()).not.toHaveProperty("unsignedTx");
    await t.ctx.idle();
    const p = (await t.store.listPayouts({ wallet: dev.wallet })).find((x) => x.kind === "vault_withdrawal");
    expect(p).toMatchObject({ status: "paid", asset: "token", amount });
    expect((await t.store.getWithdrawal(wid))?.signature).toBe(p!.signature);
    expect(bs58.decode(p!.signature!).length).toBe(64);
  });
});
