import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { wots } from "@qubit/shared";
import { devSeed, launch, makeApp, signIn } from "./helpers.js";

describe("WOTS-sealed vault withdrawals", () => {
  it("verifies the WOTS signature, rotates the key, enforces the timelock", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const seed = devSeed();
    const { coin } = await launch(t, dev, { devBuyLamports: "200000000" }, seed);
    const v = (await t.app.inject({ url: `/v1/coins/${coin.id}/vault` })).json<{ address: string; tokenBalance: string; wotsPubkeyHash: string; withdrawalNonce: number; timelockSeconds: number }>();
    expect(v.wotsPubkeyHash).toBe(wots.toHex(wots.pubkeyHash(seed, 0)));
    const amount = BigInt(v.tokenBalance) / 2n;
    const next = wots.pubkeyHash(seed, 1);
    const msg = wots.withdrawalMessage(new PublicKey(v.address).toBytes(), BigInt(v.withdrawalNonce), amount, 0, next);
    const sig = wots.sign(seed, 0, msg);
    const url = `/v1/vaults/${coin.id}/withdrawals`;
    const payload = { amount: amount.toString(), asset: "token", wotsSignature: wots.toHex(sig), nextPubkeyHash: wots.toHex(next) };

    // not the owner
    const other = await signIn(t.app);
    expect((await t.app.inject({ method: "POST", url, cookies: { qubit_session: other.cookie }, payload })).statusCode).toBe(403);
    // forged signature
    const bad = Uint8Array.from(sig); bad[0] = bad[0]! ^ 1;
    expect((await t.app.inject({ method: "POST", url, cookies: { qubit_session: dev.cookie }, payload: { ...payload, wotsSignature: wots.toHex(bad) } })).statusCode).toBe(401);

    const ok = await t.app.inject({ method: "POST", url, cookies: { qubit_session: dev.cookie }, payload });
    expect(ok.statusCode).toBe(200);
    const w = ok.json<{ id: string; status: string }>();
    expect(w.status).toBe("pending");
    // replaying the one-time signature fails (key rotated)
    const replay = await t.app.inject({ method: "POST", url, cookies: { qubit_session: dev.cookie }, payload });
    expect(replay.statusCode).toBe(400);
    expect(replay.json<{ code: string }>().code).toBe("key_reuse");
    // replay with a fresh next key: old signature no longer verifies against the rotated pubkey hash
    const replay2 = await t.app.inject({ method: "POST", url, cookies: { qubit_session: dev.cookie }, payload: { ...payload, nextPubkeyHash: wots.toHex(wots.pubkeyHash(seed, 5)) } });
    expect(replay2.statusCode).toBe(401);
    const v2 = (await t.app.inject({ url: `/v1/coins/${coin.id}/vault` })).json<{ wotsPubkeyHash: string; withdrawalNonce: number }>();
    expect(v2.wotsPubkeyHash).toBe(wots.toHex(next));
    expect(v2.withdrawalNonce).toBe(1);

    const exec = `/v1/vaults/${coin.id}/withdrawals/${w.id}/execute`;
    expect((await t.app.inject({ method: "POST", url: exec, cookies: { qubit_session: dev.cookie } })).statusCode).toBe(409);
    t.clock.advance(v.timelockSeconds + 1);
    const done = await t.app.inject({ method: "POST", url: exec, cookies: { qubit_session: dev.cookie } });
    expect(done.statusCode).toBe(200);
    expect(done.json<{ status: string; signature: string }>()).toMatchObject({ status: "executed" });
    const c = (await t.app.inject({ url: `/v1/coins/${coin.id}` })).json<{ score: { sealedDevFunds: number } }>();
    expect(c.score.sealedDevFunds).toBe(10); // half withdrawn
    expect(t.ctx.hub.sent.filter((e) => e.type === "vault.withdrawal").length).toBe(2);

    // second withdrawal with rotated key, then cancel
    const next2 = wots.pubkeyHash(seed, 2);
    const msg2 = wots.withdrawalMessage(new PublicKey(v.address).toBytes(), 1n, 1n, 0, next2);
    const r2 = await t.app.inject({ method: "POST", url, cookies: { qubit_session: dev.cookie }, payload: { amount: "1", asset: "token", wotsSignature: wots.toHex(wots.sign(seed, 1, msg2)), nextPubkeyHash: wots.toHex(next2) } });
    expect(r2.statusCode).toBe(200);
    const cancel = await t.app.inject({ method: "POST", url: `/v1/vaults/${coin.id}/withdrawals/${r2.json<{ id: string }>().id}/cancel`, cookies: { qubit_session: dev.cookie } });
    expect(cancel.json<{ status: string }>().status).toBe("cancelled");
  });
});
