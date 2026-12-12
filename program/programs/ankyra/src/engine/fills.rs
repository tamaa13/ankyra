//! Position accounting for fills. All fill notionals are exact integers (tick_e6 is a
//! multiple of lots_per_unit), so the only rounding is the cost-basis split on partial
//! closes, which is rounded against the account and stays inside that account.
use crate::{error::AnkyraError, state::*};
use anchor_lang::prelude::*;

/// Exact notional of `lots` at `price_ticks` (micro-USDC).
pub fn perp_notional(lots: u64, price_ticks: u64, tick_e6: u64, lots_per_unit: u64) -> Result<u64> {
    let per = tick_e6 / lots_per_unit; // exact by construction (set_asset enforces it)
    (lots as u128 * price_ticks as u128 * per as u128).try_into().map_err(|_| error!(AnkyraError::MathOverflow))
}

/// Apply a perp fill to one side. `buy`: the account buys `lots`. Returns realized PnL
/// (already added to `collateral`).
pub fn apply_perp_fill(pos: &mut PerpPosition, collateral: &mut i64, buy: bool, lots: u64, notional: u64) -> Result<i64> {
    require!(lots > 0, AnkyraError::BadQty);
    let lots_i = i64::try_from(lots).map_err(|_| error!(AnkyraError::MathOverflow))?;
    let notional_i = i64::try_from(notional).map_err(|_| error!(AnkyraError::MathOverflow))?;
    let mut realized: i64 = 0;
    let same_dir = pos.base_lots == 0 || (pos.base_lots > 0) == buy;
    if same_dir {
        pos.base_lots = if buy { pos.base_lots.checked_add(lots_i) } else { pos.base_lots.checked_sub(lots_i) }.ok_or(AnkyraError::MathOverflow)?;
        pos.quote_e6 = if buy { pos.quote_e6.checked_sub(notional_i) } else { pos.quote_e6.checked_add(notional_i) }.ok_or(AnkyraError::MathOverflow)?;
    } else {
        let abs_base = pos.base_lots.unsigned_abs();
        let close = lots.min(abs_base);
        // notional of the closing part (exact: notional is linear in lots)
        let close_notional = (notional as u128 * close as u128 / lots as u128) as i64;
        // cost basis share of the closed lots, rounded down (against the account)
        let q_part = (pos.quote_e6 as i128 * close as i128).div_euclid(abs_base as i128) as i64;
        realized = if pos.base_lots > 0 {
            // closing a long by selling: proceeds + (negative) cost share
            close_notional + q_part
        } else {
            // closing a short by buying: (positive) proceeds share - cost
            q_part - close_notional
        };
        pos.quote_e6 -= q_part;
        pos.base_lots += if buy { close as i64 } else { -(close as i64) };
        if pos.base_lots == 0 {
            debug_assert_eq!(pos.quote_e6, 0);
            pos.quote_e6 = 0;
        }
        let rem = lots - close;
        if rem > 0 {
            // flip: open the remainder at the fill price
            let rem_notional = notional_i - close_notional;
            pos.base_lots = if buy { rem as i64 } else { -(rem as i64) };
            pos.quote_e6 = if buy { -rem_notional } else { rem_notional };
        }
        *collateral = collateral.checked_add(realized).ok_or(AnkyraError::MathOverflow)?;
        pos.realized_pnl_e6 = pos.realized_pnl_e6.saturating_add(realized);
    }
    Ok(realized)
}

/// Long open interest contributed by a base position.
pub fn long_lots(base: i64) -> u64 {
    base.max(0) as u64
}

/// Result of one side of an outcome fill.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OutcomeFlow {
    /// Cash to the account (negative = the account pays), micro-USDC.
    pub cash_e6: i64,
    /// Change in YES contracts outstanding caused by this side (+ opened, - closed).
    pub d_yes: i64,
    /// Change in NO contracts outstanding caused by this side.
    pub d_no: i64,
}

/// Apply an outcome fill to one side. `buy_yes`: the account buys YES (= closes NO first).
/// `price_e6`: YES price per contract.
pub fn apply_outcome_fill(leg: &mut OutcomePosition, buy_yes: bool, n: u64, price_e6: u64) -> Result<OutcomeFlow> {
    require!(n > 0 && price_e6 > 0 && price_e6 < CONTRACT_E6, AnkyraError::BadQty);
    let p = price_e6 as i64;
    let one = CONTRACT_E6 as i64;
    let n_i = n as i64;
    let f = if buy_yes {
        let close = if leg.qty < 0 { n.min(leg.qty.unsigned_abs()) as i64 } else { 0 };
        let open = n_i - close;
        leg.qty = leg.qty.checked_add(n_i).ok_or(AnkyraError::MathOverflow)?;
        OutcomeFlow { cash_e6: close * (one - p) - open * p, d_yes: open, d_no: -close }
    } else {
        let close = if leg.qty > 0 { n.min(leg.qty as u64) as i64 } else { 0 };
        let open = n_i - close;
        leg.qty = leg.qty.checked_sub(n_i).ok_or(AnkyraError::MathOverflow)?;
        OutcomeFlow { cash_e6: close * p - open * (one - p), d_yes: -close, d_no: open }
    };
    leg.cost_e6 = leg.cost_e6.saturating_sub(f.cash_e6);
    Ok(f)
}

/// Worst-case cash a resting outcome order reserves: bid p*n, ask (1-p)*n.
pub fn outcome_reserve_e6(side: u8, n: u64, price_e6: u64) -> u64 {
    if side == crate::args::ORDER_BID {
        n * price_e6
    } else {
        n * (CONTRACT_E6 - price_e6)
    }
}

/// Find the leg slot for `market`, or allocate an empty one (holders += 1).
pub fn leg_slot(u: &mut UserAccount, market_key: &Pubkey, m: &mut Market) -> Result<usize> {
    if let Some(i) = u.legs.iter().position(|l| l.market == *market_key) {
        return Ok(i);
    }
    let i = u.legs.iter().position(|l| l.market == Pubkey::default()).ok_or(AnkyraError::LegSlotsFull)?;
    u.legs[i] = OutcomePosition {
        market: *market_key,
        strike_e6: m.strike_e6,
        expiry_ts: m.expiry_ts,
        asset: m.asset,
        side: m.side,
        ..Default::default()
    };
    u.leg_count += 1;
    m.holders += 1;
    Ok(i)
}

/// Free a leg slot if it is flat with no resting orders (holders -= 1).
pub fn maybe_free_leg(u: &mut UserAccount, i: usize, m: &mut Market) {
    let l = &u.legs[i];
    if l.market != Pubkey::default() && l.qty == 0 && l.open_bid_lots == 0 && l.open_ask_lots == 0 {
        u.legs[i] = OutcomePosition::default();
        u.leg_count = u.leg_count.saturating_sub(1);
        m.holders = m.holders.saturating_sub(1);
    }
}

pub fn refresh_has_perp(u: &mut UserAccount) {
    u.has_perp = u.perps.iter().any(|p| p.base_lots != 0) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perp_open_add_reduce_flip_close() {
        let mut p = PerpPosition::default();
        let mut c = 1_000_000_000i64;
        // buy 10 lots @ 100_000 (notional 1_000_000)
        assert_eq!(apply_perp_fill(&mut p, &mut c, true, 10, 1_000_000).unwrap(), 0);
        // buy 5 @ 110_000/lot
        apply_perp_fill(&mut p, &mut c, true, 5, 550_000).unwrap();
        assert_eq!((p.base_lots, p.quote_e6), (15, -1_550_000));
        // sell 6 @ 120_000/lot: realized = 720_000 - floor(1_550_000*6/15)= 720_000-620_000 = 100_000
        let r = apply_perp_fill(&mut p, &mut c, false, 6, 720_000).unwrap();
        assert_eq!(r, 100_000);
        assert_eq!((p.base_lots, p.quote_e6), (9, -930_000));
        // sell 12 @ 90_000/lot = 1_080_000: close 9 (810_000 - 930_000 = -120_000), open short 3 @ 270_000
        let r = apply_perp_fill(&mut p, &mut c, false, 12, 1_080_000).unwrap();
        assert_eq!(r, -120_000);
        assert_eq!((p.base_lots, p.quote_e6), (-3, 270_000));
        // buy 3 @ 80_000/lot: realized = 270_000 - 240_000 = 30_000, flat
        let r = apply_perp_fill(&mut p, &mut c, true, 3, 240_000).unwrap();
        assert_eq!(r, 30_000);
        assert_eq!((p.base_lots, p.quote_e6), (0, 0));
        assert_eq!(c, 1_000_000_000 + 100_000 - 120_000 + 30_000);
    }

    #[test]
    fn partial_close_rounds_against_account() {
        let mut p = PerpPosition::default();
        let mut c = 0i64;
        apply_perp_fill(&mut p, &mut c, true, 3, 1_000).unwrap(); // quote -1000 for 3 lots
        let r = apply_perp_fill(&mut p, &mut c, false, 1, 333).unwrap(); // share floor(-1000/3) = -334
        assert_eq!(r, -1);
        let r2 = apply_perp_fill(&mut p, &mut c, false, 2, 666).unwrap(); // remaining quote -666
        assert_eq!(r2, 0);
        assert_eq!(c, -1); // total cost 1000 vs proceeds 999: no value created
    }

    #[test]
    fn outcome_mint_transfer_burn() {
        let mut a = OutcomePosition::default();
        let mut b = OutcomePosition::default();
        // A buys 10 YES @0.30 from B (B opens NO): mint 10 pairs
        let fa = apply_outcome_fill(&mut a, true, 10, 300_000).unwrap();
        let fb = apply_outcome_fill(&mut b, false, 10, 300_000).unwrap();
        assert_eq!((fa.cash_e6, fb.cash_e6), (-3_000_000, -7_000_000));
        assert_eq!(fa.d_yes + fb.d_yes, 10);
        assert_eq!(fa.d_no + fb.d_no, 10);
        assert_eq!(-(fa.cash_e6 + fb.cash_e6), 10 * 1_000_000); // escrow +10 USDC
        // A sells 4 YES @0.50 to B (B closes 4 NO): burn 4 pairs
        let fa = apply_outcome_fill(&mut a, false, 4, 500_000).unwrap();
        let fb = apply_outcome_fill(&mut b, true, 4, 500_000).unwrap();
        assert_eq!(fa.d_yes + fb.d_yes, -4);
        assert_eq!(fa.d_no + fb.d_no, -4);
        assert_eq!(-(fa.cash_e6 + fb.cash_e6), -4 * 1_000_000);
        assert_eq!((a.qty, b.qty), (6, -6));
    }
}
