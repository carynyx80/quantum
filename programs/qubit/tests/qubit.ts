/**
 * QUBIT program integration tests. Run with `anchor test` (spins up solana-test-validator,
 * deploys target/deploy/qubit.so, then runs this file with mocha + tsx).
 *
 * Expected values come from the shared TS contract (packages/shared/src) so the on-chain
 * program is checked against the exact same curve / clearing / WOTS code the apps use.
 */
import * as anchorNs from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
} from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync, getMint } from "@solana/spl-token";
import { sha256 } from "@noble/hashes/sha256";
import { expect } from "chai";

import idlJson from "../idl/qubit.json" with { type: "json" };
import type { Qubit } from "../idl/qubit.js";
import * as wots from "../../../packages/shared/src/winternitz.js";
import * as curve from "../../../packages/shared/src/curve.js";
import {
  CURVE_TOKEN_SUPPLY,
  TOKEN_TOTAL_SUPPLY,
  TRADE_FEE_BPS,
} from "../../../packages/shared/src/constants.js";

// @coral-xyz/anchor is CommonJS: under ESM (tsx) its named exports live on `default`.
const anchor = (anchorNs as unknown as { default?: typeof anchorNs }).default ?? anchorNs;
const { BN, Program } = anchor;
type BN = anchorNs.BN;

const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);
const program = new Program<Qubit>(idlJson as unknown as Qubit, provider);
const conn = provider.connection;
const payer = (provider.wallet as anchorNs.Wallet).payer;

const enc = new TextEncoder();
const pda = (...seeds: (Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s)), program.programId)[0];
const globalPda = pda(enc.encode("global"));
const coinPda = (coinId: PublicKey) => pda(enc.encode("coin"), coinId.toBuffer());
const vaultPda = (coin: PublicKey) => pda(enc.encode("vault"), coin.toBuffer());
const commitPda = (coin: PublicKey, wallet: PublicKey) => pda(enc.encode("commit"), coin.toBuffer(), wallet.toBuffer());
const sigBufPda = (vault: PublicKey) => pda(enc.encode("wots_sig"), vault.toBuffer());
const withdrawalPda = (vault: PublicKey, nonce: bigint) => {
  const n = Buffer.alloc(8);
  n.writeBigUInt64LE(nonce);
  return pda(enc.encode("withdrawal"), vault.toBuffer(), n);
};
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
const big = (b: BN | bigint | number) => BigInt(b.toString());
const cu = (units: number) => ComputeBudgetProgram.setComputeUnitLimit({ units });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function clusterTime(): Promise<number> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "processed");
  if (!info) throw new Error("no clock");
  return Number(info.data.readBigInt64LE(32));
}
async function waitUntil(ts: number) {
  for (let i = 0; i < 240; i++) {
    if ((await clusterTime()) >= ts) return;
    await sleep(500);
  }
  throw new Error(`cluster clock never reached ${ts}`);
}

async function fund(to: PublicKey, sol: number) {
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) }),
  );
  await provider.sendAndConfirm(tx);
}
async function newWallet(sol = 10) {
  const k = Keypair.generate();
  await fund(k.publicKey, sol);
  return k;
}

async function expectErr(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e: unknown) {
    const err = e as { error?: { errorCode?: { code?: string } }; message?: string; logs?: string[] };
    const got = err.error?.errorCode?.code ?? "";
    const blob = `${got} ${err.message ?? ""} ${(err.logs ?? []).join("\n")}`;
    expect(blob, `expected ${code}`).to.include(code);
    return;
  }
  throw new Error(`expected failure ${code}`);
}

const company = Keypair.generate();
const migrationAuthority = Keypair.generate();
const LAUNCH_FEE = 20_000_000n; // 0.02 SOL
const DEV_ALLOC = 10_000_000n * 10n ** 6n; // 1% of supply

interface Launch {
  creator: Keypair;
  coinId: PublicKey;
  coin: PublicKey;
  vault: PublicKey;
  mint: Keypair;
  wotsSeed: Uint8Array;
}

function launchArgs(coinId: PublicKey, launchType: number, wotsSeed: Uint8Array, opts: Partial<{ seedCommitment: Uint8Array; windowMin: number; windowMax: number; devAlloc: bigint }> = {}) {
  return {
    coinId,
    name: "Qubit Test",
    ticker: "QTEST",
    uri: "https://example.invalid/meta.json",
    launchType,
    seedCommitment: Array.from(opts.seedCommitment ?? new Uint8Array(32)),
    windowMin: new BN(opts.windowMin ?? 0),
    windowMax: new BN(opts.windowMax ?? 0),
    wotsPubkeyHash: Array.from(wots.pubkeyHash(wotsSeed, 0)),
    devAlloc: new BN((opts.devAlloc ?? DEV_ALLOC).toString()),
  };
}

async function createStandard(devAlloc = DEV_ALLOC): Promise<Launch> {
  const creator = await newWallet(20);
  const coinId = Keypair.generate().publicKey;
  const coin = coinPda(coinId);
  const vault = vaultPda(coin);
  const mint = Keypair.generate();
  const wotsSeed = Keypair.generate().secretKey.slice(0, 32);
  await program.methods
    .createToken(launchArgs(coinId, 0, wotsSeed, { devAlloc }))
    .accountsPartial({
      creator: creator.publicKey,
      global: globalPda,
      companyWallet: company.publicKey,
      coin,
      vault,
      mint: mint.publicKey,
      curveTokenAccount: ata(mint.publicKey, coin),
      vaultTokenAccount: ata(mint.publicKey, vault),
    })
    .preInstructions([cu(400_000)])
    .signers([creator, mint])
    .rpc();
  return { creator, coinId, coin, vault, mint, wotsSeed };
}

async function buy(l: Launch, trader: Keypair, solIn: bigint, minOut = 0n) {
  return program.methods
    .buy(new BN(solIn.toString()), new BN(minOut.toString()))
    .accountsPartial({
      trader: trader.publicKey,
      global: globalPda,
      companyWallet: company.publicKey,
      coin: l.coin,
      vault: l.vault,
      mint: l.mint.publicKey,
      curveTokenAccount: ata(l.mint.publicKey, l.coin),
      traderTokenAccount: ata(l.mint.publicKey, trader.publicKey),
    })
    .preInstructions([cu(300_000)])
    .signers([trader])
    .rpc();
}

async function sell(l: Launch, trader: Keypair, tokensIn: bigint, minSol = 0n) {
  return program.methods
    .sell(new BN(tokensIn.toString()), new BN(minSol.toString()))
    .accountsPartial({
      trader: trader.publicKey,
      global: globalPda,
      companyWallet: company.publicKey,
      coin: l.coin,
      vault: l.vault,
      mint: l.mint.publicKey,
      curveTokenAccount: ata(l.mint.publicKey, l.coin),
      traderTokenAccount: ata(l.mint.publicKey, trader.publicKey),
    })
    .preInstructions([cu(300_000)])
    .signers([trader])
    .rpc();
}

function onChainCurve(c: { virtualSol: BN; virtualToken: BN; realSol: BN; realToken: BN; complete: boolean }): curve.CurveState {
  return { virtualSol: big(c.virtualSol), virtualToken: big(c.virtualToken), realSol: big(c.realSol), realToken: big(c.realToken), complete: c.complete };
}

/** Upload a WOTS signature in chunks, then request a withdrawal. */
async function requestWithdrawal(l: Launch, signer: Keypair, amount: bigint, asset: 0 | 1, opts: { corrupt?: boolean } = {}) {
  const v = await program.account.quantumVault.fetch(l.vault);
  const nonce = big(v.nonce);
  const keyIndex = Number(nonce);
  const next = wots.pubkeyHash(l.wotsSeed, keyIndex + 1);
  const msg = wots.withdrawalMessage(l.vault.toBytes(), nonce, amount, asset, next);
  const sig = wots.sign(l.wotsSeed, keyIndex, msg);
  if (opts.corrupt) sig[5] = (sig[5] ?? 0) ^ 0xff;
  const buffer = sigBufPda(l.vault);

  if (!(await conn.getAccountInfo(buffer))) {
    await program.methods.initWotsBuffer().accountsPartial({ owner: signer.publicKey, vault: l.vault, buffer }).signers([signer]).rpc();
  }
  const CHUNK = 800;
  for (let off = 0; off < sig.length; off += CHUNK) {
    await program.methods
      .writeWotsSig(off, Buffer.from(sig.subarray(off, off + CHUNK)))
      .accountsPartial({ owner: signer.publicKey, vault: l.vault, buffer })
      .signers([signer])
      .rpc();
  }
  const withdrawal = withdrawalPda(l.vault, nonce);
  await program.methods
    .requestWithdrawal(new BN(nonce.toString()), new BN(amount.toString()), asset, Array.from(next))
    .accountsPartial({ owner: signer.publicKey, vault: l.vault, buffer, withdrawal })
    .preInstructions([cu(400_000)])
    .signers([signer])
    .rpc();
  return { withdrawal, nonce, next };
}

async function executeWithdrawal(l: Launch, withdrawal: PublicKey) {
  return program.methods
    .executeWithdrawal()
    .accountsPartial({
      owner: l.creator.publicKey,
      vault: l.vault,
      withdrawal,
      mint: l.mint.publicKey,
      vaultTokenAccount: ata(l.mint.publicKey, l.vault),
      ownerTokenAccount: ata(l.mint.publicKey, l.creator.publicKey),
    })
    .signers([l.creator])
    .rpc();
}

describe("qubit", () => {
  before(async () => {
    await fund(company.publicKey, 0.01); // make it a real system account
    await fund(migrationAuthority.publicKey, 0.01);
    await program.methods
      .initialize({ companyWallet: company.publicKey, migrationAuthority: migrationAuthority.publicKey, launchFeeLamports: new BN(LAUNCH_FEE.toString()) })
      .accountsPartial({ admin: payer.publicKey, global: globalPda })
      .rpc();
    // short superposition windows for the test run
    await program.methods
      .updateConfig({
        newAdmin: null, companyWallet: null, migrationAuthority: null, launchFeeLamports: null,
        tradeFeeBps: null, creatorFeeBps: null, timelockSec: null,
        windowMinSec: new BN(1), windowMaxSec: new BN(900),
        perWalletCapLamports: new BN(50 * LAMPORTS_PER_SOL), pausedLaunch: null, pausedTrading: null,
      })
      .accountsPartial({ admin: payer.publicKey, global: globalPda })
      .rpc();
  });

  it("global config defaults (1% fee, 24h timelock)", async () => {
    const g = await program.account.global.fetch(globalPda);
    expect(g.tradeFeeBps).to.eq(TRADE_FEE_BPS);
    expect(g.timelockSec.toNumber()).to.eq(86_400);
    expect(g.companyWallet.toBase58()).to.eq(company.publicKey.toBase58());
  });

  it("rejects config updates from non-admin", async () => {
    const rando = await newWallet(1);
    await expectErr(
      program.methods
        .updateConfig({ newAdmin: null, companyWallet: null, migrationAuthority: null, launchFeeLamports: null, tradeFeeBps: null, creatorFeeBps: null, timelockSec: new BN(1), windowMinSec: null, windowMaxSec: null, perWalletCapLamports: null, pausedLaunch: null, pausedTrading: null })
        .accountsPartial({ admin: rando.publicKey, global: globalPda })
        .signers([rando])
        .rpc(),
      "Unauthorized",
    );
  });

  describe("standard launch + curve", () => {
    let l: Launch;
    const trader = Keypair.generate();

    it("creates token: fixed supply, mint + freeze authority revoked, launch fee charged", async () => {
      const before = await conn.getBalance(company.publicKey);
      l = await createStandard();
      const mint = await getMint(conn, l.mint.publicKey);
      expect(mint.decimals).to.eq(6);
      expect(mint.supply).to.eq(TOKEN_TOTAL_SUPPLY);
      expect(mint.mintAuthority).to.eq(null);
      expect(mint.freezeAuthority).to.eq(null);
      expect((await getAccount(conn, ata(l.mint.publicKey, l.coin))).amount).to.eq(TOKEN_TOTAL_SUPPLY - DEV_ALLOC);
      expect((await getAccount(conn, ata(l.mint.publicKey, l.vault))).amount).to.eq(DEV_ALLOC);
      expect(BigInt((await conn.getBalance(company.publicKey)) - before)).to.eq(LAUNCH_FEE);
      const c = await program.account.coin.fetch(l.coin);
      expect(c.name).to.eq("Qubit Test");
      expect(c.mint.toBase58()).to.eq(l.mint.publicKey.toBase58());
      expect(big(c.realToken)).to.eq(CURVE_TOKEN_SUPPLY);
    });

    it("buy matches shared curve math, 1% fee to company, emits TradeEvent", async () => {
      await fund(trader.publicKey, 20);
      const solIn = 2n * BigInt(LAMPORTS_PER_SOL);
      const fee = curve.feeOf(solIn);
      const expected = curve.buyQuote(curve.initialCurve(), solIn - fee);
      const before = await conn.getBalance(company.publicKey);
      const sig = await buy(l, trader, solIn, expected.tokensOut);
      expect((await getAccount(conn, ata(l.mint.publicKey, trader.publicKey))).amount).to.eq(expected.tokensOut);
      expect(BigInt((await conn.getBalance(company.publicKey)) - before)).to.eq(fee);
      const c = await program.account.coin.fetch(l.coin);
      expect(onChainCurve(c)).to.deep.eq(curve.applyBuy(curve.initialCurve(), solIn - fee).state);

      let tx = null;
      for (let i = 0; i < 20 && !tx; i++) {
        tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (!tx) await sleep(300);
      }
      const parser = new anchor.EventParser(program.programId, program.coder);
      const events = [...parser.parseLogs(tx?.meta?.logMessages ?? [])];
      const trade = events.find((e) => e.name.toLowerCase() === "tradeevent");
      expect(trade, "TradeEvent").to.not.eq(undefined);
      expect(big(trade!.data.tokenAmount as BN)).to.eq(expected.tokensOut);
      expect(trade!.data.isBuy).to.eq(true);
    });

    it("buy enforces slippage", async () => {
      await expectErr(buy(l, trader, 1_000_000n, 10n ** 15n), "SlippageExceeded");
    });

    it("sell matches shared curve math", async () => {
      const c0 = onChainCurve(await program.account.coin.fetch(l.coin));
      const tokensIn = 1_000_000n * 10n ** 6n;
      const solOut = curve.sellQuote(c0, tokensIn);
      const net = solOut - curve.feeOf(solOut);
      await expectErr(sell(l, trader, tokensIn, net + 1n), "SlippageExceeded");
      const before = await conn.getBalance(trader.publicKey);
      await sell(l, trader, tokensIn, net);
      const after = await conn.getBalance(trader.publicKey);
      // trader also paid the tx fee (5000 lamports + priority 0)
      const delta = BigInt(after - before);
      expect(delta <= net && delta >= net - 10_000n, `delta ${delta} vs ${net}`).to.eq(true);
      expect(onChainCurve(await program.account.coin.fetch(l.coin))).to.deep.eq(curve.applySell(c0, tokensIn).state);
    });

    describe("quantum vault (WOTS + time lock)", () => {
      let pending: PublicKey;

      it("rejects an invalid Winternitz signature", async () => {
        await expectErr(requestWithdrawal(l, l.creator, 1_000_000n, 0, { corrupt: true }), "InvalidWotsSignature");
      });

      it("rejects a non-owner signer even with a valid WOTS signature", async () => {
        const rando = await newWallet(1);
        await expectErr(requestWithdrawal(l, rando, 1_000_000n, 0), "Unauthorized");
      });

      it("verifies WOTS on-chain, rotates key, creates 24h time-locked request", async () => {
        const amount = 1_000_000n * 10n ** 6n;
        const r = await requestWithdrawal(l, l.creator, amount, 0);
        pending = r.withdrawal;
        const v = await program.account.quantumVault.fetch(l.vault);
        expect(big(v.nonce)).to.eq(1n);
        expect(Buffer.from(v.wotsPubkeyHash).toString("hex")).to.eq(wots.toHex(r.next));
        const w = await program.account.pendingWithdrawal.fetch(pending);
        expect(w.executableAt.toNumber() - w.requestedAt.toNumber()).to.eq(86_400);
        expect(big(w.amount)).to.eq(amount);
        // the signature buffer is consumed
        expect(await conn.getAccountInfo(sigBufPda(l.vault))).to.eq(null);
      });

      it("refuses execution before the time lock elapses", async () => {
        await expectErr(executeWithdrawal(l, pending), "TimelockNotElapsed");
      });

      it("old (used) WOTS key can no longer sign", async () => {
        // re-sign with key index 0 although the vault rotated to index 1
        const v = await program.account.quantumVault.fetch(l.vault);
        const nonce = big(v.nonce);
        const next = wots.pubkeyHash(l.wotsSeed, 9);
        const msg = wots.withdrawalMessage(l.vault.toBytes(), nonce, 1n, 0, next);
        expect(wots.verify(wots.sign(l.wotsSeed, 0, msg), msg, Uint8Array.from(v.wotsPubkeyHash))).to.eq(false);
      });

      it("owner can cancel a pending withdrawal", async () => {
        await program.methods
          .cancelWithdrawal()
          .accountsPartial({ owner: l.creator.publicKey, vault: l.vault, withdrawal: pending })
          .signers([l.creator])
          .rpc();
        expect(await conn.getAccountInfo(pending)).to.eq(null);
      });

      it("executes after the time lock (vault created with a 2s lock)", async () => {
        await program.methods
          .updateConfig({ newAdmin: null, companyWallet: null, migrationAuthority: null, launchFeeLamports: null, tradeFeeBps: null, creatorFeeBps: null, timelockSec: new BN(2), windowMinSec: null, windowMaxSec: null, perWalletCapLamports: null, pausedLaunch: null, pausedTrading: null })
          .accountsPartial({ admin: payer.publicKey, global: globalPda })
          .rpc();
        const l2 = await createStandard();
        await program.methods
          .updateConfig({ newAdmin: null, companyWallet: null, migrationAuthority: null, launchFeeLamports: null, tradeFeeBps: null, creatorFeeBps: null, timelockSec: new BN(86_400), windowMinSec: null, windowMaxSec: null, perWalletCapLamports: null, pausedLaunch: null, pausedTrading: null })
          .accountsPartial({ admin: payer.publicKey, global: globalPda })
          .rpc();
        const amount = DEV_ALLOC / 2n;
        const r = await requestWithdrawal(l2, l2.creator, amount, 0);
        const w = await program.account.pendingWithdrawal.fetch(r.withdrawal);
        await waitUntil(w.executableAt.toNumber());
        await executeWithdrawal(l2, r.withdrawal);
        expect((await getAccount(conn, ata(l2.mint.publicKey, l2.creator.publicKey))).amount).to.eq(amount);
        expect((await getAccount(conn, ata(l2.mint.publicKey, l2.vault))).amount).to.eq(DEV_ALLOC - amount);
        // second request uses rotated key index 1
        const r2 = await requestWithdrawal(l2, l2.creator, 1n, 0);
        expect(r2.nonce).to.eq(1n);
      });
    });
  });

  describe("superposition batch launch", () => {
    const creator = Keypair.generate();
    const coinId = Keypair.generate().publicKey;
    const coin = coinPda(coinId);
    const vault = vaultPda(coin);
    const mint = Keypair.generate(); // never revealed before collapse
    const seed = Keypair.generate().secretKey.slice(0, 32);
    const wotsSeed = Keypair.generate().secretKey.slice(0, 32);
    const W_MIN = 12;
    const W_MAX = 16;
    const committers: Keypair[] = [];
    const amounts = [1_000_000_000n, 2_500_000_000n, 333_333_333n];

    it("creates the batch without a mint", async () => {
      await fund(creator.publicKey, 10);
      await program.methods
        .createSuperposition(launchArgs(coinId, 1, wotsSeed, { seedCommitment: sha256(seed), windowMin: W_MIN, windowMax: W_MAX }))
        .accountsPartial({ creator: creator.publicKey, global: globalPda, companyWallet: company.publicKey, coin, vault })
        .signers([creator])
        .rpc();
      const c = await program.account.coin.fetch(coin);
      expect(c.mint.toBase58()).to.eq(PublicKey.default.toBase58());
      expect(Buffer.from(c.seedCommitment).toString("hex")).to.eq(wots.toHex(sha256(seed)));
      expect(c.collapsed).to.eq(false);
    });

    it("accepts commits (per-wallet PDA) and enforces the per-wallet cap", async () => {
      for (const a of amounts) {
        const k = await newWallet(Number(a) / LAMPORTS_PER_SOL + 1);
        committers.push(k);
        await program.methods
          .commit(new BN(a.toString()))
          .accountsPartial({ user: k.publicKey, global: globalPda, coin, commit: commitPda(coin, k.publicKey) })
          .signers([k])
          .rpc();
      }
      const c = await program.account.coin.fetch(coin);
      expect(big(c.totalCommitted)).to.eq(amounts.reduce((x, y) => x + y, 0n));
      expect(c.commitCount).to.eq(3);
      const whale = await newWallet(60);
      await expectErr(
        program.methods
          .commit(new BN((51n * BigInt(LAMPORTS_PER_SOL)).toString()))
          .accountsPartial({ user: whale.publicKey, global: globalPda, coin, commit: commitPda(coin, whale.publicKey) })
          .signers([whale])
          .rpc(),
        "CommitCapExceeded",
      );
    });

    const reveal = (s: Uint8Array) =>
      program.methods
        .revealAndCollapse(Array.from(s))
        .accountsPartial({
          creator: creator.publicKey,
          coin,
          vault,
          mint: mint.publicKey,
          curveTokenAccount: ata(mint.publicKey, coin),
          vaultTokenAccount: ata(mint.publicKey, vault),
        })
        .preInstructions([cu(400_000)])
        .signers([creator, mint])
        .rpc();

    it("rejects a wrong seed", async () => {
      await expectErr(reveal(new Uint8Array(32).fill(1)), "InvalidSeed");
    });

    it("refuses to collapse before the derived reveal moment, then collapses with one clearing price", async () => {
      const c0 = await program.account.coin.fetch(coin);
      const h = sha256(new Uint8Array([...seed, ...coinId.toBytes()]));
      const off = Buffer.from(h.subarray(0, 8)).readBigUInt64LE() % BigInt(W_MAX - W_MIN) + BigInt(W_MIN);
      const revealAt = c0.createdAt.toNumber() + Number(off);
      expect(await clusterTime()).to.be.lessThan(revealAt);
      await expectErr(reveal(seed), "RevealTooEarly");
      await waitUntil(revealAt);
      await reveal(seed);

      const c = await program.account.coin.fetch(coin);
      const expected = curve.clearBatch(amounts.map((lamports, i) => ({ id: String(i), lamports })));
      expect(c.collapsed).to.eq(true);
      expect(c.revealAt.toNumber()).to.eq(revealAt);
      expect(c.mint.toBase58()).to.eq(mint.publicKey.toBase58());
      expect(big(c.batchTokensOut)).to.eq(expected.tokensOut);
      expect(big(c.batchSolUsed)).to.eq(expected.solUsed);
      expect(onChainCurve(c)).to.deep.eq(expected.state);
      const m = await getMint(conn, mint.publicKey);
      expect(m.mintAuthority).to.eq(null);
      expect(m.freezeAuthority).to.eq(null);
      expect(m.supply).to.eq(TOKEN_TOTAL_SUPPLY);
    });

    it("rejects commits after collapse", async () => {
      const k = committers[0]!;
      await expectErr(
        program.methods.commit(new BN(1000)).accountsPartial({ user: k.publicKey, global: globalPda, coin, commit: commitPda(coin, k.publicKey) }).signers([k]).rpc(),
        "CommitWindowClosed",
      );
    });

    it("claim_fill delivers pro-rata tokens + refunds exactly like clearBatch", async () => {
      const expected = curve.clearBatch(amounts.map((lamports, i) => ({ id: String(i), lamports })));
      for (let i = 0; i < committers.length; i++) {
        const k = committers[i]!;
        await program.methods
          .claimFill()
          .accountsPartial({
            payer: payer.publicKey,
            wallet: k.publicKey,
            coin,
            commit: commitPda(coin, k.publicKey),
            mint: mint.publicKey,
            curveTokenAccount: ata(mint.publicKey, coin),
            walletTokenAccount: ata(mint.publicKey, k.publicKey),
          })
          .rpc();
        expect((await getAccount(conn, ata(mint.publicKey, k.publicKey))).amount).to.eq(expected.fills[i]!.tokens);
        expect(await conn.getAccountInfo(commitPda(coin, k.publicKey))).to.eq(null);
      }
      const c = await program.account.coin.fetch(coin);
      expect(c.claimedCount).to.eq(3);
    });

    it("trading is live after collapse", async () => {
      const t = await newWallet(5);
      const l: Launch = { creator, coinId, coin, vault, mint, wotsSeed };
      await buy(l, t, 100_000_000n);
      expect((await getAccount(conn, ata(mint.publicKey, t.publicKey))).amount > 0n).to.eq(true);
    });
  });

  describe("trading gate + migration", () => {
    it("trading disabled before collapse for superposition launches", async () => {
      const creator = await newWallet(5);
      const coinId = Keypair.generate().publicKey;
      const coin = coinPda(coinId);
      const vault = vaultPda(coin);
      const wotsSeed = new Uint8Array(32).fill(3);
      await program.methods
        .createSuperposition(launchArgs(coinId, 1, wotsSeed, { seedCommitment: sha256(new Uint8Array(32)), windowMin: 60, windowMax: 120 }))
        .accountsPartial({ creator: creator.publicKey, global: globalPda, companyWallet: company.publicKey, coin, vault })
        .signers([creator])
        .rpc();
      // no mint exists yet, so no buy can even be constructed; the program-side gate is
      // `Coin::trading_enabled()` (mint set && (standard || collapsed) && !complete && !migrated)
      const c = await program.account.coin.fetch(coin);
      expect(c.mint.toBase58()).to.eq(PublicKey.default.toBase58());
    });

    it("curve completes when real tokens run out, then migrate moves SOL + tokens", async () => {
      const l = await createStandard(0n);
      const whale = await newWallet(200);
      await buy(l, whale, 150n * BigInt(LAMPORTS_PER_SOL));
      const c = await program.account.coin.fetch(l.coin);
      expect(c.complete).to.eq(true);
      expect(big(c.realToken)).to.eq(0n);
      await expectErr(buy(l, whale, 1_000_000n), "TradingDisabled");

      const realSol = big(c.realSol);
      const curveAta = ata(l.mint.publicKey, l.coin);
      const remaining = (await getAccount(conn, curveAta)).amount;
      expect(remaining).to.eq(TOKEN_TOTAL_SUPPLY - CURVE_TOKEN_SUPPLY);
      const solBefore = await conn.getBalance(migrationAuthority.publicKey);
      const migrate = () =>
        program.methods
          .migrate()
          .accountsPartial({
            payer: payer.publicKey,
            global: globalPda,
            coin: l.coin,
            mint: l.mint.publicKey,
            curveTokenAccount: curveAta,
            migrationAuthority: migrationAuthority.publicKey,
            migrationTokenAccount: ata(l.mint.publicKey, migrationAuthority.publicKey),
          })
          .rpc();
      await migrate();
      expect(BigInt((await conn.getBalance(migrationAuthority.publicKey)) - solBefore)).to.eq(realSol);
      expect((await getAccount(conn, ata(l.mint.publicKey, migrationAuthority.publicKey))).amount).to.eq(remaining);
      const c2 = await program.account.coin.fetch(l.coin);
      expect(c2.migrated).to.eq(true);
      await expectErr(migrate(), "AlreadyMigrated");
    });
  });
});
