//! Superposition commit/reveal of the collapse moment.
//!
//! At creation the creator publishes `seed_commitment = sha256(seed)`. The exact reveal moment is
//!   reveal_at = created_at + offset
//!   offset    = u64_le(sha256(seed || coin_id)[..8]) % (window_max - window_min) + window_min
//! (offset = window_min when window_max == window_min). Nobody but the creator can compute
//! reveal_at before the seed is published, and the creator cannot choose it after the fact.

use super::sha256v;

pub fn verify_seed(seed: &[u8; 32], commitment: &[u8; 32]) -> bool {
    &sha256v(&[seed]) == commitment
}

pub fn reveal_offset(seed: &[u8; 32], coin_id: &[u8; 32], window_min: u64, window_max: u64) -> Option<u64> {
    if window_max < window_min {
        return None;
    }
    let h = sha256v(&[seed, coin_id]);
    let mut le = [0u8; 8];
    le.copy_from_slice(&h[..8]);
    let v = u64::from_le_bytes(le);
    let span = window_max - window_min;
    if span == 0 {
        return Some(window_min);
    }
    (v % span).checked_add(window_min)
}

pub fn reveal_at(created_at: i64, seed: &[u8; 32], coin_id: &[u8; 32], window_min: u64, window_max: u64) -> Option<i64> {
    let off = reveal_offset(seed, coin_id, window_min, window_max)?;
    created_at.checked_add(i64::try_from(off).ok()?)
}

/// Commits are accepted from creation until the window closes (created_at + window_max), and
/// never after collapse.
pub fn commit_open(now: i64, created_at: i64, window_max: i64, collapsed: bool) -> bool {
    !collapsed && now >= created_at && created_at.checked_add(window_max).map_or(false, |end| now < end)
}

/// Collapse is allowed once the (secret) reveal moment has passed.
pub fn can_collapse(now: i64, reveal_at: i64) -> bool {
    now >= reveal_at
}

/// If the creator never reveals, committers can self-refund after window end + grace.
pub fn abandoned(now: i64, created_at: i64, window_max: i64, grace: i64, collapsed: bool) -> bool {
    !collapsed
        && created_at
            .checked_add(window_max)
            .and_then(|e| e.checked_add(grace))
            .map_or(false, |deadline| now >= deadline)
}

/// Per-wallet cap check (0 = uncapped)
pub fn within_cap(existing: u64, add: u64, cap: u64) -> bool {
    match existing.checked_add(add) {
        Some(t) => cap == 0 || t <= cap,
        None => false,
    }
}
