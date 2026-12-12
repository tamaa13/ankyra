//! Regression tests for the self-audit fixes (SECURITY.md lists each finding).
mod common;

use ankyra::{args::*, error::AnkyraError as E, events::{BankruptcyResolved, DebtRepaid}, state::*};
use common::*;

const USDC: u64 = 1_000_000;

/// A1: position caps. The worst case (position + resting + new) must stay inside the engine's
/// exact range, otherwise the margin engine would clamp and under-margin a huge position.
#[test]
fn a1_position_caps() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(0, 0, 0, 0);
    let out = env.init_market(0, SIDE_BELOW, 70_000_000, env.now + 3_600, SERIES_HOURLY);
    let (whale, _) = env.new_user(1_000 * USDC);
    // 8 resting perp bids of u32::MAX lots stay under 2^36; margin refuses them first
    let orders: Vec<OrderArgs> = (0..8).map(|_| order(ORDER_BID, 71_000, u32::MAX as u64, ORDER_LIMIT)).collect();
    let ix = env.orders_ix(&whale, perp, orders.clone(), &[perp, env.sol_oracle]);
    env.fails_with(&[ix], &[&p, &whale], E::InsufficientCollateral); // 8 fit the cap; cash backing refuses
    // outcome leg: two orders of u32::MAX contracts exceed MAX_LEG_QTY before any cash check
    let ix = env.orders_ix(&whale, out, vec![order(ORDER_BID, 1, u32::MAX as u64, ORDER_LIMIT), order(ORDER_BID, 1, 1, ORDER_LIMIT)], &[out, env.sol_oracle]);
    env.fails_with(&[ix], &[&p, &whale], E::BadQty);
    // note: the perp cap (2^36 lots, 68.7M SOL) is defense in depth; margin binds long before it
}

/// A2: lots/tick are frozen once the perp market exists (σ may still change).
#[test]
fn a2_set_asset_cannot_rescale_live_positions() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let a = env.admin.insecure_clone();
    let ix = env.set_asset_ix(0, 100, 1_000, 6000);
    env.fails_with(&[ix], &[&p, &a], E::InvalidParams);
    let ix = env.set_asset_ix(0, 1_000, 2_000, 6000);
    env.fails_with(&[ix], &[&p, &a], E::InvalidParams);
    let ix = env.set_asset_ix(0, 1_000, 1_000, 6500);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.config().assets[0].sigma_bps, 6500);
}

/// A3: settlement uses the FIRST push at or after T, not a later one. (There is no confidence rule: CoinGecko publishes
/// none; engine/oracle.rs, SECURITY.md.)
#[test]
fn a3_settlement_first_push_at_or_after_t() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t = env.now + 600;
    let m = env.init_market(0, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    env.set_time(t + 10);
    env.set_price(0, 7_300_000_000, t + 2); // first push after T: 73.00, above 72 (YES)
    env.set_price(0, 7_100_000_000, t + 5); // a later push: 71.00 (would be NO)
    let ix = env.settle_ix(m, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    assert_eq!(env.market(&m).outcome, OUTCOME_YES);
    assert_eq!(env.market(&m).settle_publish_time, t + 2);
}

/// A4: a full book side can't lock a market maker out: a strictly better order evicts the worst
/// resting order when its owner is passed; worse/equal orders, or a missing owner, get BookFull.
#[test]
fn a4_book_full_eviction() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let out = env.init_market(0, SIDE_BELOW, 70_000_000, env.now + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (spam, us) = env.new_user(100 * USDC);
    // 64 one-contract asks at 99 ticks (each reserves only $0.01)
    for i in 0..8 {
        let batch: Vec<OrderArgs> = (0..8).map(|j| OrderArgs { client_order_id: (i * 8 + j) as u64, ..order(ORDER_ASK, 99 - (i % 2) as u64, 1, ORDER_POST_ONLY) }).collect();
        let ix = env.orders_ix(&spam, out, batch, &ctx);
        env.ok(&[ix], &[&p, &spam]);
    }
    assert_eq!(env.market(&out).ask_count as usize, BOOK_SIDE);
    let locked0 = env.user(&us).locked_e6;
    let (mm, umm) = env.new_user(1_000 * USDC);
    // same price as the worst -> BookFull
    let ix = env.order_ix(&mm, out, order(ORDER_ASK, 99, 10, ORDER_POST_ONLY), &ctx, &[us]);
    env.fails_with(&[ix], &[&p, &mm], E::BookFull);
    // better, but the worst order's owner not passed -> BookFull
    let ix = env.order_ix(&mm, out, order(ORDER_ASK, 20, 10, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &mm], E::BookFull);
    // better and owner passed -> worst evicted, its reservation released, MM order rests at the top
    let ix = env.order_ix(&mm, out, order(ORDER_ASK, 20, 10, ORDER_POST_ONLY), &ctx, &[us]);
    env.ok(&[ix], &[&p, &mm]);
    let m = env.market(&out);
    assert_eq!((m.ask_count as usize, m.asks[0].user, m.asks[0].price_ticks), (BOOK_SIDE, umm, 20));
    let s = env.user(&us);
    assert_eq!(s.locked_e6, locked0 - 10_000, "evicted order's $0.01 reservation released");
    assert_eq!(s.legs.iter().find(|l| l.market == out).unwrap().open_ask_lots, 63);
    env.check_conservation(&[us, umm], &[out]);
}

// ---------------- independent review findings (SECURITY.md §8) ----------------

/// C1 (critical): the reviewer's PoC. A resting bid at u32::MAX ticks used to be margined at the
/// oracle only; a taker sold into it and drained the vault. Now refused at entry.
#[test]
fn c1_offmarket_order_cannot_drain_vault() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(0, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (_victim, _) = env.new_user(100_000 * USDC);
    let (a, _ua) = env.new_user(50 * USDC);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, u32::MAX as u64, 1_000, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &a], E::BadPrice);
    // also an ask at 1 tick, and anything just outside the ±5% SOL band
    let ix = env.order_ix(&a, perp, order(ORDER_ASK, 1, 1_000, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &a], E::BadPrice);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 75_601, 10, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &a], E::BadPrice);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 75_600, 10, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &a]);
}

/// C1: a resting order the oracle has moved away from is cancelled at match time, never filled.
#[test]
fn c1_stale_out_of_band_order_is_cancelled_not_filled() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(0, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (a, ua) = env.new_user(1_000 * USDC);
    let (b, ub) = env.new_user(1_000 * USDC);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 71_000, 1_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &a]);
    // oracle drops 10%: A's bid at $71 is now 4% *above* the 5% band edge ($62.7..$69.3)
    env.set_time(env.now + 10);
    env.set_price(0, 6_600_000_000, env.now);
    let ix = env.order_ix(&b, perp, order(ORDER_ASK, 66_000, 1_000, ORDER_IOC), &ctx, &[ua]);
    env.ok(&[ix], &[&p, &b]);
    assert!(env.events::<ankyra::events::Fill>().is_empty(), "no fill at an off-market price");
    assert_eq!(env.events::<ankyra::events::OrderCancelled>().len(), 1);
    assert_eq!((env.user(&ua).perps[0].base_lots, env.user(&ua).perps[0].open_bid_lots), (0, 0));
    assert_eq!(env.user(&ub).perps[0].base_lots, 0);
    assert_eq!(env.market(&perp).bid_count, 0);
}

/// C1: resting perp orders pre-fund a fill at the band edge (band x resting notional in IM).
#[test]
fn c1_resting_orders_carry_band_charge() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(0, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    // 10 SOL @ $72 resting: scenario IM 10% ($72) + band 5% ($36) = $108, and (R2) the same $108
    // must be free CASH (unprotected 10% + band 5% of resting notional)
    let (a, _) = env.new_user(107 * USDC);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 72_000, 10_000, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &a], E::InsufficientCollateral);
    let (b, _) = env.new_user(109 * USDC);
    let ix = env.order_ix(&b, perp, order(ORDER_BID, 72_000, 10_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &b]);
}

/// H1 (high): the reviewer's PoC. A 1-lot (self-)liquidation used to make insurance pay the
/// whole unrealized deficit while 99.99% of the position stayed open. Now cover waits until flat.
#[test]
fn h1_partial_liquidation_gets_no_insurance() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(0, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (funder, _) = env.new_user(0);
    env.fund_insurance(&funder, 10_000 * USDC);
    let (mm, umm) = env.new_user(10_000 * USDC);
    let (a, ua) = env.new_user(80 * USDC);
    let (liq, ul) = env.new_user(10 * USDC);
    let ix = env.order_ix(&mm, perp, order(ORDER_ASK, 72_000, 10_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 72_000, 10_000, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let now = env.now;
    env.set_price(0, 6_200_000_000, now); // gap to $62: equity ~ -$20
    let ins0 = env.token_balance(&insurance_pda());
    let liq0 = env.user(&ul).collateral_e6;
    let ix = env.liquidate_ix(&liq, ua, perp, 1, &ctx);
    env.ok(&[ix], &[&p, &liq]);
    let ix = env.resolve_ix(ua);
    env.fails_with(&[ix], &[&p], E::StillHasPositions);
    assert_eq!(env.token_balance(&insurance_pda()), ins0, "no insurance while positions remain");
    assert_eq!(env.user(&ul).collateral_e6 - liq0, 0, "bankrupt target pays no liquidator reward");
    // price recovers: A can no longer walk away with insurance money
    env.set_price(0, 7_200_000_000, now);
    let ix = env.order_ix(&mm, perp, order(ORDER_BID, 72_000, 9_999, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&a, perp, order(ORDER_ASK, 72_000, 9_999, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let coll = env.user(&ua).collateral_e6;
    assert!(coll < 80 * USDC as i64, "A deposited 80, now holds {coll}");
    env.check_conservation(&[ua, umm, ul], &[perp]);
}

/// H2 (high): settlement accepts only the asset's configured oracle account, not any other account
/// someone created with a favourable price.
#[test]
fn h2_settlement_only_from_configured_price_account() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t = env.now + 600;
    let m = env.init_market(0, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    env.set_time(t + 30);
    env.set_price(0, 7_100_000_000, t + 5); // the configured oracle: $71 -> NO
    // attacker's own Full-verified update for the same feed, $73 at T+20
    let mut fake = env.svm.get_account(&env.sol_oracle).unwrap();
    let o = 8 + 32 + 1 + 32;
    fake.data[o..o + 8].copy_from_slice(&7_300_000_000i64.to_le_bytes());
    fake.data[o + 20..o + 28].copy_from_slice(&(t + 20).to_le_bytes());
    let fake_key = anchor_lang::prelude::Pubkey::new_unique();
    env.svm.set_account(fake_key, fake).unwrap();
    let ix = env.settle_ix(m, fake_key);
    env.fails_with(&[ix], &[&p], E::BadOracle);
    let ix = env.settle_ix(m, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    assert_eq!(env.market(&m).outcome, OUTCOME_NO);
}

/// M2 (medium): the keeper's roll keeps the same protection: same strike, size <= old, and the
/// expiring leg can't be dumped below 90% of its model value.
#[test]
fn m2_roll_constraints() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(0, 0, 0, 0);
    let old = env.init_market(0, SIDE_BELOW, 71_000_000, t0 + 4 * 3_600, SERIES_DAILY);
    let same = env.init_market(0, SIDE_BELOW, 71_000_000, t0 + 28 * 3_600, SERIES_DAILY);
    let far = env.init_market(0, SIDE_BELOW, 50_000_000, t0 + 28 * 3_600, SERIES_DAILY);
    let ctx = [perp, old, same, far, env.sol_oracle];
    let (mm, umm) = env.new_user(10_000 * USDC);
    for (m, side, px) in [(old, ORDER_ASK, 40u64), (old, ORDER_BID, 2), (same, ORDER_ASK, 45), (far, ORDER_ASK, 1)] {
        let ix = env.order_ix(&mm, m, order(side, px, 1_000, ORDER_POST_ONLY), &[m, env.sol_oracle], &[]);
        env.ok(&[ix], &[&p, &mm]);
    }
    let (a, ua) = env.new_user(200 * USDC);
    let ix = env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.auto_roll_ix(&a, old, 100 * USDC);
    env.ok(&[ix], &[&p, &a]);
    env.set_time(t0 + 4 * 3_600 - 1_200);
    env.set_price(0, 7_120_000_000, env.now); // near the strike: the leg is worth ~0.3-0.5
    // different strike (deep OTM replacement) -> WrongMarket
    let ix = env.roll_ix(&k, ua, old, far, RollArgs { close_price_ticks: 1, open_price_ticks: 1, contracts: 0 }, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::WrongMarket);
    // more contracts than held -> BadQty
    let ix = env.roll_ix(&k, ua, old, same, RollArgs { close_price_ticks: 0, open_price_ticks: 50, contracts: 101 }, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::BadQty);
    // dumping the leg at 0.02 when the model says much more -> BadPrice
    let ix = env.roll_ix(&k, ua, old, same, RollArgs { close_price_ticks: 2, open_price_ticks: 50, contracts: 0 }, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::BadPrice);
    // not closing (let it settle) and opening the same protection is fine
    let ix = env.roll_ix(&k, ua, old, same, RollArgs { close_price_ticks: 0, open_price_ticks: 50, contracts: 0 }, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &k]);
    assert_eq!(env.events::<ankyra::events::ProtectionRolled>()[0].opened_contracts, 100);
}

// ---------------- second independent review (SECURITY.md §8b) ----------------
const SOLA: u8 = 0;
const BTCA: u8 = 1;
fn raw(usd_milli: i64) -> i64 {
    usd_milli * 100_000
}
fn btc_raw(usd: i64) -> i64 {
    usd * 100_000_000
}

/// R1: an under-margined account may still reduce, but not dump its position to a sibling at the
/// band edge (equity would go negative / health would worsen).
#[test]
fn r1_reduce_only_band_dump_is_refused() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(SOLA, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(50_000 * USDC);
    let (a, ua) = env.new_user(100 * USDC);
    let (b, ub) = env.new_user(500 * USDC);
    let ix = env.order_ix(&mm, perp, order(ORDER_ASK, 72_000, 13_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&a, perp, order(ORDER_BID, 72_000, 13_000, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    env.set_time(env.now + 10);
    env.set_price(SOLA, raw(66_500), env.now); // below MM, equity still positive
    let ix = env.order_ix(&b, perp, order(ORDER_BID, 63_175, 11_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &b]);
    let dump = OrderArgs { reduce_only: true, ..order(ORDER_ASK, 63_175, 11_000, ORDER_IOC) };
    let ix = env.order_ix(&a, perp, dump, &ctx, &[ub]);
    env.fails_with(&[ix], &[&p, &a], E::InsufficientMargin);
    // closing near the oracle improves health and is still allowed
    let ix = env.order_ix(&b, perp, order(ORDER_BID, 66_450, 11_000, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &b]);
    let close = OrderArgs { reduce_only: true, ..order(ORDER_ASK, 66_450, 11_000, ORDER_IOC) };
    let ix = env.order_ix(&a, perp, close, &ctx, &[ub]);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.user(&ua).perps[0].base_lots, 2_000);
}

/// R2: liquidation cancels the target's resting orders on EVERY perp market (the other one must be
/// passed writable), so no order survives a bailout to be filled by a sibling.
#[test]
fn r2_liquidation_cancels_orders_on_other_perp() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let sp = market_pda(SOLA, 0, 0, 0);
    let bp = market_pda(BTCA, 0, 0, 0);
    let ctx = [sp, bp, env.sol_oracle, env.btc_oracle];
    let (funder, _) = env.new_user(0);
    env.fund_insurance(&funder, 1_000 * USDC);
    let (mm, umm) = env.new_user(50_000 * USDC);
    let (a, ua) = env.new_user(300 * USDC);
    let (liq, ul) = env.new_user(5_000 * USDC);
    let ix = env.order_ix(&mm, sp, order(ORDER_ASK, 72_000, 13_000, ORDER_POST_ONLY), &[sp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&a, sp, order(ORDER_BID, 72_000, 13_000, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.order_ix(&a, bp, order(ORDER_BID, 600_000, 200, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &a]); // backed by cash: 0.02 BTC x 60k x 10% = 120
    env.set_time(env.now + 10);
    env.set_price(SOLA, raw(45_000), env.now);
    env.set_price(BTCA, btc_raw(60_000), env.now);
    let ix = env.liquidate_ix(&liq, ua, sp, 13_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::MissingMarginAccount);
    let ix = env.liquidate_ix_w(&liq, ua, sp, 13_000, &ctx, &[bp]);
    env.ok(&[ix], &[&p, &liq]);
    let au = env.user(&ua);
    assert_eq!((au.perps[0].base_lots, au.perps[1].open_bid_lots), (0, 0), "BTC bid cancelled with the SOL liquidation");
    assert_eq!(env.market(&bp).bid_count, 0);
    let ix = env.resolve_ix(ua);
    env.ok(&[ix], &[&p]);
    env.check_conservation(&[ua, umm, ul], &[sp, bp]);
    env.check_no_shortfall(&[ua, umm, ul], &[sp, bp], [45_000_000, 60_000_000_000]);
}

/// R2b: resting perp orders must be backed by free cash, not by outcome-leg credit that can expire
/// worthless; and anyone can cancel the orders of an account that fails the initial check.
#[test]
fn r2b_resting_orders_need_cash_and_can_be_cancelled_when_unbacked() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let sp = market_pda(SOLA, 0, 0, 0);
    let bp = market_pda(BTCA, 0, 0, 0);
    let t = env.now + 600;
    let out = env.init_market(SOLA, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    let (s, us) = env.new_user(1_000 * USDC);
    let (a, ua) = env.new_user(110 * USDC);
    let ix = env.orders_ix(&s, out, vec![order(ORDER_ASK, 50, 200, ORDER_POST_ONLY), order(ORDER_BID, 49, 1, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &s]);
    let ctx = [sp, bp, out, env.sol_oracle, env.btc_oracle];
    let ix = env.order_ix(&a, out, order(ORDER_BID, 50, 200, ORDER_IOC), &ctx, &[us]);
    env.ok(&[ix], &[&p, &a]);
    // 10 USDC cash + leg credit no longer backs a 0.02 BTC resting bid
    let ix = env.order_ix(&a, bp, order(ORDER_BID, 600_000, 200, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &a], E::InsufficientCollateral);
    // a healthy account's orders cannot be cancelled by others; once it fails the initial check
    // (price move), anyone can cancel them
    let (c, uc) = env.new_user(120 * USDC);
    let (d, ud) = env.new_user(10_000 * USDC);
    let ix = env.order_ix(&d, sp, order(ORDER_ASK, 72_000, 10_000, ORDER_POST_ONLY), &[sp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &d]);
    let ix = env.order_ix(&c, sp, order(ORDER_BID, 72_000, 10_000, ORDER_IOC), &[sp, env.sol_oracle], &[ud]);
    env.ok(&[ix], &[&p, &c]); // long 10 SOL, IM $72
    let ix = env.order_ix(&c, sp, order(ORDER_ASK, 72_500, 2_000, ORDER_POST_ONLY), &[sp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &c]); // resting ask, cash-backed ($21.6)
    let ix = env.cancel_unbacked_ix(uc, sp, &[sp, env.sol_oracle]);
    env.fails_with(&[ix], &[&p], E::AccountHealthy);
    env.set_time(env.now + 10);
    env.set_price(SOLA, raw(66_000), env.now); // equity ~ $60 < IM ~ $66
    let ix = env.cancel_unbacked_ix(uc, sp, &[sp, env.sol_oracle]);
    env.ok(&[ix], &[&p]);
    let cu = env.user(&uc);
    assert_eq!((cu.perps[0].open_ask_lots, cu.perps[0].base_lots), (0, 10_000), "orders cancelled, position untouched");
    assert_eq!(env.market(&sp).ask_count, 0, "c's resting ask is gone (d's ask was fully filled)");
    let _ = ua;
}

/// R3: the socialized loss goes to the asset that produced it (weights = realized liquidation
/// losses per asset), regardless of which market made the account flat.
#[test]
fn r3_socialized_loss_routed_to_the_loss_making_asset() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let sp = market_pda(SOLA, 0, 0, 0);
    let bp = market_pda(BTCA, 0, 0, 0);
    let ctx = [sp, bp, env.sol_oracle, env.btc_oracle];
    let (funder, _) = env.new_user(0);
    env.fund_insurance(&funder, 10 * USDC);
    let (s, us) = env.new_user(5_000 * USDC);
    let (w, uw) = env.new_user(5_000 * USDC);
    let (v, uv) = env.new_user(5_000 * USDC);
    let (a, ua) = env.new_user(130 * USDC);
    let (liq, ul) = env.new_user(5_000 * USDC);
    let ix = env.order_ix(&s, sp, order(ORDER_ASK, 72_000, 13_000, ORDER_POST_ONLY), &[sp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &s]);
    let ix = env.order_ix(&a, sp, order(ORDER_BID, 72_000, 13_000, ORDER_IOC), &ctx, &[us]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.order_ix(&v, bp, order(ORDER_BID, 600_000, 1_001, ORDER_POST_ONLY), &[bp, env.btc_oracle], &[]);
    env.ok(&[ix], &[&p, &v]);
    let ix = env.order_ix(&w, bp, order(ORDER_ASK, 600_000, 1_000, ORDER_IOC), &[bp, env.btc_oracle], &[uv]);
    env.ok(&[ix], &[&p, &w]);
    let ix = env.order_ix(&a, bp, order(ORDER_ASK, 600_000, 1, ORDER_IOC), &ctx, &[uv]);
    env.ok(&[ix], &[&p, &a]);
    env.set_time(env.now + 10);
    env.set_price(SOLA, raw(60_000), env.now);
    env.set_price(BTCA, btc_raw(60_000), env.now);
    // the attacker's ordering: SOL first, the 1 BTC lot last
    let ix = env.liquidate_ix(&liq, ua, sp, 13_000, &ctx);
    env.ok(&[ix], &[&p, &liq]);
    let ix = env.liquidate_ix(&liq, ua, bp, 1, &ctx);
    env.ok(&[ix], &[&p, &liq]);
    let ix = env.resolve_ix(ua);
    env.ok(&[ix], &[&p]);
    let r = env.events::<BankruptcyResolved>().into_iter().next().unwrap();
    println!("deficit {} insurance {} socialized SOL {} BTC {}", r.deficit_e6, r.insurance_e6, r.socialized_e6[0], r.socialized_e6[1]);
    assert!(r.socialized_e6[0] > 99 * r.socialized_e6[1], "the SOL loss is charged to SOL shorts, not BTC longs");
    assert!(env.market(&sp).cum_loss_short > 0);
    let bpm = env.market(&bp);
    let owed_v = ankyra::engine::risk::loss_owed_e12(&env.user(&uv), 1, bpm.cum_loss_long, bpm.cum_loss_short) / 1_000_000;
    assert!(owed_v <= 1_000, "victim BTC long pays at most the BTC lot's own loss share: {owed_v}");
    env.check_conservation(&[us, uw, uv, ua, ul], &[sp, bp]);
}

/// R4a: no chain of rolls inside one window: the new expiry must lie beyond the new leg's window.
#[test]
fn r4a_no_chain_rolls() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t = env.now + 4 * 3_600;
    let old = env.init_market(SOLA, SIDE_BELOW, 71_000_000, t, SERIES_DAILY);
    let n1 = env.init_market(SOLA, SIDE_BELOW, 71_000_000, t + 1, SERIES_DEMO10M);
    let ctx = [old, n1, env.sol_oracle];
    let (mm, umm) = env.new_user(10_000 * USDC);
    for m in [old, n1] {
        let ix = env.order_ix(&mm, m, order(ORDER_ASK, 30, 1_000, ORDER_POST_ONLY), &[m, env.sol_oracle], &[]);
        env.ok(&[ix], &[&p, &mm]);
    }
    let (a, ua) = env.new_user(200 * USDC);
    let ix = env.order_ix(&a, old, order(ORDER_BID, 30, 100, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.auto_roll_ix(&a, old, 30 * USDC);
    env.ok(&[ix], &[&p, &a]);
    env.set_time(t - 1_200);
    env.set_price(SOLA, raw(71_200), env.now);
    let ix = env.roll_ix(&k, ua, old, n1, RollArgs { close_price_ticks: 0, open_price_ticks: 30, contracts: 0 }, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::WrongMarket);
}

/// R4b: a roll closes exactly the contracts it re-opens; the rest of the old leg is kept.
#[test]
fn r4b_roll_closes_only_what_it_reopens() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t = env.now + 4 * 3_600;
    let old = env.init_market(SOLA, SIDE_BELOW, 71_000_000, t, SERIES_DAILY);
    let new = env.init_market(SOLA, SIDE_BELOW, 71_000_000, t + 24 * 3_600, SERIES_DAILY);
    let ctx = [old, new, env.sol_oracle];
    let (mm, umm) = env.new_user(10_000 * USDC);
    let ix = env.order_ix(&mm, old, order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY), &[old, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);
    let (a, ua) = env.new_user(200 * USDC);
    let ix = env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.auto_roll_ix(&a, old, 5 * USDC);
    env.ok(&[ix], &[&p, &a]);
    env.set_time(t - 1_200);
    env.set_price(SOLA, raw(71_200), env.now);
    let ix = env.orders_ix(&mm, old, vec![order(ORDER_BID, 25, 1_000, ORDER_POST_ONLY)], &[old, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.orders_ix(&mm, new, vec![order(ORDER_ASK, 45, 1_000, ORDER_POST_ONLY)], &[new, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.roll_ix(&k, ua, old, new, RollArgs { close_price_ticks: 25, open_price_ticks: 45, contracts: 1 }, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &k]);
    let ev = env.events::<ankyra::events::ProtectionRolled>().into_iter().next().unwrap();
    let u = env.user(&ua);
    let old_q = u.legs.iter().find(|l| l.market == old).map(|l| l.qty).unwrap_or(0);
    let new_q = u.legs.iter().find(|l| l.market == new).map(|l| l.qty).unwrap_or(0);
    assert_eq!((ev.closed_contracts, ev.opened_contracts, old_q, new_q), (1, 1, 99, 1));
}

/// R5 / L6: the bankruptcy deficit is the CASH shortfall (legs don't hide it), the covered amount
/// becomes debt, and claims from the kept legs repay it first; no hidden shortfall either way.
#[test]
fn r5_kept_legs_repay_debt_and_leave_no_hidden_shortfall() {
    for legs_win in [false, true] {
        let mut env = Env::new();
        env.init_protocol();
        let p = env.payer.insecure_clone();
        let sp = market_pda(SOLA, 0, 0, 0);
        let t = env.now + 600;
        let out = env.init_market(BTCA, SIDE_ABOVE, 60_000_000_000, t, SERIES_DEMO10M);
        let ctx = [sp, out, env.sol_oracle, env.btc_oracle];
        let (funder, _) = env.new_user(0);
        env.fund_insurance(&funder, 1_000 * USDC);
        let (mm, umm) = env.new_user(50_000 * USDC);
        let (a, ua) = env.new_user(200 * USDC);
        let (liq, ul) = env.new_user(5_000 * USDC);
        let ix = env.orders_ix(&mm, out, vec![order(ORDER_ASK, 50, 200, ORDER_POST_ONLY), order(ORDER_BID, 49, 1, ORDER_POST_ONLY)], &[out, env.btc_oracle]);
        env.ok(&[ix], &[&p, &mm]);
        let ix = env.order_ix(&mm, sp, order(ORDER_ASK, 72_000, 25_000, ORDER_POST_ONLY), &[sp, env.sol_oracle], &[]);
        env.ok(&[ix], &[&p, &mm]);
        let ix = env.order_ix(&a, out, order(ORDER_BID, 50, 200, ORDER_IOC), &ctx, &[umm]);
        env.ok(&[ix], &[&p, &a]);
        let ix = env.order_ix(&a, sp, order(ORDER_BID, 72_000, 13_000, ORDER_IOC), &ctx, &[umm]);
        env.ok(&[ix], &[&p, &a]);
        env.set_time(env.now + 10);
        env.set_price(SOLA, raw(60_000), env.now);
        env.set_price(BTCA, btc_raw(60_000), env.now);
        let ix = env.liquidate_ix(&liq, ua, sp, 13_000, &ctx);
        env.ok(&[ix], &[&p, &liq]);
        let ix = env.resolve_ix(ua);
        env.ok(&[ix], &[&p]);
        let r = env.events::<BankruptcyResolved>().into_iter().next().unwrap();
        let a1 = env.user(&ua);
        assert_eq!(a1.collateral_e6, a1.locked_e6 as i64, "cash made whole (legs not counted)");
        assert_eq!(a1.debt_e6, r.deficit_e6);
        let users = [ua, umm, ul];
        env.check_no_shortfall(&users, &[sp, out], [60_000_000, 60_000_000_000]);
        // the 200 kept legs settle
        env.set_time(t + 5);
        env.set_price(BTCA, btc_raw(if legs_win { 60_100 } else { 59_900 }), t + 1);
        let ix = env.settle_ix(out, env.btc_oracle);
        env.ok(&[ix], &[&p]);
        let fees0 = env.market(&out).fees_e6;
        let ix = env.claim_ix(out, ua);
        env.ok(&[ix], &[&p]);
        let a2 = env.user(&ua);
        if legs_win {
            let rep = env.events::<DebtRepaid>().into_iter().next().unwrap();
            assert_eq!(rep.amount_e6, r.deficit_e6.min(200 * USDC));
            assert_eq!(env.market(&out).fees_e6, fees0 + rep.amount_e6, "repayment goes to the fee pool -> insurance");
            assert_eq!(a2.debt_e6, r.deficit_e6 - rep.amount_e6);
            assert_eq!(a2.collateral_e6, (200 * USDC - rep.amount_e6) as i64);
        } else {
            assert_eq!((a2.collateral_e6, a2.debt_e6), (0, r.deficit_e6));
        }
        let ix = env.claim_ix(out, umm);
        env.ok(&[ix], &[&p]);
        env.check_conservation(&users, &[sp, out]);
        env.check_no_shortfall(&users, &[sp, out], [60_000_000, 60_000_000_000]);
    }
}
