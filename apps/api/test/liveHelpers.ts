import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import type { Intent, IntentResponse } from "@qubit/shared";
import { _resetCompanyWalletCache, companySecretEnvName } from "../src/wallet/company.js";
import { FakeChain } from "./fakeChain.js";
import { FakeRing } from "./fakeRing.js";
import { launchBody, makeApp, signIn, type TestApp, type User } from "./helpers.js";

export const COMPANY = Keypair.generate();
export const SECRET = bs58.encode(COMPANY.secretKey);
export const setSecret = () => { process.env[companySecretEnvName] = SECRET; _resetCompanyWalletCache(); };
export const clearSecret = () => { delete process.env[companySecretEnvName]; _resetCompanyWalletCache(); };

export interface Live { t: TestApp; chain: FakeChain; ring: FakeRing; user(): Promise<User> }

/** live app wired to a FakeChain (RPC) + FakeRing (privacy backend); recon healthy */
export async function liveApp(extra: Record<string, string> = {}, opts: Parameters<typeof makeApp>[1] = {}): Promise<Live> {
  const ring = new FakeRing(COMPANY.publicKey.toBase58());
  const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: COMPANY.publicKey.toBase58(), ...extra }, { privacy: ring, ...opts });
  const chain = new FakeChain(t.ctx, COMPANY.publicKey.toBase58(), ring);
  t.ctx.recon.healthy = true;
  return { t, chain, ring, async user() { const u = await signIn(t.app); ring.register(u.wallet); return u; } };
}
export const auth = (u: User) => ({ qubit_session: u.cookie });

export async function liveLaunch(l: Live, u: User, over: Record<string, unknown> = {}) {
  const r = await l.t.app.inject({ method: "POST", url: "/v1/launches", cookies: auth(u), payload: launchBody(over) });
  expect(r.statusCode, r.body).toBe(200);
  const body = r.json<{ launchId: string; coin: { id: string; status: string; mint: string | null }; unsignedTxs: string[]; intent: Intent }>();
  const sig = l.chain.pay(body.intent);
  const c = await l.t.app.inject({ method: "POST", url: `/v1/launches/${body.launchId}/confirm`, cookies: auth(u), payload: { step: "finalize", signature: sig } });
  expect(c.statusCode, c.body).toBe(200);
  await l.t.ctx.idle();
  return { ...body, paySig: sig };
}

export async function tradeIntent(t: TestApp, u: User, coinId: string, side: "buy" | "sell", amount: string, slippageBps = 500, key = randomUUID()) {
  const r = await t.app.inject({ method: "POST", url: "/v1/trade", cookies: auth(u), payload: { coinId, side, amount, slippageBps, idempotencyKey: key } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json<IntentResponse>();
}
export const confirm = (t: TestApp, u: User, id: string, signature: string) =>
  t.app.inject({ method: "POST", url: `/v1/intents/${id}/confirm`, cookies: auth(u), payload: { signature } });
