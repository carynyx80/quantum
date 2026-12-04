import { beforeEach, describe, expect, it } from "vitest";
import { _clearDexCache, normalizeTicker } from "../src/services/clone.js";
import { launch, makeApp, signIn } from "./helpers.js";

describe("clone shield", () => {
  beforeEach(() => _clearDexCache());
  it("normalizes case, $, spaces, diacritics, fullwidth and homoglyphs", () => {
    const base = normalizeTicker("PEPE");
    expect(base).toBe("pepe");
    expect(normalizeTicker("$pepe")).toBe(base);
    expect(normalizeTicker(" P E P E ")).toBe(base);
    expect(normalizeTicker("РЕРЕ")).toBe(base); // Cyrillic РЕРЕ
    expect(normalizeTicker("ＰＥＰＥ")).toBe(base); // fullwidth
    expect(normalizeTicker("pépé")).toBe(base);
    expect(normalizeTicker("PEPE2")).not.toBe(base);
  });

  it("first launch is original, later lookalikes are copies; dexscreener down is reported", async () => {
    const t = await makeApp();
    const a = await signIn(t.app);
    const b = await signIn(t.app);
    const first = await launch(t, a, { ticker: "PEPE" });
    const second = await launch(t, b, { ticker: "$pépe" });
    expect(first.coin.cloneStatus).toBe("original");
    expect(second.coin.cloneStatus).toBe("copy");
    const r = await t.app.inject({ method: "GET", url: "/v1/clones/check?ticker=PEPE&name=x" });
    const body = r.json<{ isCopy: boolean; matches: { coinId: string }[]; dexscreenerAvailable: boolean }>();
    expect(body.isCopy).toBe(true);
    expect(body.dexscreenerAvailable).toBe(false); // test fetch throws => never pretend
    expect(body.matches[0]?.coinId).toBe(first.coin.id); // ranked by age
  });

  it("uses dexscreener results when available", async () => {
    const fake = (async () => new Response(JSON.stringify({ pairs: [
      { chainId: "solana", baseToken: { address: "So1anaMint111", name: "Pepe", symbol: "PEPE" }, quoteToken: { symbol: "SOL" }, liquidity: { quote: 1234.5 }, pairCreatedAt: 1_600_000_000_000 },
      { chainId: "ethereum", baseToken: { address: "0xabc", name: "Pepe", symbol: "PEPE" } },
    ] }), { status: 200 })) as typeof fetch;
    const t = await makeApp({}, { fetch: fake });
    const r = await t.app.inject({ method: "GET", url: "/v1/clones/check?ticker=PEPE" });
    const body = r.json<{ isCopy: boolean; matches: { source: string; liquiditySol: string | null }[]; dexscreenerAvailable: boolean }>();
    expect(body.dexscreenerAvailable).toBe(true);
    expect(body.isCopy).toBe(false);
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0]).toMatchObject({ source: "dexscreener", liquiditySol: "1234.5" });
  });
});
