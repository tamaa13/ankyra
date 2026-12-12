//! Perp-only cranks: funding (hourly, permissionless) and liquidation (permissionless).
use crate::{
    args::*,
    constants::*,
    engine::{
        book,
        ctx::{MarginCtx, MarketSnap},
        fills::{apply_perp_fill, long_lots, refresh_has_perp},
        oracle::read_asset_oracle,
        risk::{account_risk, initial_ok, require_initial},
    },
    error::AnkyraError,
    events::*,
    instructions::trade::{cancel_all_of, settle_funding},
    state::*,
};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

pub const FUNDING_INTERVAL_SEC: i64 = 3_600;
/// Max time credited by one crank (missed cranks don't accumulate unbounded funding).
pub const FUNDING_MAX_ELAPSED_SEC: i64 = 24 * 3_600;

#[derive(Accounts)]
pub struct CrankFunding<'info> {
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    /// CHECK: must equal config.assets[market.asset].oracle (the asset's PriceOracle PDA).
    pub oracle: UncheckedAccount<'info>,
}

/// Hourly funding against the oracle index:
///   premium = (book mid - oracle) / oracle   (0 if a side of the book is empty)
///   rate per hour = clamp(premium / 8, ±funding_cap_ppm)
///   cum_funding += rate * oracle_notional_per_lot * elapsed / 1h   (longs pay when > 0)
pub fn handle_crank_funding<'info>(ctx: Context<'info, CrankFunding<'info>>) -> Result<()> {
    let cfg = ctx.accounts.config.load()?;
    let mut m = ctx.accounts.market.load_mut()?;
    require!(m.is_perp(), AnkyraError::WrongMarket);
    let a = m.asset as usize;
    let clock_now = Clock::get()?.unix_timestamp;
    let px = read_asset_oracle(&cfg, a, ctx.accounts.oracle.as_ref(), clock_now)?;
    let now = px.now;
    require!(now >= m.last_funding_ts + FUNDING_INTERVAL_SEC, AnkyraError::FundingTooEarly);
    let elapsed = (now - m.last_funding_ts).min(FUNDING_MAX_ELAPSED_SEC);
    let oracle = px.price_e6 as i128;
    // mid of the LIVE book (expired orders can't fill, so they don't set funding)
    let (bb, ba) = (book::best_live_ticks(&m, ORDER_BID, clock_now), book::best_live_ticks(&m, ORDER_ASK, clock_now));
    let mid = if bb > 0 && ba > 0 { ((bb + ba) as i128 * m.tick_e6 as i128) / 2 } else { oracle };
    let premium_ppm = (mid - oracle) * 1_000_000 / oracle;
    let cap = cfg.assets[a].funding_cap_ppm as i128;
    let rate_ppm = (premium_ppm / 8).clamp(-cap, cap);
    // 1e-12 USDC per lot: (micro-USDC notional per lot) * ppm
    let delta = oracle * rate_ppm * elapsed as i128 / (m.lots_per_unit as i128 * FUNDING_INTERVAL_SEC as i128);
    m.cum_funding = (m.cum_funding as i128 + delta).clamp(i64::MIN as i128, i64::MAX as i128) as i64;
    m.last_funding_ts = now;
    m.last_funding_rate_ppm = rate_ppm as i64;
    emit!(FundingUpdated {
        market: ctx.accounts.market.key(),
        rate_ppm: rate_ppm as i64,
        cum_funding: m.cum_funding,
        oracle_e6: px.price_e6,
        mid_e6: mid as u64,
        ts: now,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Liquidate<'info> {
    /// Owner of the liquidator sub-account.
    pub liquidator_owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, constraint = liquidator.load()?.owner == liquidator_owner.key() @ AnkyraError::Unauthorized)]
    pub liquidator: AccountLoader<'info, UserAccount>,
    #[account(mut, constraint = target.key() != liquidator.key() @ AnkyraError::InvalidParams)]
    pub target: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub perp_market: AccountLoader<'info, Market>,
    // remaining_accounts: margin context for target and liquidator (oracles + Markets); the other
    // perp Market must be passed WRITABLE if the target has resting orders there.
}

/// Target E < MM (maintenance, no open orders):
/// 1. cancel the target's resting orders on EVERY perp market (an order must never outlive
///    the margin that backed it);
/// 2. transfer up to `max_lots` of this perp to the liquidator at the oracle price (rounded
///    against the target);
/// 3. liq fee (liq_fee_bps of notional) paid ONLY out of the target's remaining equity: half to
///    the liquidator, half to the fee pool; nothing for a bankrupt target (it would be paid by insurance);
/// 4. record the realized loss per asset (weights for resolve_bankruptcy). No deficit is
///    covered here: once the account holds no perp and no resting perp order, anyone calls
///    `resolve_bankruptcy` (the bad-debt waterfall). Outcome legs stay with the target.
pub fn handle_liquidate<'info>(ctx: Context<'info, Liquidate<'info>>, max_lots: u64) -> Result<()> {
    require!(max_lots > 0, AnkyraError::BadQty);
    let clock_now = Clock::get()?.unix_timestamp;
    let pk = ctx.accounts.perp_market.key();
    let tk = ctx.accounts.target.key();
    let lk = ctx.accounts.liquidator.key();
    let cfg = ctx.accounts.config.load()?;
    let mut mctx = MarginCtx::default();
    mctx.load_remaining(ctx.remaining_accounts, &cfg, clock_now, &[pk])?;
    let mut mp = ctx.accounts.perp_market.load_mut()?;
    require!(mp.is_perp(), AnkyraError::WrongMarket);
    let a = mp.asset as usize;
    let mut t = ctx.accounts.target.load_mut()?;
    let mut l = ctx.accounts.liquidator.load_mut()?;

    // 1. cancel the target's orders on this and every other perp market
    cancel_all_of(&mut mp, &pk, &mut t, &tk, CANCEL_FORCED)?;
    for b in 0..MAX_ASSETS {
        if b == a || (t.perps[b].open_bid_lots == 0 && t.perps[b].open_ask_lots == 0) {
            continue;
        }
        let other_key = cfg.assets[b].perp_market;
        let info = ctx.remaining_accounts.iter().find(|ai| ai.key() == other_key).ok_or(AnkyraError::MissingMarginAccount)?;
        require!(info.is_writable, AnkyraError::MissingMarginAccount);
        let loader = AccountLoader::<Market>::try_from(info)?;
        let mut om = loader.load_mut()?;
        cancel_all_of(&mut om, &other_key, &mut t, &tk, CANCEL_FORCED)?;
        mctx.put_market(MarketSnap::of(other_key, &om, clock_now))?;
    }
    settle_funding(&mut t, a, mp.cum_funding, mp.cum_loss_long, mp.cum_loss_short);
    settle_funding(&mut l, a, mp.cum_funding, mp.cum_loss_long, mp.cum_loss_short);
    mctx.put_market(MarketSnap::of(pk, &mp, clock_now))?;

    let before = account_risk(&t, &cfg, &mctx, false, false)?;
    require!(before.equity_e6 < before.mm_e6 as i64, AnkyraError::NotLiquidatable);
    let base = t.perps[a].base_lots;
    require!(base != 0, AnkyraError::NotLiquidatable);
    let lots = max_lots.min(base.unsigned_abs());
    let px = mctx.oracle(a)?;
    let lpu = mp.lots_per_unit as u128;
    let raw = lots as u128 * px.price_e6 as u128;
    // 2. target long sells (gets floor), target short buys (pays ceil)
    let notional = if base > 0 { raw / lpu } else { raw.div_ceil(lpu) } as u64;
    let (tb, lb) = (t.perps[a].base_lots, l.perps[a].base_lots);
    let realized = {
        let tr: &mut UserAccount = &mut t;
        let r = apply_perp_fill(&mut tr.perps[a], &mut tr.collateral_e6, base < 0, lots, notional)?;
        let lr: &mut UserAccount = &mut l;
        apply_perp_fill(&mut lr.perps[a], &mut lr.collateral_e6, base > 0, lots, notional)?;
        r
    };
    let oi = mp.open_interest_lots as i128 + long_lots(t.perps[a].base_lots) as i128 - long_lots(tb) as i128
        + long_lots(l.perps[a].base_lots) as i128
        - long_lots(lb) as i128;
    mp.open_interest_lots = oi.max(0) as u64;
    refresh_has_perp(&mut t);
    refresh_has_perp(&mut l);

    // 3. fee only out of the target's remaining equity
    let fee = (notional as u128 * cfg.liq_fee_bps as u128).div_ceil(10_000) as u64;
    let half = fee / 2;
    mctx.put_market(MarketSnap::of(pk, &mp, clock_now))?;
    let pre_fee = account_risk(&t, &cfg, &mctx, false, false)?;
    let (to_liq, to_pool) = if pre_fee.equity_e6 >= fee as i64 { (half, fee - half) } else { ((pre_fee.equity_e6.max(0) as u64).min(half), 0) };
    t.collateral_e6 -= (to_liq + to_pool) as i64;
    l.collateral_e6 += to_liq as i64;
    mp.fees_e6 = mp.fees_e6.saturating_add(to_pool);

    // 4. per-asset loss weights for the bad-debt waterfall
    let loss = (-realized).max(0) as u64 + to_liq + to_pool;
    t.liq_loss_e6[a] = t.liq_loss_e6[a].saturating_add(loss);
    t.liq_side[a] = if base > 0 { 1 } else { 2 };

    // the liquidator must stay above initial margin with the new position
    mctx.put_market(MarketSnap::of(pk, &mp, clock_now))?;
    require_initial(&l, &cfg, &mctx)?;
    emit!(Liquidated {
        user: tk,
        liquidator: lk,
        asset: a as u8,
        lots: if base > 0 { lots as i64 } else { -(lots as i64) },
        price_e6: px.price_e6,
        equity_before_e6: before.equity_e6,
        mm_e6: before.mm_e6,
        insurance_used_e6: 0,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ResolveBankruptcy<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut)]
    pub target: AccountLoader<'info, UserAccount>,
    #[account(mut, constraint = sol_perp_market.key() == config.load()?.assets[0].perp_market @ AnkyraError::WrongMarket)]
    pub sol_perp_market: AccountLoader<'info, Market>,
    #[account(mut, constraint = btc_perp_market.key() == config.load()?.assets[1].perp_market @ AnkyraError::WrongMarket)]
    pub btc_perp_market: AccountLoader<'info, Market>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, seeds = [INSURANCE_SEED], bump)]
    pub insurance: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

/// Permissionless bad-debt waterfall for an account that holds no perp and no resting perp order
/// and whose cash is short of its reservations (deficit = locked - collateral):
/// 1. its own collateral (already applied by liquidation);
/// 2. the insurance fund;
/// 3. socialized loss on each asset's side opposite the liquidated position, in proportion to
///    the loss each asset's liquidations realized (never routed to an unrelated market);
/// 4. Config.bad_debt_e6 (no loss weights, or no opposite open interest). The covered amount
///    becomes UserAccount.debt_e6, repaid first from later claims, so a bailout never enriches it.
pub fn handle_resolve_bankruptcy(ctx: Context<ResolveBankruptcy>) -> Result<()> {
    let tk = ctx.accounts.target.key();
    let (cover, bump, socialized, bad_debt) = {
        let cfg = ctx.accounts.config.load()?;
        let mut t = ctx.accounts.target.load_mut()?;
        require!(t.perps.iter().all(|p| p.base_lots == 0 && p.open_bid_lots == 0 && p.open_ask_lots == 0), AnkyraError::StillHasPositions);
        let deficit = t.locked_e6 as i128 - t.collateral_e6 as i128;
        require!(deficit > 0, AnkyraError::NotBankrupt);
        let deficit = deficit as u64;
        let cover = deficit.min(ctx.accounts.insurance.amount);
        let rest = deficit - cover;
        let mut socialized = [0u64; 2];
        let mut bad_debt = 0u64;
        let weights = t.liq_loss_e6;
        let w_total: u128 = weights.iter().map(|w| *w as u128).sum();
        if rest > 0 {
            if w_total == 0 {
                bad_debt = rest;
            } else {
                let mut assigned = 0u64;
                for a in 0..MAX_ASSETS {
                    let share = if a == MAX_ASSETS - 1 { rest - assigned } else { (rest as u128 * weights[a] as u128 / w_total) as u64 };
                    assigned += share;
                    if share == 0 {
                        continue;
                    }
                    let mut m = if a == 0 { ctx.accounts.sol_perp_market.load_mut()? } else { ctx.accounts.btc_perp_market.load_mut()? };
                    let oi = m.open_interest_lots;
                    if oi == 0 || t.liq_side[a] == 0 {
                        bad_debt += share;
                        continue;
                    }
                    let per_lot = ((share as u128 * 1_000_000).div_ceil(oi as u128)).min(i64::MAX as u128) as i64;
                    let paying_side = if t.liq_side[a] == 1 { 1u8 } else { 0u8 }; // bankrupt long -> shorts pay
                    if paying_side == 1 {
                        m.cum_loss_short = m.cum_loss_short.saturating_add(per_lot);
                    } else {
                        m.cum_loss_long = m.cum_loss_long.saturating_add(per_lot);
                    }
                    t.loss_snap_long[a] = m.cum_loss_long;
                    t.loss_snap_short[a] = m.cum_loss_short;
                    socialized[a] = share;
                    let mk = if a == 0 { ctx.accounts.sol_perp_market.key() } else { ctx.accounts.btc_perp_market.key() };
                    emit!(SocializedLoss { market: mk, bankrupt: tk, paying_side, amount_e6: share, per_lot_e12: per_lot, open_interest_lots: oi });
                }
            }
        }
        // the account is made whole up to its reservations; the covered amount is its debt
        t.collateral_e6 += deficit as i64;
        t.debt_e6 = t.debt_e6.saturating_add(deficit);
        t.liq_loss_e6 = [0; 2];
        t.liq_side = [0; 2];
        emit!(BankruptcyResolved { user: tk, deficit_e6: deficit, insurance_e6: cover, socialized_e6: socialized, bad_debt_e6: bad_debt, debt_after_e6: t.debt_e6 });
        (cover, cfg.bump, socialized, bad_debt)
    };
    {
        let mut c = ctx.accounts.config.load_mut()?;
        c.total_insurance_paid_e6 = c.total_insurance_paid_e6.saturating_add(cover);
        c.total_socialized_e6 = c.total_socialized_e6.saturating_add(socialized[0] + socialized[1]);
        c.bad_debt_e6 = c.bad_debt_e6.saturating_add(bad_debt);
    }
    if cover > 0 {
        let seeds: &[&[u8]] = &[CONFIG_SEED, &[bump]];
        token::transfer(
            CpiContext::new_with_signer(
                token::ID,
                Transfer {
                    from: ctx.accounts.insurance.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            cover,
        )?;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct CancelUnbacked<'info> {
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut)]
    pub target: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    // remaining_accounts: the target's margin context (oracles + Markets of its positions)
}

/// Permissionless: if an account fails the initial check with its orders counted (equity
/// below IM, negative free cash, or resting perp orders not backed by cash), anyone may cancel
/// its resting orders on `market`. Healthy accounts are refused with AccountHealthy.
pub fn handle_cancel_unbacked<'info>(ctx: Context<'info, CancelUnbacked<'info>>) -> Result<()> {
    let clock_now = Clock::get()?.unix_timestamp;
    let cfg = ctx.accounts.config.load()?;
    let mk = ctx.accounts.market.key();
    let tk = ctx.accounts.target.key();
    let mut mctx = MarginCtx::default();
    mctx.load_remaining(ctx.remaining_accounts, &cfg, clock_now, &[mk])?;
    let mut m = ctx.accounts.market.load_mut()?;
    let mut t = ctx.accounts.target.load_mut()?;
    mctx.put_market(MarketSnap::of(mk, &m, clock_now))?;
    require!(!initial_ok(&t, &cfg, &mctx)?, AnkyraError::AccountHealthy);
    cancel_all_of(&mut m, &mk, &mut t, &tk, CANCEL_FORCED)
}
