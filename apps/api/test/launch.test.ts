import { describe, expect, it } from "vitest";
import { launchBody, makeApp, signIn } from "./helpers.js";

describe("launch", () => {
  it("requires a SIWS session", async () => {
    const t = await makeApp();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", payload: launchBody() });
    expect(r.statusCode).toBe(401);
  });

  it("is idempotent: same key returns the same launch, even concurrently", async () => {
    const t = await makeApp();
    const u = await signIn(t.app);
    const body = launchBody({ devBuyLamports: "100000000" });
    const rs = await Promise.all(Array.from({ length: 6 }, () => t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: u.cookie }, payload: body })));
    expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    const ids = new Set(rs.map((r) => r.json<{ coin: { id: string } }>().coin.id));
    expect(ids.size).toBe(1);
    expect(await t.store.countCoins()).toBe(1);
    const again = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: u.cookie }, payload: body });
    expect(again.json<{ coin: { id: string } }>().coin.id).toBe([...ids][0]);
    // dev buy executed exactly once
    const vault = (await t.app.inject({ url: `/v1/coins/${[...ids][0]}/vault` })).json<{ tokenBalance: string }>();
    expect(BigInt(vault.tokenBalance)).toBeGreaterThan(0n);
    expect((await t.store.listLedger()).filter((e) => e.journalId.startsWith("launchfee:")).length).toBe(4);
  });

  it("another wallet cannot reuse a key", async () => {
    const t = await makeApp();
    const a = await signIn(t.app);
    const b = await signIn(t.app);
    const body = launchBody();
    await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: a.cookie }, payload: body });
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: b.cookie }, payload: body });
    expect(r.statusCode).toBe(409);
  });

  it("paper mode simulates every step with paper_ signatures and starts empty (no seeded data)", async () => {
    const t = await makeApp();
    const before = (await t.app.inject({ url: "/v1/stats" })).json<{ launches: number; source: string }>();
    expect(before).toMatchObject({ launches: 0, source: "degraded" });
    expect((await t.app.inject({ url: "/v1/coins" })).json<{ items: unknown[] }>().items).toEqual([]);
    const u = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: u.cookie }, payload: launchBody() });
    const body = r.json<{ steps: { id: string; status: string; signature: string | null }[]; unsignedTxs: string[]; coin: { status: string; priceSol: string } }>();
    for (const s of body.steps.filter((x) => x.id !== "upload")) {
      expect(s.status).toBe("done");
      expect(s.signature?.startsWith("paper_")).toBe(true);
    }
    expect(body.unsignedTxs).toEqual([]);
    expect(body.coin.status).toBe("live");
    expect(Number(body.coin.priceSol)).toBeGreaterThan(0);
    expect((await t.app.inject({ url: "/v1/stats" })).json<{ launches: number }>().launches).toBe(1);
  });

  it("global kill switch blocks launches", async () => {
    const admin = await (async () => { const t0 = await makeApp(); return signIn(t0.app); })();
    const t = await makeApp({ ADMIN_WALLETS: admin.wallet });
    const a = await signIn(t.app, admin.kp);
    const p = await t.app.inject({ method: "PATCH", url: "/v1/admin/config", cookies: { qubit_session: a.cookie }, payload: { paused: { global: true } } });
    expect(p.statusCode).toBe(200);
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: a.cookie }, payload: launchBody() });
    expect(r.statusCode).toBe(503);
    const nonAdmin = await signIn(t.app);
    expect((await t.app.inject({ method: "PATCH", url: "/v1/admin/config", cookies: { qubit_session: nonAdmin.cookie }, payload: {} })).statusCode).toBe(403);
  });
});
