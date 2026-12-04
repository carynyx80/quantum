import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { QUBIT_TIERS } from "@qubit/shared";
import { loadConfig } from "../src/config.js";
import { feeSplit } from "../src/services/ledger.js";
import { accrueRewards, rewardsSummary, tierFor } from "../src/services/rewards.js";
import { buy, launch, makeApp, signIn } from "./helpers.js";
import type { Ctx } from "../src/context.js";

const MINT = Keypair.generate().publicKey.toBase58();

describe("$QUBIT rewards", () => {
  it("validates bps sum == 10000", () => {
    expect(() => loadConfig({ HOLDER_SHARE_BPS: "5000", BUYBACK_BPS: "3000", RESERVE_BPS: "1000" })).toThrow(/10000/);
  });

  it("splits fees exactly by HOLDER/BUYBACK/RESERVE bps", async () => {
    const t = await makeApp();
    const s = feeSplit(t.ctx as Ctx, 1_000_003n);
    expect(s.holders + s.buyback + s.reserve).toBe(1_000_003n);
    expect(s.holders).toBe(500_001n);
    expect(s.buyback).toBe(300_000n);
  });

  it("TOKEN_MINT unset => tier none and zeros (never faked)", async () => {
    const t = await makeApp();
    const u = await signIn(t.app);
    const r = await t.app.inject({ url: `/v1/rewards/${u.wallet}`, cookies: { qubit_session: u.cookie } });
    expect(r.json()).toMatchObject({ tier: "none", qubitBalance: "0", accruedLamports: "0", claimableLamports: "0" });
    expect((await accrueRewards(t.ctx)).distributed).toBe(0n);
  });

  it("accrues the holder pool pro-rata by $QUBIT balance", async () => {
    const balances = new Map<string, bigint>();
    const t = await makeApp({ TOKEN_MINT: MINT }, { balances: { get: async (w) => balances.get(w) ?? 0n } });
    const a = await signIn(t.app);
    const b = await signIn(t.app);
    balances.set(a.wallet, 3_000_000n * 10n ** 6n);
    balances.set(b.wallet, 1_000_000n * 10n ** 6n);
    const dev = await signIn(t.app);
    const { coin } = await launch(t, dev);
    t.clock.advance(60);
    await buy(t, dev, coin.id, "10000000000");
    const pool = await t.store.accountBalance("company:holders");
    expect(pool).toBeGreaterThan(0n);
    const r = await accrueRewards(t.ctx);
    expect(r.distributed).toBeGreaterThan(0n);
    const sa = await rewardsSummary(t.ctx, a.wallet);
    const sb = await rewardsSummary(t.ctx, b.wallet);
    expect(BigInt(sa.accruedLamports)).toBe((pool * 3n) / 4n);
    expect(BigInt(sb.accruedLamports)).toBe(pool / 4n);
    expect(sa.tier).toBe("photon");
    expect(tierFor(QUBIT_TIERS[2].minBalance)).toBe("quark");
    expect(tierFor(0n)).toBe("none");
  });
});
