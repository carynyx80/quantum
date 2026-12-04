//! QUBIT Winternitz One-Time Signature verification.
//! MUST match packages/shared/src/winternitz.ts byte-for-byte.
//!
//!  - hash: SHA-256, n = 32, w = 16 (4-bit digits)
//!  - d = sha256(message) -> 64 nibbles (high nibble first)
//!  - checksum C = sum(15 - d_i) -> 3 nibbles big-endian => L = 67 chains
//!  - pk_j = chain(sk_j, 15); pubkeyHash = sha256(pk_0 || ... || pk_66)
//!  - verify: pk_j = chain(sig_j, 15 - digit_j); compare sha256(all pk) to expected
//!
//! On-chain cost: up to 67*15 + 2 sha256 syscalls (~1007), roughly 100-110k CU worst case.
//! Clients should request a 200k CU limit via ComputeBudget for `request_withdrawal`.

use super::sha256v;

pub const WOTS_W: usize = 16;
pub const WOTS_N: usize = 32;
pub const WOTS_LEN1: usize = 64;
pub const WOTS_LEN2: usize = 3;
pub const WOTS_LEN: usize = WOTS_LEN1 + WOTS_LEN2; // 67
pub const WOTS_SIG_BYTES: usize = WOTS_LEN * WOTS_N; // 2144

/// Length of the withdrawal message: vault(32) || nonce u64 LE || amount u64 LE || asset u8 || next(32)
pub const WITHDRAWAL_MSG_LEN: usize = 32 + 8 + 8 + 1 + 32; // 81

pub fn digits(message: &[u8]) -> [u8; WOTS_LEN] {
    let d = sha256v(&[message]);
    let mut out = [0u8; WOTS_LEN];
    let mut csum: u32 = 0;
    for (i, b) in d.iter().enumerate() {
        out[2 * i] = b >> 4;
        out[2 * i + 1] = b & 0x0f;
    }
    for x in out.iter().take(WOTS_LEN1) {
        csum += (WOTS_W as u32 - 1) - *x as u32;
    }
    out[64] = ((csum >> 8) & 0x0f) as u8;
    out[65] = ((csum >> 4) & 0x0f) as u8;
    out[66] = (csum & 0x0f) as u8;
    out
}

#[inline]
fn chain(x: &[u8; 32], k: usize) -> [u8; 32] {
    let mut out = *x;
    for _ in 0..k {
        out = sha256v(&[&out]);
    }
    out
}

/// sk_j = sha256(seed || u32_le(keyIndex) || u16_le(j))  (host-side helper, used by tests)
pub fn secret_chain(seed: &[u8], key_index: u32, j: u16) -> [u8; 32] {
    sha256v(&[seed, &key_index.to_le_bytes(), &j.to_le_bytes()])
}

#[cfg(not(target_os = "solana"))]
/// Host-side helper (tests / tooling): pubkeyHash(seed, keyIndex)
pub fn pubkey_hash(seed: &[u8], key_index: u32) -> [u8; 32] {
    let mut all = [0u8; WOTS_SIG_BYTES];
    for j in 0..WOTS_LEN {
        let pk = chain(&secret_chain(seed, key_index, j as u16), WOTS_W - 1);
        all[j * WOTS_N..(j + 1) * WOTS_N].copy_from_slice(&pk);
    }
    sha256v(&[&all])
}

#[cfg(not(target_os = "solana"))]
/// Host-side helper (tests / tooling): sign(seed, keyIndex, message)
pub fn sign(seed: &[u8], key_index: u32, message: &[u8]) -> [u8; WOTS_SIG_BYTES] {
    let ds = digits(message);
    let mut sig = [0u8; WOTS_SIG_BYTES];
    for (j, d) in ds.iter().enumerate() {
        let s = chain(&secret_chain(seed, key_index, j as u16), *d as usize);
        sig[j * WOTS_N..(j + 1) * WOTS_N].copy_from_slice(&s);
    }
    sig
}

/// Recover the pubkey hash from a signature. In-place over `scratch` to keep the BPF stack small:
/// `sig` is read chunk by chunk and each recovered pk_j is written into `scratch` (2144 bytes),
/// which may be the same buffer as the signature (caller passes a mutable copy).
pub fn recover_pubkey_hash_in_place(sig_and_scratch: &mut [u8], message: &[u8]) -> Option<[u8; 32]> {
    if sig_and_scratch.len() != WOTS_SIG_BYTES {
        return None;
    }
    let ds = digits(message);
    for (j, d) in ds.iter().enumerate() {
        let mut x = [0u8; 32];
        x.copy_from_slice(&sig_and_scratch[j * WOTS_N..(j + 1) * WOTS_N]);
        let pk = chain(&x, WOTS_W - 1 - *d as usize);
        sig_and_scratch[j * WOTS_N..(j + 1) * WOTS_N].copy_from_slice(&pk);
    }
    Some(sha256v(&[sig_and_scratch]))
}

/// Constant-time-ish comparison of the recovered hash against the expected pubkey hash.
pub fn verify_in_place(sig_and_scratch: &mut [u8], message: &[u8], expected: &[u8; 32]) -> bool {
    match recover_pubkey_hash_in_place(sig_and_scratch, message) {
        Some(got) => {
            let mut diff = 0u8;
            for i in 0..32 {
                diff |= got[i] ^ expected[i];
            }
            diff == 0
        }
        None => false,
    }
}

#[cfg(not(target_os = "solana"))]
/// Non-destructive verify (copies the signature; host/tests).
pub fn verify(sig: &[u8], message: &[u8], expected: &[u8; 32]) -> bool {
    if sig.len() != WOTS_SIG_BYTES {
        return false;
    }
    let mut buf = sig.to_vec();
    verify_in_place(&mut buf, message, expected)
}

/// withdrawalMessage(vault, nonce, amount, asset, nextPubkeyHash)
pub fn withdrawal_message(
    vault: &[u8; 32],
    nonce: u64,
    amount: u64,
    asset: u8,
    next_pubkey_hash: &[u8; 32],
) -> [u8; WITHDRAWAL_MSG_LEN] {
    let mut m = [0u8; WITHDRAWAL_MSG_LEN];
    m[0..32].copy_from_slice(vault);
    m[32..40].copy_from_slice(&nonce.to_le_bytes());
    m[40..48].copy_from_slice(&amount.to_le_bytes());
    m[48] = asset;
    m[49..81].copy_from_slice(next_pubkey_hash);
    m
}
