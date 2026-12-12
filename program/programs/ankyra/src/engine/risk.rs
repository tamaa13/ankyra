//! Account-level risk: equity, IM and MM over all assets of one sub-account.
//!
//! equity = collateral - locked
//!        + Σ perp uPnL at the oracle price (rounded down) - unsettled funding (rounded against)
//!        + Σ unsettled-leg credit (min(book, model) * (1 - h), from the scenario engine)
//!        + Σ settled-but-unclaimed winning legs (exact, 1 USDC per contract)
//! IM / MM = Σ over assets of the scenario engine's IM / MM (0 for assets without a perp).
use super::ctx::{MarginCtx, MarketSnap};
use crate::{
    constants::MAX_SIGMA_AGE_SEC,
    error::AnkyraError,
    math::{
        fixed::{ln_q32, sigma_sqrt_tau_q32, E9},
        margin::{asset_risk, Leg, RiskParams, MAX_LEGS as ENGINE_LEGS},
    },
    state::*,
};
use anchor_lang::prelude::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AccountRisk {
    pub equity_e6: i64,
    pub im_e6: u64,
    pub mm_e6: u64,
    /// Σ perp notional at the oracle (micro-USDC).
    pub notional_e6: u64,
}

/// Unsettled funding owed by a position (positive = the account pays), in 1e-12 USDC.
pub fn funding_owed_e12(pos: &PerpPosition, cum_funding: i64) -> i128 {
    pos.base_lots as i128 * (cum_funding as i128 - pos.funding_snapshot as i128)
}

/// Round funding against the account: payers round up, receivers round down.
pub fn funding_e6(owed_e12: i128) -> i64 {
    if owed_e12 >= 0 {
        ((owed_e12 + 999_999) / 1_000_000) as i64
    } else {
        // receives |owed| rounded down
        -((-owed_e12) / 1_000_000) as i64
    }
}

/// Unsettled socialized loss of a position (1e-12 USDC, >= 0): only its own side's index counts.
pub fn loss_owed_e12(u: &UserAccount, a: usize, cum_loss_long: i64, cum_loss_short: i64) -> i128 {
    let b = u.perps[a].base_lots;
    if b > 0 {
        b as i128 * (cum_loss_long as i128 - u.loss_snap_long[a] as i128)
    } else if b < 0 {
        (-(b as i128)) * (cum_loss_short as i128 - u.loss_snap_short[a] as i128)
    } else {
        0
    }
}

/// Perp uPnL at price p (micro-USD), rounded down.
pub fn upnl_e6(pos: &PerpPosition, price_e6: u64, lots_per_unit: u64) -> i64 {
    let v = (pos.base_lots as i128 * price_e6 as i128).div_euclid(lots_per_unit as i128);
    (v + pos.quote_e6 as i128) as i64
}

pub fn params_of(ac: &AssetConfig) -> RiskParams<'_> {
    let n = ac.grid_n as usize;
    RiskParams {
        grid_mult_e9: &ac.grid_mult_e9[..n],
        grid_ln_q32: &ac.grid_ln_q32[..n],
        strike_eps_bps: ac.strike_eps_bps as u64,
        strike_eps_up_ln_q32: ac.eps_up_ln_q32,
        strike_eps_dn_ln_q32: ac.eps_dn_ln_q32,
        buffer_bps: ac.buffer_bps as u64,
        floor_bps: ac.floor_bps as u64,
        haircut_bps: ac.haircut_bps as u64,
        lots_per_unit: ac.lots_per_unit,
    }
}

/// Per-contract book cap (1e9 units) for the held side of a leg.
fn book_cap_e9(m: &MarketSnap, is_yes: bool) -> u64 {
    // ticks * tick_e6 = micro-USDC per contract; * 1000 = 1e-9 units
    if is_yes {
        m.best_bid_ticks * m.tick_e6 * 1000
    } else if m.best_ask_ticks > 0 {
        E9.saturating_sub(m.best_ask_ticks * m.tick_e6 * 1000)
    } else {
        0
    }
}

/// Does this account carry any perp exposure (position or resting perp orders)?
pub fn has_perp_exposure(u: &UserAccount) -> bool {
    u.perps.iter().any(|p| p.base_lots != 0 || p.open_bid_lots != 0 || p.open_ask_lots != 0)
}

/// Compute equity / IM / MM.
///
/// `initial = true` (opening risk, withdrawing): resting perp orders count at their worst side,
/// and outcome credit is min(best bid for the held side, model) * (1 - h). This stops anyone
/// from extracting book-vs-model value.
///
/// `initial = false` (maintenance / liquidation): no open orders, and outcome credit is
/// model * (1 - h). A liquidation can therefore never be triggered by pulling bids from a thin
/// outcome book; the escrowed payout is valued by the oracle-driven model only.
///
/// `exclude_legs`: value the account as if it held no unsettled outcome legs (for the
/// "without protection" comparison).
pub fn account_risk(u: &UserAccount, cfg: &Config, ctx: &MarginCtx, initial: bool, exclude_legs: bool) -> Result<AccountRisk> {
    let with_open_orders = initial;
    let mut equity: i128 = u.collateral_e6 as i128 - u.locked_e6 as i128;
    let mut im: u64 = 0;
    let mut mm: u64 = 0;
    let mut notional: u64 = 0;

    // settled legs: exact value, no model, no oracle needed
    for leg in u.legs.iter().filter(|l| l.market != Pubkey::default() && l.qty != 0) {
        let m = ctx.market(&leg.market).ok_or_else(|| error!(AnkyraError::MissingMarginAccount))?;
        if m.status == STATUS_SETTLED {
            let won = (leg.qty > 0 && m.outcome == OUTCOME_YES) || (leg.qty < 0 && m.outcome == OUTCOME_NO);
            if won {
                equity += leg.qty.unsigned_abs() as i128 * CONTRACT_E6 as i128;
            }
        }
    }

    for a in 0..MAX_ASSETS {
        let pos = &u.perps[a];
        let has_perp = pos.base_lots != 0 || (with_open_orders && (pos.open_bid_lots != 0 || pos.open_ask_lots != 0));
        let has_legs = !exclude_legs
            && u.legs.iter().any(|l| {
                l.market != Pubkey::default() && l.qty != 0 && l.asset as usize == a && ctx.market(&l.market).map(|m| m.status != STATUS_SETTLED).unwrap_or(true)
            });
        if !has_perp && !has_legs && pos.quote_e6 == 0 {
            continue;
        }
        let ac = &cfg.assets[a];
        let px = ctx.oracle(a)?;

        // perp uPnL and unsettled funding
        if pos.base_lots != 0 || pos.quote_e6 != 0 {
            equity += upnl_e6(pos, px.price_e6, ac.lots_per_unit) as i128;
            if pos.base_lots != 0 {
                let mp = ctx.market(&ac.perp_market).ok_or_else(|| error!(AnkyraError::MissingMarginAccount))?;
                equity -= funding_e6(funding_owed_e12(pos, mp.cum_funding)) as i128;
                equity -= funding_e6(loss_owed_e12(u, a, mp.cum_loss_long, mp.cum_loss_short)) as i128;
            }
        }

        // unsettled legs on this asset
        let mut legs = [Leg::default(); ENGINE_LEGS];
        let mut n = 0usize;
        if has_legs && initial {
            // new risk may only rely on the model while σ is fresh; liquidation keeps the last σ
            require!(px.now - ac.sigma_updated_ts <= MAX_SIGMA_AGE_SEC, AnkyraError::SigmaStale);
        }
        if has_legs {
            for l in u.legs.iter().filter(|l| l.market != Pubkey::default() && l.qty != 0 && l.asset as usize == a) {
                let m = ctx.market(&l.market).ok_or_else(|| error!(AnkyraError::MissingMarginAccount))?;
                if m.status == STATUS_SETTLED {
                    continue;
                }
                let sigma = if m.sigma_override_bps > 0 { m.sigma_override_bps } else { ac.sigma_bps };
                let tau = (m.expiry_ts - px.now).max(0) as u64;
                legs[n] = Leg {
                    qty: l.qty,
                    is_above: m.side == SIDE_ABOVE,
                    strike_e6: m.strike_e6,
                    ln_k_q32: m.ln_strike_q32,
                    sst_q32: if tau == 0 { 0 } else { sigma_sqrt_tau_q32(sigma, tau) },
                    book_cap_e9: if initial { book_cap_e9(m, l.qty > 0) } else { E9 },
                };
                n += 1;
            }
        }

        let p = params_of(ac);
        let ln_s0 = ln_q32(px.price_e6);
        let r = asset_risk(px.price_e6, ln_s0, pos.base_lots, &legs[..n], &p);
        let mut a_im = r.im_e6;
        let mut a_mm = r.mm_e6;
        let mut a_notional = r.notional_e6;
        if with_open_orders && (pos.open_bid_lots != 0 || pos.open_ask_lots != 0) {
            for q in [
                pos.base_lots.saturating_add(pos.open_bid_lots as i64),
                pos.base_lots.saturating_sub(pos.open_ask_lots as i64),
            ] {
                if q == pos.base_lots {
                    continue;
                }
                let rq = asset_risk(px.price_e6, ln_s0, q, &legs[..n], &p);
                if rq.im_e6 > a_im {
                    a_im = rq.im_e6;
                    a_mm = rq.mm_e6;
                    a_notional = rq.notional_e6;
                }
            }
        }
        if with_open_orders && (pos.open_bid_lots != 0 || pos.open_ask_lots != 0) {
            // a resting order may fill anywhere inside the oracle band; pre-fund that
            // immediate mark-to-oracle loss: band x resting notional (rounded up)
            let band = 2 * ac.buffer_bps as u128;
            let lots = pos.open_bid_lots as u128 + pos.open_ask_lots as u128;
            let charge = (lots * px.price_e6 as u128 * band).div_ceil(ac.lots_per_unit as u128 * 10_000);
            a_im = a_im.saturating_add(charge.min(u64::MAX as u128) as u64);
        }
        equity += r.legs_credit_e6 as i128;
        im = im.saturating_add(a_im);
        mm = mm.saturating_add(a_mm);
        notional = notional.saturating_add(a_notional);
    }

    Ok(AccountRisk {
        equity_e6: equity.clamp(i64::MIN as i128, i64::MAX as i128) as i64,
        im_e6: im,
        mm_e6: mm,
        notional_e6: notional,
    })
}

/// Cash that must back resting perp orders: every resting lot at the UNPROTECTED IM rate
/// (range + buffer) plus the band, valued at the oracle. Only free cash counts: outcome-leg credit
/// and unrealized profit can evaporate before a fill, a resting order's backing must not.
pub fn order_cash_required(u: &UserAccount, cfg: &Config, ctx: &MarginCtx) -> Result<u64> {
    let mut req: u128 = 0;
    for a in 0..MAX_ASSETS {
        let p = &u.perps[a];
        let lots = p.open_bid_lots as u128 + p.open_ask_lots as u128;
        if lots == 0 {
            continue;
        }
        let ac = &cfg.assets[a];
        let px = ctx.oracle(a)?;
        let bps = ac.range_bps as u128 + ac.buffer_bps as u128 + 2 * ac.buffer_bps as u128;
        req += (lots * px.price_e6 as u128 * bps).div_ceil(ac.lots_per_unit as u128 * 10_000);
    }
    Ok(req.min(u64::MAX as u128) as u64)
}

/// Does the account pass the initial check (E >= IM with orders, free cash >= 0, resting perp
/// orders cash-backed)? Errors only on missing/invalid accounts, never on a failed check.
pub fn initial_ok(u: &UserAccount, cfg: &Config, ctx: &MarginCtx) -> Result<bool> {
    let free = u.collateral_e6 as i128 - u.locked_e6 as i128;
    if free < 0 {
        return Ok(false);
    }
    if !has_perp_exposure(u) {
        return Ok(true);
    }
    if free < order_cash_required(u, cfg, ctx)? as i128 {
        return Ok(false);
    }
    // a stale σ means the initial check cannot pass (new risk is paused), not an error here
    for a in 0..MAX_ASSETS {
        let has_legs = u.legs.iter().any(|l| l.market != Pubkey::default() && l.qty != 0 && l.asset as usize == a);
        if has_legs && (u.perps[a].base_lots != 0 || u.perps[a].open_bid_lots != 0 || u.perps[a].open_ask_lots != 0) {
            if ctx.oracle(a)?.now - cfg.assets[a].sigma_updated_ts > MAX_SIGMA_AGE_SEC {
                return Ok(false);
            }
        }
    }
    let r = account_risk(u, cfg, ctx, true, false)?;
    Ok(r.equity_e6 >= r.im_e6 as i64)
}

/// Initial-margin check after a risk-changing action: E >= IM (open orders at worst side)
/// and free cash (collateral - locked) >= 0.
pub fn require_initial(u: &UserAccount, cfg: &Config, ctx: &MarginCtx) -> Result<AccountRisk> {
    require!(u.collateral_e6 >= u.locked_e6 as i64, AnkyraError::InsufficientCollateral);
    if !has_perp_exposure(u) {
        // outcomes are fully paid: IM = 0 and leg credit >= 0, so free cash >= 0 is sufficient
        return Ok(AccountRisk { equity_e6: u.collateral_e6 - u.locked_e6 as i64, ..Default::default() });
    }
    // resting perp orders must be backed by free cash: leg credit can expire and profit can vanish
    require!(u.collateral_e6 - u.locked_e6 as i64 >= order_cash_required(u, cfg, ctx)? as i64, AnkyraError::InsufficientCollateral);
    let r = account_risk(u, cfg, ctx, true, false)?;
    require!(r.equity_e6 >= r.im_e6 as i64, AnkyraError::InsufficientMargin);
    Ok(r)
}
