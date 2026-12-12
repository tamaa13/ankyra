//! Keeper auto-roll of expiring protection. The user opts in per leg with
//! `set_auto_roll(market, max_premium_e6)`; the keeper calls `roll_protection` in the window
//! before expiry (last min(1 h, life/4)).
//!
//! 1. Estimate both IOC legs from the books without mutating anything:
//!    close the expiring leg (optional), open the same side on a later market (same asset and
//!    side), premium = opening cost - closing proceeds.
//! 2. If the premium exceeds the cap, or the new protection cannot be filled completely,
//!    emit `RollSkipped` and return Ok (no trade; the UI warns the user).
//! 3. Otherwise execute both orders through the normal matching engine, check that the open
//!    filled completely and the actual premium is within the cap, move the opt-in to the new
//!    leg, and require free cash >= 0 and maintenance E >= MM (a roll never makes an account
//!    liquidatable).
use crate::{
    args::*,
    constants::*,
    engine::{
        book,
        ctx::{MarginCtx, MarketSnap},
        fills::apply_outcome_fill,
        risk::account_risk,
    },
    error::AnkyraError,
    events::*,
    instructions::trade::execute_order,
    math::fixed::{ln_q32, sigma_sqrt_tau_q32, Digital, E9},
    state::*,
};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct RollProtection<'info> {
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump, has_one = keeper @ AnkyraError::Unauthorized)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub old_market: AccountLoader<'info, Market>,
    #[account(mut, constraint = new_market.key() != old_market.key() @ AnkyraError::WrongMarket)]
    pub new_market: AccountLoader<'info, Market>,
    // remaining_accounts: margin context (oracles + Markets of every position) + maker UserAccounts.
}

/// Read-only estimate of an IOC for `user` on `m`: (filled, cash to the user).
/// Skips the user's own resting orders and expired orders (they would be cancelled, not filled).
pub fn estimate_ioc(m: &Market, user: &Pubkey, side: u8, limit_ticks: u64, qty: u64, leg_qty: i64, now: i64) -> Result<(u64, i64)> {
    let mut tmp = OutcomePosition { qty: leg_qty, ..Default::default() };
    let (mut left, mut cash) = (qty, 0i64);
    for o in book::orders(m, 1 - side) {
        if left == 0 {
            break;
        }
        let crosses = if side == ORDER_BID { o.price_ticks <= limit_ticks } else { o.price_ticks >= limit_ticks };
        if !crosses {
            break;
        }
        if o.user == *user || o.expired(now) {
            continue;
        }
        let f = left.min(o.qty_lots);
        cash += apply_outcome_fill(&mut tmp, side == ORDER_BID, f, o.price_ticks * m.tick_e6)?.cash_e6;
        left -= f;
    }
    Ok((qty - left, cash))
}

pub fn handle_roll_protection<'info>(ctx: Context<'info, RollProtection<'info>>, args: RollArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let cfg = ctx.accounts.config.load()?;
    let ok = ctx.accounts.old_market.key();
    let nk = ctx.accounts.new_market.key();
    let uk = ctx.accounts.user.key();
    let mut mctx = MarginCtx::default();
    mctx.load_remaining(ctx.remaining_accounts, &cfg, now, &[ok, nk])?;
    let mut om = ctx.accounts.old_market.load_mut()?;
    let mut nm = ctx.accounts.new_market.load_mut()?;
    let mut u = ctx.accounts.user.load_mut()?;

    require!(!om.is_perp() && !nm.is_perp(), AnkyraError::WrongMarket);
    require!(nm.asset == om.asset && nm.side == om.side && nm.expiry_ts > om.expiry_ts, AnkyraError::WrongMarket);
    // a roll keeps the same protection (same strike, at most the old size): no cheaper swap
    require!(nm.strike_e6 == om.strike_e6, AnkyraError::WrongMarket);
    // the new leg's window below depends on the new market's creation time, which
    // the keeper chooses; on its own it doesn't stop a chain of markets listed seconds before each
    // expiry. So a leg rolls only into the same or a slower series cadence, at least one period
    // of the old series later: a daily leg rolls at most once a day, an hourly one once an hour.
    let (period_old, period_new) = (series_period_sec(om.series), series_period_sec(nm.series));
    require!(period_old > 0 && period_new >= period_old && nm.expiry_ts - om.expiry_ts >= period_old, AnkyraError::WrongMarket);
    // the new expiry must lie beyond the new leg's own roll window, so a freshly rolled leg
    // can never be rolled again in the same window (no chain of near-identical expiries)
    let new_window = ROLL_WINDOW_MAX_SEC.min((nm.expiry_ts - nm.created_ts) / 4);
    require!(nm.expiry_ts - om.expiry_ts > new_window, AnkyraError::WrongMarket);
    require!(om.status == STATUS_ACTIVE && nm.status == STATUS_ACTIVE, AnkyraError::MarketNotActive);
    let window = ROLL_WINDOW_MAX_SEC.min((om.expiry_ts - om.created_ts) / 4);
    require!(now < om.expiry_ts && now >= om.expiry_ts - window, AnkyraError::RollWindow);
    let li = u.legs.iter().position(|l| l.market == ok && l.qty != 0).ok_or(AnkyraError::RollNotAllowed)?;
    let max = u.legs[li].roll_max_premium_e6;
    require!(max > 0, AnkyraError::RollNotAllowed);
    let old_qty = u.legs[li].qty;
    let is_yes = old_qty > 0;
    let contracts = if args.contracts == 0 { old_qty.unsigned_abs() } else { args.contracts };
    require!(contracts <= old_qty.unsigned_abs(), AnkyraError::BadQty);
    // the expiring leg may not be dumped below 90% of its model value (the keeper also runs
    // the market maker, so the book alone is not a fair price)
    if args.close_price_ticks > 0 {
        let px = mctx.oracle(om.asset as usize)?;
        let ac = &cfg.assets[om.asset as usize];
        let sigma = if om.sigma_override_bps > 0 { om.sigma_override_bps } else { ac.sigma_bps };
        let sst = sigma_sqrt_tau_q32(sigma, (om.expiry_ts - px.now).max(0) as u64);
        let p_above = if sst == 0 {
            if px.price_e6 > om.strike_e6 { E9 } else { 0 }
        } else {
            Digital::new(sst).p_above_e9(ln_q32(px.price_e6) - om.ln_strike_q32, px.price_e6, om.strike_e6)
        };
        let v_yes = if om.side == SIDE_ABOVE { p_above } else { E9 - p_above };
        let v_held = if is_yes { v_yes } else { E9 - v_yes };
        let close_yes_e9 = args.close_price_ticks * om.tick_e6 * 1_000;
        let close_held_e9 = if is_yes { close_yes_e9 } else { E9.saturating_sub(close_yes_e9) };
        require!(close_held_e9 as u128 * 10 >= v_held as u128 * 9, AnkyraError::BadPrice);
    }
    let (close_side, open_side) = if is_yes { (ORDER_ASK, ORDER_BID) } else { (ORDER_BID, ORDER_ASK) };
    let new_leg_qty = u.legs.iter().find(|l| l.market == nk).map(|l| l.qty).unwrap_or(0);

    // ---- 1. estimate ----
    let (_, close_cash) = if args.close_price_ticks > 0 {
        estimate_ioc(&om, &uk, close_side, args.close_price_ticks, contracts, old_qty, now)?
    } else {
        (0, 0)
    };
    let (open_fill, open_cash) = estimate_ioc(&nm, &uk, open_side, args.open_price_ticks, contracts, new_leg_qty, now)?;
    let est_premium = -(close_cash + open_cash);
    let free_cash = u.collateral_e6 - u.locked_e6 as i64;
    let skip = if open_fill < contracts {
        Some(2u8)
    } else if est_premium > max as i64 {
        Some(1)
    } else if free_cash - est_premium < 0 {
        Some(3)
    } else {
        None
    };
    if let Some(reason) = skip {
        emit!(RollSkipped { user: uk, old_market: ok, new_market: nk, reason, est_premium_e6: est_premium, max_premium_e6: max });
        return Ok(());
    }

    // ---- 2. execute through the matching engine ----
    let coll_before = u.collateral_e6;
    let mut closed = 0u64;
    if args.close_price_ticks > 0 {
        // close exactly what is re-opened, so a roll never sells protection the user keeps
        let close = OrderArgs {
            side: close_side,
            price_ticks: args.close_price_ticks,
            qty_lots: contracts,
            order_type: ORDER_IOC,
            client_order_id: 0,
            reduce_only: true,
        };
        closed = execute_order(&cfg, ok, &mut om, uk, &mut u, close, 0, ctx.remaining_accounts, now, 0)?.filled_lots;
    }
    let open = OrderArgs { side: open_side, price_ticks: args.open_price_ticks, qty_lots: contracts, order_type: ORDER_IOC, client_order_id: 0, reduce_only: false };
    let opened = execute_order(&cfg, nk, &mut nm, uk, &mut u, open, 0, ctx.remaining_accounts, now, 0)?.filled_lots;
    require!(opened == contracts, AnkyraError::RollNotAllowed);
    let premium = coll_before - u.collateral_e6;
    require!(premium <= max as i64, AnkyraError::RollNotAllowed);

    // ---- 3. move the opt-in, safety checks ----
    if let Some(l) = u.legs.iter_mut().find(|l| l.market == nk) {
        l.roll_max_premium_e6 = max;
    }
    if let Some(l) = u.legs.iter_mut().find(|l| l.market == ok) {
        l.roll_max_premium_e6 = 0;
    }
    require!(u.collateral_e6 >= u.locked_e6 as i64, AnkyraError::InsufficientCollateral);
    mctx.put_market(MarketSnap::of(ok, &om, now))?;
    mctx.put_market(MarketSnap::of(nk, &nm, now))?;
    let has_perp = u.perps.iter().any(|p| p.base_lots != 0);
    if has_perp {
        let r = account_risk(&u, &cfg, &mctx, false, false)?;
        require!(r.equity_e6 >= r.mm_e6 as i64, AnkyraError::InsufficientMargin);
    }
    emit!(ProtectionRolled { user: uk, old_market: ok, new_market: nk, closed_contracts: closed, opened_contracts: opened, premium_e6: premium });
    Ok(())
}
