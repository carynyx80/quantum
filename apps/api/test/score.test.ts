import { describe, expect, it } from "vitest";
import { computeQuantumScore } from "@qubit/shared";
import { buy, launch, makeApp, signIn } from "./helpers.js";

describe("quantum score", () => {
  it("matches the shared formula at the extremes", () => {
    const best = computeQuantumScore({ devFundsSealedPct: 1, liquidityLockedPct: 1, mintAuthorityRevoked: true, freezeAuthorityRevoked: true, cloneStatus: "original", top10HolderPct: 0.1, sniperSupplyPct: 0 });
    expect(best.total).toBe(100);
    const worst = computeQuantumScore({ devFundsSealedPct: 0, liquidityLockedPct: 0, mintAuthorityRevoked: false, freezeAuthorityRevoked: false, cloneStatus: "copy", top10HolderPct: 0.9, sniperSupplyPct: 0.5 });
    expect(worst.total).toBe(0);
  });

  it("flags snipers on standard launches and recomputes the score on trades", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const sniper = await signIn(t.app);
    const { coin } = await launch(t, dev, { devBuyLamports: "50000000" });
    // same instant as launch => within first 2 slots / 10 s
    expect((await buy(t, sniper, coin.id, "1000000000")).statusCode).toBe(200);
    const trades = (await t.app.inject({ url: `/v1/coins/${coin.id}/trades` })).json<{ isSniper: boolean; wallet: string }[]>();
    expect(trades.find((x) => x.wallet === sniper.wallet)?.isSniper).toBe(true);
    const c = (await t.app.inject({ url: `/v1/coins/${coin.id}` })).json<{ score: { sniperShare: number; sealedDevFunds: number; total: number } }>();
    expect(c.score.sniperShare).toBe(0); // 100% of circulating supply is sniper-held
    expect(c.score.sealedDevFunds).toBe(20);

    t.clock.advance(30);
    const late = await signIn(t.app);
    await buy(t, late, coin.id, "1000000000");
    const trades2 = (await t.app.inject({ url: `/v1/coins/${coin.id}/trades` })).json<{ isSniper: boolean; wallet: string }[]>();
    expect(trades2.find((x) => x.wallet === late.wallet)?.isSniper).toBe(false);
  });
});
