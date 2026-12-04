import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { wots, type Vault, type VaultWithdrawal } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError, isHex, paperSig, parseLamports } from "../lib/util.js";
import type { VaultRec } from "../store/types.js";
import { refreshScore, toCoin, toWithdrawal } from "./coins.js";
import { assertLiveMoney, assertNotPaused } from "./guards.js";
import { A, cr, dr, post } from "./ledger.js";
import { ensurePayout } from "./rewards.js";

export type VaultResponse = Vault & { withdrawalNonce: number };

export async function getVault(ctx: Ctx, coinId: string): Promise<VaultResponse | null> {
  const v = await ctx.store.getVault(coinId);
  if (!v) return null;
  const now = ctx.now();
  const ws = await ctx.store.listWithdrawals(coinId);
  return {
    coinId, address: v.address, owner: v.owner, tokenBalance: v.tokenBalance.toString(), solBalanceLamports: v.solBalance.toString(),
    timelockSeconds: v.timelockSec, wotsPubkeyHash: v.wotsPubkeyHash,
    pendingWithdrawals: ws.filter((w) => w.status === "pending" || w.status === "executable").map((w) => toWithdrawal(w, now)),
    // EXTRA (not yet in contract): the nonce the client must sign in wots.withdrawalMessage
    withdrawalNonce: v.nonce,
  };
}

const reqSchema = z.object({
  amount: z.string(),
  asset: z.enum(["token", "sol"]),
  wotsSignature: z.string().refine((s) => isHex(s, wots.WOTS_SIG_BYTES), `wotsSignature must be ${wots.WOTS_SIG_BYTES}-byte hex`),
  nextPubkeyHash: z.string().refine((s) => isHex(s, 32), "nextPubkeyHash must be 32-byte hex"),
});

function owned(v: VaultRec | null, wallet: string): VaultRec {
  if (!v) throw new HttpError(404, "not_found", "vault not found");
  if (v.owner !== wallet) throw new HttpError(403, "forbidden", "session wallet is not the vault owner");
  return v;
}

/**
 * Withdrawal request: owner session AND a valid one-time WOTS signature over
 * wots.withdrawalMessage(vault, nonce, amount, asset, nextPubkeyHash) against the stored pubkey hash.
 * `vault` (32 bytes) = new PublicKey(vault.address).toBytes() = coinIdBytes(coinId) — the custody ID, not an account.
 * The vault then rotates to nextPubkeyHash; the withdrawal executes only after the (public) timelock.
 * Custodial: no on-chain step; both modes record it server-side.
 */
export async function requestWithdrawal(ctx: Ctx, wallet: string, coinId: string, body: unknown): Promise<VaultWithdrawal> {
  await assertNotPaused(ctx);
  const b = reqSchema.parse(body);
  const amount = parseLamports(b.amount);
  if (amount === 0n) throw new HttpError(400, "bad_amount", "amount must be > 0");
  const w = await ctx.store.tx(async (s) => {
    const v = owned(await s.getVault(coinId), wallet);
    const next = b.nextPubkeyHash.toLowerCase();
    if (next === v.wotsPubkeyHash) throw new HttpError(400, "key_reuse", "nextPubkeyHash must differ (one-time keys)");
    const pending = (await s.listWithdrawals(coinId)).filter((x) => (x.status === "pending" || x.status === "executable") && x.asset === b.asset).reduce((a, x) => a + x.amount, 0n);
    const avail = (b.asset === "token" ? v.tokenBalance : v.solBalance) - pending;
    if (amount > avail) throw new HttpError(400, "insufficient_vault_balance", "amount exceeds available vault balance");
    const msg = wots.withdrawalMessage(new PublicKey(v.address).toBytes(), BigInt(v.nonce), amount, b.asset === "token" ? 0 : 1, wots.fromHex(next));
    if (!wots.verify(wots.fromHex(b.wotsSignature), msg, wots.fromHex(v.wotsPubkeyHash))) {
      throw new HttpError(401, "bad_wots_signature", "Winternitz signature invalid");
    }
    const now = ctx.now();
    const rec = { id: randomUUID(), coinId, amount, asset: b.asset, requestedAt: now, executableAt: new Date(now.getTime() + v.timelockSec * 1000), status: "pending" as const, signature: null, nonce: v.nonce };
    await s.insertWithdrawal(rec);
    await s.updateVault(coinId, { wotsPubkeyHash: next, nonce: v.nonce + 1 });
    return rec;
  });
  const out = toWithdrawal(w, ctx.now());
  ctx.hub.broadcast({ type: "vault.withdrawal", withdrawal: out });
  return out;
}

export async function cancelWithdrawal(ctx: Ctx, wallet: string, coinId: string, wid: string): Promise<VaultWithdrawal> {
  const w = await ctx.store.tx(async (s) => {
    owned(await s.getVault(coinId), wallet);
    const w = await s.getWithdrawal(wid);
    if (!w || w.coinId !== coinId) throw new HttpError(404, "not_found", "withdrawal not found");
    if (w.status !== "pending" && w.status !== "executable") throw new HttpError(409, "bad_state", `withdrawal is ${w.status}`);
    return s.updateWithdrawal(wid, { status: "cancelled" });
  });
  const out = toWithdrawal(w, ctx.now());
  ctx.hub.broadcast({ type: "vault.withdrawal", withdrawal: out });
  return out;
}

/**
 * Execute after the timelock. Paper: credited internally. Live (custodial): the vault ledger is debited and a
 * Payout (tokens from the company ATA, or SOL) is queued to the owner via the single-flight sender; the
 * withdrawal's `signature` is filled in once that payout is FINALIZED. No unsignedTx is ever returned.
 */
export async function executeWithdrawal(ctx: Ctx, wallet: string, coinId: string, wid: string): Promise<VaultWithdrawal> {
  await assertNotPaused(ctx);
  const now = ctx.now();
  const live = ctx.config.mode === "live";
  if (live) assertLiveMoney(ctx);
  const res = await ctx.store.tx(async (s) => {
    const v = owned(await s.getVault(coinId), wallet);
    const w = await s.getWithdrawal(wid);
    if (!w || w.coinId !== coinId) throw new HttpError(404, "not_found", "withdrawal not found");
    if (w.status !== "pending" && w.status !== "executable") throw new HttpError(409, "bad_state", `withdrawal is ${w.status}`);
    if (now < w.executableAt) throw new HttpError(409, "timelocked", "timelock not elapsed");
    const coin = await s.getCoin(coinId);
    if (live && w.asset === "token" && !coin?.mint) throw new HttpError(409, "no_mint", "coin mint not created yet");
    if (w.asset === "token") {
      if (v.tokenBalance < w.amount) throw new HttpError(409, "insufficient_vault_balance", "vault balance too low");
      await s.updateVault(coinId, { tokenBalance: v.tokenBalance - w.amount });
      await s.addHolderBalance(coinId, wallet, w.amount);
    } else {
      if (v.solBalance < w.amount) throw new HttpError(409, "insufficient_vault_balance", "vault balance too low");
      await s.updateVault(coinId, { solBalance: v.solBalance - w.amount, sealedLamports: v.sealedLamports - w.amount });
      await post(s, `withdraw:${w.id}`, [cr(A.vault(coinId), w.amount), dr(live ? A.payable(wallet) : A.user(wallet), w.amount, "vault withdrawal")], now);
    }
    if (!live) return { w: await s.updateWithdrawal(wid, { status: "executed", signature: paperSig("withdraw", w.id) }), payout: null };
    const x = await ensurePayout(s, {
      idempotencyKey: `withdrawal:${w.id}`, wallet, kind: "vault_withdrawal", asset: w.asset,
      mint: w.asset === "token" ? coin!.mint : null, amount: w.amount, ref: `withdrawal:${w.id}`,
    }, now);
    return { w: await s.updateWithdrawal(wid, { status: "executed" }), payout: x.fresh ? x.payout : null };
  });
  if (res.payout) void ctx.txSender.enqueue(res.payout.id);
  const out = toWithdrawal(res.w, now);
  ctx.hub.broadcast({ type: "vault.withdrawal", withdrawal: out });
  const c = await refreshScore(ctx, coinId);
  if (c) ctx.hub.broadcast({ type: "coin.updated", coin: await toCoin(ctx, c) });
  return out;
}
