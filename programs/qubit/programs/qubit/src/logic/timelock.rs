//! Quantum-vault withdrawal time lock.

pub fn executable_at(now: i64, timelock_sec: i64) -> Option<i64> {
    if timelock_sec < 0 {
        return None;
    }
    now.checked_add(timelock_sec)
}

pub fn is_executable(now: i64, executable_at: i64) -> bool {
    now >= executable_at
}

/// Lamports that may leave a program-owned account while keeping it rent exempt.
pub fn withdrawable_lamports(balance: u64, rent_exempt_min: u64) -> u64 {
    balance.saturating_sub(rent_exempt_min)
}
