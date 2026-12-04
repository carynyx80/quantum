import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { accrueRewards } from "../src/services/rewards.js";
import { buy, launch, makeApp, signIn } from "./helpers.js";

const MINT = Keypair.generate().publicKey.toBase58();

async function setup() {
  const balances = new Map<string, bigint>();
  const t = await makeApp({ TOKEN_MINT: MINT }, { balances: { get: async (w) => balances.get(w) ?? 0n } });
  const holder = await signIn(t.app);
  balances.set(holder.wallet, 500_000n * 10n ** 6n);
  const dev = await signIn(t.app);
  const { coin } = await launch(t, dev);
  t.clock.advance(60);
  await buy(t, dev, coin.id, "20000000000");
  await accrueRewards(t.ctx);
  return { t, holder };
}
const flush = () => new Promise((r) => setTimeout(r, 50));

describe("no double payouts", () => {
  it("concurrent claims with the SAME key pay exactly once", async () => {
    const { t, holder } = await setup();
    const key = randomUUID();
    const rs = await Promise.all(Array.from({ length: 10 }, () =>
      t.app.inject({ method: "POST", url: "/v1/rewards/claim", cookies: { qubit_session: holder.cookie }, payload: { idempotencyKey: key } })));
    expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    expect(new Set(rs.map((r) => r.json<{ payout: { id: string } }>().payout.id)).size).toBe(1);
    await flush();
    const payouts = await t.store.listPayouts({ wallet: holder.wallet });
    expect(payouts).toHaveLength(1);
    expect(payouts[0]?.status).toBe("paid");
    expect(payouts[0]?.signature?.startsWith("paper_")).toBe(true);
    expect((await t.store.listLedger({ account: `company:payable:${holder.wallet}` })).filter((e) => e.credit > 0n)).toHaveLength(1);
  });

  it("concurrent claims with DIFFERENT keys pay the accrued amount once", async () => {
    const { t, holder } = await setup();
    const rs = await Promise.all(Array.from({ length: 8 }, () =>
      t.app.inject({ method: "POST", url: "/v1/rewards/claim", cookies: { qubit_session: holder.cookie }, payload: { idempotencyKey: randomUUID() } })));
    expect(rs.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.statusCode === 409)).toHaveLength(7);
    await flush();
    const paid = (await t.store.listPayouts({ wallet: holder.wallet, status: ["paid"] })).reduce((a, p) => a + p.lamports, 0n);
    expect(paid).toBe(await t.store.sumAccruals(holder.wallet));
    // replay after paid returns the same payout, no new one
    const again = await t.app.inject({ method: "POST", url: "/v1/rewards/claim", cookies: { qubit_session: holder.cookie }, payload: { idempotencyKey: randomUUID() } });
    expect(again.statusCode).toBe(409);
  });

  it("payout status machine: CAS prevents a second sender from moving the same payout", async () => {
    const { t, holder } = await setup();
    await t.app.inject({ method: "POST", url: "/v1/rewards/claim", cookies: { qubit_session: holder.cookie }, payload: { idempotencyKey: "k1-abcdef" } });
    await flush();
    const p = (await t.store.listPayouts({ wallet: holder.wallet }))[0]!;
    expect(await t.store.transitionPayout(p.id, "pending", "sending")).toBeNull();
    await t.ctx.txSender.enqueue(p.id); // re-enqueue is a no-op
    expect((await t.store.listLedger({ journalId: `payout:${p.id}` })).length).toBe(2);
  });
});
