import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { INTENT_TTL_SEC, memoForIntent, type Intent, type IntentResponse } from "@qubit/shared";
import { handleSignature } from "../src/indexer/indexer.js";
import { collapseDue } from "../src/services/superposition.js";
import { minLaunchCostLamports } from "../src/services/solana.js";
import { _resetCompanyWalletCache, companySecretEnvName } from "../src/wallet/company.js";
import { FakeChain } from "./fakeChain.js";
import { launchBody, makeApp, signIn, type TestApp, type User } from "./helpers.js";

const COMPANY = Keypair.generate();
const SECRET = bs58.encode(COMPANY.secretKey);

async function liveApp(extra: Record<string, string> = {}, opts: Parameters<typeof makeApp>[1] = {}) {
  const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: COMPANY.publicKey.toBase58(), ...extra }, opts);
  const chain = new FakeChain(t.ctx, COMPANY.publicKey.toBase58());
  t.ctx.recon.healthy = true;
  return { t, chain };
}
const auth = (u: User) => ({ qubit_session: u.cookie });

async function liveLaunch(t: TestApp, chain: FakeChain, u: User, over: Record<string, unknown> = {}) {
  const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody(over) });
  expect(r.statusCode).toBe(200);
  const body = r.json<{ launchId: string; coin: { id: string; status: string; mint: string | null }; unsignedTxs: string[]; intent: Intent }>();
  const sig = chain.pay(body.intent);
  const c = await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(u), payload: { step: "finalize", signature: sig } });
  expect(c.statusCode).toBe(200);
  await t.ctx.idle();
  return { ...body, paySig: sig };
}

async function tradeIntent(t: TestApp, u: User, coinId: string, side: "buy" | "sell", amount: string, slippageBps = 500, key = randomUUID()) {
  const r = await t.app.inject({ method: "POST", url: "/v1/trade", cookies: auth(u), payload: { coinId, side, amount, slippageBps, idempotencyKey: key } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json<IntentResponse>();
}
const confirm = (t: TestApp, u: User, id: string, signature: string) =>
  t.app.inject({ method: "POST", url: `/v1/intents/${id}/confirm`, cookies: auth(u), payload: { signature } });

describe("live custodial mode", () => {
  beforeEach(() => { process.env[companySecretEnvName] = SECRET; _resetCompanyWalletCache(); });
  afterEach(() => { delete process.env[companySecretEnvName]; _resetCompanyWalletCache(); });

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
    const u = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody() });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ code: string }>().code).toBe("live_refused");
    t.app.log.info({ COMPANY_WALLET_SECRET_KEY: SECRET, nested: { s: `x ${SECRET}` } }, "probe");
    const everything = lines.join("") + cfg.body + JSON.stringify(h) + JSON.stringify(t.ctx.recon);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(JSON.stringify(Array.from(COMPANY.secretKey)));

    delete process.env[companySecretEnvName]; _resetCompanyWalletCache();
    const h2 = (await t.app.inject({ url: "/health" })).json<{ ok: boolean; live: boolean; liveReason: string }>();
    expect(h2).toMatchObject({ ok: true, live: false });
    expect(h2.liveReason).toMatch(/not configured/);
    expect((await t.app.inject({ url: "/v1/coins" })).statusCode).toBe(200); // read endpoints still served
  });

  it("matching secret => live:true; launch fee floored at on-chain cost; launch pipeline creates mint, revokes, goes live", async () => {
    const { t, chain } = await liveApp({ LAUNCH_FEE_SOL: "0.001" });
    expect((await t.app.inject({ url: "/health" })).json()).toMatchObject({ live: true });
    const cfg = (await t.app.inject({ url: "/v1/config" })).json<{ launchFeeLamports: string; migration: { automated: boolean } }>();
    expect(BigInt(cfg.launchFeeLamports)).toBe(minLaunchCostLamports());
    expect(cfg.migration.automated).toBe(false);
    const dev = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: launchBody({ devBuyLamports: "100000000" }) });
    const body = r.json<{ launchId: string; coin: { id: string; status: string; mint: string | null }; unsignedTxs: string[]; intent: Intent; steps: { id: string; status: string }[] }>();
    expect(body.coin.status).toBe("pending");
    expect(body.unsignedTxs).toHaveLength(1);
    const tx = Transaction.from(Buffer.from(body.unsignedTxs[0]!, "base64"));
    expect(tx.feePayer?.toBase58()).toBe(dev.wallet);
    expect(BigInt(body.intent.payAmount)).toBe(minLaunchCostLamports() + 100_000_000n);
    expect(tx.instructions.some((ix) => ix.data.toString() === memoForIntent(body.intent.id))).toBe(true);
    expect(chain.sent).toHaveLength(0);
    // not finalized yet -> 409 not_finalized
    const nf = await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: bs58.encode(Buffer.alloc(64, 7)) } });
    expect(nf.statusCode).toBe(409);
    expect(nf.json<{ code: string }>().code).toBe("not_finalized");
    const sig = chain.pay(body.intent);
    const ok = await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: sig } });
    expect(ok.json<{ steps: { id: string; status: string; signature: string | null }[] }>().steps.find((s) => s.id === "finalize")).toMatchObject({ status: "done", signature: sig });
    await t.ctx.idle();
    expect(chain.sent).toHaveLength(3); // create_mint, metadata+supply, revoke
    const again = (await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: { ...launchBody(), idempotencyKey: (await t.store.getLaunch(body.launchId))!.idempotencyKey } })).json<{ coin: { status: string; mint: string; score: { revokedAuthorities: number } }; steps: { status: string; signature: string | null }[]; unsignedTxs: string[] }>();
    expect(again.coin.status).toBe("live");
    expect(again.coin.mint).toBeTruthy();
    expect(again.coin.score.revokedAuthorities).toBe(20);
    expect(again.unsignedTxs).toEqual([]);
    expect(again.steps.every((s) => s.status === "done")).toBe(true);
    const v = (await t.app.inject({ url: `/v1/coins/${body.coin.id}/vault` })).json<{ tokenBalance: string; address: string }>();
    expect(BigInt(v.tokenBalance)).toBeGreaterThan(0n); // dev allocation in custody
  });

  it("intent verification rejects wrong destination / amount / memo / signer / failed tx / reused signature; late payment is refunded", async () => {
    const { t, chain } = await liveApp();
    const dev = await signIn(t.app);
    const { coin, paySig } = await liveLaunch(t, chain, dev);
    const u = await signIn(t.app);
    const i = (await tradeIntent(t, u, coin.id, "buy", "100000000")).intent;
    const bad = async (sig: string, code: string) => {
      const r = await confirm(t, u, i.id, sig);
      expect(r.statusCode, r.body).toBeGreaterThanOrEqual(400);
      expect(r.json<{ code: string }>().code).toBe(code);
    };
    await bad(chain.pay(i, { to: Keypair.generate().publicKey.toBase58() }), "payment_invalid");
    await bad(chain.pay(i, { amount: 99_999_999n }), "payment_invalid");
    await bad(chain.pay(i, { memo: memoForIntent(randomUUID()) }), "payment_invalid");
    await bad(chain.pay(i, { from: Keypair.generate().publicKey.toBase58() }), "payment_invalid");
    await bad(chain.pay(i, { failed: true }), "payment_invalid");
    await bad(paySig, "signature_reused"); // the launch payment can't settle a second intent
    // someone else's session can't confirm
    expect((await confirm(t, dev, i.id, chain.pay(i))).statusCode).toBe(403);
    expect((await t.app.inject({ url: `/v1/intents/${i.id}` })).json<Intent>().status).toBe("awaiting_payment");

    // expired: sweeper marks it, a later payment is refunded in full
    const late = (await tradeIntent(t, u, coin.id, "buy", "50000000")).intent;
    t.clock.advance(INTENT_TTL_SEC + 200);
    const { sweepIntents } = await import("../src/services/intents.js");
    expect((await sweepIntents(t.ctx)).expired).toBeGreaterThanOrEqual(1);
    expect((await t.app.inject({ url: `/v1/intents/${late.id}` })).json<Intent>().status).toBe("expired");
    const r = await confirm(t, u, late.id, chain.pay(late));
    expect(r.json<Intent>()).toMatchObject({ status: "refunded" });
    expect(r.json<Intent>().error).toMatch(/expired/);
    await t.ctx.idle();
    const refunds = (await t.store.listPayouts({ wallet: u.wallet })).filter((p) => p.kind === "refund");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ status: "paid", amount: 50_000_000n, asset: "sol" });
    expect((await t.app.inject({ url: `/v1/intents/${late.id}` })).json<Intent>().settlementSignatures).toHaveLength(1);
  });

  it("buy settles exactly once under concurrent user confirms + the indexer; tokens paid from custody", async () => {
    const { t, chain } = await liveApp();
    const dev = await signIn(t.app);
    const { coin } = await liveLaunch(t, chain, dev);
    t.clock.advance(60);
    const u = await signIn(t.app);
    const res = await tradeIntent(t, u, coin.id, "buy", "1000000000");
    expect(res.simulated).toBe(false);
    expect(res.unsignedTx).toBeTruthy();
    expect(res.intent.status).toBe("awaiting_payment");
    // same key => same intent
    const sent0 = chain.sent.length;
    const sig = chain.pay(res.intent);
    const rs = await Promise.all([confirm(t, u, res.intent.id, sig), confirm(t, u, res.intent.id, sig), handleSignature(t.ctx, sig), confirm(t, u, res.intent.id, sig)]);
    for (const r of rs) if (typeof r !== "string") expect(r.statusCode, r.body).toBe(200);
    await t.ctx.idle();
    expect(await handleSignature(t.ctx, sig)).toBe("skipped");
    const trades = (await t.store.listTrades(coin.id)).filter((x) => x.wallet === u.wallet);
    expect(trades).toHaveLength(1);
    const payouts = await t.store.listPayouts({ wallet: u.wallet });
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ kind: "buy_fill", asset: "token", status: "paid", amount: trades[0]!.tokenAmount, mint: coin.mint ?? (await t.store.getCoin(coin.id))!.mint });
    expect(chain.sent.length - sent0).toBe(1);
    const i = (await t.app.inject({ url: `/v1/intents/${res.intent.id}` })).json<Intent>();
    expect(i).toMatchObject({ status: "settled", paymentSignature: sig });
    expect(i.settlementSignatures).toEqual([payouts[0]!.signature]);
    expect((await t.store.listLedger({ journalId: `trade:${sig}` })).length).toBeGreaterThan(0);

    // sell the tokens back: tokens in -> SOL payout
    const s = await tradeIntent(t, u, coin.id, "sell", trades[0]!.tokenAmount.toString());
    expect(s.intent.payAsset).toBe("token");
    const mint = (await t.store.getCoin(coin.id))!.mint!;
    const ss = await confirm(t, u, s.intent.id, chain.payTokens(s.intent, mint));
    expect(ss.json<Intent>().status).toBe("settled");
    await t.ctx.idle();
    const proceeds = (await t.store.listPayouts({ wallet: u.wallet })).find((p) => p.kind === "sell_proceeds");
    expect(proceeds).toMatchObject({ asset: "sol", status: "paid" });
    expect(proceeds!.amount).toBeGreaterThan(0n);
    expect(await t.store.accountBalance(`company:payable:${u.wallet}`)).toBe(0n);
  });

  it("slippage: if the price moved past minOut the SOL is refunded in full (no tokens)", async () => {
    const { t, chain } = await liveApp();
    const dev = await signIn(t.app);
    const { coin } = await liveLaunch(t, chain, dev);
    t.clock.advance(60);
    const a = await signIn(t.app);
    const b = await signIn(t.app);
    const ia = (await tradeIntent(t, a, coin.id, "buy", "1000000000", 10)).intent; // 0.1% slippage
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

  it("superposition: mint created only at collapse; each committer paid exactly once", async () => {
    const { t, chain } = await liveApp();
    const dev = await signIn(t.app);
    const l = await liveLaunch(t, chain, dev, { launchType: "superposition", windowMinSec: 300, windowMaxSec: 600, devBuyLamports: "100000000" });
    expect(chain.sent).toHaveLength(0); // nothing on-chain yet: truly hidden
    const c0 = (await t.app.inject({ url: `/v1/coins/${l.coin.id}` })).json<{ status: string; mint: string | null; seedCommitment: string; revealedSeed: string | null }>();
    expect(c0).toMatchObject({ status: "superposition", mint: null, revealedSeed: null });
    const users = [await signIn(t.app), await signIn(t.app)];
    for (const [k, u] of users.entries()) {
      const r = await t.app.inject({ method: "POST", url: "/v1/superposition/commit", cookies: auth(u), payload: { coinId: l.coin.id, lamports: String((k + 1) * 1_000_000_000), idempotencyKey: randomUUID() } });
      const ir = r.json<IntentResponse>();
      expect(ir.unsignedTx).toBeTruthy();
      expect((await confirm(t, u, ir.intent.id, chain.pay(ir.intent))).json<Intent>().status).toBe("settled");
    }
    expect((await t.app.inject({ url: `/v1/coins/${l.coin.id}/batch` })).json()).toMatchObject({ commitCount: 3 });
    expect(chain.sent).toHaveLength(0);
    t.clock.advance(601);
    expect(await collapseDue(t.ctx)).toBe(1);
    await t.ctx.idle();
    expect(await collapseDue(t.ctx)).toBe(0);
    await t.ctx.idle();
    const coin = (await t.app.inject({ url: `/v1/coins/${l.coin.id}` })).json<{ status: string; mint: string; revealedSeed: string; seedCommitment: string }>();
    expect(coin.status).toBe("live");
    expect(coin.mint).toBeTruthy();
    expect(coin.revealedSeed).toMatch(/^[0-9a-f]{64}$/);
    // 3 mint txs + one token payout per (non-dev) committer
    expect(chain.sent).toHaveLength(5);
    for (const u of users) {
      const ps = await t.store.listPayouts({ wallet: u.wallet });
      expect(ps).toHaveLength(1);
      expect(ps[0]).toMatchObject({ kind: "superposition_fill", asset: "token", status: "paid", mint: coin.mint });
    }
    const v = (await t.app.inject({ url: `/v1/coins/${l.coin.id}/vault` })).json<{ tokenBalance: string }>();
    expect(BigInt(v.tokenBalance)).toBeGreaterThan(0n); // dev fill sealed in custody
  });

  it("vault execute pays out via the sender, no unsignedTx; reward claim is a SOL payout", async () => {
    const { t, chain } = await liveApp();
    const dev = await signIn(t.app);
    const { wots } = await import("@qubit/shared");
    const { devSeed } = await import("./helpers.js");
    const seed = devSeed();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: launchBody({ devBuyLamports: "100000000" }, seed) });
    const body = r.json<{ launchId: string; coin: { id: string }; intent: Intent }>();
    await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: chain.pay(body.intent) } });
    await t.ctx.idle();
    const v = (await t.app.inject({ url: `/v1/coins/${body.coin.id}/vault` })).json<{ address: string; tokenBalance: string; withdrawalNonce: number; timelockSeconds: number }>();
    const { PublicKey } = await import("@solana/web3.js");
    const { coinIdBytes } = await import("@qubit/shared");
    expect(Buffer.from(new PublicKey(v.address).toBytes()).equals(Buffer.from(coinIdBytes(body.coin.id)))).toBe(true);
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
  });
});
