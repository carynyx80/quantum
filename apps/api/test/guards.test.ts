import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { loadConfig, redactedConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";
import { MemoryStore } from "../src/store/memory.js";
import { assertLiveMoney, liveMoneyStatus } from "../src/services/guards.js";
import { _resetCompanyWalletCache, companySecretEnvName, hasCompanySecret } from "../src/wallet/company.js";
import { makeApp, signIn } from "./helpers.js";
import { FakeRing } from "./fakeRing.js";

const KP = Keypair.generate();
const SECRET = bs58.encode(KP.secretKey);

describe("paper/live guards & secret hygiene", () => {
  afterEach(() => { delete process.env[companySecretEnvName]; _resetCompanyWalletCache(); });

  it("paper mode refuses live-money operations", async () => {
    const t = await makeApp();
    expect(liveMoneyStatus(t.ctx)).toEqual({ ok: false, reason: "MODE is not live" });
    expect(() => assertLiveMoney(t.ctx)).toThrow(/refused/);
  });

  it("live mode without the privacy ring refuses live money (no public fallback)", async () => {
    process.env[companySecretEnvName] = SECRET;
    _resetCompanyWalletCache();
    const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: KP.publicKey.toBase58() });
    t.ctx.recon.healthy = true;
    expect(liveMoneyStatus(t.ctx)).toMatchObject({ ok: false });
    expect(liveMoneyStatus(t.ctx).reason).toMatch(/HELIUS_API_KEY not configured/);
  });

  it("live mode requires secret AND healthy recon", async () => {
    const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: KP.publicKey.toBase58() }, { privacy: new FakeRing(KP.publicKey.toBase58()) });
    expect(liveMoneyStatus(t.ctx).reason).toMatch(/SECRET_KEY not configured/);
    process.env[companySecretEnvName] = SECRET;
    _resetCompanyWalletCache();
    expect(hasCompanySecret()).toBe(true);
    expect(liveMoneyStatus(t.ctx).reason).toMatch(/reconciliation/);
    t.ctx.recon.healthy = false;
    expect(liveMoneyStatus(t.ctx).ok).toBe(false);
    t.ctx.recon.healthy = true;
    expect(liveMoneyStatus(t.ctx).ok).toBe(true);
  });

  it("live mode claim is refused when recon is not healthy", async () => {
    const t = await makeApp({ MODE: "live" });
    const u = await signIn(t.app);
    const r = await t.app.inject({ method: "POST", url: "/v1/rewards/claim", cookies: { qubit_session: u.cookie }, payload: { idempotencyKey: "abcdefgh" } });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ code: string }>().code).toBe("live_money_refused");
  });

  it("live upload without Pinata is 503 (never faked)", async () => {
    const t = await makeApp({ MODE: "live" });
    const u = await signIn(t.app);
    const boundary = "----qubit";
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
    const r = await t.app.inject({ method: "POST", url: "/v1/upload", cookies: { qubit_session: u.cookie }, headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(r.statusCode).toBe(503);
  });

  it("config serialization never includes the company secret", () => {
    process.env[companySecretEnvName] = SECRET;
    const cfg = loadConfig({ NODE_ENV: "test", [companySecretEnvName]: SECRET });
    expect(JSON.stringify(redactedConfig(cfg))).not.toContain(SECRET);
    expect(JSON.stringify(cfg, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(SECRET);
    expect(Object.keys(cfg).some((k) => /secret.?key/i.test(k))).toBe(false);
  });

  it("logger redacts the secret by path and by value", async () => {
    process.env[companySecretEnvName] = SECRET;
    const lines: string[] = [];
    const stream = new Writable({ write(chunk: Buffer, _e, cb) { lines.push(chunk.toString()); cb(); } });
    const { app } = await buildApp({ config: loadConfig({ NODE_ENV: "test" }), store: new MemoryStore(), logger: { stream } });
    app.log.info({ COMPANY_WALLET_SECRET_KEY: SECRET }, "path");
    app.log.info({ nested: { note: `leak ${SECRET}` } }, "value");
    app.log.info(`string leak ${SECRET}`);
    await app.close();
    const out = lines.join("");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain(SECRET);
  });
});
