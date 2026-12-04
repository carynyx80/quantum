/**
 * QUBIT Winternitz One-Time Signature (WOTS), the post-quantum seal on dev vaults.
 * MUST match programs/qubit/src/wots.rs byte-for-byte.
 *
 *  - hash: SHA-256, n = 32 bytes, w = 16 (4-bit digits)
 *  - message digest d = sha256(message) -> 64 nibbles (high nibble first)
 *  - checksum C = sum(15 - d_i) (max 960) -> 3 nibbles, big-endian, appended => L = 67 chains
 *  - chain(x, k) = sha256 applied k times
 *  - sk_j  = sha256(seed || u32_le(keyIndex) || u16_le(j))
 *  - pk_j  = chain(sk_j, 15)
 *  - pubkeyHash = sha256(pk_0 || ... || pk_66)
 *  - sig_j = chain(sk_j, digit_j);  verify: chain(sig_j, 15 - digit_j) == pk_j, then hash all
 *
 * Keys are one-time: every vault withdrawal request rotates the vault to `nextPubkeyHash`
 * (keyIndex + 1). The dev keeps only the 32-byte seed (downloaded keyfile); it is never sent to the server.
 */
import { sha256 } from "@noble/hashes/sha256";

export const WOTS_W = 16;
export const WOTS_N = 32;
export const WOTS_LEN1 = 64;
export const WOTS_LEN2 = 3;
export const WOTS_LEN = WOTS_LEN1 + WOTS_LEN2; // 67
export const WOTS_SIG_BYTES = WOTS_LEN * WOTS_N; // 2144 (uploaded to a buffer PDA in chunks)

const chain = (x: Uint8Array, k: number): Uint8Array => {
  let out = x;
  for (let i = 0; i < k; i++) out = sha256(out);
  return out;
};

const concat = (parts: Uint8Array[]): Uint8Array => {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

export function digits(message: Uint8Array): number[] {
  const d = sha256(message);
  const out: number[] = [];
  for (const b of d) { out.push(b >> 4, b & 0x0f); }
  let csum = 0;
  for (const x of out) csum += WOTS_W - 1 - x;
  out.push((csum >> 8) & 0x0f, (csum >> 4) & 0x0f, csum & 0x0f);
  return out;
}

export function secretChain(seed: Uint8Array, keyIndex: number, j: number): Uint8Array {
  const buf = new Uint8Array(seed.length + 6);
  buf.set(seed, 0);
  const v = new DataView(buf.buffer);
  v.setUint32(seed.length, keyIndex, true);
  v.setUint16(seed.length + 4, j, true);
  return sha256(buf);
}

export function publicKey(seed: Uint8Array, keyIndex: number): Uint8Array[] {
  return Array.from({ length: WOTS_LEN }, (_, j) => chain(secretChain(seed, keyIndex, j), WOTS_W - 1));
}

export function pubkeyHash(seed: Uint8Array, keyIndex: number): Uint8Array {
  return sha256(concat(publicKey(seed, keyIndex)));
}

export function sign(seed: Uint8Array, keyIndex: number, message: Uint8Array): Uint8Array {
  const ds = digits(message);
  return concat(ds.map((d, j) => chain(secretChain(seed, keyIndex, j), d)));
}

export function recoverPubkeyHash(signature: Uint8Array, message: Uint8Array): Uint8Array {
  if (signature.length !== WOTS_SIG_BYTES) throw new Error("bad WOTS signature length");
  const ds = digits(message);
  const pks = ds.map((d, j) => chain(signature.subarray(j * WOTS_N, (j + 1) * WOTS_N), WOTS_W - 1 - d));
  return sha256(concat(pks));
}

export function verify(signature: Uint8Array, message: Uint8Array, expectedPubkeyHash: Uint8Array): boolean {
  try {
    const got = recoverPubkeyHash(signature, message);
    if (got.length !== expectedPubkeyHash.length) return false;
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff |= got[i]! ^ expectedPubkeyHash[i]!;
    return diff === 0;
  } catch { return false; }
}

/**
 * Message signed for a vault withdrawal request:
 * sha256 input = vault(32) || withdrawalNonce u64 LE || amount u64 LE || asset u8 (0 token,1 sol) || nextPubkeyHash(32)
 */
export function withdrawalMessage(vault: Uint8Array, nonce: bigint, amount: bigint, asset: 0 | 1, nextPubkeyHash: Uint8Array): Uint8Array {
  const buf = new Uint8Array(32 + 8 + 8 + 1 + 32);
  buf.set(vault, 0);
  const v = new DataView(buf.buffer);
  v.setBigUint64(32, nonce, true);
  v.setBigUint64(40, amount, true);
  buf[48] = asset;
  buf.set(nextPubkeyHash, 49);
  return buf;
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string) => Uint8Array.from(h.match(/.{2}/g) ?? [], (x) => parseInt(x, 16));
