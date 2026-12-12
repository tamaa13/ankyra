//! Outcome settlement (permissionless, the first pushed price at or after T) and claims.
//!
//! Settle from the asset's push oracle with the FIRST push whose publish_time >= T,
//! read from the oracle's ring of recent pushes: the first price at or after expiry, deterministic however late the settle call comes, as long as the ring still proves which push was first (else
//! SettlementPriceLost). Nobody but the oracle authority writes a price.
//! If publish_time > T + 120 s the market is flagged `settled_late`.
//! Outcome: "above K" YES iff S_T > K; "below K" YES iff S_T < K; equal → both NO.
//! The comparison uses the pushed micro-USD price (the push oracle's full precision).
use crate::{
    constants::*,
    error::AnkyraError,
    events::*,
    instructions::trade::cancel_all_of,
    state::*,
};
use anchor_lang::prelude::*;
use core::cmp::Ordering;

fn outcome_of(side: u8, ord: Ordering) -> u8 {
    let yes = match side {
        SIDE_ABOVE => ord == Ordering::Greater,
        SIDE_BELOW => ord == Ordering::Less,
        _ => false,
    };
    if yes {
        OUTCOME_YES
    } else {
        OUTCOME_NO
    }
}

#[derive(Accounts)]
pub struct SettleOutcome<'info> {
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    /// The asset's PriceOracle PDA (config.assets[market.asset].oracle).
    pub oracle: AccountLoader<'info, PriceOracle>,
}

pub fn handle_settle_outcome(ctx: Context<SettleOutcome>) -> Result<()> {
    let cfg = ctx.accounts.config.load()?;
    let mut m = ctx.accounts.market.load_mut()?;
    require!(!m.is_perp(), AnkyraError::WrongMarket);
    require!(m.status != STATUS_SETTLED, AnkyraError::AlreadySettled);
    let now = Clock::get()?.unix_timestamp;
    require!(now >= m.expiry_ts, AnkyraError::MarketNotExpired);
    // H2 holds: only the asset's configured oracle can settle (and only the oracle authority writes it)
    require!(ctx.accounts.oracle.key() == cfg.assets[m.asset as usize].oracle, AnkyraError::BadOracle);
    let o = ctx.accounts.oracle.load()?;
    require!(o.asset == m.asset, AnkyraError::BadOracle);
    // the first push at or after T; if none yet, it is too early; if the ring no longer proves which was first, refuse
    let (publish_time, price_e6) = match o.first_at_or_after(m.expiry_ts) {
        Some(x) => x,
        None if o.publish_time < m.expiry_ts => return err!(AnkyraError::BadOracle),
        None => return err!(AnkyraError::SettlementPriceLost),
    };
    require!(price_e6 > 0, AnkyraError::BadOracle);
    // (no confidence rule: CoinGecko publishes none; see engine/oracle.rs and SECURITY.md)
    let outcome = outcome_of(m.side, price_e6.cmp(&m.strike_e6));
    let late = publish_time > m.expiry_ts + SETTLE_LATE_SEC;
    m.settle_price_e6 = price_e6;
    m.settle_publish_time = publish_time;
    m.outcome = outcome;
    m.settled_late = late as u8;
    m.status = STATUS_SETTLED;
    emit!(Settled { market: ctx.accounts.market.key(), price_e6: m.settle_price_e6, publish_time, outcome, late, expiry_ts: m.expiry_ts });
    Ok(())
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub user: AccountLoader<'info, UserAccount>,
}

/// Permissionless crank: release the user's resting orders on a settled market, pay the leg
/// (1 USDC per winning contract, from the market escrow) into collateral, free the slot.
pub fn handle_claim(ctx: Context<Claim>) -> Result<()> {
    let mk = ctx.accounts.market.key();
    let uk = ctx.accounts.user.key();
    let mut m = ctx.accounts.market.load_mut()?;
    let mut u = ctx.accounts.user.load_mut()?;
    require!(!m.is_perp() && m.status == STATUS_SETTLED, AnkyraError::NotSettled);
    cancel_all_of(&mut m, &mk, &mut u, &uk, CANCEL_SETTLED)?;
    let Some(i) = u.legs.iter().position(|l| l.market == mk) else {
        return Ok(());
    };
    let qty = u.legs[i].qty;
    let won = (qty > 0 && m.outcome == OUTCOME_YES) || (qty < 0 && m.outcome == OUTCOME_NO);
    let contracts = qty.unsigned_abs();
    let payout = if won { contracts.checked_mul(CONTRACT_E6).ok_or(AnkyraError::MathOverflow)? } else { 0 };
    if payout > 0 {
        m.escrow_e6 = m.escrow_e6.checked_sub(payout).ok_or(AnkyraError::MathOverflow)?;
        m.open_pairs = m.open_pairs.checked_sub(contracts).ok_or(AnkyraError::MathOverflow)?;
        // an account bailed out by resolve_bankruptcy repays its debt first, so the bailout
        // returns to the insurance fund (via the fee pool and sweep_fees) instead of enriching it
        let repay = payout.min(u.debt_e6);
        if repay > 0 {
            u.debt_e6 -= repay;
            m.fees_e6 = m.fees_e6.saturating_add(repay);
            emit!(DebtRepaid { user: uk, market: mk, amount_e6: repay, debt_after_e6: u.debt_e6 });
        }
        u.collateral_e6 += (payout - repay) as i64;
    }
    u.legs[i] = OutcomePosition::default();
    u.leg_count = u.leg_count.saturating_sub(1);
    m.holders = m.holders.saturating_sub(1);
    emit!(Claimed { market: mk, user: uk, payout_e6: payout });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_strike_comparison_and_ties() {
        // micro-USD comparison: one micro-dollar above wins, exactly at the strike both YES lose
        assert_eq!(72_000_001u64.cmp(&72_000_000), Ordering::Greater);
        assert_eq!(72_000_000u64.cmp(&72_000_000), Ordering::Equal);
        assert_eq!(outcome_of(SIDE_ABOVE, Ordering::Equal), OUTCOME_NO);
        assert_eq!(outcome_of(SIDE_BELOW, Ordering::Equal), OUTCOME_NO);
        assert_eq!(outcome_of(SIDE_ABOVE, Ordering::Greater), OUTCOME_YES);
        assert_eq!(outcome_of(SIDE_BELOW, Ordering::Less), OUTCOME_YES);
    }
}
