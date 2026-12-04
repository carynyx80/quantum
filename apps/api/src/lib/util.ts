import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import bs58 from "bs58";

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** Deterministic, clearly-fake signature for paper mode. Never collides with a real base58 sig (has "_"). */
export const paperSig = (...parts: string[]): string =>
  `paper_${bs58.encode(createHash("sha256").update(parts.join("|")).digest()).slice(0, 43)}`;

/** Paper-mode slot clock (~400ms slots) so sniper windows behave like mainnet. */
export const paperSlot = (d: Date): number => Math.floor(d.getTime() / 400);

export const isHex = (s: string, bytes?: number): boolean =>
  /^[0-9a-fA-F]*$/.test(s) && s.length % 2 === 0 && (bytes === undefined || s.length === bytes * 2);

export const parseLamports = (s: string, field = "amount"): bigint => {
  if (!/^\d{1,20}$/.test(s)) throw new HttpError(400, "bad_amount", `${field} must be an integer string`);
  const v = BigInt(s);
  if (v > 18_446_744_073_709_551_615n) throw new HttpError(400, "bad_amount", `${field} exceeds u64`);
  return v;
};

export const fmtPrice = (n: number): string => (Number.isFinite(n) ? n.toPrecision(12).replace(/\.?0+$/, "") : "0");

export const bigMin = (a: bigint, b: bigint) => (a < b ? a : b);

/** AES-256-GCM "encrypted-at-rest-ish" box for the paper-mode superposition seed. */
export function sealString(plain: string, secret: string): string {
  const key = createHash("sha256").update(`qubit-seed-box:${secret}`).digest();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv.toString("hex"), c.getAuthTag().toString("hex"), enc.toString("hex")].join(".");
}
export function openString(boxed: string, secret: string): string {
  const [iv, tag, enc] = boxed.split(".");
  if (!iv || !tag || !enc) throw new Error("bad sealed box");
  const key = createHash("sha256").update(`qubit-seed-box:${secret}`).digest();
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
  d.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(enc, "hex")), d.final()]).toString("utf8");
}

export const uuidToBytes = (id: string): Buffer => Buffer.from(id.replace(/-/g, ""), "hex");
