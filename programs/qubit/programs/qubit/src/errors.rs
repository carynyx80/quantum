use anchor_lang::prelude::*;

#[error_code]
pub enum QubitError {
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Only the admin can do this")]
    Unauthorized,
    #[msg("Launches are paused")]
    LaunchPaused,
    #[msg("Trading is paused")]
    TradingPaused,
    #[msg("Invalid launch type for this instruction")]
    InvalidLaunchType,
    #[msg("Name, ticker or URI too long or empty")]
    InvalidMetadata,
    #[msg("Dev allocation exceeds the maximum (5% of supply)")]
    DevAllocTooLarge,
    #[msg("Reveal window outside allowed bounds")]
    InvalidWindow,
    #[msg("Fee bps out of range")]
    InvalidFee,
    #[msg("Trading is not enabled for this coin (superposition not collapsed, complete, or migrated)")]
    TradingDisabled,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Slippage exceeded")]
    SlippageExceeded,
    #[msg("Curve has no tokens left to sell")]
    NothingToBuy,
    #[msg("Mint does not match coin")]
    MintMismatch,
    #[msg("Commit window is closed")]
    CommitWindowClosed,
    #[msg("Per-wallet commit cap exceeded")]
    CommitCapExceeded,
    #[msg("Already collapsed")]
    AlreadyCollapsed,
    #[msg("Not collapsed yet")]
    NotCollapsed,
    #[msg("Seed does not match the published commitment")]
    InvalidSeed,
    #[msg("Too early: the reveal moment has not been reached")]
    RevealTooEarly,
    #[msg("Launch not abandoned: refund not available yet")]
    NotAbandoned,
    #[msg("Curve not complete")]
    CurveNotComplete,
    #[msg("Already migrated")]
    AlreadyMigrated,
    #[msg("WOTS signature chunk out of bounds")]
    SigChunkOutOfBounds,
    #[msg("Invalid Winternitz signature")]
    InvalidWotsSignature,
    #[msg("Withdrawal nonce mismatch")]
    NonceMismatch,
    #[msg("Invalid asset (0 = token, 1 = SOL)")]
    InvalidAsset,
    #[msg("Time lock has not elapsed")]
    TimelockNotElapsed,
    #[msg("Insufficient vault balance")]
    InsufficientVaultBalance,
    #[msg("Next WOTS pubkey hash must differ from the current one")]
    WotsKeyReuse,
}
