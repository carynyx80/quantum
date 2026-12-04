//! Mirrors packages/shared/src/constants.ts

pub const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
pub const TOKEN_DECIMALS: u8 = 6;
const TOKEN_UNIT: u64 = 1_000_000; // 10^6
pub const TOKEN_TOTAL_SUPPLY: u64 = 1_000_000_000 * TOKEN_UNIT;
pub const CURVE_TOKEN_SUPPLY: u64 = 793_100_000 * TOKEN_UNIT;
pub const DEV_MAX_ALLOCATION: u64 = 50_000_000 * TOKEN_UNIT;
pub const VIRTUAL_SOL_RESERVES: u64 = 30 * LAMPORTS_PER_SOL;
pub const VIRTUAL_TOKEN_RESERVES: u64 = 1_073_000_000 * TOKEN_UNIT;
pub const TRADE_FEE_BPS: u16 = 100;
pub const BPS_DENOMINATOR: u64 = 10_000;
pub const DEFAULT_VAULT_TIMELOCK_SEC: i64 = 24 * 60 * 60;
pub const DEFAULT_WINDOW_MIN_SEC: i64 = 5 * 60;
pub const DEFAULT_WINDOW_MAX_SEC: i64 = 15 * 60;

/// If a superposition launch is never revealed, committers may self-refund this many seconds
/// after the window closes (created_at + window_max).
pub const REVEAL_GRACE_SEC: i64 = 60 * 60;

pub const MAX_NAME_LEN: usize = 32;
pub const MAX_TICKER_LEN: usize = 10;
pub const MAX_URI_LEN: usize = 200;
