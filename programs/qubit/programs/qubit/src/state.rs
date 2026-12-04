use anchor_lang::prelude::*;

use crate::logic::constants::*;
use crate::logic::curve::CurveState;
use crate::logic::wots::WOTS_SIG_BYTES;

pub const GLOBAL_SEED: &[u8] = b"global";
pub const COIN_SEED: &[u8] = b"coin";
pub const VAULT_SEED: &[u8] = b"vault";
pub const COMMIT_SEED: &[u8] = b"commit";
pub const WOTS_SIG_SEED: &[u8] = b"wots_sig";
pub const WITHDRAWAL_SEED: &[u8] = b"withdrawal";

pub const LAUNCH_STANDARD: u8 = 0;
pub const LAUNCH_SUPERPOSITION: u8 = 1;

pub const ASSET_TOKEN: u8 = 0;
pub const ASSET_SOL: u8 = 1;

/// Global config PDA, seeds = ["global"].
#[account]
#[derive(InitSpace)]
pub struct Global {
    pub admin: Pubkey,
    /// fee recipient (launch fee + trade fee)
    pub company_wallet: Pubkey,
    /// receives SOL + remaining tokens when a completed curve is migrated
    pub migration_authority: Pubkey,
    pub launch_fee_lamports: u64,
    pub trade_fee_bps: u16,
    /// optional creator fee routed into the coin's quantum vault (default 0)
    pub creator_fee_bps: u16,
    /// snapshotted into each vault at creation
    pub timelock_sec: i64,
    pub window_min_sec: i64,
    pub window_max_sec: i64,
    /// 0 = uncapped
    pub per_wallet_cap_lamports: u64,
    pub paused_launch: bool,
    pub paused_trading: bool,
    pub bump: u8,
}

/// One launched coin, seeds = ["coin", coin_id]. Also holds the curve's SOL (lamports).
/// `coin_id` is a random client-chosen pubkey, so superposition launches can accept commits
/// before the mint exists / is public.
#[account]
#[derive(InitSpace)]
pub struct Coin {
    pub coin_id: Pubkey,
    pub creator: Pubkey,
    /// Pubkey::default() until the mint exists (superposition: until collapse)
    pub mint: Pubkey,
    pub vault: Pubkey,
    #[max_len(MAX_NAME_LEN)]
    pub name: String,
    #[max_len(MAX_TICKER_LEN)]
    pub ticker: String,
    #[max_len(MAX_URI_LEN)]
    pub uri: String,
    pub launch_type: u8,
    pub created_at: i64,
    /// 0 until trading is live
    pub live_at: i64,
    pub dev_alloc: u64,
    // ---- curve
    pub virtual_sol: u64,
    pub virtual_token: u64,
    pub real_sol: u64,
    pub real_token: u64,
    pub complete: bool,
    pub migrated: bool,
    // ---- superposition
    pub seed_commitment: [u8; 32],
    pub revealed_seed: [u8; 32],
    pub window_min: i64,
    pub window_max: i64,
    pub reveal_at: i64,
    pub collapsed: bool,
    pub total_committed: u64,
    pub commit_count: u32,
    pub claimed_count: u32,
    pub batch_tokens_out: u64,
    pub batch_sol_used: u64,
    /// fill tokens still owed to committers (excluded from migration)
    pub reserved_fill_tokens: u64,
    /// refund lamports still owed to committers
    pub reserved_refund_lamports: u64,
    pub bump: u8,
}

impl Coin {
    pub fn curve(&self) -> CurveState {
        CurveState {
            virtual_sol: self.virtual_sol,
            virtual_token: self.virtual_token,
            real_sol: self.real_sol,
            real_token: self.real_token,
            complete: self.complete,
        }
    }
    pub fn set_curve(&mut self, c: &CurveState) {
        self.virtual_sol = c.virtual_sol;
        self.virtual_token = c.virtual_token;
        self.real_sol = c.real_sol;
        self.real_token = c.real_token;
        self.complete = c.complete;
    }
    pub fn trading_enabled(&self) -> bool {
        self.mint != Pubkey::default()
            && (self.launch_type == LAUNCH_STANDARD || self.collapsed)
            && !self.complete
            && !self.migrated
    }
}

/// Per-wallet superposition commit, seeds = ["commit", coin, wallet].
#[account]
#[derive(InitSpace)]
pub struct CommitAccount {
    pub coin: Pubkey,
    pub wallet: Pubkey,
    pub lamports: u64,
    pub bump: u8,
}

/// Quantum vault, seeds = ["vault", coin]. Holds dev allocation (token account owned by this PDA)
/// and creator fees (lamports on this PDA). Withdrawals need owner signature + WOTS signature
/// + time lock.
#[account]
#[derive(InitSpace)]
pub struct QuantumVault {
    pub coin: Pubkey,
    pub owner: Pubkey,
    pub wots_pubkey_hash: [u8; 32],
    /// == WOTS key index of the current pubkey hash; increments every request
    pub nonce: u64,
    pub timelock_sec: i64,
    pub bump: u8,
}

/// WOTS signature upload buffer, seeds = ["wots_sig", vault]. 2144 bytes do not fit in one tx
/// alongside the other args, so the client writes it in chunks via `write_wots_sig`.
#[account(zero_copy)]
pub struct WotsSigBuffer {
    pub vault: Pubkey,
    pub sig: [u8; WOTS_SIG_BYTES],
}

/// Pending (time-locked) withdrawal, seeds = ["withdrawal", vault, nonce u64 LE].
#[account]
#[derive(InitSpace)]
pub struct PendingWithdrawal {
    pub vault: Pubkey,
    pub nonce: u64,
    pub amount: u64,
    pub asset: u8,
    pub requested_at: i64,
    pub executable_at: i64,
    pub bump: u8,
}
