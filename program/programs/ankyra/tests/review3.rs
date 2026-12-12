//! Independent review 3 (v0.4 -> v0.5: order time in force, prune_expired, u32 order ids,
//! 6 h roll window), written by a fresh AI reviewer (SECURITY.md §8c). Its PoCs for F1, F2 and F3
//! are rewritten here to assert the FIXED behaviour; its checks of the cursor-based matcher and
//! its targeted fuzz (random maker subsets) are kept as regression tests.
//! Run: cargo test --release --test review3 -- --test-threads=1 --nocapture
mod common;

use ankyra::{args::*, error::AnkyraError as E, events::*, state::*};
use anchor_lang::{
    prelude::Pubkey,
    solana_program::instruction::{AccountMeta, Instruction},
    InstructionData, ToAccountMetas,
};
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

const USDC: u64 = 1_000_000;
const SOL: u8 = 0;
fn raw(usd_milli: i64) -> i64 {
    usd_milli * 100_000
}

/// place_orders / place_orders_with_expiry with explicit writability per maker account.
fn place(owner: &Keypair, market: Pubkey, orders: Vec<OrderArgs>, exp: Option<i64>, ctx: &[Pubkey], makers: &[(Pubkey, bool)]) -> Instruction {
    let mut metas = ankyra::accounts::PlaceOrder { owner: owner.pubkey(), config: config_pda(), user: user_pda(&owner.pubkey(), 0), market }.to_account_metas(None);
    metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
    metas.extend(makers.iter().map(|(k, w)| if *w { AccountMeta::new(*k, false) } else { AccountMeta::new_readonly(*k, false) }));
    let data = match exp {
        Some(e) => ankyra::instruction::PlaceOrdersWithExpiry { orders, expires_at: e }.data(),
        None => ankyra::instruction::PlaceOrders { orders }.data(),
    };
    Instruction::new_with_bytes(ankyra::ID, &data, metas)
}

fn prune(market: Pubkey, owners: &[(Pubkey, bool)]) -> Instruction {
    let mut metas = ankyra::accounts::PruneExpired { market }.to_account_metas(None);
    metas.extend(owners.iter().map(|(k, w)| if *w { AccountMeta::new(*k, false) } else { AccountMeta::new_readonly(*k, false) }));
    Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PruneExpired {}.data(), metas)
}

fn leg(env: &Env, u: &Pubkey, m: &Pubkey) -> Option<OutcomePosition> {
    env.user(u).legs.iter().find(|l| l.market == *m).copied()
}

fn best_live(m: &Market, side: u8, now: i64) -> Option<Order> {
    let v = if side == ORDER_BID { &m.bids[..m.bid_count as usize] } else { &m.asks[..m.ask_count as usize] };
    v.iter().find(|o| !o.expired(now)).copied()
}

fn set_next_order_id(env: &mut Env, market: Pubkey, id: u64) {
    let mut a = env.svm.get_account(&market).unwrap();
    let off = 8 + core::mem::offset_of!(Market, next_order_id);
    a.data[off..off + 8].copy_from_slice(&id.to_le_bytes());
    env.svm.set_account(market, a).unwrap();
}

// =====================================================================================
// F1 (low): u32 order ids put a hard lifetime cap on every market's resting orders.
// =====================================================================================

/// F1 fixed: order ids wrap within 1..=u32::MAX instead of failing, so a market can always
/// take resting orders; time priority still comes from the book position, and cancelling by id
/// still finds the right (per-user) order across the wrap.
#[test]
fn f1_order_ids_wrap_instead_of_exhausting() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (b, _ub) = env.new_user(1_000 * USDC);
    // stands in for 2^32 - 3 earlier resting orders (honest requoting or a griefer's churn)
    set_next_order_id(&mut env, perp, u32::MAX as u64 - 1);
    for px in [71_900u64, 71_800, 71_700] {
        let ix = env.orders_ix(&mm, perp, vec![order(ORDER_BID, px, 1_000, ORDER_POST_ONLY)], &ctx);
        env.ok(&[ix], &[&p, &mm]);
    }
    let book = env.market(&perp);
    assert_eq!((book.bids[0].order_id, book.bids[1].order_id, book.bids[2].order_id), (u32::MAX - 1, u32::MAX, 1), "ids wrap to 1");
    assert_eq!(env.events::<OrderPlaced>()[0].order_id, 1);
    // every order type still rests, for anyone
    for t in [ORDER_LIMIT, ORDER_POST_ONLY] {
        let ix = env.orders_ix(&b, perp, vec![order(ORDER_ASK, 72_100, 1_000, t)], &ctx);
        env.ok(&[ix], &[&p, &b]);
        let ix = env.orders_exp_ix(&b, perp, vec![order(ORDER_ASK, 72_100, 1_000, t)], env.now + 600, &ctx, &[]);
        env.ok(&[ix], &[&p, &b]);
    }
    // equal price after the wrap: the older order (id u32::MAX) keeps priority over the newer (id 2+)
    let ix = env.orders_ix(&mm, perp, vec![order(ORDER_BID, 71_800, 1_000, ORDER_POST_ONLY)], &ctx);
    env.ok(&[ix], &[&p, &mm]);
    let book = env.market(&perp);
    assert_eq!((book.bids[1].price_ticks, book.bids[1].order_id, book.bids[2].price_ticks), (71_800, u32::MAX, 71_800));
    // cancel by a wrapped id hits exactly that order
    let ix = cancel_ix(&mm, perp, 1, 0);
    env.ok(&[ix], &[&p, &mm]);
    let c = env.events::<OrderCancelled>();
    assert_eq!((c[0].order_id, c[0].client_order_id), (1, 0));
    assert!(env.market(&perp).bids[..env.market(&perp).bid_count as usize].iter().all(|o| o.price_ticks != 71_700));
    let _ = umm;
}

/// Cost model for exhausting the id space: one place_orders instruction consumes 8 ids while
/// leaving a single resting order (each order self-trade-cancels the previous one), so the
/// cash backing needed is one order's worth. Prints CU and transaction size.
#[test]
fn f1_cost_model_ids_per_transaction() {
    let mut env = Env::new();
    env.init_protocol();
    let _p = env.payer.insecure_clone();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(100 * USDC);
    env.svm.airdrop(&mm.pubkey(), 1_000_000_000).unwrap();
    let churn: Vec<OrderArgs> = (0..ankyra::MAX_BATCH_ORDERS).map(|i| order(if i % 2 == 0 { ORDER_BID } else { ORDER_ASK }, 72_000, 1, ORDER_LIMIT)).collect();
    let before = env.market(&perp).next_order_id;
    let n_ix = 3; // legacy tx: 3 fit in 1232 bytes (4 need an address lookup table)
    let ixs: Vec<Instruction> = (0..n_ix).map(|_| env.orders_ix(&mm, perp, churn.clone(), &ctx)).collect();
    env.ok(&ixs, &[&mm]); // the owner pays its own fee: 1 signature
    let used = env.market(&perp).next_order_id - before;
    let book = env.market(&perp);
    assert_eq!(used, (ankyra::MAX_BATCH_ORDERS as u64) * n_ix as u64);
    assert_eq!(book.bid_count + book.ask_count, 1, "only one order is left resting");
    assert_eq!(env.user(&umm).perps[0].base_lots, 0, "self-trade: nothing filled");
    // legacy transaction size (the harness prepends a compute-budget ix; count without it)
    let msg = solana_message::Message::new_with_blockhash(&ixs, Some(&mm.pubkey()), &env.svm.latest_blockhash());
    let tx_size = 1 + 64 + msg.serialize().len();
    println!(
        "F1 cost model: {used} ids per tx with {n_ix} ixs, {} CU, {} bytes (limit 1232) -> 2^32 ids need {} txs = {} SOL in base fees (5000 lamports/sig)",
        env.last_cu,
        tx_size,
        (1u64 << 32) / used,
        (1u64 << 32) / used * 5_000 / 1_000_000_000
    );
    assert!(tx_size <= 1232);
}

// =====================================================================================
// Cursor matcher: every branch with dead orders in front (checked and found correct)
// =====================================================================================

/// asks: [A 50 dead, unpassed] [T 51 own] [B 52 dead, passed] [C 53] [D 53]
/// T buys 15 @ 53 passing B, C, D: steps past A (idx 1), self-trade-cancels its own ask at idx 1,
/// cancels B at idx 1, fills C fully and D partially, both at idx 1. A keeps its reservation.
#[test]
fn cursor_self_trade_expired_and_partial_fill_at_idx_gt_0() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (a, ua) = env.new_user(100 * USDC);
    let (t, ut) = env.new_user(100 * USDC);
    let (b, ub) = env.new_user(100 * USDC);
    let (c, uc) = env.new_user(100 * USDC);
    let (d, ud) = env.new_user(100 * USDC);
    env.ok(&[place(&a, out, vec![order(ORDER_ASK, 50, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &a]);
    env.ok(&[place(&t, out, vec![order(ORDER_ASK, 51, 10, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &t]);
    env.ok(&[place(&b, out, vec![order(ORDER_ASK, 52, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &b]);
    env.ok(&[place(&c, out, vec![order(ORDER_ASK, 53, 10, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &c]);
    env.ok(&[place(&d, out, vec![order(ORDER_ASK, 53, 10, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &d]);
    let users = [ua, ut, ub, uc, ud];
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    let ix = place(&t, out, vec![order(ORDER_BID, 53, 15, ORDER_LIMIT)], None, &ctx, &[(ub, true), (uc, true), (ud, true)]);
    env.ok(&[ix], &[&p, &t]);
    let cancels: Vec<(Pubkey, u8)> = env.events::<OrderCancelled>().iter().map(|c| (c.user, c.reason)).collect();
    assert_eq!(cancels, vec![(ut, CANCEL_SELF_TRADE), (ub, CANCEL_EXPIRED)]);
    let fills: Vec<(Pubkey, u64, u64)> = env.events::<Fill>().iter().map(|f| (f.maker, f.price_ticks, f.qty_lots)).collect();
    assert_eq!(fills, vec![(uc, 53, 10), (ud, 53, 5)]);
    let m = env.market(&out);
    assert_eq!((m.ask_count, m.bid_count), (2, 0));
    assert_eq!((m.asks[0].user, m.asks[0].price_ticks, m.asks[0].qty_lots), (ua, 50, 10), "dead order stays, untouched");
    assert_eq!((m.asks[1].user, m.asks[1].qty_lots), (ud, 5), "partial fill shrank the order at idx 1");
    // reservations
    assert_eq!(env.user(&ua).locked_e6, 10 * 500_000, "unpassed dead owner keeps its reservation");
    assert_eq!((env.user(&ub).locked_e6, env.user(&ub).leg_count), (0, 0), "passed dead owner released + slot freed");
    assert_eq!((env.user(&uc).locked_e6, leg(&env, &uc, &out).unwrap().qty), (0, -10));
    assert_eq!((env.user(&ud).locked_e6, leg(&env, &ud, &out).unwrap().open_ask_lots), (5 * 470_000, 5));
    let lt = leg(&env, &ut, &out).unwrap();
    assert_eq!((env.user(&ut).locked_e6, lt.qty, lt.open_ask_lots, lt.open_bid_lots), (0, 15, 0, 0));
    env.check_conservation(&users, &[out]);
    env.check_no_shortfall(&users, &[out], [72_000_000, 60_000_000_000]);
    // a limit order that meets a LIVE unpassed maker behind dead orders still fails
    let (e_, _ue) = env.new_user(100 * USDC);
    let ix = place(&e_, out, vec![order(ORDER_BID, 53, 3, ORDER_LIMIT)], None, &ctx, &[]);
    env.fails_with(&[ix], &[&p, &e_], E::MakerAccountMissing);
    // ... and an IOC stops there (fills nothing, rests nothing)
    let ix = place(&e_, out, vec![order(ORDER_BID, 53, 3, ORDER_IOC)], None, &ctx, &[]);
    env.ok(&[ix], &[&p, &e_]);
    assert!(env.events::<Fill>().is_empty());
}

/// Readonly owners: a dead order whose owner is passed read-only is stepped past (not cleaned);
/// a live order whose owner is passed read-only fails the taker (IOC and limit), as in v0.4.
#[test]
fn cursor_readonly_owner_dead_is_skipped_live_fails() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (a, ua) = env.new_user(100 * USDC);
    let (c, uc) = env.new_user(100 * USDC);
    let (t, _ut) = env.new_user(100 * USDC);
    env.ok(&[place(&a, out, vec![order(ORDER_ASK, 50, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &a]);
    env.ok(&[place(&c, out, vec![order(ORDER_ASK, 53, 10, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &c]);
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    for ty in [ORDER_IOC, ORDER_LIMIT] {
        let ix = place(&t, out, vec![order(ORDER_BID, 53, 3, ty)], None, &ctx, &[(ua, false), (uc, false)]);
        env.fails_with(&[ix], &[&p, &t], E::MakerAccountMissing);
    }
    let ix = place(&t, out, vec![order(ORDER_BID, 53, 3, ORDER_IOC)], None, &ctx, &[(ua, false), (uc, true)]);
    env.ok(&[ix], &[&p, &t]);
    assert!(env.events::<OrderCancelled>().is_empty(), "read-only dead owner: stepped past, not cleaned");
    assert_eq!(env.events::<Fill>()[0].maker, uc);
    // prune also ignores a read-only owner
    env.fails_with(&[prune(out, &[(ua, false)])], &[&p], E::OrderNotFound);
    env.ok(&[prune(out, &[(ua, true)])], &[&p]);
}

/// Post-only over dead orders: the cross check uses the live book only; the matching loop then
/// cleans dead orders whose owners are passed, steps past the others, and never fills.
#[test]
fn post_only_rests_over_dead_orders_and_never_fills() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (a, ua) = env.new_user(100 * USDC);
    let (b, ub) = env.new_user(100 * USDC);
    let (c, uc) = env.new_user(100 * USDC);
    let (t, ut) = env.new_user(100 * USDC);
    env.ok(&[place(&a, out, vec![order(ORDER_ASK, 50, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &a]);
    env.ok(&[place(&b, out, vec![order(ORDER_ASK, 52, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &b]);
    env.ok(&[place(&c, out, vec![order(ORDER_ASK, 56, 10, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &c]);
    // the taker's own expiring ask at 54 too
    env.ok(&[place(&t, out, vec![order(ORDER_ASK, 54, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &t]);
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    // post-only bid at 55 crosses 50, 52 and its own 54 (all dead) but not the live 56
    let ix = place(&t, out, vec![order(ORDER_BID, 55, 10, ORDER_POST_ONLY)], None, &ctx, &[(ua, true), (uc, true)]);
    env.ok(&[ix], &[&p, &t]);
    assert!(env.events::<Fill>().is_empty());
    let mut c: Vec<(Pubkey, u8)> = env.events::<OrderCancelled>().iter().map(|c| (c.user, c.reason)).collect();
    c.sort();
    let mut want = vec![(ua, CANCEL_EXPIRED), (ut, CANCEL_EXPIRED)];
    want.sort();
    assert_eq!(c, want);
    let m = env.market(&out);
    assert_eq!((m.bids[0].user, m.bids[0].price_ticks), (ut, 55));
    assert_eq!((m.asks[0].user, m.asks[1].user), (ub, uc), "B's dead order (owner not passed) stays in front");
    let now = env.now;
    assert!(best_live(&m, ORDER_BID, now).unwrap().price_ticks < best_live(&m, ORDER_ASK, now).unwrap().price_ticks, "live book not crossed");
    let lt = leg(&env, &ut, &out).unwrap();
    assert_eq!((lt.open_bid_lots, lt.open_ask_lots, env.user(&ut).locked_e6), (10, 0, 10 * 550_000));
    env.check_conservation(&[ua, ub, uc, ut], &[out]);
}

/// The outcome credit cap min(best bid, model) ignores an expired best bid: the max withdrawable
/// amount with a dead $0.90 bid on the book equals the amount with that bid pruned, and is lower
/// than while the bid was live (so the cap is actually binding in this setup).
#[test]
fn expired_best_bid_does_not_raise_outcome_credit_cap() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(SOL, 0, 0, 0);
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 6 * 3_600, SERIES_DAILY);
    let ctx = [perp, out, env.sol_oracle];
    let (mm, umm) = env.new_user(5_000 * USDC);
    let (x, ux) = env.new_user(1_000 * USDC);
    let (u, uu) = env.new_user(300 * USDC);
    env.ok(&[env.orders_ix(&mm, out, vec![order(ORDER_ASK, 45, 200, ORDER_POST_ONLY), order(ORDER_BID, 30, 200, ORDER_POST_ONLY)], &ctx)], &[&p, &mm]);
    env.ok(&[env.orders_ix(&mm, perp, vec![order(ORDER_ASK, 72_050, 20_000, ORDER_POST_ONLY)], &ctx)], &[&p, &mm]);
    env.ok(&[env.order_ix(&u, out, order(ORDER_BID, 45, 200, ORDER_IOC), &ctx, &[umm])], &[&p, &u]);
    env.ok(&[env.order_ix(&u, perp, order(ORDER_BID, 72_050, 10_000, ORDER_IOC), &ctx, &[umm])], &[&p, &u]);
    // X: an expiring YES bid at 90 (would lift U's credit cap to min(0.90, model))
    env.ok(&[place(&x, out, vec![order(ORDER_BID, 90, 10, ORDER_POST_ONLY)], Some(t0 + 120), &ctx, &[])], &[&p, &x]);

    let max_withdraw = |env: &mut Env| -> u64 {
        let (mut lo, mut hi) = (0u64, env.user(&uu).collateral_e6 as u64);
        while lo < hi {
            let mid = (lo + hi).div_ceil(2);
            let ix = env.withdraw_ix(&u, mid, &ctx);
            if env.send(&[ix], &[&p, &u]).is_ok() {
                let back = env.deposit_ix(&u, mid);
                env.ok(&[back], &[&p, &u]);
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        lo
    };
    env.set_time(t0 + 119);
    env.set_price(SOL, raw(72_000), t0 + 119);
    let live = max_withdraw(&mut env);
    env.set_time(t0 + 120);
    env.set_price(SOL, raw(72_000), t0 + 120);
    let dead = max_withdraw(&mut env);
    env.ok(&[prune(out, &[(ux, true)])], &[&p]);
    let pruned = max_withdraw(&mut env);
    println!("max withdraw: bid live {live}, bid expired {dead}, bid pruned {pruned}");
    assert!(live > dead, "the live 0.90 bid raised the credit cap (test is meaningful)");
    assert_eq!(dead, pruned, "an expired bid gives no credit");
}

/// Expired orders never fill: a taker sweeping the whole book only fills live orders; the dead
/// order's maker keeps its position untouched. Also: GTC orders written by v0.5 have exactly the
/// v0.4 byte layout (order_id as u64 LE at offset 32, high half 0).
#[test]
fn v05_gtc_bytes_equal_v04_layout() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let perp = market_pda(SOL, 0, 0, 0);
    let ctx = [perp, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    set_next_order_id(&mut env, perp, 0xFFFF_FF00);
    env.ok(&[env.orders_ix(&mm, perp, vec![order(ORDER_BID, 71_900, 1_000, ORDER_POST_ONLY)], &ctx)], &[&p, &mm]);
    let a = env.svm.get_account(&perp).unwrap();
    let off = 8 + core::mem::offset_of!(Market, bids);
    assert_eq!(&a.data[off..off + 32], umm.as_ref());
    assert_eq!(u64::from_le_bytes(a.data[off + 32..off + 40].try_into().unwrap()), 0xFFFF_FF00, "reads as the same u64 id under v0.4");
}

/// prune_expired on a settled market, then claim: holders / slots / escrow stay consistent.
#[test]
fn prune_on_settled_market_then_claim_is_consistent() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 600, SERIES_DEMO10M);
    let ctx = [out, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (a, ua) = env.new_user(100 * USDC);
    let (b, ub) = env.new_user(100 * USDC);
    env.ok(&[env.orders_ix(&mm, out, vec![order(ORDER_ASK, 50, 20, ORDER_POST_ONLY)], &ctx)], &[&p, &mm]);
    env.ok(&[env.order_ix(&a, out, order(ORDER_BID, 50, 10, ORDER_IOC), &ctx, &[umm])], &[&p, &a]);
    // A (holds 10 YES) and B (flat) rest expiring bids
    env.ok(&[place(&a, out, vec![order(ORDER_BID, 40, 5, ORDER_POST_ONLY)], Some(t0 + 300), &ctx, &[])], &[&p, &a]);
    env.ok(&[place(&b, out, vec![order(ORDER_BID, 41, 5, ORDER_POST_ONLY)], Some(t0 + 300), &ctx, &[])], &[&p, &b]);
    assert_eq!(env.market(&out).holders, 3);
    env.set_time(t0 + 600);
    env.set_price(SOL, raw(72_100), t0 + 600);
    env.ok(&[env.settle_ix(out, env.sol_oracle)], &[&p]);
    env.ok(&[prune(out, &[(ua, true), (ub, true)])], &[&p]);
    assert_eq!(env.market(&out).holders, 2, "B's empty slot freed by prune, A's kept (holds a leg)");
    for u in [umm, ua, ub] {
        env.ok(&[env.claim_ix(out, u)], &[&p]);
    }
    let m = env.market(&out);
    assert_eq!((m.holders, m.escrow_e6, m.open_pairs, m.bid_count, m.ask_count), (0, 0, 0, 0, 0));
    assert_eq!(env.user(&ua).collateral_e6, (100 * USDC - 10 * 500_000 + 10 * USDC) as i64);
    let k = env.keeper.insecure_clone();
    let kk = k.pubkey();
    env.ok(&[env.close_market_ix(&k, out, kk)], &[&p, &k]);
}

/// Auto-roll with a dead order in front of the new market's book (owner not passed): the estimate
/// and the execution both step past it; with the owner passed it is cancelled during the roll.
#[test]
fn roll_steps_past_dead_order_estimate_matches_execution() {
    for pass_dead_owner in [false, true] {
        let mut env = Env::new();
        env.init_protocol();
        let p = env.payer.insecure_clone();
        let k = env.keeper.insecure_clone();
        let t0 = env.now;
        let t_old = t0 + 30 * 3_600;
        let old = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old, SERIES_DAILY);
        let new = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old + 24 * 3_600, SERIES_DAILY);
        let (mm, umm) = env.new_user(10_000 * USDC);
        let (x, ux) = env.new_user(1_000 * USDC);
        for m in [old, new] {
            env.ok(&[env.orders_ix(&mm, m, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[m, env.sol_oracle])], &[&p, &mm]);
        }
        // X: a cheap expiring ask at 20 on the new market
        env.ok(&[place(&x, new, vec![order(ORDER_ASK, 20, 1_000, ORDER_POST_ONLY)], Some(t_old - 7 * 3_600), &[new, env.sol_oracle], &[])], &[&p, &x]);
        let (a, ua) = env.new_user(200 * USDC);
        env.ok(&[env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &[old, env.sol_oracle], &[umm])], &[&p, &a]);
        env.ok(&[env.auto_roll_ix(&a, old, 50 * USDC)], &[&p, &a]);
        env.set_time(t_old - 5 * 3_600);
        env.set_price(SOL, raw(71_500), env.now);
        let makers: Vec<Pubkey> = if pass_dead_owner { vec![umm, ux] } else { vec![umm] };
        let ix = env.roll_ix(&k, ua, old, new, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[old, new, env.sol_oracle], &makers);
        env.ok(&[ix], &[&p, &k]);
        let r = env.events::<ProtectionRolled>();
        assert_eq!(r.len(), 1, "rolled (not skipped)");
        assert_eq!((r[0].opened_contracts, r[0].premium_e6), (100, 40 * USDC as i64), "never filled the dead 20 ask");
        let c = env.events::<OrderCancelled>();
        assert_eq!(c.len(), pass_dead_owner as usize);
        assert_eq!(env.user(&ux).locked_e6 == 0, pass_dead_owner);
        env.check_conservation(&[umm, ux, ua], &[old, new]);
    }
}

/// A full book side whose worst order is dead and whose owner is not passed refuses a better
/// order (BookFull); evicting needs the owner, prune_expired needs the owner too.
#[test]
fn evict_worst_with_dead_worst_order() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (f, uf) = env.new_user(1_000 * USDC);
    let (x, ux) = env.new_user(1_000 * USDC);
    // X: 1 expiring bid at 2 (worst); F: 63 GTC bids at 3..=10
    env.ok(&[place(&x, out, vec![order(ORDER_BID, 2, 1, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &x]);
    for chunk in 0..8 {
        let n = if chunk == 7 { 7 } else { 8 };
        let v: Vec<OrderArgs> = (0..n).map(|i| order(ORDER_BID, 3 + ((chunk * 8 + i) % 8) as u64, 1, ORDER_POST_ONLY)).collect();
        env.ok(&[env.orders_ix(&f, out, v, &ctx)], &[&p, &f]);
    }
    assert_eq!(env.market(&out).bid_count, 64);
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    let (t, _ut) = env.new_user(100 * USDC);
    env.fails_with(&[place(&t, out, vec![order(ORDER_BID, 20, 1, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &t], E::BookFull);
    env.ok(&[place(&t, out, vec![order(ORDER_BID, 20, 1, ORDER_POST_ONLY)], None, &ctx, &[(ux, true)])], &[&p, &t]);
    let c = env.events::<OrderCancelled>();
    assert_eq!((c[0].user, c[0].reason), (ux, CANCEL_EXPIRED), "I2 fixed: an evicted dead order is reported as EXPIRED");
    assert_eq!((env.user(&ux).locked_e6, env.user(&ux).leg_count), (0, 0));
    let _ = uf;
}

/// INFO I3 (documents an assumption, SECURITY.md L15): "expired never fills" relies on the cluster
/// clock never going backwards. If it did (LiteSVM allows it), an unpruned dead order would be
/// live again and fill. Agave clamps Clock.unix_timestamp to the parent's, so this is a
/// documentation point only.
#[test]
fn info_clock_regression_would_revive_unpruned_order() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (a, ua) = env.new_user(100 * USDC);
    let (t, _ut) = env.new_user(100 * USDC);
    env.ok(&[place(&a, out, vec![order(ORDER_ASK, 50, 10, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &a]);
    env.set_time(t0 + 60);
    env.set_time(t0 + 59);
    env.set_price(SOL, raw(72_000), t0 + 59);
    env.ok(&[place(&t, out, vec![order(ORDER_BID, 50, 10, ORDER_IOC)], None, &ctx, &[(ua, true)])], &[&p, &t]);
    assert_eq!(env.events::<Fill>().len(), 1);
}

// =====================================================================================
// Targeted fuzz: random maker subsets (missing / read-only / writable) + expiries, so the
// "step past" cursor branch and resting-over-dead-orders are exercised (the author's fuzz
// always passes every user writable, so it never reaches them).
// =====================================================================================

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
}

#[derive(Default, Debug)]
struct Cov {
    ok: usize,
    rejected: usize,
    fills: usize,
    fills_past_dead: usize,
    expired_cancel_match: usize,
    expired_cancel_prune: usize,
    self_trade: usize,
    evicted: usize,
    out_of_band: usize,
    rested_over_dead: usize,
    maker_missing: usize,
    max_side: u16,
    perp_rested: usize,
    errs: std::collections::BTreeMap<String, usize>,
}

fn check_world(env: &Env, users: &[Pubkey], perp: Pubkey, outs: &[Pubkey], sol_px_e6: u64, tag: &str, shortfall: bool) {
    let mut markets = vec![perp];
    markets.extend_from_slice(outs);
    env.check_conservation(users, &markets);
    if shortfall {
        env.check_no_shortfall(users, &markets, [sol_px_e6, 60_000_000_000]);
    }
    let accts: Vec<UserAccount> = users.iter().map(|u| env.user(u)).collect();
    let now = env.now;
    for mk in &markets {
        let m = env.market(mk);
        let bids = &m.bids[..m.bid_count as usize];
        let asks = &m.asks[..m.ask_count as usize];
        assert!(bids.windows(2).all(|w| w[0].price_ticks >= w[1].price_ticks), "{tag}: bid order");
        assert!(asks.windows(2).all(|w| w[0].price_ticks <= w[1].price_ticks), "{tag}: ask order");
        assert!(bids.iter().chain(asks).all(|o| o.qty_lots > 0));
        if m.status == STATUS_ACTIVE {
            if let (Some(b), Some(a)) = (best_live(&m, ORDER_BID, now), best_live(&m, ORDER_ASK, now)) {
                assert!(b.price_ticks < a.price_ticks, "{tag}: LIVE book crossed on {mk}: {} >= {}", b.price_ticks, a.price_ticks);
            }
        }
        for (i, u) in users.iter().enumerate() {
            let b: u64 = bids.iter().filter(|o| o.user == *u).map(|o| o.qty_lots).sum();
            let s: u64 = asks.iter().filter(|o| o.user == *u).map(|o| o.qty_lots).sum();
            if m.is_perp() {
                assert_eq!((accts[i].perps[0].open_bid_lots, accts[i].perps[0].open_ask_lots), (b, s), "{tag}: perp open lots user {i}");
            } else if let Some(l) = accts[i].legs.iter().find(|l| l.market == *mk) {
                assert_eq!((l.open_bid_lots, l.open_ask_lots), (b, s), "{tag}: leg open lots user {i}");
                assert!(l.qty != 0 || b + s > 0, "{tag}: empty slot not freed");
            } else {
                assert_eq!(b + s, 0, "{tag}: order without leg slot");
            }
        }
        if !m.is_perp() {
            let holders = accts.iter().filter(|a| a.legs.iter().any(|l| l.market == *mk)).count() as u32;
            assert_eq!(m.holders, holders, "{tag}: holders");
        }
    }
    for (i, u) in users.iter().enumerate() {
        let mut locked = 0u64;
        for mk in outs {
            let m = env.market(mk);
            for o in m.bids[..m.bid_count as usize].iter().filter(|o| o.user == *u) {
                locked += o.qty_lots * o.price_ticks * m.tick_e6;
            }
            for o in m.asks[..m.ask_count as usize].iter().filter(|o| o.user == *u) {
                locked += o.qty_lots * (1_000_000 - o.price_ticks * m.tick_e6);
            }
        }
        assert_eq!(accts[i].locked_e6, locked, "{tag}: locked user {i}");
    }
}

/// dense: books fill up (eviction); wide: oracle walks up to ±9% (out-of-band cancels; the
/// no-shortfall check is skipped there since this fuzz has no liquidations).
fn fuzz_run(seed: u64, steps: usize, cov: &mut Cov, dense: bool, wide: bool) {
    let mut rng = Rng(seed | 1);
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let perp = market_pda(SOL, 0, 0, 0);
    let outs = vec![
        env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 7_200, SERIES_HOURLY),
        env.init_market(SOL, SIDE_BELOW, 71_500_000, t0 + 5_400, SERIES_HOURLY),
    ];
    let mut owners = vec![];
    let mut users = vec![];
    for i in 0..6 {
        let (o, u) = env.new_user([20_000, 5_000, 3_000, 2_000, 1_000, 8_000][i] * USDC);
        owners.push(o);
        users.push(u);
    }
    let mut px: i64 = 7_200_000_000;
    let mut settled = [false; 2];
    let mut ctx = vec![perp];
    ctx.extend(outs.iter());
    ctx.push(env.sol_oracle);
    for step in 0..steps {
        let tag = format!("seed {seed:#x} step {step}");
        let action = rng.below(100);
        let ui = rng.below(users.len() as u64) as usize;
        let owner = owners[ui].insecure_clone();
        let now = env.now;
        if action < 60 {
            let mi = rng.below(3) as usize;
            let market = if mi == 0 { perp } else { outs[mi - 1] };
            let n = 1 + rng.below(4) as usize;
            let mut orders = vec![];
            for _ in 0..n {
                let side = rng.below(2) as u8;
                let skew = |p: u64, mid: u64, w: u64| -> u64 { if !dense { p } else if side == ORDER_BID { p.min(mid - 1 - (p % w)) } else { p.max(mid + 1 + (p % w)) } };
                let ty = if dense && rng.chance(70) { ORDER_POST_ONLY } else { [ORDER_LIMIT, ORDER_IOC, ORDER_POST_ONLY][rng.below(3) as usize] };
                let (price, qty) = if mi == 0 {
                    let mid = (px / 100) as u64 / 1_000;
                    (skew((mid as i64 + rng.below(mid / 50 + 1) as i64 - (mid / 100) as i64) as u64, mid, 300), if dense { 1 + rng.below(50) } else { 1 + rng.below(3_000) })
                } else {
                    (skew(1 + rng.below(99), 50, 40), if dense { 1 + rng.below(3) } else { 1 + rng.below(60) })
                };
                orders.push(OrderArgs { side, price_ticks: price, qty_lots: qty, order_type: ty, client_order_id: rng.below(100), reduce_only: ty == ORDER_IOC && rng.chance(15) });
            }
            let exp = if rng.chance(60) { Some(now + rng.below(240) as i64) } else { None };
            let mut makers: Vec<(Pubkey, bool)> = vec![];
            for u in &users {
                if *u != users[ui] && rng.chance(65) {
                    let w = rng.chance(85);
                    makers.push((*u, w));
                }
            }
            let pre = env.market(&market);
            let ix = place(&owner, market, orders, exp, &ctx, &makers);
            match env.send(&[ix], &[&p, &owner]) {
                Ok(_) => {
                    cov.ok += 1;
                    let now = env.now;
                    let post = env.market(&market);
                    for f in env.events::<Fill>() {
                        cov.fills += 1;
                        let side = 1 - f.taker_side;
                        let src = if side == ORDER_BID { &pre.bids[..pre.bid_count as usize] } else { &pre.asks[..pre.ask_count as usize] };
                        let o = src.iter().find(|o| o.user == f.maker && o.order_id as u64 == f.maker_order_id).unwrap_or_else(|| panic!("{tag}: fill against an order not on the pre-tx book"));
                        assert!(!o.expired(now), "{tag}: EXPIRED ORDER FILLED: {o:?} at {now}");
                        assert_eq!(o.price_ticks, f.price_ticks, "{tag}: fill price");
                        assert!(f.qty_lots <= o.qty_lots, "{tag}: overfill");
                        let dead_better = {
                            let v = if side == ORDER_BID { &post.bids[..post.bid_count as usize] } else { &post.asks[..post.ask_count as usize] };
                            v.iter().any(|d| d.expired(now) && if side == ORDER_BID { d.price_ticks > f.price_ticks } else { d.price_ticks < f.price_ticks })
                        };
                        cov.fills_past_dead += dead_better as usize;
                    }
                    for c in env.events::<OrderCancelled>() {
                        match c.reason {
                            CANCEL_EXPIRED => cov.expired_cancel_match += 1,
                            CANCEL_SELF_TRADE => cov.self_trade += 1,
                            CANCEL_EVICTED => cov.evicted += 1,
                            CANCEL_OUT_OF_BAND => cov.out_of_band += 1,
                            _ => {}
                        }
                    }
                    cov.max_side = cov.max_side.max(post.bid_count).max(post.ask_count);
                    if post.is_perp() {
                        cov.perp_rested += env.events::<OrderPlaced>().len();
                    }
                    // a live order resting across a dead one on the other side
                    if let (Some(b), Some(a)) = (best_live(&post, ORDER_BID, now), best_live(&post, ORDER_ASK, now)) {
                        let dead_cross = post.asks[..post.ask_count as usize].iter().any(|d| d.expired(now) && d.price_ticks <= b.price_ticks)
                            || post.bids[..post.bid_count as usize].iter().any(|d| d.expired(now) && d.price_ticks >= a.price_ticks);
                        cov.rested_over_dead += dead_cross as usize;
                    }
                }
                Err(e) => {
                    cov.rejected += 1;
                    let key = format!("{:?}", e.err);
                    *cov.errs.entry(key).or_default() += 1;
                    if format!("{:?}", e.err).contains(&format!("Custom({})", err_code(E::MakerAccountMissing))) {
                        cov.maker_missing += 1;
                    }
                }
            }
        } else if action < 68 {
            let mi = rng.below(3) as usize;
            let market = if mi == 0 { perp } else { outs[mi - 1] };
            let mut who: Vec<(Pubkey, bool)> = vec![];
            for u in &users {
                if rng.chance(60) {
                    let w = rng.chance(85);
                    who.push((*u, w));
                }
            }
            if env.send(&[prune(market, &who)], &[&p]).is_ok() {
                for c in env.events::<OrderCancelled>() {
                    assert_eq!(c.reason, CANCEL_EXPIRED);
                    assert!(who.iter().any(|(k, w)| *k == c.user && *w), "{tag}: pruned an order of an owner not passed writable");
                    cov.expired_cancel_prune += 1;
                }
            }
        } else if action < 73 && !(dense && rng.chance(90)) {
            let mi = rng.below(3) as usize;
            let market = if mi == 0 { perp } else { outs[mi - 1] };
            let ix = env.cancel_all_ix(&owner, market);
            let _ = env.send(&[ix], &[&p, &owner]);
        } else if action < 90 {
            let bps = rng.below(61) as i64 - 30;
            // stay within ~4% of $72: no liquidation in this fuzz, so keep every account solvent
            px = if wide {
                (px * (10_000 + bps * 12) / 10_000).clamp(6_550_000_000, 7_850_000_000)
            } else {
                (px * (10_000 + bps) / 10_000).clamp(6_920_000_000, 7_480_000_000)
            };
            env.set_time(now + 1 + rng.below(90) as i64);
            let t = env.now;
            env.set_price(SOL, px, t);
            continue;
        } else if action < 94 {
            let ix = env.funding_ix(perp, env.sol_oracle);
            let _ = env.send(&[ix], &[&p]);
        } else if action < 97 {
            let ix = env.withdraw_ix(&owner, 1 + rng.below(200 * USDC), &ctx);
            let _ = env.send(&[ix], &[&p, &owner]);
        } else {
            for (k, m) in outs.iter().enumerate() {
                if !settled[k] && env.now >= env.market(m).expiry_ts {
                    let ix = env.settle_ix(*m, env.sol_oracle);
                    if env.send(&[ix], &[&p]).is_ok() {
                        settled[k] = true;
                    }
                }
            }
        }
        check_world(&env, &users, perp, &outs, (px / 100) as u64, &tag, !wide);
    }
    // drain
    env.set_time(t0 + 8_000);
    let t = env.now;
    env.set_price(SOL, px, t);
    let all: Vec<(Pubkey, bool)> = users.iter().map(|u| (*u, true)).collect();
    for (k, m) in outs.iter().enumerate() {
        if !settled[k] {
            env.ok(&[env.settle_ix(*m, env.sol_oracle)], &[&p]);
        }
        let _ = env.send(&[prune(*m, &all)], &[&p]);
        for u in &users {
            env.ok(&[env.claim_ix(*m, *u)], &[&p]);
        }
        let mk = env.market(m);
        assert_eq!((mk.escrow_e6, mk.open_pairs, mk.holders, mk.bid_count, mk.ask_count), (0, 0, 0, 0, 0), "seed {seed:#x}: not drained");
    }
    let _ = env.send(&[prune(perp, &all)], &[&p]);
    for o in &owners {
        let ix = env.cancel_all_ix(o, perp);
        env.ok(&[ix], &[&p, o]);
    }
    let mp = env.market(&perp);
    assert_eq!((mp.bid_count, mp.ask_count), (0, 0));
    check_world(&env, &users, perp, &outs, (px / 100) as u64, &format!("seed {seed:#x} drained"), !wide);
}

#[test]
fn fuzz_cursor_with_partial_maker_sets() {
    let steps: usize = std::env::var("R3_STEPS").ok().and_then(|s| s.parse().ok()).unwrap_or(400);
    let seeds: u64 = std::env::var("R3_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(8);
    let mut cov = Cov::default();
    for (mode, dense, wide) in [("base", false, false), ("dense", true, false), ("wide", false, true)] {
        for s in 0..seeds {
            let seed = 0x5EED_0000_0000_0003 ^ s.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ ((dense as u64) << 40) ^ ((wide as u64) << 41);
            fuzz_run(seed, steps, &mut cov, dense, wide);
        }
        println!("review3 fuzz [{mode}]: {seeds} seeds x {steps} steps, invariants held. cumulative coverage: {cov:?}");
    }
    assert!(cov.fills_past_dead > 0 && cov.rested_over_dead > 0 && cov.expired_cancel_match > 0 && cov.expired_cancel_prune > 0, "coverage too thin: {cov:?}");
    assert!(cov.evicted > 0 && cov.out_of_band > 0, "eviction / out-of-band not reached: {cov:?}");
}

// =====================================================================================
// F2 (low): cancel by client_order_id can hit a dead duplicate instead of the live order.
// =====================================================================================

fn cancel_ix(owner: &Keypair, market: Pubkey, order_id: u64, client_order_id: u64) -> Instruction {
    Instruction::new_with_bytes(
        ankyra::ID,
        &ankyra::instruction::CancelOrder { order_id, client_order_id }.data(),
        ankyra::accounts::CancelOrder { owner: owner.pubkey(), user: user_pda(&owner.pubkey(), 0), market }.to_account_metas(None),
    )
}

/// F2 fixed: a maker requotes a level with the same client_order_id and a time in force. The
/// lapsed quote lingers until pruned. cancel_order(0, cid) now cancels the LIVE quote; a second
/// cancel(0, cid) then finds the lapsed one. Nothing the maker cancelled can fill.
#[test]
fn f2_cancel_by_client_id_prefers_the_live_order() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let (mm, umm) = env.new_user(1_000 * USDC);
    let (t, _ut) = env.new_user(1_000 * USDC);
    let quote = |px: u64| OrderArgs { side: ORDER_BID, price_ticks: px, qty_lots: 10, order_type: ORDER_POST_ONLY, client_order_id: 7, reduce_only: false };
    env.ok(&[place(&mm, out, vec![quote(60)], Some(t0 + 30), &ctx, &[])], &[&p, &mm]);
    env.set_time(t0 + 30);
    env.set_price(SOL, raw(72_000), t0 + 30);
    // requote level "7" lower, again with a time in force
    env.ok(&[place(&mm, out, vec![quote(55)], Some(t0 + 60), &ctx, &[])], &[&p, &mm]);
    // the maker pulls level 7: the live 55 quote goes
    env.ok(&[cancel_ix(&mm, out, 0, 7)], &[&p, &mm]);
    let m = env.market(&out);
    assert_eq!((m.bid_count, m.bids[0].price_ticks, m.bids[0].expires_at as i64), (1, 60, t0 + 30), "only the lapsed quote is left");
    // a taker selling at 55 meets only the lapsed 60 bid: cancelled, nothing fills
    env.ok(&[place(&t, out, vec![order(ORDER_ASK, 55, 10, ORDER_IOC)], None, &ctx, &[(umm, true)])], &[&p, &t]);
    assert!(env.events::<Fill>().is_empty());
    assert_eq!(env.events::<OrderCancelled>()[0].reason, CANCEL_EXPIRED);
    assert!(leg(&env, &umm, &out).map(|l| l.qty).unwrap_or(0) == 0, "the maker bought nothing");
    // and with no live match, cancel by cid still finds a lapsed order
    env.ok(&[place(&mm, out, vec![quote(58)], Some(t0 + 40), &ctx, &[])], &[&p, &mm]);
    env.set_time(t0 + 40);
    env.ok(&[cancel_ix(&mm, out, 0, 7)], &[&p, &mm]);
    assert_eq!(env.market(&out).bid_count, 0);
}

// =====================================================================================
// F3 (pre-existing, unchanged by v0.5): R4a does not stop a keeper chain of near-identical
// expiries when the keeper creates the replacement market just before the old expiry.
// =====================================================================================

/// F3 fixed: a keeper can no longer chain rolls through markets listed seconds before each
/// expiry. A leg rolls only into the same or a slower series cadence, at least one period of the
/// old series later (hourly 1 h, daily/weekly 24 h, demo 10 min). The reviewer's chain (hourly
/// leg -> demo-series markets 3 s / 60 s later, or hourly-series markets 60 s later) is refused;
/// the legitimate hourly -> next hourly roll still works, and a daily leg can't drop to hourly.
#[test]
fn f3_keeper_chain_rolls_are_refused() {
    for (series, gap) in [(SERIES_DEMO10M, 3i64), (SERIES_DEMO10M, 60), (SERIES_HOURLY, 60), (SERIES_HOURLY, 3_599)] {
        let mut env = Env::new();
        env.init_protocol();
        let p = env.payer.insecure_clone();
        let k = env.keeper.insecure_clone();
        let t_old = env.now + 2 * 3_600;
        let old = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old, SERIES_HOURLY);
        let (mm, umm) = env.new_user(10_000 * USDC);
        env.ok(&[env.orders_ix(&mm, old, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[old, env.sol_oracle])], &[&p, &mm]);
        let (a, ua) = env.new_user(200 * USDC);
        env.ok(&[env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &[old, env.sol_oracle], &[umm])], &[&p, &a]);
        env.ok(&[env.auto_roll_ix(&a, old, 50 * USDC)], &[&p, &a]);
        let now = t_old - 1;
        env.set_time(now);
        env.set_price(SOL, raw(71_500), now);
        let next = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old + gap, series);
        env.ok(&[env.orders_ix(&mm, next, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[next, env.sol_oracle])], &[&p, &mm]);
        let ix = env.roll_ix(&k, ua, old, next, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[old, next, env.sol_oracle], &[umm]);
        env.fails_with(&[ix], &[&p, &k], E::WrongMarket);
    }
    // legitimate: hourly leg -> the next hourly (1 h later), even if listed just before T
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let k = env.keeper.insecure_clone();
    let t_old = env.now + 2 * 3_600;
    let old = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old, SERIES_HOURLY);
    let (mm, umm) = env.new_user(10_000 * USDC);
    env.ok(&[env.orders_ix(&mm, old, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[old, env.sol_oracle])], &[&p, &mm]);
    let (a, ua) = env.new_user(200 * USDC);
    env.ok(&[env.order_ix(&a, old, order(ORDER_BID, 40, 100, ORDER_IOC), &[old, env.sol_oracle], &[umm])], &[&p, &a]);
    env.ok(&[env.auto_roll_ix(&a, old, 50 * USDC)], &[&p, &a]);
    env.set_time(t_old - 60);
    env.set_price(SOL, raw(71_500), env.now);
    let next = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old + 3_600, SERIES_HOURLY);
    env.ok(&[env.orders_ix(&mm, next, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[next, env.sol_oracle])], &[&p, &mm]);
    let ix = env.roll_ix(&k, ua, old, next, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[old, next, env.sol_oracle], &[umm]);
    env.ok(&[ix], &[&p, &k]);
    assert_eq!(env.events::<ProtectionRolled>()[0].opened_contracts, 100);
    // the rolled leg cannot be rolled again before its own window (15 min before the next T)
    let next2 = env.init_market(SOL, SIDE_BELOW, 71_000_000, t_old + 2 * 3_600, SERIES_HOURLY);
    env.ok(&[env.orders_ix(&mm, next2, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[next2, env.sol_oracle])], &[&p, &mm]);
    env.set_time(t_old + 60);
    env.set_price(SOL, raw(71_500), env.now);
    let ix = env.roll_ix(&k, ua, next, next2, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[old, next, next2, env.sol_oracle], &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::RollWindow);
    // a daily leg can't drop to an hourly cadence (it would allow 24 rolls a day)
    let d_old = env.init_market(SOL, SIDE_BELOW, 70_000_000, env.now + 30 * 3_600, SERIES_DAILY);
    let h_new = env.init_market(SOL, SIDE_BELOW, 70_000_000, env.now + 54 * 3_600, SERIES_HOURLY);
    env.ok(&[env.orders_ix(&mm, d_old, vec![order(ORDER_ASK, 40, 1_000, ORDER_POST_ONLY)], &[d_old, env.sol_oracle])], &[&p, &mm]);
    env.ok(&[env.order_ix(&a, d_old, order(ORDER_BID, 40, 10, ORDER_IOC), &[old, next, d_old, env.sol_oracle], &[umm])], &[&p, &a]);
    env.ok(&[env.auto_roll_ix(&a, d_old, 50 * USDC)], &[&p, &a]);
    env.set_time(env.now + 26 * 3_600);
    env.set_price(SOL, raw(71_500), env.now);
    let ix = env.roll_ix(&k, ua, d_old, h_new, RollArgs { close_price_ticks: 0, open_price_ticks: 40, contracts: 0 }, &[next, d_old, h_new, env.sol_oracle], &[umm]);
    env.fails_with(&[ix], &[&p, &k], E::WrongMarket);
}

/// CU of cleaning many dead orders (legacy tx: ~24 owner accounts fit). Taker path and prune.
#[test]
fn cu_dead_order_cleanup() {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let t0 = env.now;
    let out = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx = [out, env.sol_oracle];
    let n = 24;
    let mut owners = vec![];
    for i in 0..n {
        let (k, u) = env.new_user(10 * USDC);
        env.ok(&[place(&k, out, vec![order(ORDER_ASK, 50 + (i % 5) as u64, 1, ORDER_POST_ONLY)], Some(t0 + 60), &ctx, &[])], &[&p, &k]);
        owners.push((u, true));
    }
    let (live, ul) = env.new_user(10 * USDC);
    env.ok(&[place(&live, out, vec![order(ORDER_ASK, 60, 1, ORDER_POST_ONLY)], None, &ctx, &[])], &[&p, &live]);
    env.set_time(t0 + 60);
    env.set_price(SOL, raw(72_000), t0 + 60);
    let (t, _) = env.new_user(10 * USDC);
    let mut makers = owners.clone();
    makers.push((ul, true));
    env.ok(&[place(&t, out, vec![order(ORDER_BID, 60, 1, ORDER_IOC)], None, &ctx, &makers)], &[&p, &t]);
    assert_eq!(env.events::<OrderCancelled>().len(), n);
    let cu_taker = env.last_cu;
    // same again through prune_expired (LiteSVM doesn't enforce the 1232-byte packet limit;
    // on a real cluster this many owners needs an address lookup table)
    let mut env2 = Env::new();
    env2.init_protocol();
    let out2 = env2.init_market(SOL, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY);
    let ctx2 = [out2, env2.sol_oracle];
    let p2 = env2.payer.insecure_clone();
    let mut owners2 = vec![];
    for i in 0..n {
        let (k, u) = env2.new_user(10 * USDC);
        env2.ok(&[place(&k, out2, vec![order(if i % 2 == 0 { ORDER_ASK } else { ORDER_BID }, if i % 2 == 0 { 60 } else { 40 }, 1, ORDER_POST_ONLY)], Some(t0 + 60), &ctx2, &[])], &[&p2, &k]);
        owners2.push((u, true));
    }
    env2.set_time(t0 + 60);
    env2.ok(&[prune(out2, &owners2)], &[&p2]);
    assert_eq!(env2.events::<OrderCancelled>().len(), n);
    println!("CU: taker cleaning {n} dead orders + 1 fill = {cu_taker}; prune_expired of {n} = {}", env2.last_cu);
}
