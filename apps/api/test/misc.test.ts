import { describe, expect, it } from "vitest";
import { buy, launch, makeApp, signIn } from "./helpers.js";
import { runRecon } from "../src/services/recon.js";
import type { Store } from "../src/store/store.js";

describe("misc endpoints", () => {
  it("health, config, auth/me, quote, candles only from real trades, entangled routing", async () => {
    const t = await makeApp();
    expect((await t.app.inject({ url: "/health" })).json()).toMatchObject({ ok: true, store: "memory", degraded: true });
    const cfg = (await t.app.inject({ url: "/v1/config" })).json<{ mode: string; cluster: string; holderShareBps: number }>();
    expect(cfg).toMatchObject({ mode: "paper", cluster: "mainnet-beta", holderShareBps: 5000, companyWallet: "DDhVBh8HSwvYmCmXRowowUdDLcCc5vA9BM3GJMR3hm1j", live: false, programId: "" });
    const anon = await t.app.inject({ url: "/v1/auth/me" }); expect(anon.statusCode).toBe(200); expect(anon.body).toBe("null");
    const u = await signIn(t.app);
    expect((await t.app.inject({ url: "/v1/auth/me", cookies: { qubit_session: u.cookie } })).json()).toEqual({ wallet: u.wallet, isAdmin: false });

    const b = await launch(t, u, { ticker: "BBB" });
    expect((await t.app.inject({ url: `/v1/coins/${b.coin.id}/candles` })).json()).toEqual([]);
    const a = await launch(t, u, { ticker: "AAA", entangleWithCoinId: b.coin.id, entangleBps: 100 });
    const q = (await t.app.inject({ method: "POST", url: "/v1/trade/quote", payload: { coinId: a.coin.id, side: "buy", amount: "1000000000" } })).json<{ feeLamports: string; amountOut: string; priceImpactBps: number }>();
    expect(q.feeLamports).toBe("10000000");
    expect(BigInt(q.amountOut)).toBeGreaterThan(0n);
    expect(q.priceImpactBps).toBeGreaterThan(0);

    t.clock.advance(60);
    expect((await buy(t, u, a.coin.id, "1000000000")).statusCode).toBe(200);
    const pairs = (await t.app.inject({ url: "/v1/entangled" })).json<{ totalRoutedLamports: string }[]>();
    expect(pairs[0]?.totalRoutedLamports).toBe("10000000");
    const candlesB = (await t.app.inject({ url: `/v1/coins/${b.coin.id}/candles?res=1m` })).json<unknown[]>();
    expect(candlesB).toHaveLength(1); // the entangled auto-buy is a real (paper) trade
    // holders are public only as stats; the entangled custody row (A's vault) is server-side data
    const vaultA = (await t.app.inject({ url: `/v1/coins/${a.coin.id}/vault` })).json<{ address: string }>();
    expect((await t.store.listHolders(b.coin.id)).some((h) => h.wallet === vaultA.address)).toBe(true);
    const statsB = (await t.app.inject({ url: `/v1/coins/${b.coin.id}/holders` })).json<{ holderCount: number }>();
    expect(statsB.holderCount).toBeGreaterThanOrEqual(1);

    await runRecon(t.ctx);
    expect(t.ctx.recon.healthy).toBe(true);
    const list = (await t.app.inject({ url: "/v1/coins?tab=entangled" })).json<{ items: unknown[] }>();
    expect(list.items).toHaveLength(2);
  });

  it("stats returns source:down with nulls when the store is down", async () => {
    const t = await makeApp();
    (t.store as Store & { ping: () => Promise<boolean> }).ping = async () => false;
    expect((await t.app.inject({ url: "/v1/stats" })).json()).toEqual({ launches: null, sniperBuysBlocked: null, fundsSealedLamports: null, source: "down" });
  });

  it("paper upload without Pinata serves files locally", async () => {
    const t = await makeApp();
    const u = await signIn(t.app);
    const boundary = "----qubit";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n{"name":"X","symbol":"X"}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
    const r = await t.app.inject({ method: "POST", url: "/v1/upload", cookies: { qubit_session: u.cookie }, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(r.statusCode).toBe(200);
    const { imageUrl, metadataUri } = r.json<{ imageUrl: string; metadataUri: string }>();
    const img = await t.app.inject({ url: new URL(imageUrl).pathname });
    expect(img.body).toBe("PNGDATA");
    expect((await t.app.inject({ url: new URL(metadataUri).pathname })).json()).toMatchObject({ name: "X", image: imageUrl });
  });
});
