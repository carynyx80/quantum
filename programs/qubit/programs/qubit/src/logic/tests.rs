//! Host unit tests for the pure logic. Expected values were generated from the TypeScript
//! reference implementation in packages/shared/src (curve.ts, winternitz.ts) so these tests
//! prove byte-for-byte / unit-for-unit parity.

use super::constants::*;
use super::curve::*;
use super::reveal::*;
use super::sha256v;
use super::timelock::*;
use super::wots::*;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

// ------------------------------------------------------------------ curve

#[test]
fn constants_match_shared() {
    assert_eq!(TOKEN_TOTAL_SUPPLY, 1_000_000_000_000_000);
    assert_eq!(CURVE_TOKEN_SUPPLY, 793_100_000_000_000);
    assert_eq!(DEV_MAX_ALLOCATION, 50_000_000_000_000);
    assert_eq!(VIRTUAL_SOL_RESERVES, 30_000_000_000);
    assert_eq!(VIRTUAL_TOKEN_RESERVES, 1_073_000_000_000_000);
    assert_eq!(TRADE_FEE_BPS, 100);
    assert_eq!(DEFAULT_VAULT_TIMELOCK_SEC, 86_400);
    assert!(CURVE_TOKEN_SUPPLY + DEV_MAX_ALLOCATION <= TOKEN_TOTAL_SUPPLY);
}

#[test]
fn buy_quote_matches_ts() {
    let c = CurveState::initial();
    let cases: [(u64, u64, u64); 5] = [
        (1, 35_767, 1),
        (1_000_000_000, 34_612_903_225_807, 1_000_000_000),
        (5_000_000_000, 153_285_714_285_715, 5_000_000_000),
        (85_000_000_000, 793_086_956_521_740, 85_000_000_000),
        // capped at real tokens: solUsed = ceil(k / newVt) - vs
        (200_000_000_000, 793_100_000_000_000, 85_005_359_057),
    ];
    for (sol, toks, used) in cases {
        assert_eq!(buy_quote(&c, sol).unwrap(), (toks, used), "sol_in={sol}");
    }
    assert_eq!(buy_quote(&c, 0).unwrap(), (0, 0));
}

#[test]
fn sell_quote_matches_ts() {
    let (after, _, _) = apply_buy(&CurveState::initial(), 10_000_000_000).unwrap();
    assert_eq!(sell_quote(&after, 1).unwrap(), 1);
    assert_eq!(sell_quote(&after, 1_000_000).unwrap(), 50);
    assert_eq!(sell_quote(&after, 100_000_000_000_000).unwrap(), 4_421_110_805);
    // capped at real sol
    assert_eq!(sell_quote(&after, CURVE_TOKEN_SUPPLY * 10).unwrap(), after.real_sol);
}

#[test]
fn fee_matches_ts() {
    assert_eq!(fee_of(123_456_789, TRADE_FEE_BPS).unwrap(), 1_234_567);
    assert_eq!(fee_of(99, TRADE_FEE_BPS).unwrap(), 0);
    assert_eq!(fee_of(u64::MAX, 10_000).unwrap(), u64::MAX);
}

#[test]
fn buy_then_sell_roundtrip_never_profits() {
    let c0 = CurveState::initial();
    let (c1, toks, used) = apply_buy(&c0, 3_000_000_000).unwrap();
    let (c2, sol_back) = apply_sell(&c1, toks).unwrap();
    assert!(sol_back <= used);
    assert_eq!(c2.real_token, c0.real_token);
    // invariant: virtual_token - real_token is constant
    assert_eq!(c1.virtual_token - c1.real_token, c0.virtual_token - c0.real_token);
}

#[test]
fn completes_when_real_tokens_exhausted() {
    let (c, toks, _) = apply_buy(&CurveState::initial(), 500 * LAMPORTS_PER_SOL).unwrap();
    assert_eq!(toks, CURVE_TOKEN_SUPPLY);
    assert!(c.complete);
    assert_eq!(c.real_token, 0);
    assert_eq!(buy_quote(&c, 1_000).unwrap(), (0, 0));
    assert_eq!(sell_quote(&c, 1_000).unwrap(), 0);
}

// ------------------------------------------------------------------ clearing

#[test]
fn clear_batch_matches_ts_undersubscribed() {
    let commits = [1_000_000_000u64, 2_500_000_000, 333_333_333];
    let total: u64 = commits.iter().sum();
    let b = clear_batch(total, &CurveState::initial()).unwrap();
    assert_eq!(b.total_lamports, 3_833_333_333);
    assert_eq!(b.tokens_out, 121_571_428_562_055);
    assert_eq!(b.sol_used, 3_833_333_333);
    let fills: Vec<(u64, u64)> = commits.iter().map(|l| batch_fill(&b, *l).unwrap()).collect();
    assert_eq!(fills, vec![(31_714_285_714_598, 0), (79_285_714_286_495, 0), (10_571_428_560_961, 0)]);
    // pro-rata never over-allocates
    assert!(fills.iter().map(|f| f.0).sum::<u64>() <= b.tokens_out);
}

#[test]
fn clear_batch_matches_ts_oversubscribed_refunds() {
    let commits = [50_000_000_000u64, 70_000_000_000];
    let b = clear_batch(commits.iter().sum(), &CurveState::initial()).unwrap();
    assert_eq!(b.tokens_out, 793_100_000_000_000);
    assert_eq!(b.sol_used, 85_005_359_057);
    assert!(b.state.complete);
    assert_eq!(batch_fill(&b, commits[0]).unwrap(), (330_458_333_333_333, 14_581_100_393));
    assert_eq!(batch_fill(&b, commits[1]).unwrap(), (462_641_666_666_666, 20_413_540_551));
    let refunds: u64 = commits.iter().map(|l| batch_fill(&b, *l).unwrap().1).sum();
    assert!(refunds <= b.total_lamports - b.sol_used + commits.len() as u64);
}

#[test]
fn single_clearing_price_for_everyone() {
    let b = clear_batch(10 * LAMPORTS_PER_SOL, &CurveState::initial()).unwrap();
    let p = clearing_price_lamports_per_token_e9(b.sol_used, b.tokens_out).unwrap();
    // every fill's implied price equals the clearing price within rounding
    for l in [1u64, 7_777_777, 3 * LAMPORTS_PER_SOL] {
        let (t, r) = batch_fill(&b, l).unwrap();
        if t > 1_000 {
            let paid = l - r;
            let pp = (paid as u128) * 1_000_000_000_000_000 / t as u128;
            let diff = if pp > p { pp - p } else { p - pp };
            assert!(diff * 1_000 <= p, "price {pp} vs clearing {p}");
        }
    }
    assert_eq!(clearing_price_lamports_per_token_e9(1, 0).unwrap(), 0);
}

#[test]
fn empty_batch() {
    let b = clear_batch(0, &CurveState::initial()).unwrap();
    assert_eq!((b.tokens_out, b.sol_used), (0, 0));
    assert_eq!(batch_fill(&b, 5).unwrap(), (0, 5));
}

// ------------------------------------------------------------------ WOTS

const PKH0: &str = "1c0d129786aa8c188657c9646c78e169a96d7b5551465acef4db6b0722bbe314";
const PKH1: &str = "7f46d712f2ab62536fe74c23f8ac171a023328c9f8fffe0f0af2658c86f2ca34";
const MSG: &str = "0909090909090909090909090909090909090909090909090909090909090909000000000000000015cd5b0700000000007f46d712f2ab62536fe74c23f8ac171a023328c9f8fffe0f0af2658c86f2ca34";
const SIGHASH: &str = "ff54b1b4a4064e3dce93a0f8ddc2dc8e90616872880bf7e5256888fedd09057d";

#[test]
fn wots_pubkey_hash_matches_ts() {
    let seed = [7u8; 32];
    assert_eq!(hex(&pubkey_hash(&seed, 0)), PKH0);
    assert_eq!(hex(&pubkey_hash(&seed, 1)), PKH1);
}

#[test]
fn wots_message_layout_matches_ts() {
    let seed = [7u8; 32];
    let next = pubkey_hash(&seed, 1);
    let m = withdrawal_message(&[9u8; 32], 0, 123_456_789, 0, &next);
    assert_eq!(m.len(), 81);
    assert_eq!(hex(&m), MSG);
    let d = digits(&m);
    assert_eq!(&d[..8], &[11, 14, 7, 13, 11, 12, 3, 10]);
    assert_eq!(&d[64..], &[1, 12, 7]);
}

#[test]
fn wots_sign_verify_matches_ts() {
    let seed = [7u8; 32];
    let next = pubkey_hash(&seed, 1);
    let m = withdrawal_message(&[9u8; 32], 0, 123_456_789, 0, &next);
    let sig = sign(&seed, 0, &m);
    assert_eq!(sig.len(), WOTS_SIG_BYTES);
    assert_eq!(hex(&sha256v(&[&sig])), SIGHASH);
    let pk0 = pubkey_hash(&seed, 0);
    assert!(verify(&sig, &m, &pk0));
    // wrong key index
    assert!(!verify(&sig, &m, &next));
    // tampered message (amount)
    let m2 = withdrawal_message(&[9u8; 32], 0, 123_456_790, 0, &next);
    assert!(!verify(&sig, &m2, &pk0));
    // tampered signature
    let mut bad = sig;
    bad[100] ^= 1;
    assert!(!verify(&bad, &m, &pk0));
    // wrong length
    assert!(!verify(&sig[..2143], &m, &pk0));
}

#[test]
fn wots_in_place_verify() {
    let seed = [3u8; 32];
    let m = withdrawal_message(&[1u8; 32], 5, 1, 1, &[2u8; 32]);
    let mut sig = sign(&seed, 5, &m).to_vec();
    assert!(verify_in_place(&mut sig, &m, &pubkey_hash(&seed, 5)));
}

// ------------------------------------------------------------------ reveal / commit window

#[test]
fn seed_commitment_verification() {
    let seed = [42u8; 32];
    let commitment = sha256v(&[&seed]);
    assert!(verify_seed(&seed, &commitment));
    assert!(!verify_seed(&[43u8; 32], &commitment));
}

#[test]
fn reveal_offset_within_window_and_deterministic() {
    let coin = [5u8; 32];
    for i in 0..50u8 {
        let seed = [i; 32];
        let o = reveal_offset(&seed, &coin, 300, 900).unwrap();
        assert!((300..900).contains(&o));
        assert_eq!(o, reveal_offset(&seed, &coin, 300, 900).unwrap());
    }
    // explicit formula check
    let seed = [1u8; 32];
    let h = sha256v(&[&seed, &coin]);
    let v = u64::from_le_bytes(h[..8].try_into().unwrap());
    assert_eq!(reveal_offset(&seed, &coin, 300, 900).unwrap(), v % 600 + 300);
    assert_eq!(reveal_offset(&seed, &coin, 60, 60).unwrap(), 60);
    assert!(reveal_offset(&seed, &coin, 61, 60).is_none());
    assert_eq!(reveal_at(1_000, &seed, &coin, 60, 60).unwrap(), 1_060);
}

#[test]
fn refuses_early_collapse() {
    assert!(!can_collapse(99, 100));
    assert!(can_collapse(100, 100));
    assert!(can_collapse(101, 100));
}

#[test]
fn commit_window_and_cap() {
    assert!(commit_open(100, 100, 60, false));
    assert!(commit_open(159, 100, 60, false));
    assert!(!commit_open(160, 100, 60, false));
    assert!(!commit_open(99, 100, 60, false));
    assert!(!commit_open(120, 100, 60, true));
    assert!(within_cap(1, 2, 3));
    assert!(!within_cap(2, 2, 3));
    assert!(within_cap(u64::MAX - 1, 1, 0));
    assert!(!within_cap(u64::MAX, 1, 0));
    assert!(!abandoned(100 + 60 + 3599, 100, 60, 3600, false));
    assert!(abandoned(100 + 60 + 3600, 100, 60, 3600, false));
    assert!(!abandoned(i64::MAX, 100, 60, 3600, true));
}

// ------------------------------------------------------------------ timelock

#[test]
fn timelock_24h() {
    let at = executable_at(1_000, DEFAULT_VAULT_TIMELOCK_SEC).unwrap();
    assert_eq!(at, 87_400);
    assert!(!is_executable(87_399, at));
    assert!(is_executable(87_400, at));
    assert!(executable_at(i64::MAX, 1).is_none());
    assert!(executable_at(0, -1).is_none());
    assert_eq!(withdrawable_lamports(10, 3), 7);
    assert_eq!(withdrawable_lamports(2, 3), 0);
}
