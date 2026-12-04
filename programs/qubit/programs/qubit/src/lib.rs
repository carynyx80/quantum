//! QUBIT launchpad program.
//!
//! - Global config PDA (admin, fee wallet, fees, time lock, window limits, pause flags)
//! - `create_token` (standard): fixed-supply SPL mint (6 decimals), supply minted to the curve +
//!   dev allocation to the quantum vault, mint AND freeze authority revoked in the same ix.
//! - `create_superposition`: batch launch; mint does not exist on-chain until collapse.
//!   `commit` -> `reveal_and_collapse(seed)` (one aggregated buy, single clearing price) -> `claim_fill`.
//! - Bonding curve `buy` / `sell` with slippage + 1% fee to the company wallet, `migrate` crank.
//! - Quantum vault: owner signer + Winternitz one-time signature + 24h time lock.
//!
//! Token metadata: Metaplex metadata is NOT created on-chain by this program (see README notes in
//! the report); name / ticker / uri live in the `Coin` account and are emitted in `CoinCreated`.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, spl_token::instruction::AuthorityType, Mint, Token, TokenAccount};

pub mod errors;
pub mod events;
pub mod logic;
pub mod state;

use errors::QubitError;
use events::*;
use logic::constants::*;
use logic::curve::{self, CurveState, MathError};
use logic::{reveal, timelock, wots};
use state::*;

declare_id!("AKQ7CX2eUi83tQw2FRbA8JsSNMvZK3469WtNfgUHG7DN");

impl From<MathError> for QubitError {
    fn from(_: MathError) -> Self {
        QubitError::MathOverflow
    }
}

fn m<T>(r: core::result::Result<T, MathError>) -> Result<T> {
    r.map_err(|_| error!(QubitError::MathOverflow))
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializeArgs {
    pub company_wallet: Pubkey,
    pub migration_authority: Pubkey,
    pub launch_fee_lamports: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct UpdateConfigArgs {
    pub new_admin: Option<Pubkey>,
    pub company_wallet: Option<Pubkey>,
    pub migration_authority: Option<Pubkey>,
    pub launch_fee_lamports: Option<u64>,
    pub trade_fee_bps: Option<u16>,
    pub creator_fee_bps: Option<u16>,
    pub timelock_sec: Option<i64>,
    pub window_min_sec: Option<i64>,
    pub window_max_sec: Option<i64>,
    pub per_wallet_cap_lamports: Option<u64>,
    pub paused_launch: Option<bool>,
    pub paused_trading: Option<bool>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateTokenArgs {
    /// random id chosen by the client; coin PDA = ["coin", coin_id]
    pub coin_id: Pubkey,
    pub name: String,
    pub ticker: String,
    pub uri: String,
    /// 0 = standard, 1 = superposition
    pub launch_type: u8,
    /// sha256(seed); ignored (may be zero) for standard launches
    pub seed_commitment: [u8; 32],
    pub window_min: i64,
    pub window_max: i64,
    /// Winternitz pubkey hash for key index 0
    pub wots_pubkey_hash: [u8; 32],
    pub dev_alloc: u64,
}

#[program]
pub mod qubit {
    use super::*;

    // ------------------------------------------------------------------------------------ admin

    pub fn initialize(ctx: Context<Initialize>, args: InitializeArgs) -> Result<()> {
        let g = &mut ctx.accounts.global;
        g.admin = ctx.accounts.admin.key();
        g.company_wallet = args.company_wallet;
        g.migration_authority = args.migration_authority;
        g.launch_fee_lamports = args.launch_fee_lamports;
        g.trade_fee_bps = TRADE_FEE_BPS;
        g.creator_fee_bps = 0;
        g.timelock_sec = DEFAULT_VAULT_TIMELOCK_SEC;
        g.window_min_sec = DEFAULT_WINDOW_MIN_SEC;
        g.window_max_sec = DEFAULT_WINDOW_MAX_SEC;
        g.per_wallet_cap_lamports = 0;
        g.paused_launch = false;
        g.paused_trading = false;
        g.bump = ctx.bumps.global;
        emit_config(g);
        Ok(())
    }

    pub fn update_config(ctx: Context<UpdateConfig>, args: UpdateConfigArgs) -> Result<()> {
        let g = &mut ctx.accounts.global;
        if let Some(v) = args.new_admin { g.admin = v; }
        if let Some(v) = args.company_wallet { g.company_wallet = v; }
        if let Some(v) = args.migration_authority { g.migration_authority = v; }
        if let Some(v) = args.launch_fee_lamports { g.launch_fee_lamports = v; }
        if let Some(v) = args.trade_fee_bps { g.trade_fee_bps = v; }
        if let Some(v) = args.creator_fee_bps { g.creator_fee_bps = v; }
        if let Some(v) = args.timelock_sec { g.timelock_sec = v; }
        if let Some(v) = args.window_min_sec { g.window_min_sec = v; }
        if let Some(v) = args.window_max_sec { g.window_max_sec = v; }
        if let Some(v) = args.per_wallet_cap_lamports { g.per_wallet_cap_lamports = v; }
        if let Some(v) = args.paused_launch { g.paused_launch = v; }
        if let Some(v) = args.paused_trading { g.paused_trading = v; }
        require!(
            (g.trade_fee_bps as u32) + (g.creator_fee_bps as u32) <= 1_000,
            QubitError::InvalidFee
        );
        require!(g.timelock_sec >= 0, QubitError::InvalidWindow);
        require!(
            g.window_min_sec >= 0 && g.window_min_sec <= g.window_max_sec,
            QubitError::InvalidWindow
        );
        emit_config(g);
        Ok(())
    }

    // ------------------------------------------------------------------------------- launches

    /// Standard launch: creates the mint, mints the fixed supply, revokes mint + freeze authority.
    pub fn create_token(ctx: Context<CreateToken>, args: CreateTokenArgs) -> Result<()> {
        require!(args.launch_type == LAUNCH_STANDARD, QubitError::InvalidLaunchType);
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        init_coin_and_vault(
            &a.global,
            &mut a.coin,
            ctx.bumps.coin,
            &mut a.vault,
            ctx.bumps.vault,
            a.creator.key(),
            &args,
            now,
        )?;
        charge_launch_fee(&a.global, &a.creator, &a.company_wallet, &a.system_program)?;

        a.coin.mint = a.mint.key();
        a.coin.live_at = now;
        let coin_id = a.coin.coin_id;
        let bump = [a.coin.bump];
        let seeds: &[&[u8]] = &[COIN_SEED, coin_id.as_ref(), &bump];
        finalize_mint(
            &a.token_program,
            &a.mint,
            &a.curve_token_account,
            &a.vault_token_account,
            &a.coin.to_account_info(),
            seeds,
            args.dev_alloc,
        )?;
        emit_created(&a.coin, a.coin.key(), a.vault.key(), a.global.launch_fee_lamports, now);
        Ok(())
    }

    /// Superposition launch: no mint yet. Commits go to the coin PDA keyed by `coin_id`.
    pub fn create_superposition(ctx: Context<CreateSuperposition>, args: CreateTokenArgs) -> Result<()> {
        require!(args.launch_type == LAUNCH_SUPERPOSITION, QubitError::InvalidLaunchType);
        let g = &ctx.accounts.global;
        require!(
            args.window_min >= g.window_min_sec
                && args.window_max <= g.window_max_sec
                && args.window_min <= args.window_max,
            QubitError::InvalidWindow
        );
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        init_coin_and_vault(
            &a.global,
            &mut a.coin,
            ctx.bumps.coin,
            &mut a.vault,
            ctx.bumps.vault,
            a.creator.key(),
            &args,
            now,
        )?;
        charge_launch_fee(&a.global, &a.creator, &a.company_wallet, &a.system_program)?;
        emit_created(&a.coin, a.coin.key(), a.vault.key(), a.global.launch_fee_lamports, now);
        Ok(())
    }

    // ---------------------------------------------------------------------------- bonding curve

    pub fn buy(ctx: Context<Trade>, sol_in: u64, min_tokens_out: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(!a.global.paused_trading, QubitError::TradingPaused);
        require!(a.coin.trading_enabled(), QubitError::TradingDisabled);
        require!(sol_in > 0, QubitError::ZeroAmount);

        let fee_bps = a.global.trade_fee_bps;
        let cfee_bps = a.global.creator_fee_bps;
        let mut fee = m(curve::fee_of(sol_in, fee_bps))?;
        let mut cfee = m(curve::fee_of(sol_in, cfee_bps))?;
        let net = sol_in
            .checked_sub(fee)
            .and_then(|x| x.checked_sub(cfee))
            .ok_or(QubitError::MathOverflow)?;
        let (state, tokens_out, sol_used) = m(curve::apply_buy(&a.coin.curve(), net))?;
        require!(tokens_out > 0, QubitError::NothingToBuy);
        require!(tokens_out >= min_tokens_out, QubitError::SlippageExceeded);
        if sol_used < net {
            // capped at remaining real tokens: fee only on what was actually used
            fee = m(curve::fee_of(sol_used, fee_bps))?;
            cfee = m(curve::fee_of(sol_used, cfee_bps))?;
        }

        sys_transfer(&a.system_program, &a.trader, &a.coin.to_account_info(), sol_used)?;
        sys_transfer(&a.system_program, &a.trader, &a.company_wallet, fee)?;
        sys_transfer(&a.system_program, &a.trader, &a.vault.to_account_info(), cfee)?;

        let coin_id = a.coin.coin_id;
        let bump = [a.coin.bump];
        let seeds: &[&[u8]] = &[COIN_SEED, coin_id.as_ref(), &bump];
        token::transfer(
            CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                token::Transfer {
                    from: a.curve_token_account.to_account_info(),
                    to: a.trader_token_account.to_account_info(),
                    authority: a.coin.to_account_info(),
                },
                &[seeds],
            ),
            tokens_out,
        )?;

        a.coin.set_curve(&state);
        emit_trade(&a.coin, a.coin.key(), a.trader.key(), true, sol_used, tokens_out, fee, cfee)?;
        Ok(())
    }

    pub fn sell(ctx: Context<Trade>, tokens_in: u64, min_sol_out: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(!a.global.paused_trading, QubitError::TradingPaused);
        require!(a.coin.trading_enabled(), QubitError::TradingDisabled);
        require!(tokens_in > 0, QubitError::ZeroAmount);

        let (state, sol_out) = m(curve::apply_sell(&a.coin.curve(), tokens_in))?;
        require!(sol_out > 0, QubitError::ZeroAmount);
        let fee = m(curve::fee_of(sol_out, a.global.trade_fee_bps))?;
        let cfee = m(curve::fee_of(sol_out, a.global.creator_fee_bps))?;
        let net = sol_out
            .checked_sub(fee)
            .and_then(|x| x.checked_sub(cfee))
            .ok_or(QubitError::MathOverflow)?;
        require!(net >= min_sol_out, QubitError::SlippageExceeded);

        token::transfer(
            CpiContext::new(
                a.token_program.to_account_info(),
                token::Transfer {
                    from: a.trader_token_account.to_account_info(),
                    to: a.curve_token_account.to_account_info(),
                    authority: a.trader.to_account_info(),
                },
            ),
            tokens_in,
        )?;

        let coin_ai = a.coin.to_account_info();
        move_lamports(&coin_ai, &a.trader.to_account_info(), net)?;
        move_lamports(&coin_ai, &a.company_wallet, fee)?;
        move_lamports(&coin_ai, &a.vault.to_account_info(), cfee)?;

        a.coin.set_curve(&state);
        emit_trade(&a.coin, a.coin.key(), a.trader.key(), false, sol_out, tokens_in, fee, cfee)?;
        Ok(())
    }

    /// Permissionless crank once the curve is complete. Moves the curve's SOL and all unreserved
    /// tokens to `global.migration_authority`, which seeds the AMM pool off this program.
    /// (Raydium / Meteora CPI is NOT wired here.)
    pub fn migrate(ctx: Context<Migrate>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.coin.complete, QubitError::CurveNotComplete);
        require!(!a.coin.migrated, QubitError::AlreadyMigrated);
        let tokens = a
            .curve_token_account
            .amount
            .checked_sub(a.coin.reserved_fill_tokens)
            .ok_or(QubitError::MathOverflow)?;
        let sol = a.coin.real_sol;

        let coin_id = a.coin.coin_id;
        let bump = [a.coin.bump];
        let seeds: &[&[u8]] = &[COIN_SEED, coin_id.as_ref(), &bump];
        if tokens > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    token::Transfer {
                        from: a.curve_token_account.to_account_info(),
                        to: a.migration_token_account.to_account_info(),
                        authority: a.coin.to_account_info(),
                    },
                    &[seeds],
                ),
                tokens,
            )?;
        }
        move_lamports(&a.coin.to_account_info(), &a.migration_authority, sol)?;
        a.coin.real_sol = 0;
        a.coin.migrated = true;
        emit!(MigrationEvent {
            coin: a.coin.key(),
            coin_id,
            mint: a.coin.mint,
            destination: a.migration_authority.key(),
            sol_lamports: sol,
            token_amount: tokens,
            timestamp: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    // ------------------------------------------------------------------------- superposition

    pub fn commit(ctx: Context<CommitCtx>, lamports: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(!a.global.paused_launch, QubitError::LaunchPaused);
        require!(a.coin.launch_type == LAUNCH_SUPERPOSITION, QubitError::InvalidLaunchType);
        require!(lamports > 0, QubitError::ZeroAmount);
        require!(
            reveal::commit_open(now, a.coin.created_at, a.coin.window_max, a.coin.collapsed),
            QubitError::CommitWindowClosed
        );
        require!(
            reveal::within_cap(a.commit.lamports, lamports, a.global.per_wallet_cap_lamports),
            QubitError::CommitCapExceeded
        );
        if a.commit.wallet == Pubkey::default() {
            a.commit.coin = a.coin.key();
            a.commit.wallet = a.user.key();
            a.commit.bump = ctx.bumps.commit;
            a.coin.commit_count = a.coin.commit_count.checked_add(1).ok_or(QubitError::MathOverflow)?;
        }
        sys_transfer(&a.system_program, &a.user, &a.coin.to_account_info(), lamports)?;
        a.commit.lamports = a.commit.lamports.checked_add(lamports).ok_or(QubitError::MathOverflow)?;
        a.coin.total_committed = a
            .coin
            .total_committed
            .checked_add(lamports)
            .ok_or(QubitError::MathOverflow)?;
        emit!(Committed {
            coin: a.coin.key(),
            coin_id: a.coin.coin_id,
            wallet: a.user.key(),
            lamports,
            wallet_total: a.commit.lamports,
            total_committed: a.coin.total_committed,
            commit_count: a.coin.commit_count,
            timestamp: now,
        });
        Ok(())
    }

    /// Reveal the seed, verify it against the commitment, refuse if before the derived reveal
    /// moment, create the (previously secret) mint, and execute ONE aggregated buy for the batch.
    pub fn reveal_and_collapse(ctx: Context<RevealAndCollapse>, seed: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(a.coin.launch_type == LAUNCH_SUPERPOSITION, QubitError::InvalidLaunchType);
        require!(!a.coin.collapsed, QubitError::AlreadyCollapsed);
        require!(reveal::verify_seed(&seed, &a.coin.seed_commitment), QubitError::InvalidSeed);
        let wmin = u64::try_from(a.coin.window_min).map_err(|_| QubitError::InvalidWindow)?;
        let wmax = u64::try_from(a.coin.window_max).map_err(|_| QubitError::InvalidWindow)?;
        let reveal_at = reveal::reveal_at(a.coin.created_at, &seed, &a.coin.coin_id.to_bytes(), wmin, wmax)
            .ok_or(QubitError::InvalidWindow)?;
        require!(reveal::can_collapse(now, reveal_at), QubitError::RevealTooEarly);

        a.coin.mint = a.mint.key();
        let coin_id = a.coin.coin_id;
        let bump = [a.coin.bump];
        let seeds: &[&[u8]] = &[COIN_SEED, coin_id.as_ref(), &bump];
        finalize_mint(
            &a.token_program,
            &a.mint,
            &a.curve_token_account,
            &a.vault_token_account,
            &a.coin.to_account_info(),
            seeds,
            a.coin.dev_alloc,
        )?;

        let b = m(curve::clear_batch(a.coin.total_committed, &a.coin.curve()))?;
        let price = m(curve::clearing_price_lamports_per_token_e9(b.sol_used, b.tokens_out))?;
        let c = &mut a.coin;
        c.set_curve(&b.state);
        c.batch_tokens_out = b.tokens_out;
        c.batch_sol_used = b.sol_used;
        c.reserved_fill_tokens = b.tokens_out;
        c.reserved_refund_lamports = b.total_lamports.checked_sub(b.sol_used).ok_or(QubitError::MathOverflow)?;
        c.collapsed = true;
        c.reveal_at = reveal_at;
        c.revealed_seed = seed;
        c.live_at = now;
        emit!(Collapsed {
            coin: c.key(),
            coin_id,
            mint: c.mint,
            seed,
            reveal_at,
            total_committed: b.total_lamports,
            commit_count: c.commit_count,
            tokens_out: b.tokens_out,
            sol_used: b.sol_used,
            clearing_price_lamports_per_token_e9: price,
            timestamp: now,
        });
        if c.complete {
            emit!(CurveComplete { coin: c.key(), mint: c.mint, real_sol_reserves: c.real_sol, timestamp: now });
        }
        Ok(())
    }

    /// Permissionless crank: deliver a committer's pro-rata tokens + refund, close the commit.
    pub fn claim_fill(ctx: Context<ClaimFill>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.coin.collapsed, QubitError::NotCollapsed);
        let b = curve::BatchClear {
            total_lamports: a.coin.total_committed,
            tokens_out: a.coin.batch_tokens_out,
            sol_used: a.coin.batch_sol_used,
            state: a.coin.curve(),
        };
        let committed = a.commit.lamports;
        let (tokens, refund) = m(curve::batch_fill(&b, committed))?;

        let coin_id = a.coin.coin_id;
        let bump = [a.coin.bump];
        let seeds: &[&[u8]] = &[COIN_SEED, coin_id.as_ref(), &bump];
        if tokens > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    token::Transfer {
                        from: a.curve_token_account.to_account_info(),
                        to: a.wallet_token_account.to_account_info(),
                        authority: a.coin.to_account_info(),
                    },
                    &[seeds],
                ),
                tokens,
            )?;
        }
        if refund > 0 {
            move_lamports(&a.coin.to_account_info(), &a.wallet, refund)?;
        }
        let c = &mut a.coin;
        c.reserved_fill_tokens = c.reserved_fill_tokens.saturating_sub(tokens);
        c.reserved_refund_lamports = c.reserved_refund_lamports.saturating_sub(refund);
        c.claimed_count = c.claimed_count.checked_add(1).ok_or(QubitError::MathOverflow)?;
        emit!(FillClaimed {
            coin: c.key(),
            wallet: a.wallet.key(),
            committed_lamports: committed,
            tokens,
            refund_lamports: refund,
            timestamp: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }

    /// Safety valve: if the creator never reveals, anyone can refund a commit in full after
    /// window end + REVEAL_GRACE_SEC.
    pub fn refund_commit(ctx: Context<RefundCommit>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(
            reveal::abandoned(now, a.coin.created_at, a.coin.window_max, REVEAL_GRACE_SEC, a.coin.collapsed),
            QubitError::NotAbandoned
        );
        let lamports = a.commit.lamports;
        move_lamports(&a.coin.to_account_info(), &a.wallet, lamports)?;
        a.coin.total_committed = a.coin.total_committed.checked_sub(lamports).ok_or(QubitError::MathOverflow)?;
        a.coin.commit_count = a.coin.commit_count.saturating_sub(1);
        emit!(CommitRefunded { coin: a.coin.key(), wallet: a.wallet.key(), lamports, timestamp: now });
        Ok(())
    }

    // --------------------------------------------------------------------------- quantum vault

    pub fn init_wots_buffer(ctx: Context<InitWotsBuffer>) -> Result<()> {
        let mut buf = ctx.accounts.buffer.load_init()?;
        buf.vault = ctx.accounts.vault.key();
        Ok(())
    }

    /// Upload a chunk of the 2144-byte WOTS signature.
    pub fn write_wots_sig(ctx: Context<WriteWotsSig>, offset: u32, bytes: Vec<u8>) -> Result<()> {
        let start = offset as usize;
        let end = start.checked_add(bytes.len()).ok_or(QubitError::SigChunkOutOfBounds)?;
        require!(end <= wots::WOTS_SIG_BYTES, QubitError::SigChunkOutOfBounds);
        let mut buf = ctx.accounts.buffer.load_mut()?;
        buf.sig[start..end].copy_from_slice(&bytes);
        emit!(WotsChunkWritten { vault: ctx.accounts.vault.key(), offset, len: bytes.len() as u32 });
        Ok(())
    }

    /// Request a time-locked withdrawal. Requires the vault owner's ed25519 signature (tx signer)
    /// AND a valid Winternitz signature (pre-uploaded to the buffer) over
    /// `vault || nonce || amount || asset || next_pubkey_hash`. Rotates the WOTS key.
    /// Compute: ~50k CU average, ~110k worst case — request 200k CU via ComputeBudget.
    pub fn request_withdrawal(
        ctx: Context<RequestWithdrawal>,
        nonce: u64,
        amount: u64,
        asset: u8,
        next_pubkey_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(amount > 0, QubitError::ZeroAmount);
        require!(asset == ASSET_TOKEN || asset == ASSET_SOL, QubitError::InvalidAsset);
        require!(nonce == a.vault.nonce, QubitError::NonceMismatch);
        require!(next_pubkey_hash != a.vault.wots_pubkey_hash, QubitError::WotsKeyReuse);

        let vault_key = a.vault.key();
        let msg = wots::withdrawal_message(&vault_key.to_bytes(), nonce, amount, asset, &next_pubkey_hash);
        {
            let mut buf = a.buffer.load_mut()?;
            let ok = wots::verify_in_place(&mut buf.sig, &msg, &a.vault.wots_pubkey_hash);
            require!(ok, QubitError::InvalidWotsSignature);
        }

        let executable_at = timelock::executable_at(now, a.vault.timelock_sec).ok_or(QubitError::MathOverflow)?;
        let w = &mut a.withdrawal;
        w.vault = vault_key;
        w.nonce = nonce;
        w.amount = amount;
        w.asset = asset;
        w.requested_at = now;
        w.executable_at = executable_at;
        w.bump = ctx.bumps.withdrawal;

        a.vault.wots_pubkey_hash = next_pubkey_hash;
        a.vault.nonce = a.vault.nonce.checked_add(1).ok_or(QubitError::MathOverflow)?;

        emit!(WithdrawalRequested {
            vault: vault_key,
            coin: a.vault.coin,
            withdrawal: w.key(),
            nonce,
            amount,
            asset,
            requested_at: now,
            executable_at,
            next_pubkey_hash,
        });
        Ok(())
    }

    pub fn execute_withdrawal(ctx: Context<ExecuteWithdrawal>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(
            timelock::is_executable(now, a.withdrawal.executable_at),
            QubitError::TimelockNotElapsed
        );
        let amount = a.withdrawal.amount;
        if a.withdrawal.asset == ASSET_TOKEN {
            require!(a.vault_token_account.amount >= amount, QubitError::InsufficientVaultBalance);
            let coin_key = a.vault.coin;
            let bump = [a.vault.bump];
            let seeds: &[&[u8]] = &[VAULT_SEED, coin_key.as_ref(), &bump];
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    token::Transfer {
                        from: a.vault_token_account.to_account_info(),
                        to: a.owner_token_account.to_account_info(),
                        authority: a.vault.to_account_info(),
                    },
                    &[seeds],
                ),
                amount,
            )?;
        } else {
            let vai = a.vault.to_account_info();
            let rent_min = Rent::get()?.minimum_balance(vai.data_len());
            require!(
                timelock::withdrawable_lamports(vai.lamports(), rent_min) >= amount,
                QubitError::InsufficientVaultBalance
            );
            move_lamports(&vai, &a.owner.to_account_info(), amount)?;
        }
        emit!(WithdrawalExecuted {
            vault: a.vault.key(),
            withdrawal: a.withdrawal.key(),
            nonce: a.withdrawal.nonce,
            amount,
            asset: a.withdrawal.asset,
            timestamp: now,
        });
        Ok(())
    }

    pub fn cancel_withdrawal(ctx: Context<CancelWithdrawal>) -> Result<()> {
        emit!(WithdrawalCancelled {
            vault: ctx.accounts.vault.key(),
            withdrawal: ctx.accounts.withdrawal.key(),
            nonce: ctx.accounts.withdrawal.nonce,
            timestamp: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }
}

// =============================================================================== helpers

fn emit_config(g: &Global) {
    emit!(ConfigUpdated {
        admin: g.admin,
        company_wallet: g.company_wallet,
        migration_authority: g.migration_authority,
        launch_fee_lamports: g.launch_fee_lamports,
        trade_fee_bps: g.trade_fee_bps,
        creator_fee_bps: g.creator_fee_bps,
        timelock_sec: g.timelock_sec,
        window_min_sec: g.window_min_sec,
        window_max_sec: g.window_max_sec,
        per_wallet_cap_lamports: g.per_wallet_cap_lamports,
        paused_launch: g.paused_launch,
        paused_trading: g.paused_trading,
    });
}

#[allow(clippy::too_many_arguments)]
fn init_coin_and_vault(
    g: &Global,
    coin: &mut Account<Coin>,
    coin_bump: u8,
    vault: &mut Account<QuantumVault>,
    vault_bump: u8,
    creator: Pubkey,
    args: &CreateTokenArgs,
    now: i64,
) -> Result<()> {
    require!(!g.paused_launch, QubitError::LaunchPaused);
    require!(
        !args.name.is_empty()
            && args.name.len() <= MAX_NAME_LEN
            && !args.ticker.is_empty()
            && args.ticker.len() <= MAX_TICKER_LEN
            && args.uri.len() <= MAX_URI_LEN,
        QubitError::InvalidMetadata
    );
    require!(args.dev_alloc <= DEV_MAX_ALLOCATION, QubitError::DevAllocTooLarge);

    let init = CurveState::initial();
    coin.coin_id = args.coin_id;
    coin.creator = creator;
    coin.mint = Pubkey::default();
    coin.vault = vault.key();
    coin.name = args.name.clone();
    coin.ticker = args.ticker.clone();
    coin.uri = args.uri.clone();
    coin.launch_type = args.launch_type;
    coin.created_at = now;
    coin.live_at = 0;
    coin.dev_alloc = args.dev_alloc;
    coin.set_curve(&init);
    coin.migrated = false;
    coin.seed_commitment = args.seed_commitment;
    coin.revealed_seed = [0u8; 32];
    coin.window_min = args.window_min;
    coin.window_max = args.window_max;
    coin.reveal_at = 0;
    coin.collapsed = false;
    coin.bump = coin_bump;

    vault.coin = coin.key();
    vault.owner = creator;
    vault.wots_pubkey_hash = args.wots_pubkey_hash;
    vault.nonce = 0;
    vault.timelock_sec = g.timelock_sec;
    vault.bump = vault_bump;
    Ok(())
}

fn charge_launch_fee<'info>(
    g: &Global,
    creator: &Signer<'info>,
    company: &AccountInfo<'info>,
    sys: &Program<'info, System>,
) -> Result<()> {
    sys_transfer(sys, creator, company, g.launch_fee_lamports)
}

fn emit_created(c: &Coin, coin: Pubkey, vault: Pubkey, fee: u64, now: i64) {
    emit!(CoinCreated {
        coin,
        coin_id: c.coin_id,
        creator: c.creator,
        mint: c.mint,
        vault,
        name: c.name.clone(),
        ticker: c.ticker.clone(),
        uri: c.uri.clone(),
        launch_type: c.launch_type,
        seed_commitment: c.seed_commitment,
        window_min: c.window_min,
        window_max: c.window_max,
        dev_alloc: c.dev_alloc,
        launch_fee_lamports: fee,
        timestamp: now,
    });
}

#[allow(clippy::too_many_arguments)]
fn emit_trade(
    c: &Coin,
    coin: Pubkey,
    trader: Pubkey,
    is_buy: bool,
    sol_amount: u64,
    token_amount: u64,
    fee: u64,
    cfee: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    emit!(TradeEvent {
        coin,
        coin_id: c.coin_id,
        mint: c.mint,
        trader,
        is_buy,
        sol_amount,
        token_amount,
        fee_lamports: fee,
        creator_fee_lamports: cfee,
        virtual_sol_reserves: c.virtual_sol,
        virtual_token_reserves: c.virtual_token,
        real_sol_reserves: c.real_sol,
        real_token_reserves: c.real_token,
        complete: c.complete,
        timestamp: now,
    });
    if is_buy && c.complete {
        emit!(CurveComplete { coin, mint: c.mint, real_sol_reserves: c.real_sol, timestamp: now });
    }
    Ok(())
}

/// Mint the fixed supply (curve vault gets TOTAL - dev_alloc, quantum vault gets dev_alloc) and
/// revoke BOTH mint and freeze authority. After this the supply can never change and no account
/// can ever be frozen.
fn finalize_mint<'info>(
    token_program: &Program<'info, Token>,
    mint: &Account<'info, Mint>,
    curve_ata: &Account<'info, TokenAccount>,
    vault_ata: &Account<'info, TokenAccount>,
    coin: &AccountInfo<'info>,
    seeds: &[&[u8]],
    dev_alloc: u64,
) -> Result<()> {
    let signer = &[seeds];
    let curve_amount = TOKEN_TOTAL_SUPPLY.checked_sub(dev_alloc).ok_or(QubitError::MathOverflow)?;
    token::mint_to(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            token::MintTo { mint: mint.to_account_info(), to: curve_ata.to_account_info(), authority: coin.clone() },
            signer,
        ),
        curve_amount,
    )?;
    if dev_alloc > 0 {
        token::mint_to(
            CpiContext::new_with_signer(
                token_program.to_account_info(),
                token::MintTo { mint: mint.to_account_info(), to: vault_ata.to_account_info(), authority: coin.clone() },
                signer,
            ),
            dev_alloc,
        )?;
    }
    token::set_authority(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            token::SetAuthority { current_authority: coin.clone(), account_or_mint: mint.to_account_info() },
            signer,
        ),
        AuthorityType::MintTokens,
        None,
    )?;
    token::set_authority(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            token::SetAuthority { current_authority: coin.clone(), account_or_mint: mint.to_account_info() },
            signer,
        ),
        AuthorityType::FreezeAccount,
        None,
    )?;
    emit!(MintFinalized {
        coin: coin.key(),
        mint: mint.key(),
        total_supply: TOKEN_TOTAL_SUPPLY,
        curve_tokens: curve_amount,
        dev_alloc,
        mint_authority_revoked: true,
        freeze_authority_revoked: true,
    });
    Ok(())
}

fn sys_transfer<'info>(
    sys: &Program<'info, System>,
    from: &Signer<'info>,
    to: &AccountInfo<'info>,
    lamports: u64,
) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    system_program::transfer(
        CpiContext::new(
            sys.to_account_info(),
            system_program::Transfer { from: from.to_account_info(), to: to.clone() },
        ),
        lamports,
    )
}

/// Debit a program-owned account directly (credits to any writable account are allowed).
fn move_lamports(from: &AccountInfo, to: &AccountInfo, lamports: u64) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    let new_from = from.lamports().checked_sub(lamports).ok_or(QubitError::InsufficientVaultBalance)?;
    let new_to = to.lamports().checked_add(lamports).ok_or(QubitError::MathOverflow)?;
    **from.try_borrow_mut_lamports()? = new_from;
    **to.try_borrow_mut_lamports()? = new_to;
    Ok(())
}

// =============================================================================== contexts

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Global::INIT_SPACE, seeds = [GLOBAL_SEED], bump)]
    pub global: Box<Account<'info, Global>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [GLOBAL_SEED], bump = global.bump, has_one = admin @ QubitError::Unauthorized)]
    pub global: Box<Account<'info, Global>>,
}

#[derive(Accounts)]
#[instruction(args: CreateTokenArgs)]
pub struct CreateToken<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [GLOBAL_SEED], bump = global.bump)]
    pub global: Box<Account<'info, Global>>,
    /// CHECK: fee recipient, must equal global.company_wallet
    #[account(mut, address = global.company_wallet)]
    pub company_wallet: AccountInfo<'info>,
    #[account(
        init, payer = creator, space = 8 + Coin::INIT_SPACE,
        seeds = [COIN_SEED, args.coin_id.as_ref()], bump
    )]
    pub coin: Box<Account<'info, Coin>>,
    #[account(
        init, payer = creator, space = 8 + QuantumVault::INIT_SPACE,
        seeds = [VAULT_SEED, coin.key().as_ref()], bump
    )]
    pub vault: Box<Account<'info, QuantumVault>>,
    #[account(
        init, payer = creator,
        mint::decimals = TOKEN_DECIMALS, mint::authority = coin, mint::freeze_authority = coin
    )]
    pub mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, associated_token::mint = mint, associated_token::authority = coin)]
    pub curve_token_account: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(args: CreateTokenArgs)]
pub struct CreateSuperposition<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [GLOBAL_SEED], bump = global.bump)]
    pub global: Box<Account<'info, Global>>,
    /// CHECK: fee recipient, must equal global.company_wallet
    #[account(mut, address = global.company_wallet)]
    pub company_wallet: AccountInfo<'info>,
    #[account(
        init, payer = creator, space = 8 + Coin::INIT_SPACE,
        seeds = [COIN_SEED, args.coin_id.as_ref()], bump
    )]
    pub coin: Box<Account<'info, Coin>>,
    #[account(
        init, payer = creator, space = 8 + QuantumVault::INIT_SPACE,
        seeds = [VAULT_SEED, coin.key().as_ref()], bump
    )]
    pub vault: Box<Account<'info, QuantumVault>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(seeds = [GLOBAL_SEED], bump = global.bump)]
    pub global: Box<Account<'info, Global>>,
    /// CHECK: fee recipient, must equal global.company_wallet
    #[account(mut, address = global.company_wallet)]
    pub company_wallet: AccountInfo<'info>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump, has_one = mint @ QubitError::MintMismatch)]
    pub coin: Box<Account<'info, Coin>>,
    #[account(mut, seeds = [VAULT_SEED, coin.key().as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, QuantumVault>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = coin)]
    pub curve_token_account: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = trader, associated_token::mint = mint, associated_token::authority = trader)]
    pub trader_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Migrate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [GLOBAL_SEED], bump = global.bump)]
    pub global: Box<Account<'info, Global>>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump, has_one = mint @ QubitError::MintMismatch)]
    pub coin: Box<Account<'info, Coin>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = coin)]
    pub curve_token_account: Box<Account<'info, TokenAccount>>,
    /// CHECK: must equal global.migration_authority
    #[account(mut, address = global.migration_authority)]
    pub migration_authority: AccountInfo<'info>,
    #[account(
        init_if_needed, payer = payer,
        associated_token::mint = mint, associated_token::authority = migration_authority
    )]
    pub migration_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CommitCtx<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [GLOBAL_SEED], bump = global.bump)]
    pub global: Box<Account<'info, Global>>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump)]
    pub coin: Box<Account<'info, Coin>>,
    #[account(
        init_if_needed, payer = user, space = 8 + CommitAccount::INIT_SPACE,
        seeds = [COMMIT_SEED, coin.key().as_ref(), user.key().as_ref()], bump
    )]
    pub commit: Box<Account<'info, CommitAccount>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RevealAndCollapse<'info> {
    #[account(mut, address = coin.creator @ QubitError::Unauthorized)]
    pub creator: Signer<'info>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump)]
    pub coin: Box<Account<'info, Coin>>,
    #[account(seeds = [VAULT_SEED, coin.key().as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, QuantumVault>>,
    /// The mint keypair is generated off-chain by the creator and its pubkey is never published
    /// before this instruction, so snipers cannot pre-target it.
    #[account(
        init, payer = creator,
        mint::decimals = TOKEN_DECIMALS, mint::authority = coin, mint::freeze_authority = coin
    )]
    pub mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, associated_token::mint = mint, associated_token::authority = coin)]
    pub curve_token_account: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimFill<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the committer; receives tokens (via ATA), refund and the commit account's rent
    #[account(mut, address = commit.wallet)]
    pub wallet: AccountInfo<'info>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump, has_one = mint @ QubitError::MintMismatch)]
    pub coin: Box<Account<'info, Coin>>,
    #[account(
        mut, close = wallet,
        seeds = [COMMIT_SEED, coin.key().as_ref(), wallet.key().as_ref()], bump = commit.bump
    )]
    pub commit: Box<Account<'info, CommitAccount>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = coin)]
    pub curve_token_account: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = payer, associated_token::mint = mint, associated_token::authority = wallet)]
    pub wallet_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RefundCommit<'info> {
    /// CHECK: the committer; receives the refund and the commit account's rent
    #[account(mut, address = commit.wallet)]
    pub wallet: AccountInfo<'info>,
    #[account(mut, seeds = [COIN_SEED, coin.coin_id.as_ref()], bump = coin.bump)]
    pub coin: Box<Account<'info, Coin>>,
    #[account(
        mut, close = wallet,
        seeds = [COMMIT_SEED, coin.key().as_ref(), wallet.key().as_ref()], bump = commit.bump
    )]
    pub commit: Box<Account<'info, CommitAccount>>,
}

#[derive(Accounts)]
pub struct InitWotsBuffer<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(has_one = owner @ QubitError::Unauthorized)]
    pub vault: Box<Account<'info, QuantumVault>>,
    #[account(
        init, payer = owner, space = 8 + core::mem::size_of::<WotsSigBuffer>(),
        seeds = [WOTS_SIG_SEED, vault.key().as_ref()], bump
    )]
    pub buffer: AccountLoader<'info, WotsSigBuffer>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WriteWotsSig<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner @ QubitError::Unauthorized)]
    pub vault: Box<Account<'info, QuantumVault>>,
    #[account(mut, seeds = [WOTS_SIG_SEED, vault.key().as_ref()], bump)]
    pub buffer: AccountLoader<'info, WotsSigBuffer>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct RequestWithdrawal<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ QubitError::Unauthorized)]
    pub vault: Box<Account<'info, QuantumVault>>,
    /// consumed (closed) by the request: a WOTS signature is one-time
    #[account(mut, close = owner, seeds = [WOTS_SIG_SEED, vault.key().as_ref()], bump)]
    pub buffer: AccountLoader<'info, WotsSigBuffer>,
    #[account(
        init, payer = owner, space = 8 + PendingWithdrawal::INIT_SPACE,
        seeds = [WITHDRAWAL_SEED, vault.key().as_ref(), &nonce.to_le_bytes()], bump
    )]
    pub withdrawal: Box<Account<'info, PendingWithdrawal>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteWithdrawal<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ QubitError::Unauthorized, seeds = [VAULT_SEED, vault.coin.as_ref()], bump = vault.bump)]
    pub vault: Box<Account<'info, QuantumVault>>,
    #[account(mut, close = owner, has_one = vault)]
    pub withdrawal: Box<Account<'info, PendingWithdrawal>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = owner, associated_token::mint = mint, associated_token::authority = owner)]
    pub owner_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelWithdrawal<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(has_one = owner @ QubitError::Unauthorized)]
    pub vault: Box<Account<'info, QuantumVault>>,
    #[account(mut, close = owner, has_one = vault)]
    pub withdrawal: Box<Account<'info, PendingWithdrawal>>,
}
