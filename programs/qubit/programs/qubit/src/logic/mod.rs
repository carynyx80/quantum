//! Pure, Anchor-free logic for the QUBIT program.
//!
//! Everything in here is plain Rust over integers and byte arrays so it can be unit-tested
//! on the host with `cargo test`. The only external call is SHA-256, which goes through
//! `solana_sha256_hasher::hashv` (the `sol_sha256` syscall on-chain, the `sha2` crate on host).
//!
//! These modules MUST stay byte-for-byte compatible with `packages/shared/src/{constants,curve,winternitz}.ts`.

pub mod constants;
pub mod curve;
pub mod reveal;
pub mod timelock;
pub mod wots;

/// SHA-256 over the concatenation of `parts`.
#[inline]
pub fn sha256v(parts: &[&[u8]]) -> [u8; 32] {
    solana_sha256_hasher::hashv(parts).to_bytes()
}

#[cfg(test)]
mod tests;
