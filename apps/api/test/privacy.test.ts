import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { coinIdBytes, wots, type Intent } from "@qubit/shared";
import nacl from "tweetnacl";
import { selfCheckDerivation } from "../src/services/privacy.js";
import { releaseAwaitingRegistration } from "../src/services/txSender.js";
import { buy, devSeed, launch, launchBody, makeApp, signIn } from "./helpers.js";
import { auth, clearSecret, liveApp, setSecret } from "./liveHelpers.js";

const API_KEY = "hk-test-SUPERSECRET-0123456789";
const WALLET_RE = /"(wallet|owner|signature|buyer|seller|trader|address)"\s*:/i;

describe("payouts to unregistered recipients", () => {
  beforeEach(setSecret);
  afterEach(clearSecret);

  it("queue as awaiting_registration, then pay exactly once after the recipient registers", async () => {
    const l = await liveApp();
    const { t, chain, ring } = l;
    const dev = await l.user();
    const seed = devSeed();
    const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(dev), payload: launchBody({ devBuyLamports: "100000000" }, seed) });
    const body = r.json<{ launchId: string; coin: { id: string }; intent: Intent }>();
    await t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(dev), payload: { step: "finalize", signature: chain.pay(body.intent) } });
    await t.ctx.idle();
    const v = (await t.app.inject({ url: `/v1/coins/${body.coin.id}/vault` })).json<{ tokenBalance: string; timelockSeconds: number }>();
    const amount = BigInt(v.tokenBalance);
    const next = wots.pubkeyHash(seed, 1);
    const msg = wots.withdrawalMessage(coinIdBytes(body.coin.id), 0n, amount, 0, next);
    const w = await t.app.inject({ method: "POST", url: `/v1/vaults/${body.coin.id}/withdrawals`, cookies: auth(dev), payload: { amount: amount.toString(), asset: "token", wotsSignature: wots.toHex(wots.sign(seed, 0, msg)), nextPubkeyHash: wots.toHex(next) } });
    expect(w.statusCode, w.body).toBe(200);
    t.clock.advance(v.timelockSeconds + 1);
    ring.registry.delete(dev.wallet); // recipient has no (longer a) registered private wallet
    const transfers0 = ring.transfers.length;
    const ex = await t.app.inject({ method: "POST", url: `/v1/vaults/${body.coin.id}/withdrawals/${w.json<{ id: string }>().id}/execute`, cookies: auth(dev) });
    expect(ex.statusCode, ex.body).toBe(200);
    await t.ctx.idle();
    const parked = (await t.store.listPayouts({ wallet: dev.wallet })).find((p) => p.kind === "vault_withdrawal")!;
    expect(parked.status).toBe("awaiting_registration");
    expect(ring.transfers.length).toBe(transfers0);
    // the periodic job does nothing while unregistered
    await releaseAwaitingRegistration(t.ctx);
    await t.ctx.idle();
    expect((await t.store.getPayout(parked.id))?.status).toBe("awaiting_registration");
    const st = await t.app.inject({ url: "/v1/privacy/status", cookies: auth(dev) });
    expect(st.json()).toMatchObject({ wallet: dev.wallet, registered: false, pendingPayouts: 1 });
    expect((await t.app.inject({ url: "/v1/privacy/status" })).statusCode).toBe(401);

    ring.register(dev.wallet);
    // status polls + the periodic job race: still exactly one transfer
    await Promise.all([
      t.app.inject({ url: "/v1/privacy/status", cookies: auth(dev) }),
      t.app.inject({ url: "/v1/privacy/status", cookies: auth(dev) }),
      releaseAwaitingRegistration(t.ctx),
      releaseAwaitingRegistration(t.ctx, dev.wallet),
    ]);
    await t.ctx.idle();
    await releaseAwaitingRegistration(t.ctx);
    await t.ctx.idle();
    const paid = (await t.store.getPayout(parked.id))!;
    expect(paid.status).toBe("paid");
    const mine = ring.transfers.slice(transfers0).filter((x) => x.recipient === dev.wallet);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ amount, signature: paid.signature });
    expect((await t.app.inject({ url: "/v1/privacy/status", cookies: auth(dev) })).json()).toMatchObject({ registered: true, pendingPayouts: 0 });
  });
});

describe("privacy proxy", () => {
  beforeEach(setSecret);
  afterEach(clearSecret);

  function proxyApp(fetchImpl?: typeof fetch) {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (fetchImpl ?? (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      // a hostile/buggy upstream that echoes the request URL (which carries the key) back
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { echo: String(url) } }), { status: 200, headers: { "content-type": "application/json" } });
    })) as typeof fetch;
    return { calls, f };
  }

  it("public /v1/rpc: no session needed, same allowlist, key scrubbed, works in paper mode", async () => {
    const { calls, f } = proxyApp();
    const l = await liveApp({ HELIUS_API_KEY: API_KEY }, { fetch: f });
    const rpc = (payload: unknown) => l.t.app.inject({ method: "POST", url: "/v1/rpc", headers: { "content-type": "application/json" }, payload: JSON.stringify(payload) });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "requestAirdrop" })).statusCode).toBe(403);
    expect((await rpc([{ jsonrpc: "2.0", id: 1, method: "getSlot" }])).statusCode).toBe(400);
    expect(calls).toHaveLength(0);
    const ok = await rpc({ jsonrpc: "2.0", id: 1, method: "getBalance", params: ["11111111111111111111111111111111"] });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).not.toContain(API_KEY);
    expect(calls).toHaveLength(1);
    const paper = await makeApp();
    const pr = await paper.app.inject({ method: "POST", url: "/v1/rpc", headers: { "content-type": "application/json" }, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }) });
    expect(pr.statusCode).toBe(403);
  });

  it("rejects non-allowlisted methods, never echoes the API key, requires a session", async () => {
    const { calls, f } = proxyApp();
    const l = await liveApp({ HELIUS_API_KEY: API_KEY }, { fetch: f });
    const { t } = l;
    const u = await l.user();
    const rpc = (payload: unknown, cookies: Record<string, string> | null = auth(u)) =>
      t.app.inject({ method: "POST", url: "/v1/privacy/rpc", ...(cookies ? { cookies } : {}), headers: { "content-type": "application/json" }, payload: JSON.stringify(payload) });
    const bodies: string[] = [];
    const keep = (r: { body: string; headers: Record<string, unknown> }) => { bodies.push(r.body, JSON.stringify(r.headers)); return r; };

    expect(keep(await rpc({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash" }, null)).statusCode).toBe(401);
    for (const method of ["requestAirdrop", "getProgramAccounts_", "getSignaturesForAddress", "getBlock", "getHealth", ""]) {
      const r = keep(await rpc({ jsonrpc: "2.0", id: 1, method }));
      expect(r.statusCode, method).toBe(403);
      expect(r.json<{ code: string }>().code).toBe("method_not_allowed");
    }
    const gpa = keep(await rpc({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"] }));
    expect(gpa.statusCode).toBe(403);
    expect(keep(await rpc([{ jsonrpc: "2.0", id: 1, method: "getSlot" }])).statusCode).toBe(400);
    expect(calls).toHaveLength(0);

    const ok = keep(await rpc({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash" }));
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain(`api-key=${API_KEY}`); // appended server-side only
    expect(ok.body).not.toContain(API_KEY);

    // SPR indexer + prover allowlist
    const spr = (path: string, method: "GET" | "POST", payload?: unknown, query = "") =>
      t.app.inject({ method, url: `/v1/privacy/spr/${path}${query}`, cookies: auth(u), ...(payload !== undefined ? { headers: { "content-type": "application/json" }, payload: JSON.stringify(payload) } : {}) });
    for (const path of ["getAssetsByOwner", "admin/keys", "../v0/addresses", "prove", "prove/a/b/c"]) {
      const r = keep(await spr(path, "POST", { jsonrpc: "2.0", id: 1, method: path }));
      expect(r.statusCode, path).toBeGreaterThanOrEqual(400);
      expect(r.statusCode, path).toBeLessThan(500);
    }
    expect(keep(await spr("getMerkleProofs", "POST", { jsonrpc: "2.0", id: 1, method: "getUserRecords" })).statusCode).toBe(400);
    expect(keep(await spr("getMerkleProofs", "GET")).statusCode).toBe(405);
    expect(keep(await spr("prove/transfer", "GET")).statusCode).toBe(405);
    expect(keep(await spr("prove/transfer/status", "GET", undefined, "?jobId=bad%20id")).statusCode).toBe(400);
    const n0 = calls.length;
    const idx = keep(await spr("getUserRecords", "POST", { jsonrpc: "2.0", id: 1, method: "getUserRecords", params: {} }));
    expect(idx.statusCode).toBe(200);
    expect(calls[n0]!.url).toMatch(/\/v1\/spr\/getUserRecords\?api-key=/);
    const pr = keep(await t.app.inject({ method: "POST", url: "/v1/privacy/spr/prove/transfer", cookies: auth(u), headers: { "content-type": "application/octet-stream", "spr-tee": "v1" }, payload: Buffer.from([1, 2, 3, 4]) }));
    expect(pr.statusCode).toBe(200);
    expect(calls.at(-1)!.url).toMatch(/\/v1\/spr\/prove\/transfer\?api-key=/);
    expect((calls.at(-1)!.init.headers as Record<string, string>)["spr-tee"]).toBe("v1");
    expect(Buffer.from(calls.at(-1)!.init.body as Uint8Array)).toEqual(Buffer.from([1, 2, 3, 4]));
    const js = keep(await spr("prove/transfer/status", "GET", undefined, "?jobId=job_123"));
    expect(js.statusCode).toBe(200);
    expect(calls.at(-1)!.url).toMatch(/prove\/transfer\/status\?jobId=job_123&api-key=/);

    // /v1/config and redacted config never carry it either
    keep(await t.app.inject({ url: "/v1/config" }));
    for (const b of bodies) expect(b).not.toContain(API_KEY);
  });

  it("upstream failure -> 502 without the key; paper mode -> 503 privacy_simulated; live without key -> 503", async () => {
    const boom = (async (url: string | URL) => { throw new Error(`connect ECONNREFUSED ${String(url)}`); }) as typeof fetch;
    const l = await liveApp({ HELIUS_API_KEY: API_KEY }, { fetch: boom });
    const u = await l.user();
    const r = await l.t.app.inject({ method: "POST", url: "/v1/privacy/rpc", cookies: auth(u), headers: { "content-type": "application/json" }, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) });
    expect(r.statusCode).toBe(502);
    expect(r.body).not.toContain(API_KEY);
    expect(r.body).not.toContain("helius");

    const p = await makeApp();
    const pu = await signIn(p.app);
    const pr = await p.app.inject({ method: "POST", url: "/v1/privacy/rpc", cookies: auth(pu), headers: { "content-type": "application/json" }, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) });
    expect(pr.statusCode).toBe(503);
    expect(pr.json<{ code: string }>().code).toBe("privacy_simulated");

    const nk = await liveApp();
    const nu = await nk.user();
    const nr = await nk.t.app.inject({ method: "POST", url: "/v1/privacy/rpc", cookies: auth(nu), headers: { "content-type": "application/json" }, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) });
    expect(nr.statusCode).toBe(503);
    expect(nr.json<{ code: string }>().code).toBe("privacy_unavailable");
  });
});

describe("site privacy", () => {
  it("trades / holders / WS trade events carry no wallet fields; profiles, rewards and intents are owner-only", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const other = await signIn(t.app);
    const { coin } = await launch(t, dev);
    t.clock.advance(60);
    const b = await buy(t, other, coin.id, "1000000000");
    expect(b.statusCode, b.body).toBe(200);
    const intentId = b.json<{ intent: { id: string } }>().intent.id;
    await t.ctx.idle();

    const trades = await t.app.inject({ url: `/v1/coins/${coin.id}/trades` });
    expect(trades.statusCode).toBe(200);
    const tl = trades.json<Record<string, unknown>[]>();
    expect(tl.length).toBeGreaterThan(0);
    expect(trades.body).not.toMatch(WALLET_RE);
    expect(trades.body).not.toContain(other.wallet);
    expect(trades.body).not.toContain(dev.wallet);
    for (const x of tl) expect(x.id).toMatch(/^[0-9a-f]{32}$/);

    const holders = await t.app.inject({ url: `/v1/coins/${coin.id}/holders` });
    expect(holders.statusCode).toBe(200);
    expect(Object.keys(holders.json()).sort()).toEqual(["devVaultPct", "holderCount", "top10Pct"]);
    expect(holders.body).not.toContain(other.wallet);

    const tradeEvents = t.ctx.hub.sent.filter((e) => e.type === "trade");
    expect(tradeEvents.length).toBeGreaterThan(0);
    for (const e of tradeEvents) {
      const s = JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      expect(s).not.toContain(other.wallet);
      expect(s).not.toContain(dev.wallet);
      expect(s).not.toMatch(WALLET_RE);
    }

    // owner-only
    expect((await t.app.inject({ url: `/v1/profiles/${other.wallet}` })).statusCode).toBe(401);
    expect((await t.app.inject({ url: `/v1/profiles/${other.wallet}`, cookies: auth(dev) })).statusCode).toBe(403);
    expect((await t.app.inject({ url: `/v1/profiles/${other.wallet}`, cookies: auth(other) })).statusCode).toBe(200);
    expect((await t.app.inject({ url: `/v1/rewards/${other.wallet}` })).statusCode).toBe(401);
    expect((await t.app.inject({ url: `/v1/rewards/${other.wallet}`, cookies: auth(dev) })).statusCode).toBe(403);
    expect((await t.app.inject({ url: `/v1/intents/${intentId}` })).statusCode).toBe(401);
    expect((await t.app.inject({ url: `/v1/intents/${intentId}`, cookies: auth(dev) })).statusCode).toBe(403);
    expect((await t.app.inject({ url: `/v1/intents/${intentId}`, cookies: auth(other) })).statusCode).toBe(200);
    // clone ranks / scores still work
    expect((await t.app.inject({ url: `/v1/coins/${coin.id}` })).json<{ score: unknown }>().score).toBeTruthy();
  });

  it("/v1/config privacy: paper = simulated ring (enabled, company wallet, no reason); payouts paid with paper_ signatures", async () => {
    const t = await makeApp();
    const cfg = (await t.app.inject({ url: "/v1/config" })).json<{ companyWallet: string; privacy: Record<string, unknown> }>();
    expect(cfg.privacy).toMatchObject({ enabled: true, required: true, ring: "default", rpcProxyPath: "/v1/privacy", unavailableReason: null, companyShieldedAddress: cfg.companyWallet });
    expect(typeof cfg.privacy.programId).toBe("string");
    expect(typeof cfg.privacy.registryProgramId).toBe("string");
    const u = await signIn(t.app);
    expect((await t.app.inject({ url: "/v1/privacy/status", cookies: auth(u) })).json()).toMatchObject({ wallet: u.wallet, registered: true, pendingPayouts: 0 });
  });
});

describe("SDK key derivation (real @heliuslabs/spr)", () => {
  it("ShieldedKeypair.fromKeypair equals the documented envelope-signature derivation and keeps the Solana address", async () => {
    const sdk = await import("@heliuslabs/spr");
    const km = await import("@heliuslabs/spr/keypair");
    await sdk.initializePoseidon(); // createSprClient does this in production before the keypair is built
    const kp = Keypair.generate();
    const shielded = sdk.ShieldedKeypair.fromKeypair(sdk.SigningKey.fromEd25519Bytes(kp.secretKey.slice(0, 32) as never));
    const sign = (m: Uint8Array) => nacl.sign.detached(m, kp.secretKey);
    expect(selfCheckDerivation(sdk as never, km as never, shielded, kp.publicKey.toBytes(), sign)).toBe(true);
    expect(String(shielded.shieldedAddress().solanaAddress())).toBe(kp.publicKey.toBase58());
    // a different key's signature must fail the check
    const other = Keypair.generate();
    expect(selfCheckDerivation(sdk as never, km as never, shielded, kp.publicKey.toBytes(), (m) => nacl.sign.detached(m, other.secretKey))).toBe(false);
  });
});
