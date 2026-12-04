import { randomBytes, createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { collapse, collapseDue } from "../src/services/superposition.js";
import { launch, makeApp, signIn, type TestApp, type User } from "./helpers.js";

const commitReq = (t: TestApp, u: User, coinId: string, lamports: string) =>
  t.app.inject({ method: "POST", url: "/v1/superposition/commit", cookies: { qubit_session: u.cookie }, payload: { coinId, lamports, idempotencyKey: randomUUID() } });

describe("superposition", () => {
  it("one clearing price for all, refuses early collapse, hides the reveal moment", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const seed = randomBytes(32).toString("hex");
    const commitment = createHash("sha256").update(Buffer.from(seed, "hex")).digest("hex");
    const { coin } = await launch(t, dev, { launchType: "superposition", seed, seedCommitment: commitment, windowMinSec: 300, windowMaxSec: 600, devBuyLamports: "100000000" });
    expect(coin.status).toBe("superposition");
    expect(coin.mint).toBeNull();

    const users = await Promise.all([signIn(t.app), signIn(t.app), signIn(t.app)]);
    for (const [i, u] of users.entries()) expect((await commitReq(t, u, coin.id, String((i + 1) * 1_000_000_000))).statusCode).toBe(200);
    // per-wallet cap (default 5 SOL)
    expect((await commitReq(t, users[0]!, coin.id, "4500000000")).statusCode).toBe(400);

    const batchRes = await t.app.inject({ url: `/v1/coins/${coin.id}/batch` });
    const batch = batchRes.json<Record<string, unknown>>();
    expect(batch.commitCount).toBe(4);
    expect(batchRes.body).not.toMatch(/reveal/i);
    expect(JSON.stringify((await t.app.inject({ url: `/v1/coins/${coin.id}` })).json())).not.toContain(seed);

    // early collapse refused
    await expect(collapse(t.ctx, coin.id)).rejects.toMatchObject({ code: "early_collapse" });
    t.clock.advance(299);
    expect(await collapseDue(t.ctx)).toBe(0);

    t.clock.advance(302); // past max window => reveal moment certainly reached
    expect(await collapseDue(t.ctx)).toBe(1);

    const after = (await t.app.inject({ url: `/v1/coins/${coin.id}` })).json<{ status: string; mint: string | null; revealedSeed: string | null }>();
    expect(after.status).toBe("live");
    expect(after.mint).not.toBeNull();
    expect(after.revealedSeed).toBe(seed);

    const trades = (await t.app.inject({ url: `/v1/coins/${coin.id}/trades` })).json<{ priceSol: string; isSniper: boolean }[]>();
    expect(trades).toHaveLength(4);
    expect(new Set(trades.map((x) => x.priceSol)).size).toBe(1); // ONE clearing price
    expect((await t.store.listTrades(coin.id)).every((x) => !x.isSniper)).toBe(true);
    const b2 = (await t.app.inject({ url: `/v1/coins/${coin.id}/batch` })).json<{ clearingPriceSol: string; collapsedAt: string }>();
    expect(b2.clearingPriceSol).toBe(trades[0]?.priceSol);
    expect(t.ctx.hub.sent.some((e) => e.type === "batch.collapsed")).toBe(true);

    const vault = (await t.app.inject({ url: `/v1/coins/${coin.id}/vault` })).json<{ tokenBalance: string }>();
    expect(BigInt(vault.tokenBalance)).toBeGreaterThan(0n); // dev commit sealed
    const stats = (await t.app.inject({ url: "/v1/stats" })).json<{ sniperBuysBlocked: number }>();
    expect(stats.sniperBuysBlocked).toBe(4);
    const c2 = (await t.app.inject({ url: `/v1/coins/${coin.id}` })).json<{ score: { sniperShare: number } }>();
    expect(c2.score.sniperShare).toBe(10);
    // commits after collapse refused
    expect((await commitReq(t, users[1]!, coin.id, "1000")).statusCode).toBe(409);
  });

  it("batch pause via admin kill switch blocks commits", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const { coin } = await launch(t, dev, { launchType: "superposition" });
    await t.store.setAdminConfig({ paused: { global: false, launches: false, payouts: false, batches: true } });
    expect((await commitReq(t, dev, coin.id, "1000000")).statusCode).toBe(503);
  });
});
