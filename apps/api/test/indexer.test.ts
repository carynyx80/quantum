import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { BN, encodeEvent, parseLogs } from "../src/indexer/events.js";
import { programKey } from "../src/services/chain.js";
import { launch, makeApp, signIn } from "./helpers.js";

const tradeData = (mint: PublicKey, trader: PublicKey, ts: number) => ({
  coin: Keypair.generate().publicKey, coin_id: Keypair.generate().publicKey, mint, trader, is_buy: true,
  sol_amount: new BN("1000000000"), token_amount: new BN("30000000000000"), fee_lamports: new BN("10000000"), creator_fee_lamports: new BN(0),
  virtual_sol_reserves: new BN("31000000000"), virtual_token_reserves: new BN("1043000000000000"),
  real_sol_reserves: new BN("1000000000"), real_token_reserves: new BN("763100000000000"), complete: false, timestamp: new BN(ts),
});

describe("indexer pipeline (Anchor EventParser + IDL)", () => {
  it("decodes IDL events only from our program", () => {
    const pid = Keypair.generate().publicKey.toBase58();
    const mint = Keypair.generate().publicKey;
    const data = encodeEvent(pid, "TradeEvent", tradeData(mint, Keypair.generate().publicKey, 1700000000));
    const other = Keypair.generate().publicKey.toBase58();
    const logs = [`Program ${pid} invoke [1]`, `Program data: ${data}`, `Program ${pid} success`, `Program ${other} invoke [1]`, `Program data: ${data}`, `Program ${other} success`];
    const out = parseLogs(logs, pid);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: "TradeEvent", mint: mint.toBase58(), solAmount: 1_000_000_000n, feeLamports: 10_000_000n, isBuy: true, timestamp: 1700000000 });
  });

  it("helius webhook: auth, dedupe by signature, records trades for known mints", async () => {
    const t = await makeApp({ HELIUS_WEBHOOK_SECRET: "whsec-test-123" });
    const dev = await signIn(t.app);
    const { coin } = await launch(t, dev);
    const pid = programKey(t.ctx).toBase58();
    expect(pid).toBe("AKQ7CX2eUi83tQw2FRbA8JsSNMvZK3469WtNfgUHG7DN");
    const trader = Keypair.generate().publicKey;
    const ts = Math.floor(t.clock.ms / 1000) + 60;
    const data = encodeEvent(pid, "TradeEvent", tradeData(new PublicKey(coin.mint!), trader, ts));
    const fixture = [{ signature: "5".repeat(88), slot: 123, timestamp: ts, meta: { err: null, logMessages: [`Program ${pid} invoke [1]`, "Program log: Instruction: Buy", `Program data: ${data}`, `Program ${pid} consumed 50000 of 400000 compute units`, `Program ${pid} success`] } }];
    expect((await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", payload: fixture })).statusCode).toBe(401);
    const r1 = await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: "whsec-test-123" }, payload: fixture });
    expect(r1.json()).toMatchObject({ processed: 1, trades: 1 });
    const r2 = await t.app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: "whsec-test-123" }, payload: fixture });
    expect(r2.json()).toMatchObject({ processed: 0, trades: 0 });
    const trades = (await t.app.inject({ url: `/v1/coins/${coin.id}/trades` })).json<{ wallet: string }[]>();
    expect(trades.filter((x) => x.wallet === trader.toBase58())).toHaveLength(1);
    const holders = (await t.app.inject({ url: `/v1/coins/${coin.id}/holders` })).json<{ wallet: string; amount: string }[]>();
    expect(holders.find((h) => h.wallet === trader.toBase58())?.amount).toBe("30000000000000");
  });
});
