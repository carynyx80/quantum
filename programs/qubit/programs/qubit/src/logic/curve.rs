//! Constant-product bonding curve with virtual reserves.
//! Mirrors packages/shared/src/curve.ts exactly (bigint math there, u128 here).

use super::constants::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CurveState {
    pub virtual_sol: u64,
    pub virtual_token: u64,
    pub real_sol: u64,
    /// tokens remaining for sale on the curve
    pub real_token: u64,
    pub complete: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    DivByZero,
}

pub type MathResult<T> = Result<T, MathError>;

impl CurveState {
    pub const fn initial() -> Self {
        CurveState {
            virtual_sol: VIRTUAL_SOL_RESERVES,
            virtual_token: VIRTUAL_TOKEN_RESERVES,
            real_sol: 0,
            real_token: CURVE_TOKEN_SUPPLY,
            complete: false,
        }
    }
}

fn to_u64(x: u128) -> MathResult<u64> {
    u64::try_from(x).map_err(|_| MathError::Overflow)
}

/// `feeOf(lamports, bps) = lamports * bps / 10_000` (floor)
pub fn fee_of(lamports: u64, bps: u16) -> MathResult<u64> {
    let v = (lamports as u128)
        .checked_mul(bps as u128)
        .ok_or(MathError::Overflow)?
        / BPS_DENOMINATOR as u128;
    to_u64(v)
}

/// tokens out for `sol_in` lamports (fee already removed by caller). Capped at real_token.
/// Returns (tokens_out, sol_used).
pub fn buy_quote(c: &CurveState, sol_in: u64) -> MathResult<(u64, u64)> {
    if sol_in == 0 || c.complete {
        return Ok((0, 0));
    }
    let vs = c.virtual_sol as u128;
    let vt = c.virtual_token as u128;
    let k = vs.checked_mul(vt).ok_or(MathError::Overflow)?;
    let denom = vs.checked_add(sol_in as u128).ok_or(MathError::Overflow)?;
    if denom == 0 {
        return Err(MathError::DivByZero);
    }
    let mut tokens_out = vt.checked_sub(k / denom).ok_or(MathError::Overflow)?;
    let mut sol_used = sol_in as u128;
    let rt = c.real_token as u128;
    if tokens_out >= rt {
        tokens_out = rt;
        let new_vt = vt.checked_sub(tokens_out).ok_or(MathError::Overflow)?;
        if new_vt == 0 {
            return Err(MathError::DivByZero);
        }
        // ceil(k / new_vt) - vs
        let ceil = k
            .checked_add(new_vt - 1)
            .ok_or(MathError::Overflow)?
            / new_vt;
        sol_used = ceil.checked_sub(vs).ok_or(MathError::Overflow)?;
    }
    Ok((to_u64(tokens_out)?, to_u64(sol_used)?))
}

/// SOL out for `tokens_in` (before fee). Capped at real_sol.
pub fn sell_quote(c: &CurveState, tokens_in: u64) -> MathResult<u64> {
    if tokens_in == 0 || c.complete {
        return Ok(0);
    }
    let vs = c.virtual_sol as u128;
    let vt = c.virtual_token as u128;
    let k = vs.checked_mul(vt).ok_or(MathError::Overflow)?;
    let denom = vt.checked_add(tokens_in as u128).ok_or(MathError::Overflow)?;
    let sol_out = vs.checked_sub(k / denom).ok_or(MathError::Overflow)?;
    let sol_out = to_u64(sol_out)?;
    Ok(sol_out.min(c.real_sol))
}

/// Returns (new_state, tokens_out, sol_used)
pub fn apply_buy(c: &CurveState, sol_in: u64) -> MathResult<(CurveState, u64, u64)> {
    let (tokens_out, sol_used) = buy_quote(c, sol_in)?;
    let real_token = c.real_token.checked_sub(tokens_out).ok_or(MathError::Overflow)?;
    let s = CurveState {
        virtual_sol: c.virtual_sol.checked_add(sol_used).ok_or(MathError::Overflow)?,
        virtual_token: c.virtual_token.checked_sub(tokens_out).ok_or(MathError::Overflow)?,
        real_sol: c.real_sol.checked_add(sol_used).ok_or(MathError::Overflow)?,
        real_token,
        complete: real_token == 0,
    };
    Ok((s, tokens_out, sol_used))
}

/// Returns (new_state, sol_out)
pub fn apply_sell(c: &CurveState, tokens_in: u64) -> MathResult<(CurveState, u64)> {
    let sol_out = sell_quote(c, tokens_in)?;
    let s = CurveState {
        virtual_sol: c.virtual_sol.checked_sub(sol_out).ok_or(MathError::Overflow)?,
        virtual_token: c.virtual_token.checked_add(tokens_in).ok_or(MathError::Overflow)?,
        real_sol: c.real_sol.checked_sub(sol_out).ok_or(MathError::Overflow)?,
        real_token: c.real_token.checked_add(tokens_in).ok_or(MathError::Overflow)?,
        complete: c.complete,
    };
    Ok((s, sol_out))
}

// ---------------------------------------------------------------------------------------------
// Superposition batch clearing (mirrors `clearBatch` in curve.ts)
// ---------------------------------------------------------------------------------------------

/// Aggregate result of clearing a batch: all committed lamports go into ONE buy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BatchClear {
    pub total_lamports: u64,
    pub tokens_out: u64,
    pub sol_used: u64,
    pub state: CurveState,
}

pub fn clear_batch(total_lamports: u64, c: &CurveState) -> MathResult<BatchClear> {
    let (state, tokens_out, sol_used) = apply_buy(c, total_lamports)?;
    Ok(BatchClear { total_lamports, tokens_out, sol_used, state })
}

/// Per-commit fill: tokens = tokensOut * lamports / total; refund = lamports - solUsed * lamports / total.
/// Returns (tokens, refund_lamports).
pub fn batch_fill(b: &BatchClear, lamports: u64) -> MathResult<(u64, u64)> {
    if b.total_lamports == 0 {
        return Ok((0, lamports));
    }
    let total = b.total_lamports as u128;
    let tokens = (b.tokens_out as u128)
        .checked_mul(lamports as u128)
        .ok_or(MathError::Overflow)?
        / total;
    let used = (b.sol_used as u128)
        .checked_mul(lamports as u128)
        .ok_or(MathError::Overflow)?
        / total;
    let refund = (lamports as u128).checked_sub(used).ok_or(MathError::Overflow)?;
    Ok((to_u64(tokens)?, to_u64(refund)?))
}

/// Clearing price (average price every committer pays) as fixed point:
/// lamports per whole token, scaled by 1e9  ==  `sol_used * 1e6 * 1e9 / tokens_out`.
/// Divide by 1e18 to get SOL per whole token (same value as `clearingPriceSol` in curve.ts).
pub fn clearing_price_lamports_per_token_e9(sol_used: u64, tokens_out: u64) -> MathResult<u128> {
    if tokens_out == 0 {
        return Ok(0);
    }
    let v = (sol_used as u128)
        .checked_mul(1_000_000u128 * 1_000_000_000u128)
        .ok_or(MathError::Overflow)?
        / tokens_out as u128;
    Ok(v)
}
