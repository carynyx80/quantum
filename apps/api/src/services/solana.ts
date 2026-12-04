import { createHash } from "node:crypto";
import {
  AuthorityType, MINT_SIZE, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeMint2Instruction,
  createMintToInstruction, createSetAuthorityInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { MEMO_PROGRAM_ID, TOKEN_DECIMALS, TOKEN_TOTAL_SUPPLY, coinIdBytes } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";

/**
 * Plain Solana building blocks for the OFF-CHAIN CUSTODIAL mode. There is no custom program:
 * users pay the company wallet with System / SPL-token transfers + an SPL Memo, and the company
 * wallet creates mints (SPL + Metaplex metadata), revokes authorities and sends payouts.
 */
export const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const MEMO_PROGRAM = new PublicKey(MEMO_PROGRAM_ID);

/** user payment tx: transfer + memo (+ idempotent ATA create on buys) */
export const USER_CU_LIMIT = 80_000;
export const USER_PRIORITY_MICROLAMPORTS = 50_000;
/** company-side txs */
export const COMPANY_CU_LIMIT = 200_000;
export const COMPANY_PRIORITY_MICROLAMPORTS = 100_000;

// ---------- launch cost model (all covered by the launch fee) ----------
/** rent-exempt minimum for `bytes` of account data (Solana: (bytes + 128) * 3480 lamports/byte-year * 2 years) */
export const rentExempt = (bytes: number): bigint => BigInt((bytes + 128) * 3480 * 2);
export const TOKEN_ACCOUNT_SIZE = 165;
/** Metaplex Metadata account max size (allocated in full by CreateMetadataAccountV3) */
export const METADATA_ACCOUNT_SIZE = 679;
/** Metaplex Token Metadata protocol fee charged on metadata creation */
export const METAPLEX_CREATE_FEE_LAMPORTS = 10_000_000n;
export const BASE_FEE_PER_SIGNATURE = 5_000n;
export const COMPANY_TX_FEE_LAMPORTS = BASE_FEE_PER_SIGNATURE + BigInt(Math.ceil((COMPANY_CU_LIMIT * COMPANY_PRIORITY_MICROLAMPORTS) / 1_000_000));
/** company txs per launch: create_mint (+ATA), metadata + mint supply, revoke authorities */
export const LAUNCH_COMPANY_TXS = 3n;

/**
 * Minimum launch fee: mint rent + company ATA rent + metadata rent + Metaplex fee + company tx fees
 * (with one spare tx for a retry). Enforced in live mode: the effective launch fee is never lower.
 */
export function minLaunchCostLamports(): bigint {
  return rentExempt(MINT_SIZE) + rentExempt(TOKEN_ACCOUNT_SIZE) + rentExempt(METADATA_ACCOUNT_SIZE) + METAPLEX_CREATE_FEE_LAMPORTS
    + (LAUNCH_COMPANY_TXS + 1n) * COMPANY_TX_FEE_LAMPORTS;
}

// ---------- addresses ----------
export const pk = (s: string, what = "wallet"): PublicKey => {
  try { return new PublicKey(s); } catch { throw new HttpError(400, `bad_${what}`, `invalid ${what}`); }
};
export const ata = (mint: PublicKey, owner: PublicKey): PublicKey => getAssociatedTokenAddressSync(mint, owner, true);
export const companyKey = (ctx: Ctx): PublicKey => pk(ctx.config.companyWalletAddress, "company_wallet");

/**
 * Custody ID of a coin's dev vault. There is no on-chain vault account: the dev allocation sits in the
 * company wallet's ATA and is tracked per coin in the ledger. The ID is base58(coinIdBytes(coinId)),
 * i.e. `new PublicKey(vault.address).toBytes()` === coinIdBytes(coinId), and those 32 bytes are the
 * `vault` field of wots.withdrawalMessage. It is NOT a real account — never send funds to it.
 */
export const custodyId = (coinId: string): string => bs58.encode(coinIdBytes(coinId));

/** createAccountWithSeed seed for a coin's mint. Secret-salted so the mint address is unpredictable before go-live. */
export function mintSeed(secret: string, coinId: string): string {
  return createHash("sha256").update(`qubit-mint:${secret}:${coinId}`).digest("hex").slice(0, 32);
}
export const mintAddressFor = (company: PublicKey, seed: string): Promise<PublicKey> => PublicKey.createWithSeed(company, seed, TOKEN_PROGRAM_ID);
export const metadataPda = (mint: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()], METADATA_PROGRAM_ID)[0];

// ---------- instructions ----------
export const memoIx = (memo: string, signer: PublicKey): TransactionInstruction =>
  new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [{ pubkey: signer, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") });

const borshString = (s: string): Buffer => {
  const b = Buffer.from(s, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(b.length);
  return Buffer.concat([len, b]);
};
/** truncate to a byte budget without splitting a UTF-8 code point */
export function truncBytes(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch, "utf8") > max) break;
    out += ch;
  }
  return out;
}

/**
 * Hand-built Metaplex Token Metadata `CreateMetadataAccountV3` (discriminator 33), avoiding a dependency.
 * data = u8 33 | DataV2{name, symbol, uri, seller_fee_bps u16, creators None, collection None, uses None}
 *        | is_mutable bool | collection_details None
 */
export function createMetadataV3Ix(p: {
  mint: PublicKey; mintAuthority: PublicKey; payer: PublicKey; updateAuthority: PublicKey;
  name: string; symbol: string; uri: string; isMutable: boolean;
}): TransactionInstruction {
  const fee = Buffer.alloc(2);
  const data = Buffer.concat([
    Buffer.from([33]),
    borshString(truncBytes(p.name, 32)), borshString(truncBytes(p.symbol, 10)), borshString(truncBytes(p.uri, 200)),
    fee, Buffer.from([0]), Buffer.from([0]), Buffer.from([0]),
    Buffer.from([p.isMutable ? 1 : 0]), Buffer.from([0]),
  ]);
  return new TransactionInstruction({
    programId: METADATA_PROGRAM_ID,
    keys: [
      { pubkey: metadataPda(p.mint), isSigner: false, isWritable: true },
      { pubkey: p.mint, isSigner: false, isWritable: false },
      { pubkey: p.mintAuthority, isSigner: true, isWritable: false },
      { pubkey: p.payer, isSigner: true, isWritable: true },
      { pubkey: p.updateAuthority, isSigner: p.updateAuthority.equals(p.payer), isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/** company tx 1: create the mint account (seeded from the company wallet), init 6-decimal mint, create company ATA */
export function createMintIxs(company: PublicKey, mint: PublicKey, seed: string): TransactionInstruction[] {
  return [
    SystemProgram.createAccountWithSeed({
      fromPubkey: company, newAccountPubkey: mint, basePubkey: company, seed,
      lamports: Number(rentExempt(MINT_SIZE)), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint, TOKEN_DECIMALS, company, company),
    createAssociatedTokenAccountIdempotentInstruction(company, ata(mint, company), company, mint),
  ];
}

/** company tx 2: Metaplex metadata (update authority = company, immutable) + mint the FIXED total supply to the company ATA */
export function metadataAndSupplyIxs(company: PublicKey, mint: PublicKey, meta: { name: string; symbol: string; uri: string }): TransactionInstruction[] {
  return [
    createMetadataV3Ix({ mint, mintAuthority: company, payer: company, updateAuthority: company, ...meta, isMutable: false }),
    createMintToInstruction(mint, ata(mint, company), company, TOKEN_TOTAL_SUPPLY),
  ];
}

/** company tx 3: revoke mint + freeze authority (setAuthority -> None) */
export function revokeIxs(company: PublicKey, mint: PublicKey, which: { mint: boolean; freeze: boolean }): TransactionInstruction[] {
  const out: TransactionInstruction[] = [];
  if (which.mint) out.push(createSetAuthorityInstruction(mint, company, AuthorityType.MintTokens, null));
  if (which.freeze) out.push(createSetAuthorityInstruction(mint, company, AuthorityType.FreezeAccount, null));
  return out;
}

export function solPayoutIxs(company: PublicKey, to: PublicKey, lamports: bigint): TransactionInstruction[] {
  return [SystemProgram.transfer({ fromPubkey: company, toPubkey: to, lamports })];
}

/** token payout from the company ATA; creates the recipient ATA if missing (company pays rent) */
export function tokenPayoutIxs(company: PublicKey, to: PublicKey, mint: PublicKey, amount: bigint): TransactionInstruction[] {
  const dest = ata(mint, to);
  return [
    createAssociatedTokenAccountIdempotentInstruction(company, dest, to, mint),
    createTransferCheckedInstruction(ata(mint, company), mint, dest, company, amount, TOKEN_DECIMALS),
  ];
}

// ---------- user payment txs (unsigned; fee payer = the user's wallet) ----------
async function blockhash(ctx: Ctx): Promise<string> {
  try {
    return (await ctx.rpc.latestBlockhash()).blockhash;
  } catch {
    throw new HttpError(503, "rpc_unavailable", "RPC unavailable; cannot build transaction");
  }
}

const userTx = (payer: PublicKey, bh: string) => new Transaction({ feePayer: payer, recentBlockhash: bh })
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: USER_CU_LIMIT }))
  .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: USER_PRIORITY_MICROLAMPORTS }));
const ser = (t: Transaction) => t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");

/** SOL payment: [budget] [idempotent ATA create for `ataMint` (buyer pays its own rent)] transfer(lamports -> company) memo */
export async function buildSolPaymentTx(ctx: Ctx, payer: string, lamports: bigint, memo: string, ataMint?: string | null): Promise<string> {
  const p = pk(payer);
  const company = companyKey(ctx);
  const t = userTx(p, await blockhash(ctx));
  if (ataMint) { const m = pk(ataMint, "mint"); t.add(createAssociatedTokenAccountIdempotentInstruction(p, ata(m, p), p, m)); }
  t.add(SystemProgram.transfer({ fromPubkey: p, toPubkey: company, lamports })).add(memoIx(memo, p));
  return ser(t);
}

/** token payment: [budget] transferChecked(user ATA -> company ATA, amount) memo */
export async function buildTokenPaymentTx(ctx: Ctx, payer: string, mintStr: string, amount: bigint, memo: string): Promise<string> {
  const p = pk(payer);
  const mint = pk(mintStr, "mint");
  const company = companyKey(ctx);
  const t = userTx(p, await blockhash(ctx))
    .add(createTransferCheckedInstruction(ata(mint, p), mint, ata(mint, company), p, amount, TOKEN_DECIMALS))
    .add(memoIx(memo, p));
  return ser(t);
}
