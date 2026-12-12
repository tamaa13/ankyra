//! v0.5: order time in force (`place_orders_with_expiry`, `prune_expired`) and the wider
//! auto-roll window min(6 h, life/4).
mod common;

use ankyra::{args::*, error::AnkyraError as E, events::*, state::*};
use common::*;
use anchor_lang::prelude::Pubkey;
use solana_keypair::Keypair;

const USDC: u64 = 1_000_000;
const SOL: u8 = 0;
fn raw(usd_milli: i64) -> i64 {
    usd_milli * 100_000
}

/// An expired outcome ask is cancelled when a taker meets it, never filled, and its cash
/// reservation is released; the good-till-cancelled order behind it fills as before.
#[test]
fn expired_outcome_order_is_cancelled_not_filled_and_reservation_released() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (a, ua) = env.new_user(100 * USDC);
    let ix = env.orders_exp_ix(&mm, out, vec![order(ORDER_ASK, 50, 200, ORDER_POST_ONLY)], t0 + 60, &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let placed = env.events::<OrderPlaced>().into_iter().next().unwrap();
    assert_eq!(placed.expires_at, t0 + 60);
    assert_eq!(env.market(&out).asks[0].expires_at as i64, t0 + 60);
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_ASK, 52, 100, ORDER_POST_ONLY)], &ctx);
    env.ok(&[ix], &[&p, &mm]); // good till cancelled
    assert_eq!(env.user(&umm).locked_e6, 200 * 500_000 + 100 * 480_000);

    // before expiry the expiring ask fills normally
    let ix = env.order_ix(&a, out, order(ORDER_BID, 55, 10, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.events::<Fill>()[0].price_ticks, 50);

    // at expiry (clock == expires_at) it is cancelled, the GTC ask behind it fills
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    let ix = env.order_ix(&a, out, order(ORDER_BID, 55, 30, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let c = env.events::<OrderCancelled>();
    assert_eq!((c.len(), c[0].reason, c[0].remaining_lots, c[0].user), (1, CANCEL_EXPIRED, 190, umm));
    let f = env.events::<Fill>();
    assert_eq!((f.len(), f[0].price_ticks, f[0].qty_lots), (1, 52, 30));
    let m = env.user(&umm);
    let leg = m.legs.iter().find(|l| l.market == out).unwrap();
    assert_eq!((m.locked_e6, leg.open_ask_lots), (70 * 480_000, 70), "only the GTC remainder stays reserved");
    assert_eq!(env.market(&out).ask_count, 1);
    assert_eq!(env.user(&ua).legs.iter().find(|l| l.market == out).unwrap().qty, 40);
}

/// An expired perp bid is cancelled, not filled; its cash backing is released (the maker can
/// withdraw again once it is gone).
#[test]
fn expired_perp_order_is_cancelled_and_cash_backing_released() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(200 * USDC);
    let (t, _ut) = env.new_user(1_000 * USDC);
    // 10 SOL bid at $71.5: cash backing ~15% of $715
    let ix = env.orders_exp_ix(&mm, perp, vec![order(ORDER_BID, 71_500, 10_000, ORDER_POST_ONLY)], t0 + 120, &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.withdraw_ix(&mm, 150 * USDC, &ctx);
    env.fails_with(&[ix], &[&p, &mm], E::InsufficientCollateral);

    env.set_time(t0 + 120);
    env.set_price(SOL, raw(72_000), t0 + 120);
    // a taker sell meets the expired bid: cancelled, nothing fills, the taker stays flat
    let ix = env.order_ix(&t, perp, order(ORDER_ASK, 71_000, 10_000, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &t]);
    assert!(env.events::<Fill>().is_empty());
    assert_eq!(env.events::<OrderCancelled>()[0].reason, CANCEL_EXPIRED);
    let m = env.user(&umm);
    assert_eq!((m.perps[0].open_bid_lots, m.perps[0].base_lots), (0, 0));
    let ix = env.withdraw_ix(&mm, 150 * USDC, &ctx);
    env.ok(&[ix], &[&p, &mm]);
}

/// Placing an order at or after its expiry fails (time in force also guards IOC orders that
/// land late); bad expiry values are refused.
#[test]
fn placing_an_expired_order_fails() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (a, _) = env.new_user(1_000 * USDC);
    let now = env.now;
    for (exp, err) in [(now, E::OrderExpired), (now - 1, E::OrderExpired), (0, E::InvalidParams), (u32::MAX as i64 + 1, E::InvalidParams)] {
        let ix = env.orders_exp_ix(&mm, perp, vec![order(ORDER_ASK, 72_100, 1_000, ORDER_POST_ONLY)], exp, &ctx, &[]);
        env.fails_with(&[ix], &[&p, &mm], err);
    }
    let ix = env.orders_exp_ix(&mm, perp, vec![order(ORDER_ASK, 72_100, 1_000, ORDER_POST_ONLY)], now + 1, &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    // an IOC with a time in force fills while it is valid
    let ix = env.orders_exp_ix(&a, perp, vec![order(ORDER_BID, 72_100, 1_000, ORDER_IOC)], now + 1, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.events::<Fill>()[0].qty_lots, 1_000);
}

/// Expired orders don't set prices: they don't block a post-only order on the other side, and
/// the funding mid ignores them.
#[test]
fn expired_orders_do_not_block_post_only_or_move_funding() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (x, _ux) = env.new_user(1_000 * USDC);
    let (mm, _umm) = env.new_user(1_000 * USDC);
    let ix = env.orders_exp_ix(&x, perp, vec![order(ORDER_BID, 73_000, 1_000, ORDER_POST_ONLY)], t0 + 60, &ctx, &[]);
    env.ok(&[ix], &[&p, &x]);
    let ix = env.orders_ix(&mm, perp, vec![order(ORDER_ASK, 72_900, 1_000, ORDER_POST_ONLY)], &ctx);
    env.fails_with(&[ix], &[&p, &mm], E::PostOnlyWouldCross);

    env.set_time(t0 + 3_600);
    env.set_price(SOL, raw(72_000), t0 + 3_600);
    let ix = env.orders_ix(&mm, perp, vec![order(ORDER_ASK, 72_900, 1_000, ORDER_POST_ONLY)], &ctx);
    env.ok(&[ix], &[&p, &mm]);
    // live book: no bid -> the mid falls back to the oracle -> zero premium
    let ix = env.funding_ix(perp, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    let f = env.events::<FundingUpdated>().into_iter().next().unwrap();
    assert_eq!((f.mid_e6, f.rate_ppm), (72_000_000, 0), "the expired $73 bid does not move funding");
}

/// prune_expired removes only expired orders whose owners are passed, releasing reservations.
#[test]
fn prune_expired_cleans_only_expired_orders_of_passed_owners() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (m1, u1) = env.new_user(100 * USDC);
    let (m2, u2) = env.new_user(100 * USDC);
    let (m3, u3) = env.new_user(100 * USDC);
    for (k, px) in [(&m1, 50u64), (&m2, 51)] {
        let ix = env.orders_exp_ix(k, out, vec![order(ORDER_ASK, px, 10, ORDER_POST_ONLY)], t0 + 60, &ctx, &[]);
        env.ok(&[ix], &[&p, k]);
    }
    let ix = env.orders_ix(&m3, out, vec![order(ORDER_ASK, 52, 10, ORDER_POST_ONLY)], &ctx);
    env.ok(&[ix], &[&p, &m3]);
    let ix = env.prune_ix(out, &[u1, u2, u3]);
    env.fails_with(&[ix], &[&p], E::OrderNotFound); // nothing expired yet

    env.set_time(t0 + 60);
    let ix = env.prune_ix(out, &[u1]);
    env.ok(&[ix], &[&p]);
    let c = env.events::<OrderCancelled>();
    assert_eq!((c.len(), c[0].user, c[0].reason), (1, u1, CANCEL_EXPIRED));
    assert_eq!(env.user(&u1).locked_e6, 0);
    assert_eq!(env.user(&u1).leg_count, 0, "an emptied leg slot is freed");
    let ix = env.prune_ix(out, &[u2, u3]);
    env.ok(&[ix], &[&p]);
    assert_eq!(env.events::<OrderCancelled>().len(), 1);
    let book = env.market(&out);
    assert_eq!((book.ask_count, book.asks[0].user), (1, u3), "the GTC order is untouched");
    assert_eq!(env.user(&u3).locked_e6, 10 * 480_000);
    let _ = (m2, u2);
}

fn roll_setup(env: &mut Env, old_t: i64, old_series: u8, new_t: i64) -> (Keypair, Pubkey, Pubkey, Pubkey, Keypair, Pubkey) {
    let p = env.payer.insecure_clone();
    let old = env.init_market(SOL, SIDE_BELOW, 71_000_000, old_t, old_series);
    let new = env.init_market(SOL, SIDE_BELOW, 71_000_000, new_t, SERIES_DAILY);
    let (mm, umm) = env.new_user(10_000 * USDC);
    for m in [old, new] {
        let ix = env.orders_ix(&mm, m, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[m, env.sol_oracle]);
        env.ok(&[ix], &[&p, &mm]);
    }
    let (a, ua) = env.new_user(200 * USDC);
    let ix = env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &[old, env.sol_oracle], &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.auto_roll_ix(&a, old, 50 * USDC);
    env.ok(&[ix], &[&p, &a]);
    (a, ua, old, new, mm, umm)
}

/// v0.5 roll window = min(6 h, life/4) (was 1 h). A daily leg (life >= 24 h) can roll from
/// T - 6 h; the R4a rule (new expiry beyond the new leg's window) scales with it; short-lived
/// legs keep their life/4 window.
#[test]
fn roll_window_is_min_6h_or_quarter_life() {
    let k_ = |env: &Env| env.keeper.insecure_clone();
    // daily: created t0, T = t0 + 30 h -> window = min(6 h, 7.5 h) = 6 h
    {
        let mut env = Env::new();
        env.init_protocol();
        let (p, k) = (env.payer.insecure_clone(), k_(&env));
        let t0 = env.now;
        let t_old = t0 + 30 * 3_600;
        let (_a, ua, old, new, _mm, umm) = roll_setup(&mut env, t_old, SERIES_DAILY, t_old + 24 * 3_600);
        let ctx = [old, new, env.sol_oracle];
        let args = RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 };
        env.set_time(t_old - 6 * 3_600 - 1);
        env.set_price(SOL, raw(71_500), env.now);
        let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
        env.fails_with(&[ix], &[&p, &k], E::RollWindow);
        env.set_time(t_old - 5 * 3_600); // outside the old 1 h window, inside the new 6 h one
        env.set_price(SOL, raw(71_500), env.now);
        let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
        env.ok(&[ix], &[&p, &k]);
        let r = env.events::<ProtectionRolled>().into_iter().next().unwrap();
        assert_eq!((r.opened_contracts, r.premium_e6), (100, 40 * USDC as i64));
    }
    // R4a with the wider window: a new daily expiring only 5 h after the old one has a 6 h
    // window of its own, so it could be rolled again inside this window -> refused
    {
        let mut env = Env::new();
        env.init_protocol();
        let (p, k) = (env.payer.insecure_clone(), k_(&env));
        let t_old = env.now + 30 * 3_600;
        let (_a, ua, old, new, _mm, umm) = roll_setup(&mut env, t_old, SERIES_DAILY, t_old + 5 * 3_600);
        env.set_time(t_old - 3_600);
        env.set_price(SOL, raw(71_500), env.now);
        let ix = env.roll_ix(&k, ua, old, new, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[old, new, env.sol_oracle], &[umm]);
        env.fails_with(&[ix], &[&p, &k], E::WrongMarket);
    }
    // short-lived leg: created t0, T = t0 + 90 min -> window = 22.5 min, unchanged by v0.5
    {
        let mut env = Env::new();
        env.init_protocol();
        let (p, k) = (env.payer.insecure_clone(), k_(&env));
        let t_old = env.now + 5_400;
        let (_a, ua, old, new, _mm, umm) = roll_setup(&mut env, t_old, SERIES_HOURLY, t_old + 24 * 3_600);
        let ctx = [old, new, env.sol_oracle];
        let args = RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 };
        env.set_time(t_old - 30 * 60);
        env.set_price(SOL, raw(71_500), env.now);
        let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
        env.fails_with(&[ix], &[&p, &k], E::RollWindow);
        env.set_time(t_old - 20 * 60);
        env.set_price(SOL, raw(71_500), env.now);
        let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
        env.ok(&[ix], &[&p, &k]);
    }
}

/// A taker that doesn't pass the owner of an expired order steps past it (it can't fill) and
/// trades with the live order behind it; a limit order may rest above a dead order. The dead
/// order keeps its owner's reservation until someone passes the owner (taker or prune_expired).
#[test]
fn taker_steps_past_dead_orders_it_cannot_clean() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (m1, u1) = env.new_user(100 * USDC);
    let (m2, u2) = env.new_user(100 * USDC);
    let (a, ua) = env.new_user(100 * USDC);
    let ix = env.orders_exp_ix(&m1, out, vec![order(ORDER_ASK, 50, 10, ORDER_POST_ONLY)], t0 + 60, &ctx, &[]);
    env.ok(&[ix], &[&p, &m1]);
    let ix = env.orders_ix(&m2, out, vec![order(ORDER_ASK, 52, 10, ORDER_POST_ONLY)], &ctx);
    env.ok(&[ix], &[&p, &m2]);
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    let ix = env.order_ix(&a, out, order(ORDER_BID, 55, 5, ORDER_IOC), &ctx, &[u2]);
    env.ok(&[ix], &[&p, &a]);
    let f = env.events::<Fill>();
    assert_eq!((f.len(), f[0].maker, f[0].price_ticks), (1, u2, 52));
    assert!(env.events::<OrderCancelled>().is_empty());
    assert_eq!((env.market(&out).ask_count, env.user(&u1).locked_e6), (2, 10 * 500_000));
    // a limit bid at 51 crosses only the dead ask: it rests (no MakerAccountMissing)
    let ix = env.order_ix(&a, out, order(ORDER_BID, 51, 5, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.market(&out).bids[0].price_ticks, 51);
    let ix = env.prune_ix(out, &[u1]);
    env.ok(&[ix], &[&p]);
    assert_eq!((env.market(&out).ask_count, env.user(&u1).locked_e6), (1, 0));
    let _ = (m2, ua);
}
