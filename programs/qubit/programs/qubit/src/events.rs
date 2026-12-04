use anchor_lang::prelude::*;

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub company_wallet: Pubkey,
    pub migration_authority: Pubkey,
    pub launch_fee_lamports: u64,
    pub trade_fee_bps: u16,
    pub creator_fee_bps: u16,
    pub timelock_sec: i64,
    pub window_min_sec: i64,
    pub window_max_sec: i64,
    pub per_wallet_cap_lamports: u64,
    pub paused_launch: bool,
    pub paused_trading: bool,
}

#[event]
pub struct CoinCreated {
    pub coin: Pubkey,
    pub coin_id: Pubkey,
    pub creator: Pubkey,
    /// Pubkey::default() for superposition launches (hidden until collapse)
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub name: String,
    pub ticker: String,
    pub uri: String,
    pub launch_type: u8,
    pub seed_commitment: [u8; 32],
    pub window_min: i64,
    pub window_max: i64,
    pub dev_alloc: u64,
    pub launch_fee_lamports: u64,
    pub timestamp: i64,
}

/// Emitted when the mint is created with fixed supply and both authorities revoked.
#[event]
pub struct MintFinalized {
    pub coin: Pubkey,
    pub mint: Pubkey,
    pub total_supply: u64,
    pub curve_tokens: u64,
    pub dev_alloc: u64,
    pub mint_authority_revoked: bool,
    pub freeze_authority_revoked: bool,
}

#[event]
pub struct TradeEvent {
    pub coin: Pubkey,
    pub coin_id: Pubkey,
    pub mint: Pubkey,
    pub trader: Pubkey,
    pub is_buy: bool,
    /// lamports that went into (buy) / came out of (sell) the curve, excluding fees
    pub sol_amount: u64,
    pub token_amount: u64,
    pub fee_lamports: u64,
    pub creator_fee_lamports: u64,
    pub virtual_sol_reserves: u64,
    pub virtual_token_reserves: u64,
    pub real_sol_reserves: u64,
    pub real_token_reserves: u64,
    pub complete: bool,
    pub timestamp: i64,
}

#[event]
pub struct CurveComplete {
    pub coin: Pubkey,
    pub mint: Pubkey,
    pub real_sol_reserves: u64,
    pub timestamp: i64,
}

#[event]
pub struct Committed {
    pub coin: Pubkey,
    pub coin_id: Pubkey,
    pub wallet: Pubkey,
    pub lamports: u64,
    pub wallet_total: u64,
    pub total_committed: u64,
    pub commit_count: u32,
    pub timestamp: i64,
}

#[event]
pub struct Collapsed {
    pub coin: Pubkey,
    pub coin_id: Pubkey,
    pub mint: Pubkey,
    pub seed: [u8; 32],
    pub reveal_at: i64,
    pub total_committed: u64,
    pub commit_count: u32,
    pub tokens_out: u64,
    pub sol_used: u64,
    /// lamports per whole token * 1e9 (divide by 1e18 for SOL per token)
    pub clearing_price_lamports_per_token_e9: u128,
    pub timestamp: i64,
}

#[event]
pub struct FillClaimed {
    pub coin: Pubkey,
    pub wallet: Pubkey,
    pub committed_lamports: u64,
    pub tokens: u64,
    pub refund_lamports: u64,
    pub timestamp: i64,
}

#[event]
pub struct CommitRefunded {
    pub coin: Pubkey,
    pub wallet: Pubkey,
    pub lamports: u64,
    pub timestamp: i64,
}

#[event]
pub struct MigrationEvent {
    pub coin: Pubkey,
    pub coin_id: Pubkey,
    pub mint: Pubkey,
    pub destination: Pubkey,
    pub sol_lamports: u64,
    pub token_amount: u64,
    pub timestamp: i64,
}

#[event]
pub struct WotsChunkWritten {
    pub vault: Pubkey,
    pub offset: u32,
    pub len: u32,
}

#[event]
pub struct WithdrawalRequested {
    pub vault: Pubkey,
    pub coin: Pubkey,
    pub withdrawal: Pubkey,
    pub nonce: u64,
    pub amount: u64,
    pub asset: u8,
    pub requested_at: i64,
    pub executable_at: i64,
    pub next_pubkey_hash: [u8; 32],
}

#[event]
pub struct WithdrawalExecuted {
    pub vault: Pubkey,
    pub withdrawal: Pubkey,
    pub nonce: u64,
    pub amount: u64,
    pub asset: u8,
    pub timestamp: i64,
}

#[event]
pub struct WithdrawalCancelled {
    pub vault: Pubkey,
    pub withdrawal: Pubkey,
    pub nonce: u64,
    pub timestamp: i64,
}
