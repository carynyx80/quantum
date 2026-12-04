import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/store/memory.js";
import { UnbalancedJournal } from "../src/store/store.js";
import { verifyLedger } from "../src/services/ledger.js";
import { buy, launch, makeApp, signIn } from "./helpers.js";

const at = new Date();
describe("ledger invariants", () => {
  it("accepts balanced journals and rejects unbalanced ones", async () => {
    const s = new MemoryStore();
    expect(await s.postJournal("j1", [{ account: "a", debit: 5n, credit: 0n }, { account: "b", debit: 0n, credit: 5n }], at)).toBe(true);
    await expect(s.postJournal("j2", [{ account: "a", debit: 5n, credit: 0n }, { account: "b", debit: 0n, credit: 4n }], at)).rejects.toBeInstanceOf(UnbalancedJournal);
    await expect(s.postJournal("j3", [{ account: "a", debit: 5n, credit: 0n }], at)).rejects.toBeInstanceOf(UnbalancedJournal);
    await expect(s.postJournal("j4", [{ account: "a", debit: 5n, credit: 5n }, { account: "b", debit: 0n, credit: 0n }], at)).rejects.toBeInstanceOf(UnbalancedJournal);
    await expect(s.postJournal("j5", [{ account: "a", debit: -1n, credit: 0n }, { account: "b", debit: 0n, credit: -1n }], at)).rejects.toBeInstanceOf(UnbalancedJournal);
    expect((await s.listLedger()).length).toBe(2);
  });

  it("is idempotent per journal key", async () => {
    const s = new MemoryStore();
    const lines = [{ account: "a", debit: 7n, credit: 0n }, { account: "b", debit: 0n, credit: 7n }];
    expect(await s.postJournal("k", lines, at)).toBe(true);
    expect(await s.postJournal("k", lines, at)).toBe(false);
    expect((await s.listLedger()).length).toBe(2);
    expect(await s.accountBalance("a")).toBe(7n);
  });

  it("is append-only: no delete/update API, entries immutable", async () => {
    const s = new MemoryStore();
    await s.postJournal("k", [{ account: "a", debit: 1n, credit: 0n }, { account: "b", debit: 0n, credit: 1n }], at);
    const methods = Object.getOwnPropertyNames(MemoryStore.prototype);
    expect(methods.filter((m) => /ledger|journal/i.test(m) && /(delete|remove|update|set)/i.test(m))).toEqual([]);
    const e = (await s.listLedger())[0]!;
    e.debit = 999n; // mutating the returned copy must not change the ledger
    expect(await s.accountBalance("a")).toBe(1n);
  });

  it("every journal balances after real paper activity", async () => {
    const t = await makeApp();
    const dev = await signIn(t.app);
    const trader = await signIn(t.app);
    const { coin } = await launch(t, dev, { devBuyLamports: "100000000" });
    t.clock.advance(60);
    expect((await buy(t, trader, coin.id, "500000000")).statusCode).toBe(200);
    const v = await verifyLedger(t.store);
    expect(v.problems).toEqual([]);
    expect(v.journals).toBeGreaterThanOrEqual(3);
  });
});
