//! Order entry: place_order, place_orders (batch), cancel_order, cancel_all, place_protected.
//!
//! Matching is price-time priority against the opposite side of the Market's book. Makers'
//! UserAccounts must be passed (writable) in remaining_accounts; if one is missing, an IOC
//! order stops matching there and a Limit order fails (it cannot rest crossing).
//! Self-trade: the resting order is cancelled. Expired resting orders (v0.5 `expires_at`) and
//! perp orders outside the oracle band are cancelled when met, never filled.
//! Maker margin is not re-checked at fill
//! (perp orders were margined at their worst side when placed; outcome orders reserved
//! their worst-case cash).
use crate::{
    args::*,
    constants::*,
    engine::{
        book,
        ctx::{MarginCtx, MarketSnap},
        fills::*,
        risk::{account_risk, funding_e6, funding_owed_e12, initial_ok, loss_owed_e12, require_initial},
    },
    error::AnkyraError,
    events::*,
    math::margin::{MAX_LEG_QTY, MAX_PERP_LOTS},
    state::*,
};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct PlaceOrder<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    // remaining_accounts: margin context (oracles + Markets of every position) and the
    // UserAccounts of makers this order may cross.
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ExecResult {
    pub filled_lots: u64,
    pub rested_lots: u64,
    pub order_id: u64,
    /// The perp position only moved toward zero and nothing rested.
    pub perp_reduce_only: bool,
}

/// Settle a perp position's funding and socialized loss into collateral (both rounded against
/// the account), then move every snapshot to the market's current indices.
pub fn settle_funding(u: &mut UserAccount, asset: usize, cum: i64, cum_loss_long: i64, cum_loss_short: i64) {
    let owed = funding_e6(funding_owed_e12(&u.perps[asset], cum));
    u.collateral_e6 -= owed;
    u.perps[asset].funding_snapshot = cum;
    let loss = funding_e6(loss_owed_e12(u, asset, cum_loss_long, cum_loss_short));
    u.collateral_e6 -= loss;
    u.loss_snap_long[asset] = cum_loss_long;
    u.loss_snap_short[asset] = cum_loss_short;
}

/// Validate, match and (optionally) rest one order. `u` is the taker, already borrowed.
pub fn execute_order<'info>(
    cfg: &Config,
    market_key: Pubkey,
    m: &mut Market,
    user_key: Pubkey,
    u: &mut UserAccount,
    args: OrderArgs,
    expires_at: u32,
    remaining: &'info [AccountInfo<'info>],
    now: i64,
    oracle_e6: u64,
) -> Result<ExecResult> {
    require!(m.status == STATUS_ACTIVE, AnkyraError::MarketNotActive);
    // v0.5 time in force: an order (resting or IOC) that lands at or after its expiry is refused
    require!(expires_at == 0 || now < expires_at as i64, AnkyraError::OrderExpired);
    require!(args.side <= ORDER_ASK && args.order_type <= ORDER_POST_ONLY, AnkyraError::InvalidParams);
    require!(args.qty_lots > 0 && args.qty_lots <= u32::MAX as u64, AnkyraError::BadQty);
    require!(!args.reduce_only || args.order_type == ORDER_IOC, AnkyraError::InvalidParams);
    let is_perp = m.is_perp();
    let a = m.asset as usize;
    let mut qty = args.qty_lots;
    let mut leg_i = usize::MAX;
    let base_before = u.perps[a].base_lots;

    let band = perp_band_bps(cfg, a);
    if is_perp {
        require!(args.price_ticks > 0 && args.price_ticks <= u32::MAX as u64, AnkyraError::BadPrice);
        // perp orders must be priced within the band around the oracle, or one fill could drain
        require!(in_band(args.price_ticks * m.tick_e6, oracle_e6, band), AnkyraError::BadPrice);
        settle_funding(u, a, m.cum_funding, m.cum_loss_long, m.cum_loss_short);
        if args.reduce_only {
            let b = u.perps[a].base_lots;
            let reducing = (b > 0 && args.side == ORDER_ASK) || (b < 0 && args.side == ORDER_BID);
            require!(reducing, AnkyraError::ReduceOnlyViolation);
            qty = qty.min(b.unsigned_abs());
        }
        // A. position cap: worst case (position + every resting order + this one) stays inside
        // the margin engine's exact range (MAX_PERP_LOTS)
        let p = &u.perps[a];
        let worst = p.base_lots.unsigned_abs() as u128 + p.open_bid_lots as u128 + p.open_ask_lots as u128 + qty as u128;
        require!(worst <= MAX_PERP_LOTS as u128, AnkyraError::BadQty);
    } else {
        require!(args.price_ticks >= 1 && args.price_ticks <= OUTCOME_MAX_TICKS, AnkyraError::BadPrice);
        require!(now < m.expiry_ts, AnkyraError::MarketExpired);
        leg_i = leg_slot(u, &market_key, m)?;
        if args.reduce_only {
            let q = u.legs[leg_i].qty;
            let reducing = (q > 0 && args.side == ORDER_ASK) || (q < 0 && args.side == ORDER_BID);
            require!(reducing, AnkyraError::ReduceOnlyViolation);
            qty = qty.min(q.unsigned_abs());
        }
        let l = &u.legs[leg_i];
        let worst = l.qty.unsigned_abs() as u128 + l.open_bid_lots as u128 + l.open_ask_lots as u128 + qty as u128;
        require!(worst <= MAX_LEG_QTY as u128, AnkyraError::BadQty);
    }
    if args.order_type == ORDER_POST_ONLY {
        require!(!book::crosses(m, args.side, args.price_ticks, now), AnkyraError::PostOnlyWouldCross);
    }

    let taker_buys = args.side == ORDER_BID;
    let opp = 1 - args.side;
    let mut remaining_qty = qty;
    let mut filled = 0u64;
    // `idx` walks past expired orders whose owner isn't passed (they can't fill and can't be
    // cleaned without the owner's account); every order before idx is such a dead order
    let mut idx = 0usize;
    while remaining_qty > 0 && idx < book::side_len(m, opp) {
        let best = if opp == ORDER_BID { m.bids[idx] } else { m.asks[idx] };
        let crosses = if taker_buys { best.price_ticks <= args.price_ticks } else { best.price_ticks >= args.price_ticks };
        if !crosses {
            break;
        }
        if best.user == user_key {
            // self-trade: cancel the resting order
            let o = book::remove(m, opp, idx);
            // don't free the taker's leg slot mid-match: it is still in use below
            release_order(u, m, &market_key, opp, &o, false)?;
            let reason = if o.expired(now) { CANCEL_EXPIRED } else { CANCEL_SELF_TRADE };
            emit_cancel(&market_key, &o, reason);
            continue;
        }
        let expired = best.expired(now);
        let maker_info = match remaining.iter().find(|ai| ai.key() == best.user) {
            Some(ai) if ai.is_writable => ai,
            // a dead order whose owner isn't passed (writable): step past it, it can't fill
            _ if expired => {
                idx += 1;
                continue;
            }
            None if args.order_type == ORDER_IOC => break,
            _ => return err!(AnkyraError::MakerAccountMissing),
        };
        if expired || (is_perp && !in_band(best.price_ticks * m.tick_e6, oracle_e6, band)) {
            // an expired order, and a perp order the oracle has moved away from, is
            // cancelled with its reservation released, never filled
            let loader = AccountLoader::<UserAccount>::try_from(maker_info)?;
            let mut mk = loader.load_mut()?;
            let o = book::remove(m, opp, idx);
            release_order(&mut mk, m, &market_key, opp, &o, true)?;
            emit_cancel(&market_key, &o, if expired { CANCEL_EXPIRED } else { CANCEL_OUT_OF_BAND });
            continue;
        }
        let fill = remaining_qty.min(best.qty_lots);
        let mut taker_fee = 0u64;
        {
            let loader = AccountLoader::<UserAccount>::try_from(maker_info)?;
            let mut mk_ref = loader.load_mut()?;
            let mk: &mut UserAccount = &mut mk_ref;
            if is_perp {
                let notional = perp_notional(fill, best.price_ticks, m.tick_e6, m.lots_per_unit)?;
                settle_funding(mk, a, m.cum_funding, m.cum_loss_long, m.cum_loss_short);
                let (mb, tb) = (mk.perps[a].base_lots, u.perps[a].base_lots);
                apply_perp_fill(&mut mk.perps[a], &mut mk.collateral_e6, !taker_buys, fill, notional)?;
                apply_perp_fill(&mut u.perps[a], &mut u.collateral_e6, taker_buys, fill, notional)?;
                if opp == ORDER_BID {
                    mk.perps[a].open_bid_lots -= fill;
                } else {
                    mk.perps[a].open_ask_lots -= fill;
                }
                let oi = m.open_interest_lots as i128 + long_lots(mk.perps[a].base_lots) as i128 - long_lots(mb) as i128
                    + long_lots(u.perps[a].base_lots) as i128
                    - long_lots(tb) as i128;
                m.open_interest_lots = oi.max(0) as u64;
                taker_fee = (notional as u128 * cfg.taker_fee_bps as u128).div_ceil(10_000) as u64;
                u.collateral_e6 -= taker_fee as i64;
                m.fees_e6 = m.fees_e6.saturating_add(taker_fee);
                refresh_has_perp(mk);
            } else {
                let price_e6 = best.price_ticks * m.tick_e6;
                let mi = mk.legs.iter().position(|l| l.market == market_key).ok_or(AnkyraError::OrderNotFound)?;
                mk.locked_e6 -= outcome_reserve_e6(opp, fill, price_e6);
                let fm = apply_outcome_fill(&mut mk.legs[mi], !taker_buys, fill, price_e6)?;
                mk.collateral_e6 += fm.cash_e6;
                if opp == ORDER_BID {
                    mk.legs[mi].open_bid_lots -= fill;
                } else {
                    mk.legs[mi].open_ask_lots -= fill;
                }
                let ft = apply_outcome_fill(&mut u.legs[leg_i], taker_buys, fill, price_e6)?;
                u.collateral_e6 += ft.cash_e6;
                // escrow receives what the two sides paid in net; pairs move by d_yes == d_no
                debug_assert_eq!(fm.d_yes + ft.d_yes, fm.d_no + ft.d_no);
                let escrow = m.escrow_e6 as i64 - (fm.cash_e6 + ft.cash_e6);
                require!(escrow >= 0, AnkyraError::MathOverflow);
                m.escrow_e6 = escrow as u64;
                m.open_pairs = (m.open_pairs as i64 + fm.d_yes + ft.d_yes) as u64;
                maybe_free_leg(mk, mi, m);
            }
        }
        // book: shrink or remove the maker order
        if fill == best.qty_lots {
            book::remove(m, opp, idx);
        } else if opp == ORDER_BID {
            m.bids[idx].qty_lots -= fill;
        } else {
            m.asks[idx].qty_lots -= fill;
        }
        m.total_volume_lots = m.total_volume_lots.saturating_add(fill);
        emit!(Fill {
            market: market_key,
            maker: best.user,
            taker: user_key,
            maker_order_id: best.order_id as u64,
            maker_client_order_id: best.client_order_id,
            price_ticks: best.price_ticks,
            qty_lots: fill,
            taker_side: args.side,
            taker_fee_e6: taker_fee,
        });
        remaining_qty -= fill;
        filled += fill;
    }

    let mut res = ExecResult { filled_lots: filled, ..Default::default() };
    if remaining_qty > 0 && args.order_type != ORDER_IOC {
        if book::side_len(m, args.side) == BOOK_SIDE {
            evict_worst(m, &market_key, args.side, args.price_ticks, user_key, u, remaining, now)?;
        }
        // ids wrap within 1..=u32::MAX (the u64 sequence keeps counting), so the
        // id space never runs out; ids are per-market labels, not a priority
        let seq = m.next_order_id.max(1);
        m.next_order_id = seq + 1;
        let order_id = ((seq - 1) % u32::MAX as u64 + 1) as u32;
        book::insert(m, args.side, Order { user: user_key, order_id, expires_at, client_order_id: args.client_order_id, price_ticks: args.price_ticks, qty_lots: remaining_qty })?;
        if is_perp {
            if args.side == ORDER_BID {
                u.perps[a].open_bid_lots += remaining_qty;
            } else {
                u.perps[a].open_ask_lots += remaining_qty;
            }
        } else {
            let price_e6 = args.price_ticks * m.tick_e6;
            u.locked_e6 += outcome_reserve_e6(args.side, remaining_qty, price_e6);
            if args.side == ORDER_BID {
                u.legs[leg_i].open_bid_lots += remaining_qty;
            } else {
                u.legs[leg_i].open_ask_lots += remaining_qty;
            }
        }
        emit!(OrderPlaced { market: market_key, user: user_key, order_id: order_id as u64, client_order_id: args.client_order_id, side: args.side, price_ticks: args.price_ticks, qty_lots: remaining_qty, expires_at: expires_at as i64 });
        res.rested_lots = remaining_qty;
        res.order_id = order_id as u64;
    }
    if is_perp {
        refresh_has_perp(u);
        let after = u.perps[a].base_lots;
        res.perp_reduce_only = res.rested_lots == 0 && after.unsigned_abs() <= base_before.unsigned_abs() && (after == 0 || (after > 0) == (base_before > 0));
    } else {
        maybe_free_leg(u, leg_i, m);
    }
    Ok(res)
}

/// Book side full: if the new order is strictly better priced than the worst resting order,
/// cancel that worst order (releasing its owner's reservation) to make room. The owner's
/// UserAccount must be in remaining_accounts (writable), or be the taker; otherwise BookFull.
/// This stops 64 cheap far-away orders from locking a market maker out of the book.
fn evict_worst<'info>(
    m: &mut Market,
    market_key: &Pubkey,
    side: u8,
    price_ticks: u64,
    user_key: Pubkey,
    u: &mut UserAccount,
    remaining: &'info [AccountInfo<'info>],
    now: i64,
) -> Result<()> {
    let idx = BOOK_SIDE - 1;
    let worst = if side == ORDER_BID { m.bids[idx] } else { m.asks[idx] };
    let better = if side == ORDER_BID { price_ticks > worst.price_ticks } else { price_ticks < worst.price_ticks };
    require!(better, AnkyraError::BookFull);
    if worst.user == user_key {
        book::remove(m, side, idx);
        release_order(u, m, market_key, side, &worst, false)?;
    } else {
        let info = remaining.iter().find(|ai| ai.key() == worst.user).ok_or(AnkyraError::BookFull)?;
        require!(info.is_writable, AnkyraError::BookFull);
        let loader = AccountLoader::<UserAccount>::try_from(info)?;
        let mut owner = loader.load_mut()?;
        book::remove(m, side, idx);
        release_order(&mut owner, m, market_key, side, &worst, true)?;
    }
    emit_cancel(market_key, &worst, if worst.expired(now) { CANCEL_EXPIRED } else { CANCEL_EVICTED });
    Ok(())
}

pub fn emit_cancel(market_key: &Pubkey, o: &Order, reason: u8) {
    emit!(OrderCancelled { market: *market_key, user: o.user, order_id: o.order_id as u64, client_order_id: o.client_order_id, remaining_lots: o.qty_lots, reason });
}

/// Perp price band around the oracle (bps): twice the asset's IM buffer (SOL 5%, BTC 2.5%).
pub fn perp_band_bps(cfg: &Config, asset: usize) -> u64 {
    2 * cfg.assets[asset].buffer_bps as u64
}

/// |price - oracle| <= band. Exact integer comparison.
pub fn in_band(price_e6: u64, oracle_e6: u64, band_bps: u64) -> bool {
    let p = price_e6 as u128 * 10_000;
    let s = oracle_e6 as u128;
    p >= s * (10_000 - band_bps as u128) && p <= s * (10_000 + band_bps as u128)
}

/// Release what a resting order reserved (its owner is `u`). `free_slot`: free the outcome leg
/// slot if it is now flat with no orders (false while that slot is still being used).
pub fn release_order(u: &mut UserAccount, m: &mut Market, market_key: &Pubkey, side: u8, o: &Order, free_slot: bool) -> Result<()> {
    if m.is_perp() {
        let p = &mut u.perps[m.asset as usize];
        if side == ORDER_BID {
            p.open_bid_lots = p.open_bid_lots.saturating_sub(o.qty_lots);
        } else {
            p.open_ask_lots = p.open_ask_lots.saturating_sub(o.qty_lots);
        }
    } else {
        u.locked_e6 = u.locked_e6.saturating_sub(outcome_reserve_e6(side, o.qty_lots, o.price_ticks * m.tick_e6));
        if let Some(i) = u.legs.iter().position(|l| l.market == *market_key) {
            if side == ORDER_BID {
                u.legs[i].open_bid_lots = u.legs[i].open_bid_lots.saturating_sub(o.qty_lots);
            } else {
                u.legs[i].open_ask_lots = u.legs[i].open_ask_lots.saturating_sub(o.qty_lots);
            }
            if free_slot {
                maybe_free_leg(u, i, m);
            }
        }
    }
    Ok(())
}

fn place_impl<'info>(ctx: Context<'info, PlaceOrder<'info>>, orders: &[OrderArgs], expires_at: u32) -> Result<()> {
    let clock_now = Clock::get()?.unix_timestamp;
    let cfg = ctx.accounts.config.load()?;
    let market_key = ctx.accounts.market.key();
    let user_key = ctx.accounts.user.key();
    let mut mctx = MarginCtx::default();
    mctx.load_remaining(ctx.remaining_accounts, &cfg, clock_now, &[market_key])?;
    let mut m = ctx.accounts.market.load_mut()?;
    let mut u = ctx.accounts.user.load_mut()?;
    let now = clock_now;
    let oracle_e6 = if m.is_perp() { mctx.oracle(m.asset as usize)?.price_e6 } else { 0 };
    // maintenance health before the orders, for the reduce-only path below
    let before = if m.is_perp() && u.perps.iter().any(|p| p.base_lots != 0) {
        mctx.put_market(MarketSnap::of(market_key, &m, now))?;
        Some(account_risk(&u, &cfg, &mctx, false, false)?)
    } else {
        None
    };
    let mut all_reduce = true;
    for o in orders {
        let r = execute_order(&cfg, market_key, &mut m, user_key, &mut u, *o, expires_at, ctx.remaining_accounts, now, oracle_e6)?;
        all_reduce &= r.perp_reduce_only;
    }
    mctx.put_market(MarketSnap::of(market_key, &m, now))?;
    if all_reduce {
        // Reducing perp risk is allowed below IM, but it must not move value out of an
        // under-margined account (e.g. dumping a position to a sibling at the band edge):
        // free cash >= 0, and unless the account now passes the initial check, equity stays >= 0
        // and maintenance health E - MM does not get worse.
        require!(u.collateral_e6 >= u.locked_e6 as i64, AnkyraError::InsufficientCollateral);
        if let Some(b) = before {
            if !initial_ok(&u, &cfg, &mctx)? {
                let after = account_risk(&u, &cfg, &mctx, false, false)?;
                let health_before = b.equity_e6 as i128 - b.mm_e6 as i128;
                let health_after = after.equity_e6 as i128 - after.mm_e6 as i128;
                require!(after.equity_e6 >= 0 && health_after >= health_before, AnkyraError::InsufficientMargin);
            }
        }
    } else {
        require_initial(&u, &cfg, &mctx)?;
    }
    Ok(())
}

pub fn handle_place_order<'info>(ctx: Context<'info, PlaceOrder<'info>>, args: OrderArgs) -> Result<()> {
    place_impl(ctx, &[args], 0)
}

/// Batch for market makers: up to MAX_BATCH_ORDERS orders on one market, one margin check.
pub fn handle_place_orders<'info>(ctx: Context<'info, PlaceOrder<'info>>, orders: Vec<OrderArgs>) -> Result<()> {
    require!(!orders.is_empty() && orders.len() <= MAX_BATCH_ORDERS as usize, AnkyraError::TooManyOrders);
    place_impl(ctx, &orders, 0)
}

/// v0.5 time in force: like `place_orders`, but every order of the batch expires at
/// `expires_at` (unix s). The batch is refused if it lands at or after `expires_at`; a resting
/// order can fill only while clock < `expires_at`, and is cancelled (reservation released,
/// OrderCancelled reason 3) when the matcher or `prune_expired` meets it afterwards.
/// A separate instruction so the `OrderArgs` layout of `place_order(s)` stays unchanged.
pub fn handle_place_orders_with_expiry<'info>(ctx: Context<'info, PlaceOrder<'info>>, orders: Vec<OrderArgs>, expires_at: i64) -> Result<()> {
    require!(!orders.is_empty() && orders.len() <= MAX_BATCH_ORDERS as usize, AnkyraError::TooManyOrders);
    require!(expires_at > 0 && expires_at <= u32::MAX as i64, AnkyraError::InvalidParams);
    place_impl(ctx, &orders, expires_at as u32)
}

#[derive(Accounts)]
pub struct CancelOrder<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
}

/// Cancel by order_id, or by client_order_id when order_id == 0. Allowed in any market status.
pub fn handle_cancel_order(ctx: Context<CancelOrder>, order_id: u64, client_order_id: u64) -> Result<()> {
    let market_key = ctx.accounts.market.key();
    let user_key = ctx.accounts.user.key();
    let mut m = ctx.accounts.market.load_mut()?;
    let mut u = ctx.accounts.user.load_mut()?;
    let now = Clock::get()?.unix_timestamp;
    let (side, i) = book::find(&m, &user_key, order_id, client_order_id, now).ok_or(AnkyraError::OrderNotFound)?;
    let o = book::remove(&mut m, side, i);
    release_order(&mut u, &mut m, &market_key, side, &o, true)?;
    emit_cancel(&market_key, &o, CANCEL_BY_OWNER);
    Ok(())
}

/// Cancel all of this sub-account's orders on one market.
pub fn handle_cancel_all(ctx: Context<CancelOrder>) -> Result<()> {
    let market_key = ctx.accounts.market.key();
    let user_key = ctx.accounts.user.key();
    let mut m = ctx.accounts.market.load_mut()?;
    let mut u = ctx.accounts.user.load_mut()?;
    cancel_all_of(&mut m, &market_key, &mut u, &user_key, CANCEL_BY_OWNER)
}

pub fn cancel_all_of(m: &mut Market, market_key: &Pubkey, u: &mut UserAccount, user_key: &Pubkey, reason: u8) -> Result<()> {
    for side in [ORDER_BID, ORDER_ASK] {
        let mut i = book::side_len(m, side);
        while i > 0 {
            i -= 1;
            let o = if side == ORDER_BID { m.bids[i] } else { m.asks[i] };
            if o.user == *user_key {
                book::remove(m, side, i);
                release_order(u, m, market_key, side, &o, true)?;
                emit_cancel(market_key, &o, reason);
            }
        }
    }
    Ok(())
}

#[derive(Accounts)]
pub struct PruneExpired<'info> {
    #[account(mut)]
    pub market: AccountLoader<'info, Market>,
    // remaining_accounts: the UserAccounts (writable) of the expired orders' owners.
}

/// v0.5, permissionless: cancel every expired order on this market whose owner's UserAccount is
/// passed (writable), releasing its reservation. Orders whose owner is not passed are skipped.
/// Expired orders can never fill; this only cleans the book (and lets empty markets close).
pub fn handle_prune_expired<'info>(ctx: Context<'info, PruneExpired<'info>>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let market_key = ctx.accounts.market.key();
    let mut m = ctx.accounts.market.load_mut()?;
    let mut pruned = 0u32;
    for side in [ORDER_BID, ORDER_ASK] {
        let mut i = book::side_len(&m, side);
        while i > 0 {
            i -= 1;
            let o = if side == ORDER_BID { m.bids[i] } else { m.asks[i] };
            if !o.expired(now) {
                continue;
            }
            let Some(info) = ctx.remaining_accounts.iter().find(|ai| ai.key() == o.user && ai.is_writable) else {
                continue;
            };
            let loader = AccountLoader::<UserAccount>::try_from(info)?;
            let mut owner = loader.load_mut()?;
            book::remove(&mut m, side, i);
            release_order(&mut owner, &mut m, &market_key, side, &o, true)?;
            emit_cancel(&market_key, &o, CANCEL_EXPIRED);
            pruned += 1;
        }
    }
    require!(pruned > 0, AnkyraError::OrderNotFound);
    Ok(())
}

#[derive(Accounts)]
pub struct PlaceProtected<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut)]
    pub perp_market: AccountLoader<'info, Market>,
    #[account(mut, constraint = outcome_market.key() != perp_market.key() @ AnkyraError::WrongMarket)]
    pub outcome_market: AccountLoader<'info, Market>,
    // remaining_accounts: margin context + maker UserAccounts for both books.
}

/// Atomic perp + protection: outcome order first, then the perp order, one margin check.
/// Emits ProtectedOpened with IM without vs with the protection.
pub fn handle_place_protected<'info>(ctx: Context<'info, PlaceProtected<'info>>, perp: OrderArgs, outcome: OrderArgs) -> Result<()> {
    place_protected_impl(ctx, perp, outcome, 0)
}

/// As place_protected, and both orders are refused if the transaction lands at or after `expires_at`.
pub fn handle_place_protected_with_expiry<'info>(ctx: Context<'info, PlaceProtected<'info>>, perp: OrderArgs, outcome: OrderArgs, expires_at: i64) -> Result<()> {
    require!(expires_at > 0 && expires_at <= u32::MAX as i64, AnkyraError::InvalidParams);
    place_protected_impl(ctx, perp, outcome, expires_at as u32)
}

/// The protection leg is fill-or-kill: it must fill its whole quantity at once, or the instruction fails and the perp is
/// not opened either. (A protection order that filled partly or not at all, for example because the market maker was
/// re-quoting, used to leave the perp open with less protection than the user signed for.)
fn place_protected_impl<'info>(ctx: Context<'info, PlaceProtected<'info>>, perp: OrderArgs, outcome: OrderArgs, expires_at: u32) -> Result<()> {
    let clock_now = Clock::get()?.unix_timestamp;
    let cfg = ctx.accounts.config.load()?;
    let pk = ctx.accounts.perp_market.key();
    let ok = ctx.accounts.outcome_market.key();
    let user_key = ctx.accounts.user.key();
    let mut mctx = MarginCtx::default();
    mctx.load_remaining(ctx.remaining_accounts, &cfg, clock_now, &[pk, ok])?;
    let mut mp = ctx.accounts.perp_market.load_mut()?;
    let mut om = ctx.accounts.outcome_market.load_mut()?;
    require!(mp.is_perp() && !om.is_perp() && mp.asset == om.asset, AnkyraError::WrongMarket);
    let mut u = ctx.accounts.user.load_mut()?;
    let now = clock_now;
    let lots_before = u.perps[mp.asset as usize].base_lots;
    let legs_before = u.legs.iter().find(|l| l.market == ok).map(|l| l.qty).unwrap_or(0);
    let oracle_e6 = mctx.oracle(mp.asset as usize)?.price_e6;
    let protection = execute_order(&cfg, ok, &mut om, user_key, &mut u, outcome, expires_at, ctx.remaining_accounts, now, 0)?;
    require!(outcome.qty_lots > 0 && protection.filled_lots == outcome.qty_lots, AnkyraError::ProtectionNotFilled);
    execute_order(&cfg, pk, &mut mp, user_key, &mut u, perp, expires_at, ctx.remaining_accounts, clock_now, oracle_e6)?;
    mctx.put_market(MarketSnap::of(pk, &mp, now))?;
    mctx.put_market(MarketSnap::of(ok, &om, now))?;
    let with = require_initial(&u, &cfg, &mctx)?;
    let without = account_risk(&u, &cfg, &mctx, true, true)?;
    emit!(ProtectedOpened {
        user: user_key,
        perp_market: pk,
        outcome_market: ok,
        perp_lots: u.perps[mp.asset as usize].base_lots - lots_before,
        contracts: u.legs.iter().find(|l| l.market == ok).map(|l| l.qty).unwrap_or(0) - legs_before,
        im_without_e6: without.im_e6,
        im_with_e6: with.im_e6,
    });
    Ok(())
}
