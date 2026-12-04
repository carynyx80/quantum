import { describe, expect, it } from "vitest";
import { clearBatch, initialCurve, applyBuy, computeQuantumScore, wots } from "./index.js";

describe("winternitz", () => {
  const seed = new Uint8Array(32).fill(7);
  const msg = new TextEncoder().encode("withdraw");
  it("signs and verifies", () => {
    const pkh = wots.pubkeyHash(seed, 0);
    const sig = wots.sign(seed, 0, msg);
    expect(wots.verify(sig, msg, pkh)).toBe(true);
  });
  it("rejects tampered message / wrong key", () => {
    const sig = wots.sign(seed, 0, msg);
    expect(wots.verify(sig, new TextEncoder().encode("withdrax"), wots.pubkeyHash(seed, 0))).toBe(false);
    expect(wots.verify(sig, msg, wots.pubkeyHash(seed, 1))).toBe(false);
  });
});

describe("curve + clearing", () => {
  it("single clearing price for all commits", () => {
    const r = clearBatch([{ id: "a", lamports: 1_000_000_000n }, { id: "b", lamports: 3_000_000_000n }]);
    const [a, b] = r.fills;
    expect(b!.tokens).toBeGreaterThan(a!.tokens * 2n);
    // same price per lamport for both (pro-rata), within rounding
    const pa = Number(a!.tokens) / 1e9, pb = Number(b!.tokens) / 3e9;
    expect(Math.abs(pa - pb) / pa).toBeLessThan(1e-9);
  });
  it("caps at curve supply", () => {
    const { state } = applyBuy(initialCurve(), 10_000n * 1_000_000_000n);
    expect(state.complete).toBe(true);
  });
});

describe("score", () => {
  it("max safety = 100", () => {
    expect(computeQuantumScore({ devFundsSealedPct: 1, liquidityLockedPct: 1, mintAuthorityRevoked: true, freezeAuthorityRevoked: true, cloneStatus: "original", top10HolderPct: 0.1, sniperSupplyPct: 0 }).total).toBe(100);
  });
  it("copy with snipers scores low", () => {
    expect(computeQuantumScore({ devFundsSealedPct: 0, liquidityLockedPct: 0, mintAuthorityRevoked: false, freezeAuthorityRevoked: false, cloneStatus: "copy", top10HolderPct: 0.9, sniperSupplyPct: 0.5 }).total).toBe(0);
  });
});
