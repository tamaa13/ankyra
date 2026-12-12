//! End-to-end tests on LiteSVM against the real program binary (target/deploy/ankyra.so).
//! Run: cargo build-sbf && cargo test --test e2e -- --nocapture
mod common;

use ankyra::{args::*, error::AnkyraError as E, events::*, state::*};
use anchor_lang::prelude::Pubkey;
use common::*;
use solana_signer::Signer;

const SOL: u8 = 0;
const USDC: u64 = 1_000_000;
/// SOL-PERP price ticks for a dollar price with 3 decimals.
fn sol_ticks(usd_milli: u64) -> u64 {
    usd_milli
}
/// A raw price with 8 decimals (expo -8) for a SOL price in milli-dollars.
fn raw(usd_milli: i64) -> i64 {
    usd_milli * 100_000
}

#[test]
fn perp_trade_margin_withdraw() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (alice, ua) = env.new_user(1_000 * USDC);
    let (bob, ub) = env.new_user(5_000 * USDC);
    let p = env.payer.insecure_clone();

    // bob rests 10 SOL ask @ 72.100
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_100), 10_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);
    let m = env.market(&perp);
    assert_eq!((m.ask_count, m.asks[0].qty_lots, m.asks[0].user), (1, 10_000, ub));

    // alice IOC buys 5 SOL up to 72.200 -> fills at the maker price 72.100
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_200), 5_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    println!("place_order (1 fill) CU = {}", env.last_cu);
    let fills = env.events::<Fill>();
    assert_eq!(fills.len(), 1);
    assert_eq!((fills[0].price_ticks, fills[0].qty_lots), (72_100, 5_000));
    let notional: u64 = 5_000 * 72_100; // micro-USDC (1 micro per lot per tick)
    let fee = (notional * 5).div_ceil(10_000);
    assert_eq!(fills[0].taker_fee_e6, fee);
    let a = env.user(&ua);
    let b = env.user(&ub);
    assert_eq!((a.perps[0].base_lots, a.perps[0].quote_e6), (5_000, -(notional as i64)));
    assert_eq!((b.perps[0].base_lots, b.perps[0].quote_e6), (-5_000, notional as i64));
    assert_eq!(a.collateral_e6, (1_000 * USDC - fee) as i64);
    assert_eq!((a.has_perp, b.has_perp), (1, 1));
    assert_eq!(env.market(&perp).open_interest_lots, 5_000);
    env.check_conservation(&[ua, ub], &[perp]);

    // a resting bid that would need far more margin than alice has
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(70_000), 1_000_000, ORDER_LIMIT), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &alice], E::InsufficientCollateral); // resting orders need free cash (R2)
    // a margin check without the oracle fails closed
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(70_000), 10, ORDER_LIMIT), &[perp], &[]);
    env.fails_with(&[ix], &[&p, &alice], E::MissingMarginAccount);
    // limit order crossing a maker that wasn't passed
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_100), 10, ORDER_LIMIT), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &alice], E::MakerAccountMissing);

    // withdraw: 5 SOL @72 needs IM = 10% = ~36 USDC
    let ix = env.withdraw_ix(&alice, 990 * USDC, &ctx);
    env.fails_with(&[ix], &[&p, &alice], E::InsufficientMargin);
    let before = env.token_balance(&ata(&alice.pubkey()));
    let ix = env.withdraw_ix(&alice, 900 * USDC, &ctx);
    env.ok(&[ix], &[&p, &alice]);
    assert_eq!(env.token_balance(&ata(&alice.pubkey())), before + 900 * USDC);
    env.check_conservation(&[ua, ub], &[perp]);

    // reduce-only close is always allowed, even below IM
    env.set_price(SOL, raw(66_000), env.now); // alice now deep under water vs IM
    let ix = env.order_ix(&bob, perp, order(ORDER_BID, sol_ticks(66_000), 5_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);
    let close = OrderArgs { reduce_only: true, ..order(ORDER_ASK, sol_ticks(66_000), 99_999, ORDER_IOC) };
    let ix = env.order_ix(&alice, perp, close, &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    let a = env.user(&ua);
    assert_eq!((a.perps[0].base_lots, a.perps[0].quote_e6, a.has_perp), (0, 0, 0));
    assert_eq!(env.market(&perp).open_interest_lots, 0);
    env.check_conservation(&[ua, ub], &[perp]);
}

#[test]
fn leverage_caps_are_10x_without_protection() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_000), 1_000_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);
    // 100 USDC at 10x: 13.8 SOL ~ $994 (+ fee) passes, 14 SOL ($1008) fails
    let (alice, _) = env.new_user(100 * USDC);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_000), 14_000, ORDER_IOC), &ctx, &[ub]);
    env.fails_with(&[ix], &[&p, &alice], E::InsufficientMargin);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_000), 13_800, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
}

#[test]
fn liquidation_and_insurance() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (liq, ul) = env.new_user(20_000 * USDC);
    let (funder, _) = env.new_user(0);
    env.fund_insurance(&funder, 1_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_000), 100_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);

    let (alice, ua) = env.new_user(100 * USDC);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_000), 13_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    let (carol, uc) = env.new_user(100 * USDC);
    let ix = env.order_ix(&carol, perp, order(ORDER_BID, sol_ticks(72_000), 13_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &carol]);
    let users = [ua, ub, ul, uc];
    env.check_conservation(&users, &[perp]);

    // -5.5%: alice still above MM
    env.set_time(env.now + 10);
    env.set_price(SOL, raw(68_000), env.now);
    let ix = env.liquidate_ix(&liq, ua, perp, 13_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::NotLiquidatable);

    // -7.6%: alice below MM, equity still positive -> no insurance
    env.set_price(SOL, raw(66_500), env.now);
    let ix = env.liquidate_ix(&liq, ua, perp, 13_000, &ctx);
    env.ok(&[ix], &[&p, &liq]);
    println!("liquidate CU = {}", env.last_cu);
    let ev = &env.events::<Liquidated>()[0];
    assert!(ev.equity_before_e6 < ev.mm_e6 as i64 && ev.equity_before_e6 > 0);
    assert_eq!((ev.lots, ev.insurance_used_e6), (13_000, 0));
    let a = env.user(&ua);
    assert_eq!(a.perps[0].base_lots, 0);
    assert!(a.collateral_e6 > 0);
    assert_eq!(env.user(&ul).perps[0].base_lots, 13_000);
    env.check_conservation(&users, &[perp]);

    // carol: -13.9% crash, negative equity -> liquidated flat, then resolve_bankruptcy: insurance covers it
    env.set_price(SOL, raw(62_000), env.now);
    let ins_before = env.token_balance(&insurance_pda());
    let ix = env.liquidate_ix(&liq, uc, perp, 13_000, &ctx);
    env.ok(&[ix], &[&p, &liq]);
    let ev = &env.events::<Liquidated>()[0];
    assert!(ev.equity_before_e6 < 0, "expected negative equity, got {}", ev.equity_before_e6);
    assert!(env.user(&uc).collateral_e6 < 0, "liquidation alone covers nothing");
    env.check_conservation(&users, &[perp]);
    let ix = env.resolve_ix(uc);
    env.ok(&[ix], &[&p]);
    let r = &env.events::<BankruptcyResolved>()[0];
    assert!(r.insurance_e6 > 0 && r.insurance_e6 == r.deficit_e6);
    assert_eq!(env.token_balance(&insurance_pda()), ins_before - r.insurance_e6);
    assert_eq!(env.user(&uc).collateral_e6, 0, "insurance tops the cash up to exactly zero");
    assert_eq!(env.user(&uc).debt_e6, r.deficit_e6, "the covered amount is recorded as debt");
    assert_eq!(env.config().total_insurance_paid_e6, r.insurance_e6);
    let ix = env.resolve_ix(uc);
    env.fails_with(&[ix], &[&p], E::NotBankrupt);
    env.check_conservation(&users, &[perp]);
    env.check_no_shortfall(&users, &[perp], [62_000_000, 60_000_000_000]);
}

#[test]
fn protection_opens_and_saves_the_position() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let t = env.now + 3_600;
    let strike = 70_000_000; // "SOL below $70 at T"
    let out = env.init_market(SOL, SIDE_BELOW, strike, t, SERIES_HOURLY);
    let ctx = [perp, out, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let (liq, _) = env.new_user(20_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_000), 100_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    // MM quotes the protection: bid 0.15 x 300, ask 0.20 x 500 (YES of "below 70")
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_BID, 15, 300, ORDER_POST_ONLY), order(ORDER_ASK, 20, 500, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    assert_eq!(env.user(&umm).locked_e6, 300 * 150_000 + 500 * 800_000);

    // 100 USDC: 15 SOL ($1080) is over 10x without protection...
    let (alice, ua) = env.new_user(100 * USDC);
    let perp_buy = order(ORDER_BID, sol_ticks(72_000), 15_000, ORDER_IOC);
    let ix = env.order_ix(&alice, perp, perp_buy, &ctx, &[ub]);
    env.fails_with(&[ix], &[&p, &alice], E::InsufficientMargin);
    // ...but works with 100 contracts of protection in the same instruction
    let prot = order(ORDER_BID, 20, 100, ORDER_IOC);
    let ix = env.protected_ix(&alice, perp, out, perp_buy, prot, &ctx, &[ub, umm]);
    env.ok(&[ix], &[&p, &alice]);
    println!("place_protected CU = {}", env.last_cu);
    let ev = &env.events::<ProtectedOpened>()[0];
    println!("IM without protection {} vs with {} (micro-USDC)", ev.im_without_e6, ev.im_with_e6);
    assert_eq!((ev.perp_lots, ev.contracts), (15_000, 100));
    assert!(ev.im_without_e6 >= 108_000_000 && ev.im_with_e6 < ev.im_without_e6 * 6 / 10);
    let a = env.user(&ua);
    assert_eq!((a.legs.iter().find(|l| l.market == out).unwrap().qty, a.leg_count), (100, 1));
    let m = env.market(&out);
    assert_eq!((m.open_pairs, m.escrow_e6, m.holders), (100, 100 * USDC, 2));
    let users = [ua, ub, umm];
    env.check_conservation(&users, &[perp, out]);

    // a dip to $69: unprotected this account would be liquidatable, protected it is not --
    // even though the MM's bid (0.15) is now stale vs the model (~0.99): maintenance values the
    // escrowed protection by the model, so pulling or leaving stale bids cannot trigger it.
    env.set_time(env.now + 60);
    env.set_price(SOL, raw(69_000), env.now);
    let ix = env.liquidate_ix(&liq, ua, perp, 15_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::NotLiquidatable);
    // the only bidder pulls its bids entirely (bid -> 0): still not liquidatable
    let ix = env.cancel_all_ix(&mm, out);
    env.ok(&[ix], &[&p, &mm]);
    assert_eq!(env.market(&out).bid_count, 0);
    let ix = env.liquidate_ix(&liq, ua, perp, 15_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::NotLiquidatable);
    // ...while initial checks still use min(bid, model) and refuse to over-credit:
    // model credit would allow withdrawing 10 USDC, the book cap (no bid) does not.
    let ix = env.withdraw_ix(&alice, 10 * USDC, &ctx);
    env.fails_with(&[ix], &[&p, &alice], E::InsufficientMargin);
    // same account without the protection leg would be liquidatable: E < MM
    {
        use ankyra::engine::{ctx::{MarginCtx, MarketSnap}, oracle::OraclePx, risk::account_risk};
        let cfg = env.config();
        let mut mctx = MarginCtx::default();
        mctx.put_market(MarketSnap::of(perp, &env.market(&perp), env.now)).unwrap();
        mctx.put_market(MarketSnap::of(out, &env.market(&out), env.now)).unwrap();
        mctx.oracles[0] = Some(OraclePx { price_e6: 69_000_000, publish_time: env.now, now: env.now });
        let u = env.user(&ua);
        let with = account_risk(&u, &cfg, &mctx, false, false).unwrap();
        let mut bare = u;
        bare.legs = Default::default();
        let without = account_risk(&bare, &cfg, &mctx, false, false).unwrap();
        println!("at $69: E/MM with protection {}/{}, without {}/{}", with.equity_e6, with.mm_e6, without.equity_e6, without.mm_e6);
        assert!(with.equity_e6 >= with.mm_e6 as i64);
        assert!(without.equity_e6 < without.mm_e6 as i64, "the protection must be what saves it");
        // the old rule (book-capped credit in maintenance) WOULD liquidate once the bid is gone
        let book_capped = account_risk(&u, &cfg, &mctx, true, false).unwrap();
        println!("at $69, no bid: book-capped E {} vs MM {} (old rule: liquidatable)", book_capped.equity_e6, with.mm_e6);
        assert!(book_capped.equity_e6 < with.mm_e6 as i64);
        // and the withdrawal above failed only because of the cap: model equity - IM > 10 USDC
        println!("free margin: model {} vs book-capped {}", with.equity_e6 - book_capped.im_e6 as i64, book_capped.equity_e6 - book_capped.im_e6 as i64);
        assert!(with.equity_e6 - book_capped.im_e6 as i64 > 10 * USDC as i64);
        assert!(book_capped.equity_e6 - (book_capped.im_e6 as i64) < 0);
    }

    // settlement at T: the first push at or after T; $69 < $70 -> YES (below) wins
    let ix = env.settle_ix(out, env.sol_oracle);
    env.fails_with(&[ix], &[&p], E::MarketNotExpired);
    env.set_time(t + 20);
    env.set_price(SOL, raw(69_000), t - 1);
    let ix = env.settle_ix(out, env.sol_oracle);
    env.fails_with(&[ix], &[&p], E::BadOracle); // publish_time < T
    env.set_price(SOL, raw(69_000), t + 3);
    let ix = env.settle_ix(out, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    let s = &env.events::<Settled>()[0];
    assert_eq!((s.outcome, s.late, s.price_e6), (OUTCOME_YES, false, 69_000_000));
    let ix = env.settle_ix(out, env.sol_oracle);
    env.fails_with(&[ix], &[&p], E::AlreadySettled);

    // equity now counts the settled leg at exactly 1 USDC per contract
    let coll_before = env.user(&ua).collateral_e6;
    for u in [ua, umm] {
        let ix = env.claim_ix(out, u);
        env.ok(&[ix], &[&p]);
    }
    assert_eq!(env.user(&ua).collateral_e6, coll_before + 100 * USDC as i64);
    let mmu = env.user(&umm);
    assert_eq!((mmu.locked_e6, mmu.leg_count), (0, 0), "claim releases the MM's resting orders");
    let m = env.market(&out);
    assert_eq!((m.escrow_e6, m.open_pairs, m.holders, m.bid_count, m.ask_count), (0, 0, 0, 0, 0));
    env.check_conservation(&users, &[perp, out]);

    // keeper closes the market and reclaims rent (rent must go to the keeper)
    let k = env.keeper.insecure_clone();
    let ix = env.close_market_ix(&k, out, p.pubkey());
    env.fails_with(&[ix], &[&p, &k], E::Unauthorized);
    let ix = env.close_market_ix(&k, out, k.pubkey());
    env.ok(&[ix], &[&p, &k]);
    assert!(env.events::<MarketClosed>()[0].settled);
    assert!(env.svm.get_account(&out).map(|a| a.lamports == 0).unwrap_or(true));
}

#[test]
fn settlement_rules_late_wrong_feed_and_ties() {
    let mut env = Env::new();
    env.init_protocol();
    let t = env.now + 600;
    let above = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    let below = env.init_market(SOL, SIDE_BELOW, 72_000_000, t, SERIES_DEMO10M);
    let p = env.payer.insecure_clone();
    env.set_time(t + 500);
    // wrong feed
    env.set_price(1, 6_000_000_000_000, t + 1);
    let ix = env.settle_ix(above, env.btc_oracle);
    env.fails_with(&[ix], &[&p], E::BadOracle);
    // exact tie at $72.00000000: both YES lose
    env.set_price(SOL, 7_200_000_000, t + 30);
    for m in [above, below] {
        let ix = env.settle_ix(m, env.sol_oracle);
        env.ok(&[ix], &[&p]);
        assert_eq!(env.market(&m).outcome, OUTCOME_NO);
    }
    // one micro-dollar above the strike (the push oracle's precision): above-YES wins
    let t2 = env.now + 600;
    let above2 = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t2, SERIES_DEMO10M);
    env.set_time(t2 + 10);
    env.set_price(SOL, 7_200_000_100, t2 + 1);
    let ix = env.settle_ix(above2, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    assert_eq!(env.market(&above2).outcome, OUTCOME_YES);
    // late: the first push after T comes more than 120 s after it: accepted but flagged
    let t3 = env.now + 600;
    let late = env.init_market(SOL, SIDE_ABOVE, 71_000_000, t3, SERIES_DEMO10M);
    env.set_time(t3 + 205);
    env.set_price(SOL, 7_300_000_000, t3 + 200);
    let ix = env.settle_ix(late, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    let s = &env.events::<Settled>()[0];
    assert!(s.late && env.market(&late).settled_late == 1);
    assert_eq!(s.outcome, OUTCOME_YES);
}

#[test]
fn funding_accrues_and_settles_without_creating_value() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(10_000 * USDC);
    let (alice, ua) = env.new_user(1_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_400), 50_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, sol_ticks(72_400), 5_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    // book: bid 72.300 (bob) / ask 72.400 -> mid 72.350 > oracle 72.000: longs pay
    let ix = env.order_ix(&bob, perp, order(ORDER_BID, sol_ticks(72_300), 1_000, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &bob]);
    let f = env.funding_ix(perp, env.sol_oracle);
    env.fails_with(std::slice::from_ref(&f), &[&p], E::FundingTooEarly);
    env.set_time(env.now + 3_600);
    env.set_price(SOL, raw(72_000), env.now);
    env.ok(&[f], &[&p]);
    let ev = &env.events::<FundingUpdated>()[0];
    // premium = 350/72000 = 4861 ppm; /8 = 607 -> capped at 500 ppm per hour
    assert_eq!(ev.rate_ppm, 500);
    assert!(env.market(&perp).cum_funding > 0);
    env.check_conservation(&[ua, ub], &[perp]);
    // alice's next action settles her funding: 5 SOL * $72 * 0.05% = $0.18
    let c0 = env.user(&ua).collateral_e6;
    let ix = env.withdraw_ix(&alice, USDC, &ctx);
    env.ok(&[ix], &[&p, &alice]);
    assert_eq!(c0 - env.user(&ua).collateral_e6, (USDC + 180_000) as i64);
    env.check_conservation(&[ua, ub], &[perp]);
}

#[test]
fn matching_priority_partials_postonly_selftrade_cancel() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (m1, u1) = env.new_user(10_000 * USDC);
    let (m2, u2) = env.new_user(10_000 * USDC);
    let (tk, ut) = env.new_user(10_000 * USDC);
    // asks: m1 72.100 x 300 (t0), m2 72.100 x 200 (t1), m1 72.050 x 100 (best price)
    for (who, px, q) in [(&m1, 72_100, 300), (&m2, 72_100, 200), (&m1, 72_050, 100)] {
        let ix = env.order_ix(who, perp, OrderArgs { client_order_id: px * 10 + q, ..order(ORDER_ASK, px, q, ORDER_LIMIT) }, &ctx, &[]);
        let w = who.insecure_clone();
        env.ok(&[ix], &[&p, &w]);
    }
    let ids: Vec<u64> = env.market(&perp).asks[..3].iter().map(|o| o.qty_lots).collect();
    assert_eq!(ids, vec![100, 300, 200]);
    // post-only crossing is rejected
    let ix = env.order_ix(&tk, perp, order(ORDER_BID, 72_050, 10, ORDER_POST_ONLY), &ctx, &[]);
    env.fails_with(&[ix], &[&p, &tk], E::PostOnlyWouldCross);
    // taker buys 350: 100 @72.050 (m1), 250 of m1's 300 @72.100 (time priority over m2)
    let ix = env.order_ix(&tk, perp, order(ORDER_BID, 72_100, 350, ORDER_IOC), &ctx, &[u1, u2]);
    env.ok(&[ix], &[&p, &tk]);
    let fills: Vec<(u64, u64)> = env.events::<Fill>().iter().map(|f| (f.price_ticks, f.qty_lots)).collect();
    assert_eq!(fills, vec![(72_050, 100), (72_100, 250)]);
    let m = env.market(&perp);
    assert_eq!((m.ask_count, m.asks[0].qty_lots, m.asks[0].user, m.asks[1].user), (2, 50, u1, u2));
    assert_eq!(env.user(&u1).perps[0].open_ask_lots, 50);
    // self-trade: m1 crossing its own ask cancels the resting order instead
    let ix = env.order_ix(&m1, perp, order(ORDER_BID, 72_100, 50, ORDER_IOC), &ctx, &[u2]);
    env.ok(&[ix], &[&p, &m1]);
    assert_eq!(env.events::<OrderCancelled>().len(), 1);
    assert_eq!(env.user(&u1).perps[0].open_ask_lots, 0);
    // cancel by client_order_id
    let cancel = anchor_lang::solana_program::instruction::Instruction::new_with_bytes(
        ankyra::ID,
        &anchor_lang::InstructionData::data(&ankyra::instruction::CancelOrder { order_id: 0, client_order_id: 72_100 * 10 + 200 }),
        anchor_lang::ToAccountMetas::to_account_metas(&ankyra::accounts::CancelOrder { owner: m2.pubkey(), user: u2, market: perp }, None),
    );
    env.ok(&[cancel], &[&p, &m2]);
    let m = env.market(&perp);
    assert_eq!((m.ask_count, env.user(&u2).perps[0].open_ask_lots), (0, 0));
    env.check_conservation(&[u1, u2, ut], &[perp]);
    let _ = Pubkey::default();
}

#[test]
fn worst_case_compute_units() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let sol_perp = market_pda(0, 0, 0, 0);
    let btc_perp = market_pda(1, 0, 0, 0);
    let t = env.now + 86_400;
    let mut outs = vec![];
    for (asset, side, k) in [
        (0u8, SIDE_BELOW, 70_000_000u64),
        (0, SIDE_BELOW, 68_000_000),
        (0, SIDE_ABOVE, 74_000_000),
        (0, SIDE_BELOW, 71_000_000),
        (1, SIDE_BELOW, 58_000_000_000),
        (1, SIDE_BELOW, 59_000_000_000),
        (1, SIDE_ABOVE, 61_000_000_000),
        (1, SIDE_BELOW, 57_500_000_000),
    ] {
        outs.push(env.init_market(asset, side, k, t, SERIES_DAILY));
    }
    let mut ctx = vec![sol_perp, btc_perp];
    ctx.extend(outs.iter());
    ctx.push(env.sol_oracle);
    ctx.push(env.btc_oracle);
    // one MM sub-account per outcome market quotes asks; 5 perp makers on SOL, 1 on BTC
    let mut out_makers = vec![];
    for o in &outs {
        let (mm, umm) = env.new_user(2_000 * USDC);
        let ix = env.order_ix(&mm, *o, order(ORDER_ASK, 30, 100, ORDER_POST_ONLY), &[*o, env.sol_oracle, env.btc_oracle], &[]);
        env.ok(&[ix], &[&p, &mm]);
        out_makers.push(umm);
    }
    let mut perp_makers = vec![];
    for i in 0..5u64 {
        let (mk, umk) = env.new_user(5_000 * USDC);
        let ix = env.order_ix(&mk, sol_perp, order(ORDER_ASK, 72_000 + i * 10, 300, ORDER_LIMIT), &[sol_perp, env.sol_oracle], &[]);
        env.ok(&[ix], &[&p, &mk]);
        perp_makers.push(umk);
    }
    let (bm, ubm) = env.new_user(20_000 * USDC);
    let ix = env.order_ix(&bm, btc_perp, order(ORDER_ASK, 600_000, 2_000, ORDER_LIMIT), &[btc_perp, env.btc_oracle], &[]);
    env.ok(&[ix], &[&p, &bm]);

    let (whale, uw) = env.new_user(450 * USDC);
    for (o, umm) in outs.iter().zip(out_makers.iter()) {
        let ix = env.order_ix(&whale, *o, order(ORDER_BID, 30, 10, ORDER_IOC), &ctx, &[*umm]);
        env.ok(&[ix], &[&p, &whale]);
    }
    assert_eq!(env.user(&uw).leg_count, 8);
    let ix = env.order_ix(&whale, btc_perp, order(ORDER_BID, 600_000, 1_000, ORDER_IOC), &ctx, &[ubm]);
    env.ok(&[ix], &[&p, &whale]);
    let cu_btc = env.last_cu;

    // taker order sweeping 5 SOL makers with 8 legs + 2 perps in the margin check
    let ix = env.order_ix(&whale, sol_perp, order(ORDER_BID, 72_100, 1_500, ORDER_IOC), &ctx, &perp_makers);
    env.ok(&[ix], &[&p, &whale]);
    let cu_sweep = env.last_cu;
    assert_eq!(env.events::<Fill>().len(), 5);
    // resting bid -> IM evaluated at both worst sides
    let ix = env.order_ix(&whale, sol_perp, order(ORDER_BID, 71_000, 500, ORDER_LIMIT), &ctx, &[]);
    env.ok(&[ix], &[&p, &whale]);
    let cu_rest = env.last_cu;
    let ix = env.withdraw_ix(&whale, 10 * USDC, &ctx);
    env.ok(&[ix], &[&p, &whale]);
    let cu_withdraw = env.last_cu;
    // liquidation with 8 legs (crash the price so it qualifies)
    let (liq, _) = env.new_user(50_000 * USDC);
    env.set_price(SOL, raw(52_000), env.now);
    env.set_price(1, 4_400_000_000_000, env.now);
    let ix = env.liquidate_ix(&liq, uw, btc_perp, 1_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::MissingMarginAccount); // resting SOL orders: SOL market must be writable
    let ix = env.liquidate_ix_w(&liq, uw, btc_perp, 1_000, &ctx, &[sol_perp]);
    env.ok(&[ix], &[&p, &liq]);
    let liq_ok = true;
    let cu_liq = env.last_cu;
    println!("worst case CU (8 legs, 2 perps): sweep 5 makers {cu_sweep}, BTC fill {cu_btc}, rest bid {cu_rest}, withdraw {cu_withdraw}, liquidate {cu_liq} (ok={liq_ok})");
    for cu in [cu_sweep, cu_btc, cu_rest, cu_withdraw, cu_liq] {
        assert!(cu < 400_000, "CU {cu} leaves too little headroom under 1.4M");
    }
}

#[test]
fn stale_sigma_pauses_new_risk_but_not_liquidation() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let t = env.now + 2 * 86_400;
    let out = env.init_market(SOL, SIDE_BELOW, 70_000_000, t, SERIES_WEEKLY);
    let ctx = [perp, out, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let (liq, _) = env.new_user(20_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, 72_000, 100_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    let ix = env.order_ix(&mm, out, order(ORDER_ASK, 20, 500, ORDER_POST_ONLY), &[out, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);
    let (alice, ua) = env.new_user(200 * USDC);
    let ix = env.protected_ix(&alice, perp, out, order(ORDER_BID, 72_000, 10_000, ORDER_IOC), order(ORDER_BID, 20, 100, ORDER_IOC), &ctx, &[ub, umm]);
    env.ok(&[ix], &[&p, &alice]);

    // 7 hours without a σ update (price stays fresh)
    env.set_time(env.now + 7 * 3_600);
    env.set_price(SOL, raw(72_000), env.now);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, 72_000, 1_000, ORDER_IOC), &ctx, &[ub]);
    env.fails_with(&[ix], &[&p, &alice], E::SigmaStale);
    // liquidation checks keep working with the last σ (not the book): healthy -> NotLiquidatable
    let ix = env.liquidate_ix(&liq, ua, perp, 10_000, &ctx);
    env.fails_with(&[ix], &[&p, &liq], E::NotLiquidatable);
    // reducing risk is always allowed
    let ix = env.order_ix(&bob, perp, order(ORDER_BID, 71_900, 1_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    let close = OrderArgs { reduce_only: true, ..order(ORDER_ASK, 71_900, 500, ORDER_IOC) };
    let ix = env.order_ix(&alice, perp, close, &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    // the vol authority (keeper) refreshes σ -> new risk is accepted again
    let k = env.keeper.insecure_clone();
    let set = anchor_lang::solana_program::instruction::Instruction::new_with_bytes(
        ankyra::ID,
        &anchor_lang::InstructionData::data(&ankyra::instruction::SetSigma { asset_id: 0, sigma_bps: 6200 }),
        anchor_lang::ToAccountMetas::to_account_metas(&ankyra::accounts::SetSigma { keeper: k.pubkey(), config: config_pda() }, None),
    );
    env.ok(std::slice::from_ref(&set), &[&p, &k]);
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, 72_000, 1_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    // only the keeper may set σ
    let bad = anchor_lang::solana_program::instruction::Instruction::new_with_bytes(
        ankyra::ID,
        &anchor_lang::InstructionData::data(&ankyra::instruction::SetSigma { asset_id: 0, sigma_bps: 100 }),
        anchor_lang::ToAccountMetas::to_account_metas(&ankyra::accounts::SetSigma { keeper: alice.pubkey(), config: config_pda() }, None),
    );
    env.fails_with(&[bad], &[&p, &alice], E::Unauthorized);
}

#[test]
fn auto_roll_before_expiry_cap_and_closed_positions() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(SOL, 0, 0, 0);
    let old = env.init_market(SOL, SIDE_BELOW, 70_000_000, t0 + 4 * 3_600, SERIES_DAILY);
    let new = env.init_market(SOL, SIDE_BELOW, 70_000_000, t0 + 28 * 3_600, SERIES_DAILY);
    let other = env.init_market(SOL, SIDE_ABOVE, 70_000_000, t0 + 28 * 3_600, SERIES_DAILY);
    let ctx = [perp, old, new, env.sol_oracle];
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (mm, umm) = env.new_user(10_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, 72_000, 100_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    // MM: old market bid 0.10 / ask 0.20, new market ask 0.25 (YES of "below 70")
    let ix = env.orders_ix(&mm, old, vec![order(ORDER_BID, 10, 1_000, ORDER_POST_ONLY), order(ORDER_ASK, 20, 1_000, ORDER_POST_ONLY)], &[old, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&mm, new, order(ORDER_ASK, 25, 1_000, ORDER_POST_ONLY), &[old, new, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);

    // three protected users: alice (cap 20), carol (cap 5), dave (closes before the roll)
    let mut who = vec![];
    for cap in [20 * USDC, 5 * USDC, 20 * USDC] {
        let (o, u) = env.new_user(200 * USDC);
        let ix = env.protected_ix(&o, perp, old, order(ORDER_BID, 72_000, 10_000, ORDER_IOC), order(ORDER_BID, 20, 100, ORDER_IOC), &ctx, &[ub, umm]);
        env.ok(&[ix], &[&p, &o]);
        let ix = env.auto_roll_ix(&o, old, cap);
        env.ok(&[ix], &[&p, &o]);
        who.push((o, u));
    }
    let (alice, ua) = (&who[0].0.insecure_clone(), who[0].1);
    let (_, uc) = (&who[1].0, who[1].1);
    let (dave, ud) = (&who[2].0.insecure_clone(), who[2].1);
    assert_eq!(env.user(&ua).legs.iter().find(|l| l.market == old).unwrap().roll_max_premium_e6, 20 * USDC);
    // opting in a market you don't hold fails
    let ix = env.auto_roll_ix(alice, new, 1);
    env.fails_with(&[ix], &[&p, alice], E::RollNotAllowed);

    let args = RollArgs { close_price_ticks: 10, open_price_ticks: 25, contracts: 0 };
    // too early: window is the last min(1h, life/4) before expiry
    let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::RollWindow);
    // only the keeper
    let ix = env.roll_ix(alice, ua, old, new, args, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, alice], E::Unauthorized);
    // the new market must be the same asset/side, later expiry
    env.set_time(t0 + 4 * 3_600 - 1_800);
    env.set_price(SOL, raw(72_000), env.now);
    let ix = env.roll_ix(&k, ua, old, other, args, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::WrongMarket);

    // dave closes his protection before the keeper gets there -> no roll
    let close = OrderArgs { reduce_only: true, ..order(ORDER_ASK, 10, 100, ORDER_IOC) };
    let ix = env.order_ix(dave, old, close, &ctx, &[umm]);
    env.ok(&[ix], &[&p, dave]);
    assert!(env.user(&ud).legs.iter().all(|l| l.market != old));
    let ix = env.roll_ix(&k, ud, old, new, args, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::RollNotAllowed);

    // carol: premium 100*(0.25-0.10) = 15 USDC > cap 5 -> skipped, event, nothing traded
    let before = env.user(&uc);
    let ix = env.roll_ix(&k, uc, old, new, args, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &k]);
    let sk = &env.events::<RollSkipped>()[0];
    assert_eq!((sk.reason, sk.est_premium_e6, sk.max_premium_e6), (1, 15 * USDC as i64, 5 * USDC));
    let after = env.user(&uc);
    assert_eq!((after.collateral_e6, after.legs.iter().find(|l| l.market == old).unwrap().qty), (before.collateral_e6, 100));
    assert!(after.legs.iter().all(|l| l.market != new));
    // not enough liquidity at the limit -> skipped with reason 2
    let ix = env.roll_ix(&k, ua, old, new, RollArgs { open_price_ticks: 24, ..args }, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &k]);
    assert_eq!(env.events::<RollSkipped>()[0].reason, 2);

    // alice: within cap -> rolled before expiry
    let c0 = env.user(&ua).collateral_e6;
    let ix = env.roll_ix(&k, ua, old, new, args, &ctx, &[umm]);
    env.ok(&[ix], &[&p, &k]);
    println!("roll_protection CU = {}", env.last_cu);
    let ev = &env.events::<ProtectionRolled>()[0];
    assert_eq!((ev.closed_contracts, ev.opened_contracts, ev.premium_e6), (100, 100, 15 * USDC as i64));
    let a = env.user(&ua);
    assert_eq!(c0 - a.collateral_e6, 15 * USDC as i64);
    assert!(a.legs.iter().all(|l| l.market != old), "old leg closed and slot freed");
    let nl = a.legs.iter().find(|l| l.market == new).unwrap();
    assert_eq!((nl.qty, nl.roll_max_premium_e6), (100, 20 * USDC), "opt-in moves to the new leg");
    env.check_conservation(&[ua, uc, ud, ub, umm], &[perp, old, new, other]);
    // after expiry nothing can be rolled from the old market
    env.set_time(t0 + 4 * 3_600 + 1);
    env.set_price(SOL, raw(72_000), env.now);
    let ix = env.roll_ix(&k, uc, old, new, args, &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::RollWindow);
}

#[test]
fn close_empty_unsettled_market_for_ladder_recentring() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t = env.now + 3_600;
    let m = env.init_market(SOL, SIDE_BELOW, 66_000_000, t, SERIES_DAILY);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let (alice, ua) = env.new_user(500 * USDC);
    // resting orders -> refused
    let ix = env.order_ix(&mm, m, order(ORDER_ASK, 10, 100, ORDER_POST_ONLY), &[m, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.close_market_ix(&k, m, k.pubkey());
    env.fails_with(&[ix], &[&p, &k], E::MarketHasHolders);
    // open interest (alice holds YES, MM holds NO) -> refused even with an empty book
    let ix = env.order_ix(&alice, m, order(ORDER_BID, 10, 100, ORDER_IOC), &[m, env.sol_oracle], &[umm]);
    env.ok(&[ix], &[&p, &alice]);
    assert_eq!((env.market(&m).open_pairs, env.market(&m).ask_count), (100, 0));
    let ix = env.close_market_ix(&k, m, k.pubkey());
    env.fails_with(&[ix], &[&p, &k], E::MarketHasHolders);
    // both sides unwind: alice sells her YES back to the MM -> pairs burn, nobody holds anything
    let ix = env.order_ix(&mm, m, order(ORDER_BID, 10, 100, ORDER_POST_ONLY), &[m, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&alice, m, OrderArgs { reduce_only: true, ..order(ORDER_ASK, 10, 100, ORDER_IOC) }, &[m, env.sol_oracle], &[umm]);
    env.ok(&[ix], &[&p, &alice]);
    let mk = env.market(&m);
    assert_eq!((mk.open_pairs, mk.escrow_e6, mk.holders, mk.bid_count, mk.ask_count), (0, 0, 0, 0, 0));
    // not the keeper -> refused; rent to someone else -> refused
    let ix = env.close_market_ix(&alice, m, alice.pubkey());
    env.fails_with(&[ix], &[&p, &alice], E::Unauthorized);
    let ix = env.close_market_ix(&k, m, p.pubkey());
    env.fails_with(&[ix], &[&p, &k], E::Unauthorized);
    // a second empty market inside the last 5 minutes -> refused (must settle first)
    let late = env.init_market(SOL, SIDE_BELOW, 67_000_000, env.now + 200, SERIES_DEMO10M);
    let ix = env.close_market_ix(&k, late, k.pubkey());
    env.fails_with(&[ix], &[&p, &k], E::NotSettled);
    // empty and early -> closed, rent back to the keeper, event emitted
    let before = env.svm.get_account(&k.pubkey()).unwrap().lamports;
    let rent = env.svm.get_account(&m).unwrap().lamports;
    let ix = env.close_market_ix(&k, m, k.pubkey());
    env.ok(&[ix], &[&p, &k]);
    let ev = &env.events::<MarketClosed>()[0];
    assert_eq!((ev.settled, ev.rent_lamports), (false, rent));
    assert_eq!(env.svm.get_account(&k.pubkey()).unwrap().lamports, before + rent);
    assert!(env.svm.get_account(&m).map(|a| a.lamports == 0).unwrap_or(true));
    env.check_conservation(&[ua, umm], &[]);
    // the keeper can re-list the same PDA later
    env.init_market(SOL, SIDE_BELOW, 66_000_000, t, SERIES_DAILY);
}

/// Bad-debt path: the price gaps through the bankruptcy price before anyone can liquidate.
/// Waterfall: own collateral -> insurance -> socialized loss to the opposite side -> bad_debt.
#[test]
fn bad_debt_gap_through_bankruptcy() {
    for insurance_usdc in [1_000u64, 10] {
        let mut env = Env::new();
        env.init_protocol();
        let perp = market_pda(SOL, 0, 0, 0);
        let ctx = [perp, env.sol_oracle];
        let p = env.payer.insecure_clone();
        let (bob, ub) = env.new_user(50_000 * USDC); // the short side (counterparty)
        let (liq, ul) = env.new_user(50_000 * USDC);
        let (funder, _) = env.new_user(0);
        env.fund_insurance(&funder, insurance_usdc * USDC);
        let ix = env.order_ix(&bob, perp, order(ORDER_ASK, 72_000, 100_000, ORDER_LIMIT), &ctx, &[]);
        env.ok(&[ix], &[&p, &bob]);
        let (alice, ua) = env.new_user(100 * USDC);
        let ix = env.order_ix(&alice, perp, order(ORDER_BID, 72_000, 13_000, ORDER_IOC), &ctx, &[ub]);
        env.ok(&[ix], &[&p, &alice]); // ~9.4x long, bankruptcy price ~ $64.3
        // gap: $72 -> $60 in one oracle update (no liquidation possible in between)
        env.set_time(env.now + 30);
        env.set_price(SOL, raw(60_000), env.now);
        let ins0 = env.token_balance(&insurance_pda());
        let fees0 = env.market(&perp).fees_e6;
        let liq_coll0 = env.user(&ul).collateral_e6;
        let ix = env.liquidate_ix(&liq, ua, perp, 13_000, &ctx);
        env.ok(&[ix], &[&p, &liq]);
        let ev = env.events::<Liquidated>().into_iter().next().unwrap();
        let users = [ua, ub, ul];
        env.check_conservation(&users, &[perp]);
        // the waterfall runs in resolve_bankruptcy (permissionless) once the account is flat
        let ix = env.resolve_ix(ua);
        env.ok(&[ix], &[&p]);
        let res = env.events::<BankruptcyResolved>().into_iter().next().unwrap();
        let soc = env.events::<SocializedLoss>();
        let a = env.user(&ua);
        let notional = 13_000u64 * 60_000_000 / 1_000;
        let liq_half = (notional / 100).div_ceil(1) / 2; // 1% fee, half
        println!(
            "insurance {insurance_usdc} USDC: equity_before {} insurance_used {} (fund {} -> {}), socialized {:?}, bankrupt collateral after {}",
            ev.equity_before_e6, res.insurance_e6, ins0, env.token_balance(&insurance_pda()), soc.first().map(|e| (e.amount_e6, e.per_lot_e12, e.paying_side)), a.collateral_e6
        );
        assert!(ev.equity_before_e6 < 0);
        assert_eq!(a.collateral_e6, 0, "the bankrupt account ends at exactly zero");
        assert_eq!(env.market(&perp).fees_e6, fees0, "bankrupt: the fee-pool half of the liq fee is waived");
        // H1: rewards come only from the target's remaining equity, never from insurance or
        // socialized funds; a bankrupt target pays the liquidator nothing (and it pays no loss)
        assert_eq!(env.user(&ul).collateral_e6, liq_coll0, "liquidator gets no reward from a bankrupt account");
        let _ = liq_half;
        let deficit = (-ev.equity_before_e6) as u64;
        assert_eq!((res.deficit_e6, a.debt_e6), (deficit, deficit));
        if insurance_usdc >= 1_000 {
            assert_eq!(res.insurance_e6, deficit);
            assert!(soc.is_empty());
        } else {
            assert_eq!(res.insurance_e6, 10 * USDC);
            let s = &soc[0];
            assert_eq!((s.paying_side, s.amount_e6, s.open_interest_lots), (1, deficit - 10 * USDC, 13_000));
            assert_eq!(env.config().total_socialized_e6, s.amount_e6);
            // bob (the only short) pays it the next time his account is touched
            let b0 = env.user(&ub).collateral_e6;
            let ix = env.withdraw_ix(&bob, USDC, &ctx);
            env.ok(&[ix], &[&p, &bob]);
            let paid = b0 - env.user(&ub).collateral_e6 - USDC as i64;
            let expect = (13_000i128 * s.per_lot_e12 as i128 + 999_999) / 1_000_000;
            println!("bob paid {paid} for a socialized deficit of {}", s.amount_e6);
            assert_eq!(paid as i128, expect);
            assert!(paid as u64 >= s.amount_e6 && paid as u64 <= s.amount_e6 + 1, "pro-rata, rounded against the payer by at most 1 unit");
            env.check_conservation(&users, &[perp]);
        }
        // no uncovered shortfall either way: every positive balance is backed by the vault
        env.check_no_shortfall(&users, &[perp], [60_000_000, 60_000_000_000]);
    }
}

/// CU per instruction on a typical path (for SECURITY.md). Every value must stay well under the
/// 200k per-instruction default so clients never need a compute-budget instruction.
#[test]
fn cu_report_per_instruction() {
    let mut env = Env::new();
    let mut rows: Vec<(String, u64)> = vec![];
    env.init_protocol(); // init_config, set_asset x2, init_market x2 inside
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let perp = market_pda(SOL, 0, 0, 0);
    let t = env.now + 3_600;
    let out = env.init_market(SOL, SIDE_BELOW, 70_000_000, t, SERIES_HOURLY);
    rows.push(("init_market (outcome)".into(), env.last_cu));
    let (bob, ub) = env.new_user(10_000 * USDC);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let (alice, ua) = env.new_user(500 * USDC);
    let d = env.deposit_ix(&alice, USDC);
    env.ok(&[d], &[&p, &alice]);
    rows.push(("deposit".into(), env.last_cu));
    let ctx = [perp, out, env.sol_oracle];
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, 72_000, 50_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    rows.push(("place_order (rest, perp)".into(), env.last_cu));
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_BID, 15, 300, ORDER_POST_ONLY), order(ORDER_ASK, 20, 300, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    rows.push(("place_orders (2 PostOnly, outcome)".into(), env.last_cu));
    let ix = env.order_ix(&alice, perp, order(ORDER_BID, 72_000, 1_000, ORDER_IOC), &ctx, &[ub]);
    env.ok(&[ix], &[&p, &alice]);
    rows.push(("place_order (IOC, 1 fill, perp)".into(), env.last_cu));
    let ix = env.protected_ix(&alice, perp, out, order(ORDER_BID, 72_000, 1_000, ORDER_IOC), order(ORDER_BID, 20, 20, ORDER_IOC), &ctx, &[ub, umm]);
    env.ok(&[ix], &[&p, &alice]);
    rows.push(("place_protected".into(), env.last_cu));
    let ix = env.cancel_all_ix(&bob, perp);
    env.ok(&[ix], &[&p, &bob]);
    rows.push(("cancel_all".into(), env.last_cu));
    let ix = env.withdraw_ix(&alice, USDC, &ctx);
    env.ok(&[ix], &[&p, &alice]);
    rows.push(("withdraw (perp + 1 leg)".into(), env.last_cu));
    env.set_time(env.now + 3_600);
    env.set_price(SOL, raw(72_000), env.now);
    let ix = env.funding_ix(perp, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    rows.push(("crank_funding".into(), env.last_cu));
    let ix = env.auto_roll_ix(&alice, out, 5 * USDC);
    env.ok(&[ix], &[&p, &alice]);
    rows.push(("set_auto_roll".into(), env.last_cu));
    env.set_time(t + 5);
    env.set_price(SOL, raw(69_000), t + 1);
    let ix = env.settle_ix(out, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    rows.push(("settle_outcome".into(), env.last_cu));
    let ix = env.claim_ix(out, ua);
    env.ok(&[ix], &[&p]);
    rows.push(("claim".into(), env.last_cu));
    let ix = env.claim_ix(out, umm);
    env.ok(&[ix], &[&p]);
    rows.push(("claim (releases resting orders)".into(), env.last_cu));
    let ix = env.close_market_ix(&k, out, k.pubkey());
    env.ok(&[ix], &[&p, &k]);
    rows.push(("close_market".into(), env.last_cu));
    println!("| Instruction (typical path) | CU |\n|---|---|");
    for (n, c) in &rows {
        println!("| {n} | {c} |");
        assert!(*c < 200_000, "{n} uses {c} CU");
    }
}

/// An outcome cannot be traded after T (MarketExpired), nor after settlement
/// (MarketNotActive). On devnet the keeper settles and closes within seconds, so this is the proof.
#[test]
fn outcome_trading_stops_at_expiry_and_after_settlement() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t = env.now + 600;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    let ctx = [out, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (a, _ua) = env.new_user(100 * USDC);
    let ix = env.order_ix(&mm, out, order(ORDER_ASK, 50, 100, ORDER_POST_ONLY), &ctx, &[]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.order_ix(&a, out, order(ORDER_BID, 50, 1, ORDER_IOC), &ctx, &[umm]);
    env.ok(&[ix], &[&p, &a]); // trading works before T
    env.set_time(t);
    env.set_price(SOL, raw(72_100), t);
    let ix = env.order_ix(&a, out, order(ORDER_BID, 50, 1, ORDER_IOC), &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &a], E::MarketExpired);
    let ix = env.settle_ix(out, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    let ix = env.order_ix(&a, out, order(ORDER_BID, 50, 1, ORDER_IOC), &ctx, &[umm]);
    env.fails_with(&[ix], &[&p, &a], E::MarketNotActive);
}

/// The protection leg of place_protected is fill-or-kill: filled 0 or partly, the whole instruction fails and the perp is
/// not opened (nothing moves: the maker's quotes and the taker's book are as before); filled in full, both open.
#[test]
fn protected_order_is_fill_or_kill_for_the_protection() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let t = env.now + 3_600;
    let out = env.init_market(SOL, SIDE_BELOW, 70_000_000, t, SERIES_HOURLY);
    let ctx = [perp, out, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_000), 100_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    let (alice, ua) = env.new_user(1_000 * USDC);
    let perp_buy = order(ORDER_BID, sol_ticks(72_000), 15_000, ORDER_IOC);
    let prot = order(ORDER_BID, 20, 100, ORDER_IOC);

    // filled 0: no ask on the protection's book
    let ix = env.protected_ix(&alice, perp, out, perp_buy, prot, &ctx, &[ub, umm]);
    env.fails_with(&[ix], &[&p, &alice], E::ProtectionNotFilled);
    assert_eq!(env.user(&ua).perps[0].base_lots, 0, "no perp without its protection");

    // filled partly: 50 on offer for an order of 100
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_ASK, 20, 50, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.protected_ix(&alice, perp, out, perp_buy, prot, &ctx, &[ub, umm]);
    env.fails_with(&[ix], &[&p, &alice], E::ProtectionNotFilled);
    assert_eq!(env.user(&ua).perps[0].base_lots, 0);
    assert!(env.user(&ua).legs.iter().all(|l| l.qty == 0), "no contracts either: the whole instruction reverted");
    assert_eq!(env.market(&out).asks[0].qty_lots, 50, "the maker's quote is untouched");

    // filled in full: both open
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_ASK, 20, 450, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let ix = env.protected_ix(&alice, perp, out, perp_buy, prot, &ctx, &[ub, umm]);
    env.ok(&[ix], &[&p, &alice]);
    let u = env.user(&ua);
    assert_eq!(u.perps[0].base_lots, 15_000);
    assert_eq!(u.legs.iter().find(|l| l.market == out).map(|l| l.qty), Some(100));
    let ev = &env.events::<ProtectedOpened>()[0];
    assert_eq!((ev.perp_lots, ev.contracts), (15_000, 100));
}

/// place_protected_with_expiry: the same fill-or-kill rule, and both orders refused once the expiry has passed.
#[test]
fn protected_order_with_expiry() {
    let mut env = Env::new();
    env.init_protocol();
    let perp = market_pda(SOL, 0, 0, 0);
    let t = env.now + 3_600;
    let out = env.init_market(SOL, SIDE_BELOW, 70_000_000, t, SERIES_HOURLY);
    let ctx = [perp, out, env.sol_oracle];
    let p = env.payer.insecure_clone();
    let (bob, ub) = env.new_user(50_000 * USDC);
    let (mm, umm) = env.new_user(5_000 * USDC);
    let ix = env.order_ix(&bob, perp, order(ORDER_ASK, sol_ticks(72_000), 100_000, ORDER_LIMIT), &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &bob]);
    let ix = env.orders_ix(&mm, out, vec![order(ORDER_ASK, 20, 60, ORDER_POST_ONLY)], &[out, env.sol_oracle]);
    env.ok(&[ix], &[&p, &mm]);
    let (alice, ua) = env.new_user(1_000 * USDC);
    let perp_buy = order(ORDER_BID, sol_ticks(72_000), 15_000, ORDER_IOC);
    // partly on offer (60 of 100): refused, expiry or not
    let ix = env.protected_expiry_ix(&alice, perp, out, perp_buy, order(ORDER_BID, 20, 100, ORDER_IOC), env.now + 60, &ctx, &[ub, umm]);
    env.fails_with(&[ix], &[&p, &alice], E::ProtectionNotFilled);
    // landing at the expiry: refused
    let ix = env.protected_expiry_ix(&alice, perp, out, perp_buy, order(ORDER_BID, 20, 50, ORDER_IOC), env.now, &ctx, &[ub, umm]);
    env.fails_with(&[ix], &[&p, &alice], E::OrderExpired);
    assert_eq!(env.user(&ua).perps[0].base_lots, 0);
    // in time and filled in full: both open
    let ix = env.protected_expiry_ix(&alice, perp, out, perp_buy, order(ORDER_BID, 20, 50, ORDER_IOC), env.now + 60, &ctx, &[ub, umm]);
    env.ok(&[ix], &[&p, &alice]);
    assert_eq!(env.user(&ua).perps[0].base_lots, 15_000);
    assert_eq!(env.user(&ua).legs.iter().find(|l| l.market == out).map(|l| l.qty), Some(50));
}
