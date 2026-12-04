import { randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { SessionUser } from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";

export const SESSION_COOKIE = "qubit_session";
const NONCE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 7 * 86_400_000;

export function isValidWallet(w: string): boolean {
  try { return new PublicKey(w).toBase58() === w; } catch { return false; }
}

export function siwsMessage(domain: string, wallet: string, nonce: string, issuedAt: Date, expiresAt: Date): string {
  return [
    `${domain} wants you to sign in with your Solana account:`,
    wallet,
    "",
    "Sign in to Agorand. This request will not trigger a blockchain transaction or cost any fees.",
    "",
    `URI: ${domain}`,
    "Version: 1",
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join("\n");
}

export async function createNonce(ctx: Ctx, wallet: string): Promise<{ nonce: string; message: string }> {
  if (!isValidWallet(wallet)) throw new HttpError(400, "bad_wallet", "invalid wallet");
  const nonce = bs58.encode(randomBytes(16));
  const now = ctx.now();
  const exp = new Date(now.getTime() + NONCE_TTL_MS);
  const domain = new URL(ctx.config.webOrigins[0] ?? "http://localhost:3000").host;
  const message = siwsMessage(domain, wallet, nonce, now, exp);
  await ctx.store.insertNonce({ nonce, wallet, message, expiresAt: exp, used: false });
  return { nonce, message };
}

export async function verifySignIn(ctx: Ctx, wallet: string, signature: string, message: string): Promise<SessionUser> {
  if (!isValidWallet(wallet)) throw new HttpError(400, "bad_wallet", "invalid wallet");
  const m = /\nNonce: (\w+)\n/.exec(message);
  if (!m?.[1]) throw new HttpError(400, "bad_message", "message missing nonce");
  let sig: Uint8Array;
  try { sig = bs58.decode(signature); } catch { throw new HttpError(400, "bad_signature", "signature must be base58"); }
  if (sig.length !== 64) throw new HttpError(400, "bad_signature", "signature must be 64 bytes");
  const ok = nacl.sign.detached.verify(new TextEncoder().encode(message), sig, new PublicKey(wallet).toBytes());
  if (!ok) throw new HttpError(401, "bad_signature", "signature verification failed");
  const n = await ctx.store.consumeNonce(m[1], ctx.now());
  if (!n || n.wallet !== wallet || n.message !== message) throw new HttpError(401, "bad_nonce", "nonce invalid, expired or already used");
  await ctx.store.addKnownWallet(wallet);
  return { wallet, isAdmin: ctx.config.adminWallets.includes(wallet) };
}

export function setSession(ctx: Ctx, reply: FastifyReply, wallet: string): void {
  const exp = ctx.now().getTime() + SESSION_TTL_MS;
  reply.setCookie(SESSION_COOKIE, `${wallet}.${exp}`, {
    httpOnly: true, sameSite: "lax", secure: ctx.config.isProd, signed: true, path: "/", maxAge: SESSION_TTL_MS / 1000,
  });
}

export function readSession(ctx: Ctx, req: FastifyRequest): SessionUser | null {
  const raw = req.cookies[SESSION_COOKIE];
  if (!raw) return null;
  const u = req.unsignCookie(raw);
  if (!u.valid || !u.value) return null;
  const [wallet, exp] = u.value.split(".");
  if (!wallet || !exp || Number(exp) < ctx.now().getTime() || !isValidWallet(wallet)) return null;
  return { wallet, isAdmin: ctx.config.adminWallets.includes(wallet) };
}

export function requireSession(ctx: Ctx, req: FastifyRequest): SessionUser {
  const s = readSession(ctx, req);
  if (!s) throw new HttpError(401, "unauthenticated", "sign in with Solana first");
  return s;
}
export function requireAdmin(ctx: Ctx, req: FastifyRequest): SessionUser {
  const s = requireSession(ctx, req);
  if (!s.isAdmin) throw new HttpError(403, "forbidden", "admin only");
  return s;
}
