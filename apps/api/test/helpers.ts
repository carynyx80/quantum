import { randomUUID } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import type { FastifyInstance } from "fastify";
import { wots } from "@qubit/shared";
import { buildApp, type BuildOpts } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/store/memory.js";
import type { Ctx } from "../src/context.js";

export interface TestApp {
  app: FastifyInstance;
  ctx: Ctx;
  store: MemoryStore;
  clock: { ms: number; advance(sec: number): void };
}

export async function makeApp(env: Record<string, string> = {}, opts: Partial<BuildOpts> = {}): Promise<TestApp> {
  const config = loadConfig({ NODE_ENV: "test", ADMIN_WALLETS: env.ADMIN_WALLETS ?? "", ALLOW_MEMORY_STORE_LIVE: "1", ...env });
  const store = new MemoryStore();
  const clock = { ms: Date.UTC(2026, 11, 4, 12, 0, 0), advance(sec: number) { this.ms += sec * 1000; } };
  const { app, ctx } = await buildApp({
    config, store, logger: false, now: () => new Date(clock.ms), rateLimitMax: 100_000, txPollMs: 1,
    fetch: (async () => { throw new Error("network disabled in tests"); }) as typeof fetch,
    ...opts,
  });
  await app.ready();
  return { app, ctx, store, clock };
}

export interface User { kp: Keypair; wallet: string; cookie: string }

export async function signIn(app: FastifyInstance, kp: Keypair = Keypair.generate()): Promise<User> {
  const wallet = kp.publicKey.toBase58();
  const n = await app.inject({ method: "POST", url: "/v1/auth/nonce", payload: { wallet } });
  const { message } = n.json<{ message: string }>();
  const sig = nacl.sign.detached(new TextEncoder().encode(message), kp.secretKey);
  const v = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { wallet, signature: bs58.encode(sig), message } });
  if (v.statusCode !== 200) throw new Error(`sign-in failed ${v.body}`);
  const c = v.cookies.find((x) => x.name === "qubit_session");
  if (!c) throw new Error("no cookie");
  return { kp, wallet, cookie: c.value };
}

export const devSeed = (): Uint8Array => Uint8Array.from(Buffer.from(randomUUID().replace(/-/g, "").repeat(2), "hex"));

export function launchBody(over: Record<string, unknown> = {}, seed = devSeed()) {
  return {
    idempotencyKey: randomUUID(),
    name: "Test Coin",
    ticker: "TEST",
    description: "d",
    imageUrl: "",
    metadataUri: "",
    socials: {},
    devBuyLamports: "0",
    launchType: "standard",
    wotsPubkeyHash: wots.toHex(wots.pubkeyHash(seed, 0)),
    ...over,
  };
}

export async function launch(t: TestApp, u: User, over: Record<string, unknown> = {}, seed?: Uint8Array) {
  const r = await t.app.inject({ method: "POST", url: "/v1/launches", cookies: { qubit_session: u.cookie }, payload: launchBody(over, seed) });
  if (r.statusCode !== 200) throw new Error(`launch failed ${r.statusCode} ${r.body}`);
  return r.json<{ coin: { id: string; mint: string | null; status: string; cloneStatus: string }; steps: { id: string; signature: string | null }[]; unsignedTxs: string[] }>();
}

export async function buy(t: TestApp, u: User, coinId: string, lamports: string, key = randomUUID()) {
  return t.app.inject({ method: "POST", url: "/v1/trade", cookies: { qubit_session: u.cookie }, payload: { coinId, side: "buy", amount: lamports, slippageBps: 500, idempotencyKey: key } });
}
