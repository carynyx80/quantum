import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { wots } from "@qubit/shared";
import idl from "../src/idl/qubit.json" with { type: "json" };
import { buildCommit, buildCreateLaunch, buildRequestWithdrawal, buildTrade, coinPda, programKey, vaultAddress, vaultPda } from "../src/services/chain.js";
import { makeApp } from "./helpers.js";

const disc = (name: string) => Buffer.from(idl.instructions.find((i) => i.name === name)!.discriminator);
const decode = (b64: string) => Transaction.from(Buffer.from(b64, "base64"));

async function liveApp() {
  const company = Keypair.generate().publicKey.toBase58();
  const t = await makeApp({ MODE: "live", COMPANY_WALLET_ADDRESS: company });
  // stub RPC: only getLatestBlockhash is needed to build txs
  Object.assign(t.ctx.rpc, { call: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) });
  return { t, company };
}

describe("Anchor tx builders (IDL)", () => {
  it("builds create_token with mint partial-signature, compute budget and IDL discriminator", async () => {
    const { t, company } = await liveApp();
    const creator = Keypair.generate().publicKey.toBase58();
    const coinId = "6f1c2b0e-1111-4222-8333-944455556666";
    const r = await buildCreateLaunch(t.ctx, { creator, coinId, name: "N", ticker: "T", uri: "u", superposition: false, seedCommitment: null, windowMin: 0, windowMax: 0, wotsPubkeyHash: "ab".repeat(32), devAlloc: 0n });
    expect(r.txs).toHaveLength(1);
    const tx = decode(r.txs[0]!);
    expect(tx.feePayer?.toBase58()).toBe(creator);
    expect(tx.instructions[0]!.programId.equals(ComputeBudgetProgram.programId)).toBe(true);
    const ix = tx.instructions[2]!;
    expect(ix.programId.equals(programKey(t.ctx))).toBe(true);
    expect(ix.data.subarray(0, 8).equals(disc("create_token"))).toBe(true);
    const coin = coinPda(t.ctx, coinId);
    expect(ix.keys[2]!.pubkey.toBase58()).toBe(company);
    expect(ix.keys[3]!.pubkey.equals(coin)).toBe(true);
    expect(ix.keys[4]!.pubkey.equals(vaultPda(t.ctx, coin))).toBe(true);
    expect(ix.keys[5]!.pubkey.toBase58()).toBe(r.mint);
    // mint signed, creator signature slot still empty
    const sigs = tx.signatures.map((s) => ({ k: s.publicKey.toBase58(), signed: s.signature !== null }));
    expect(sigs.find((s) => s.k === r.mint)?.signed).toBe(true);
    expect(sigs.find((s) => s.k === creator)?.signed).toBe(false);
  });

  it("builds buy/commit and packs the WOTS signature upload across txs", async () => {
    const { t } = await liveApp();
    const user = Keypair.generate().publicKey.toBase58();
    const coinId = "6f1c2b0e-1111-4222-8333-944455556666";
    const mint = Keypair.generate().publicKey.toBase58();
    const buy = decode(await buildTrade(t.ctx, user, coinId, mint, "buy", 1_000_000n, 5n));
    expect(buy.instructions[2]!.data.subarray(0, 8).equals(disc("buy"))).toBe(true);
    const commit = decode(await buildCommit(t.ctx, user, coinId, 1_000n));
    expect(commit.instructions[2]!.data.subarray(0, 8).equals(disc("commit"))).toBe(true);

    const seed = new Uint8Array(32).fill(7);
    const next = wots.pubkeyHash(seed, 1);
    const msg = wots.withdrawalMessage(vaultAddress(t.ctx, coinId).toBytes(), 0n, 10n, 0, next);
    const txs = await buildRequestWithdrawal(t.ctx, user, coinId, 0n, 10n, 0, wots.toHex(next), wots.sign(seed, 0, msg));
    expect(txs.length).toBeGreaterThan(1);
    const all = txs.flatMap((b) => decode(b).instructions.filter((ix) => ix.programId.equals(programKey(t.ctx))));
    const names = all.map((ix) => idl.instructions.find((i) => Buffer.from(i.discriminator).equals(ix.data.subarray(0, 8)))?.name);
    expect(names[0]).toBe("init_wots_buffer");
    expect(names[names.length - 1]).toBe("request_withdrawal");
    expect(names.filter((n) => n === "write_wots_sig")).toHaveLength(3);
    for (const b of txs) expect(Buffer.from(b, "base64").length).toBeLessThanOrEqual(1232);
    expect(new PublicKey(vaultAddress(t.ctx, coinId)).toBase58()).toBe(vaultPda(t.ctx, coinPda(t.ctx, coinId)).toBase58());
  });
});
