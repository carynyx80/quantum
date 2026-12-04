import { sha256 } from "@noble/hashes/sha256";

/** 32-byte on-chain coin_id for an API coin id: raw if 64-hex, else sha256(utf8(id)). */
export function coinIdBytes(id: string): Uint8Array {
  if (/^[0-9a-f]{64}$/i.test(id)) return Uint8Array.from(id.match(/.{2}/g)!, (x) => parseInt(x, 16));
  return sha256(new TextEncoder().encode(id));
}

/**
 * Superposition reveal offset. MUST match programs/qubit/src/logic/reveal.rs:
 * offset = u64_le(sha256(seed || coin_id)[..8]) % (max - min) + min   (min when max == min)
 */
export function revealOffsetSec(seed: Uint8Array, coinId: Uint8Array, minSec: number, maxSec: number): number {
  if (maxSec < minSec) throw new Error("window max < min");
  const buf = new Uint8Array(seed.length + coinId.length);
  buf.set(seed, 0); buf.set(coinId, seed.length);
  const h = sha256(buf);
  const v = new DataView(h.buffer, h.byteOffset, 8).getBigUint64(0, true);
  const span = BigInt(maxSec - minSec);
  return span === 0n ? minSec : minSec + Number(v % span);
}
