import { createHash } from "node:crypto";
import anchor from "@coral-xyz/anchor";
import type { Program as AnchorProgram } from "@coral-xyz/anchor";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { coinIdBytes, wots } from "@qubit/shared";
import type { Ctx } from "../context.js";
import idlJson from "../idl/qubit.json" with { type: "json" };
import type { Qubit } from "../idl/qubit.js";
import { HttpError } from "../lib/util.js";
import { companyPublicKey } from "../wallet/company.js";

// @coral-xyz/anchor ships CJS; named runtime imports are not reliable under Node ESM.
const { BN, Program } = anchor;
type QubitProgram = AnchorProgram<Qubit>;

export const COMPUTE_UNIT_LIMIT = 400_000;
export const PRIORITY_MICROLAMPORTS = 50_000;
const TX_MAX_BYTES = 1232;
const WOTS_CHUNK = 850; // write_wots_sig chunk; one chunk + budget ixs fits a 1232-byte tx

let warned = false;
/**
 * PROGRAM_ID as a PublicKey (default: the IDL address). If the configured id is not a valid pubkey,
 * paper mode derives a deterministic stand-in; live mode refuses.
 */
export function programKey(ctx: Ctx): PublicKey {
  try {
    return new PublicKey(ctx.config.programId);
  } catch {
    if (ctx.config.mode === "live") throw new HttpError(500, "bad_program_id", "PROGRAM_ID is not a valid public key");
    if (!warned) { ctx.log.warn({ programId: ctx.config.programId }, "PROGRAM_ID invalid; using derived placeholder (paper mode)"); warned = true; }
    return new PublicKey(createHash("sha256").update(`qubit-program:${ctx.config.programId}`).digest());
  }
}

export const qubitIdl = (programId: PublicKey): Qubit => ({ ...(idlJson as unknown as Qubit), address: programId.toBase58() } as Qubit);

const programs = new Map<string, QubitProgram>();
export function qubitProgram(ctx: Ctx): QubitProgram {
  const pid = programKey(ctx);
  const key = `${pid.toBase58()}|${ctx.config.rpcUrls[0] ?? ""}`;
  let p = programs.get(key);
  if (!p) {
    // a Provider with only a connection is enough to build instructions (accounts passed strictly => no RPC)
    p = new Program<Qubit>(qubitIdl(pid), { connection: ctx.rpc.primary });
    programs.set(key, p);
  }
  return p;
}

// ---------- PDAs (programs/qubit/src/state.rs) ----------
const pda = (ctx: Ctx, seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, programKey(ctx))[0];
export const globalPda = (ctx: Ctx) => pda(ctx, [Buffer.from("global")]);
export const coinPda = (ctx: Ctx, coinId: string) => pda(ctx, [Buffer.from("coin"), coinIdBytes(coinId)]);
export const vaultPda = (ctx: Ctx, coin: PublicKey) => pda(ctx, [Buffer.from("vault"), coin.toBuffer()]);
export const commitPda = (ctx: Ctx, coin: PublicKey, wallet: PublicKey) => pda(ctx, [Buffer.from("commit"), coin.toBuffer(), wallet.toBuffer()]);
export const wotsSigPda = (ctx: Ctx, vault: PublicKey) => pda(ctx, [Buffer.from("wots_sig"), vault.toBuffer()]);
export const withdrawalPda = (ctx: Ctx, vault: PublicKey, nonce: bigint) => {
  const n = Buffer.alloc(8); n.writeBigUInt64LE(nonce);
  return pda(ctx, [Buffer.from("withdrawal"), vault.toBuffer(), n]);
};
/** Vault PDA for an API coin id: ["vault", coinPda(["coin", coinIdBytes(id)])]. */
export const vaultAddress = (ctx: Ctx, coinId: string): PublicKey => vaultPda(ctx, coinPda(ctx, coinId));
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

const pk = (s: string, what = "wallet"): PublicKey => {
  try { return new PublicKey(s); } catch { throw new HttpError(400, `bad_${what}`, `invalid ${what}`); }
};
const bn = (v: bigint | number) => new BN(v.toString());
const tokenAccts = { tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId };

/** Fee recipient = Global.company_wallet: config/secret-derived address, else read the Global account. */
async function companyWallet(ctx: Ctx): Promise<PublicKey> {
  const fromCfg = ctx.config.companyWalletAddress ?? companyPublicKey()?.toBase58() ?? null;
  if (fromCfg) return pk(fromCfg, "company_wallet");
  try {
    return (await qubitProgram(ctx).account.global.fetch(globalPda(ctx))).companyWallet;
  } catch {
    throw new HttpError(503, "rpc_unavailable", "cannot read Global.company_wallet");
  }
}

/**
 * Packs instructions greedily into legacy transactions (each with ComputeBudget limit 400k + priority fee),
 * fee payer = user. Extra signers (e.g. a fresh mint keypair) partially sign the txs that need them.
 * Returns base64 txs for the user's wallet to sign, in order.
 */
export async function packTxs(ctx: Ctx, payer: PublicKey, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<string[]> {
  let blockhash: string;
  try {
    blockhash = (await ctx.rpc.call((c) => c.getLatestBlockhash("finalized"))).blockhash;
  } catch {
    throw new HttpError(503, "rpc_unavailable", "RPC unavailable; cannot build transaction");
  }
  const fresh = () => new Transaction({ feePayer: payer, recentBlockhash: blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_UNIT_LIMIT }))
    .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
  const size = (t: Transaction) => {
    try { return t.serialize({ requireAllSignatures: false, verifySignatures: false }).length; } catch { return Number.POSITIVE_INFINITY; }
  };
  const txs: Transaction[] = [];
  let cur = fresh();
  let count = 0;
  for (const ix of ixs) {
    const trial = fresh().add(...cur.instructions.slice(2), ix);
    if (count > 0 && size(trial) > TX_MAX_BYTES) { txs.push(cur); cur = fresh().add(ix); count = 1; }
    else { cur = trial; count++; }
  }
  if (count > 0) txs.push(cur);
  return txs.map((t) => {
    const needed = signers.filter((s) => t.instructions.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(s.publicKey))));
    if (needed.length) t.partialSign(...needed);
    if (size(t) > TX_MAX_BYTES) throw new HttpError(500, "tx_too_large", "transaction too large");
    return t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  });
}

// ---------- instruction builders (IDL: programs/qubit/idl/qubit.json) ----------
export interface CreateParams {
  creator: string; coinId: string; name: string; ticker: string; uri: string; superposition: boolean;
  seedCommitment: string | null; windowMin: number; windowMax: number; wotsPubkeyHash: string; devAlloc: bigint;
}
export async function buildCreateLaunch(ctx: Ctx, p: CreateParams): Promise<{ txs: string[]; mint: string | null }> {
  const prog = qubitProgram(ctx);
  const creator = pk(p.creator);
  const coin = coinPda(ctx, p.coinId);
  const vault = vaultPda(ctx, coin);
  const args = {
    coinId: new PublicKey(coinIdBytes(p.coinId)), name: p.name, ticker: p.ticker, uri: p.uri, launchType: p.superposition ? 1 : 0,
    seedCommitment: Array.from(wots.fromHex(p.seedCommitment ?? "00".repeat(32))), windowMin: bn(p.windowMin), windowMax: bn(p.windowMax),
    wotsPubkeyHash: Array.from(wots.fromHex(p.wotsPubkeyHash)), devAlloc: bn(p.devAlloc),
  };
  const common = { creator, global: globalPda(ctx), companyWallet: await companyWallet(ctx), coin, vault };
  if (p.superposition) {
    const ix = await prog.methods.createSuperposition(args).accountsStrict({ ...common, systemProgram: SystemProgram.programId }).instruction();
    return { txs: await packTxs(ctx, creator, [ix]), mint: null };
  }
  const mint = Keypair.generate(); // server-generated mint keypair: partially signs, then discarded
  const ix = await prog.methods.createToken(args).accountsStrict({
    ...common, mint: mint.publicKey, curveTokenAccount: ata(mint.publicKey, coin), vaultTokenAccount: ata(mint.publicKey, vault), ...tokenAccts,
  }).instruction();
  return { txs: await packTxs(ctx, creator, [ix], [mint]), mint: mint.publicKey.toBase58() };
}

export async function buildTrade(ctx: Ctx, trader: string, coinId: string, mintStr: string, side: "buy" | "sell", amount: bigint, minOut: bigint): Promise<string> {
  const prog = qubitProgram(ctx);
  const t = pk(trader);
  const mint = pk(mintStr, "mint");
  const coin = coinPda(ctx, coinId);
  const accts = {
    trader: t, global: globalPda(ctx), companyWallet: await companyWallet(ctx), coin, vault: vaultPda(ctx, coin), mint,
    curveTokenAccount: ata(mint, coin), traderTokenAccount: ata(mint, t), ...tokenAccts,
  };
  const ix = side === "buy"
    ? await prog.methods.buy(bn(amount), bn(minOut)).accountsStrict(accts).instruction()
    : await prog.methods.sell(bn(amount), bn(minOut)).accountsStrict(accts).instruction();
  const [tx] = await packTxs(ctx, t, [ix]);
  if (!tx) throw new HttpError(500, "tx_build", "no transaction built");
  return tx;
}

export async function buildCommit(ctx: Ctx, user: string, coinId: string, lamports: bigint): Promise<string> {
  const u = pk(user);
  const coin = coinPda(ctx, coinId);
  const ix = await qubitProgram(ctx).methods.commit(bn(lamports)).accountsStrict({
    user: u, global: globalPda(ctx), coin, commit: commitPda(ctx, coin, u), systemProgram: SystemProgram.programId,
  }).instruction();
  const [tx] = await packTxs(ctx, u, [ix]);
  if (!tx) throw new HttpError(500, "tx_build", "no transaction built");
  return tx;
}

export async function buildClaimFill(ctx: Ctx, payer: string, wallet: string, coinId: string, mintStr: string): Promise<string> {
  const p = pk(payer);
  const w = pk(wallet);
  const mint = pk(mintStr, "mint");
  const coin = coinPda(ctx, coinId);
  const ix = await qubitProgram(ctx).methods.claimFill().accountsStrict({
    payer: p, wallet: w, coin, commit: commitPda(ctx, coin, w), mint, curveTokenAccount: ata(mint, coin), walletTokenAccount: ata(mint, w), ...tokenAccts,
  }).instruction();
  const [tx] = await packTxs(ctx, p, [ix]);
  if (!tx) throw new HttpError(500, "tx_build", "no transaction built");
  return tx;
}

/** init_wots_buffer + write_wots_sig chunks (2144 B signature) + request_withdrawal, packed into as few txs as fit. */
export async function buildRequestWithdrawal(ctx: Ctx, owner: string, coinId: string, nonce: bigint, amount: bigint, asset: 0 | 1, nextPubkeyHash: string, signature: Uint8Array): Promise<string[]> {
  const prog = qubitProgram(ctx);
  const o = pk(owner);
  const vault = vaultAddress(ctx, coinId);
  const buffer = wotsSigPda(ctx, vault);
  const ixs: TransactionInstruction[] = [
    await prog.methods.initWotsBuffer().accountsStrict({ owner: o, vault, buffer, systemProgram: SystemProgram.programId }).instruction(),
  ];
  for (let off = 0; off < signature.length; off += WOTS_CHUNK) {
    ixs.push(await prog.methods.writeWotsSig(off, Buffer.from(signature.subarray(off, off + WOTS_CHUNK))).accountsStrict({ owner: o, vault, buffer }).instruction());
  }
  ixs.push(await prog.methods.requestWithdrawal(bn(nonce), bn(amount), asset, Array.from(wots.fromHex(nextPubkeyHash))).accountsStrict({
    owner: o, vault, buffer, withdrawal: withdrawalPda(ctx, vault, nonce), systemProgram: SystemProgram.programId,
  }).instruction());
  return packTxs(ctx, o, ixs);
}

export async function buildExecuteWithdrawal(ctx: Ctx, owner: string, coinId: string, mintStr: string, nonce: bigint): Promise<string> {
  const o = pk(owner);
  const mint = pk(mintStr, "mint");
  const vault = vaultAddress(ctx, coinId);
  const ix = await qubitProgram(ctx).methods.executeWithdrawal().accountsStrict({
    owner: o, vault, withdrawal: withdrawalPda(ctx, vault, nonce), mint, vaultTokenAccount: ata(mint, vault), ownerTokenAccount: ata(mint, o), ...tokenAccts,
  }).instruction();
  const [tx] = await packTxs(ctx, o, [ix]);
  if (!tx) throw new HttpError(500, "tx_build", "no transaction built");
  return tx;
}

export async function buildCancelWithdrawal(ctx: Ctx, owner: string, coinId: string, nonce: bigint): Promise<string> {
  const o = pk(owner);
  const vault = vaultAddress(ctx, coinId);
  const ix = await qubitProgram(ctx).methods.cancelWithdrawal().accountsStrict({ owner: o, vault, withdrawal: withdrawalPda(ctx, vault, nonce) }).instruction();
  const [tx] = await packTxs(ctx, o, [ix]);
  if (!tx) throw new HttpError(500, "tx_build", "no transaction built");
  return tx;
}
