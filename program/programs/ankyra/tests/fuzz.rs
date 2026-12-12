//! Property test: random action sequences against the real program, invariants after every step.
//! Deterministic seeds; failures print the seed and step.
//! Run: cargo test --test fuzz -- --nocapture   (FUZZ_STEPS / FUZZ_SEEDS env vars to scale)
mod common;

use ankyra::{args::*, events::{OrderCancelled, CANCEL_EXPIRED}, state::*};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// Expired orders cancelled (by a taker or prune_expired) across the run, to show the path is hit.
static EXPIRED_CANCELS: AtomicUsize = AtomicUsize::new(0);
use anchor_lang::prelude::Pubkey;
use common::*;
use solana_keypair::Keypair;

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

struct World {
    env: Env,
    owners: Vec<Keypair>,
    users: Vec<Pubkey>,
    perps: [Pubkey; 2],
    outcomes: Vec<Pubkey>,
    px: [i64; 2], // raw expo -8
    settled: Vec<bool>,
}

impl World {
    fn markets(&self) -> Vec<Pubkey> {
        let mut v = self.perps.to_vec();
        v.extend(self.outcomes.iter());
        v
    }
    fn ctx(&self) -> Vec<Pubkey> {
        let mut v = self.markets();
        v.push(self.env.sol_oracle);
        v.push(self.env.btc_oracle);
        v
    }

    /// All invariants. Panics with context on violation.
    fn check(&self, tag: &str) {
        let env = &self.env;
        let markets = self.markets();
        env.check_conservation(&self.users, &markets);
        let accts: Vec<UserAccount> = self.users.iter().map(|u| env.user(u)).collect();
        // perps: open lots == resting orders in the book; OI == Σ longs
        for (a, pk) in self.perps.iter().enumerate() {
            let m = env.market(pk);
            let mut longs = 0u64;
            for (i, u) in self.users.iter().enumerate() {
                let (mut b, mut s) = (0u64, 0u64);
                for o in &m.bids[..m.bid_count as usize] {
                    if o.user == *u {
                        b += o.qty_lots;
                    }
                }
                for o in &m.asks[..m.ask_count as usize] {
                    if o.user == *u {
                        s += o.qty_lots;
                    }
                }
                let p = &accts[i].perps[a];
                assert_eq!((p.open_bid_lots, p.open_ask_lots), (b, s), "{tag}: perp {a} open lots mismatch for user {i}");
                assert_eq!(accts[i].has_perp, accts[i].perps.iter().any(|p| p.base_lots != 0) as u8, "{tag}: has_perp");
                longs += p.base_lots.max(0) as u64;
                if p.base_lots == 0 {
                    assert_eq!(p.quote_e6, 0, "{tag}: flat position with leftover quote");
                }
            }
            assert_eq!(m.open_interest_lots, longs, "{tag}: OI mismatch on perp {a}");
            for side in [&m.bids[..m.bid_count as usize], &m.asks[..m.ask_count as usize]] {
                assert!(side.iter().all(|o| o.qty_lots > 0));
            }
            assert!(m.bids[..m.bid_count as usize].windows(2).all(|w| w[0].price_ticks > w[1].price_ticks || (w[0].price_ticks == w[1].price_ticks && w[0].order_id < w[1].order_id)), "{tag}: bid order");
            assert!(m.asks[..m.ask_count as usize].windows(2).all(|w| w[0].price_ticks < w[1].price_ticks || (w[0].price_ticks == w[1].price_ticks && w[0].order_id < w[1].order_id)), "{tag}: ask order");
        }
        // outcomes: YES == NO == open_pairs, escrow backs the winners, reservations exact, holders exact
        let mut locked = vec![0u64; self.users.len()];
        for ok in &self.outcomes {
            let m = env.market(ok);
            let (mut yes, mut no, mut holders) = (0u64, 0u64, 0u32);
            for (i, u) in self.users.iter().enumerate() {
                if let Some(l) = accts[i].legs.iter().find(|l| l.market == *ok) {
                    holders += 1;
                    if l.qty > 0 {
                        yes += l.qty as u64;
                    } else {
                        no += l.qty.unsigned_abs();
                    }
                    let (mut b, mut s) = (0u64, 0u64);
                    for o in &m.bids[..m.bid_count as usize] {
                        if o.user == *u {
                            b += o.qty_lots;
                        }
                    }
                    for o in &m.asks[..m.ask_count as usize] {
                        if o.user == *u {
                            s += o.qty_lots;
                        }
                    }
                    assert_eq!((l.open_bid_lots, l.open_ask_lots), (b, s), "{tag}: leg open lots");
                    assert!(l.qty != 0 || b + s > 0, "{tag}: empty leg slot not freed");
                } else {
                    assert!(m.bids[..m.bid_count as usize].iter().chain(m.asks[..m.ask_count as usize].iter()).all(|o| o.user != *u), "{tag}: order without leg slot");
                }
                for o in &m.bids[..m.bid_count as usize] {
                    if o.user == *u {
                        locked[i] += o.qty_lots * o.price_ticks * m.tick_e6;
                    }
                }
                for o in &m.asks[..m.ask_count as usize] {
                    if o.user == *u {
                        locked[i] += o.qty_lots * (1_000_000 - o.price_ticks * m.tick_e6);
                    }
                }
            }
            assert_eq!(m.holders, holders, "{tag}: holders");
            if m.status != STATUS_SETTLED {
                assert_eq!((yes, no), (m.open_pairs, m.open_pairs), "{tag}: YES/NO/pairs mismatch");
                assert_eq!(m.escrow_e6, m.open_pairs * 1_000_000, "{tag}: escrow != pairs");
            } else {
                let winners = if m.outcome == OUTCOME_YES { yes } else { no };
                assert_eq!(m.escrow_e6, winners * 1_000_000, "{tag}: escrow != unclaimed winners");
            }
        }
        for (i, a) in accts.iter().enumerate() {
            assert_eq!(a.locked_e6, locked[i], "{tag}: locked_e6 mismatch for user {i}");
            assert_eq!(a.leg_count as usize, a.legs.iter().filter(|l| l.market != Pubkey::default()).count(), "{tag}: leg_count");
        }
    }
}

fn run(seed: u64, steps: usize) -> (usize, usize) {
    let mut rng = Rng(seed | 1);
    let mut env = Env::new();
    env.init_protocol();
    let t0 = env.now;
    let outcomes = vec![
        env.init_market(0, SIDE_BELOW, 70_000_000, t0 + 1_800, SERIES_HOURLY),
        env.init_market(0, SIDE_ABOVE, 72_000_000, t0 + 3_600, SERIES_HOURLY),
        env.init_market(1, SIDE_BELOW, 59_000_000_000, t0 + 2_700, SERIES_HOURLY),
    ];
    let mut owners = vec![];
    let mut users = vec![];
    for i in 0..7 {
        let (o, u) = env.new_user([30_000, 500, 1_000, 2_000, 300, 5_000, 20_000][i] * 1_000_000);
        owners.push(o);
        users.push(u);
    }
    let (funder, _) = env.new_user(0);
    env.fund_insurance(&funder, 5_000_000_000);
    let mut w = World {
        env,
        owners,
        users,
        perps: [market_pda(0, 0, 0, 0), market_pda(1, 0, 0, 0)],
        outcomes,
        px: [7_200_000_000, 6_000_000_000_000],
        settled: vec![false; 3],
    };
    w.check("setup");
    let p = w.env.payer.insecure_clone();
    let (mut ok, mut failed) = (0, 0);
    for step in 0..steps {
        let tag = format!("seed {seed} step {step}");
        let action = rng.below(100);
        let n = w.users.len();
        let ui = rng.below(n as u64) as usize;
        let owner = w.owners[ui].insecure_clone();
        let ctx = w.ctx();
        let res = if action < 50 {
            // random order
            let mi = rng.below(5) as usize;
            let side = rng.below(2) as u8;
            let order_type = [ORDER_LIMIT, ORDER_IOC, ORDER_POST_ONLY][rng.below(3) as usize];
            let (market, price, qty) = if mi < 2 {
                let tick = if mi == 0 { 1_000 } else { 100_000 };
                let mid = (w.px[mi] / 100) as u64 / tick; // raw e8 -> e6 -> ticks
                let off = rng.below(mid / 50 + 2) as i64 - (mid / 100) as i64;
                let price = (mid as i64 + off).max(1) as u64;
                let qty = 1 + rng.below(if mi == 0 { 20_000 } else { 2_000 });
                (w.perps[mi], price, qty)
            } else {
                (w.outcomes[mi - 2], 1 + rng.below(99), 1 + rng.below(400))
            };
            let reduce_only = order_type == ORDER_IOC && rng.chance(20);
            let args = OrderArgs { side, price_ticks: price, qty_lots: qty, order_type, client_order_id: rng.below(1000), reduce_only };
            let users = w.users.clone();
            let ix = if rng.chance(40) {
                // v0.5 time in force: expires within 0..10 min (time advances 15..255 s per step)
                let exp = w.env.now + rng.below(600) as i64;
                w.env.orders_exp_ix(&owner, market, vec![args], exp, &ctx, &users)
            } else {
                w.env.order_ix(&owner, market, args, &ctx, &users)
            };
            let r = w.env.send(&[ix], &[&p, &owner]);
            let count = |w: &World| w.env.events::<OrderCancelled>().iter().filter(|c| c.reason == CANCEL_EXPIRED).count();
            if r.is_ok() {
                EXPIRED_CANCELS.fetch_add(count(&w), Relaxed);
            }
            if rng.chance(10) {
                let users = w.users.clone();
                let ix = w.env.prune_ix(market, &users);
                if w.env.send(&[ix], &[&p]).is_ok() {
                    EXPIRED_CANCELS.fetch_add(count(&w), Relaxed);
                }
                w.check(&format!("{tag} prune_expired"));
            }
            r
        } else if action < 58 {
            let mi = rng.below(5) as usize;
            let market = w.markets()[mi];
            let ix = w.env.cancel_all_ix(&owner, market);
            w.env.send(&[ix], &[&p, &owner])
        } else if action < 63 {
            let ix = w.env.withdraw_ix(&owner, 1 + rng.below(500_000_000), &ctx);
            w.env.send(&[ix], &[&p, &owner])
        } else if action < 67 {
            let ix = w.env.deposit_ix(&owner, 1 + rng.below(200_000_000));
            w.env.send(&[ix], &[&p, &owner])
        } else if action < 82 {
            // price random walk (up to ±2.5%) and time
            for a in 0..2 {
                let bps = rng.below(501) as i64 - 250;
                w.px[a] = (w.px[a] * (10_000 + bps) / 10_000).max(100_000_000);
            }
            let dt = 15 + rng.below(240) as i64;
            w.env.set_time(w.env.now + dt);
            let now = w.env.now;
            w.env.set_price(0, w.px[0], now);
            w.env.set_price(1, w.px[1], now);
            continue;
        } else if action < 86 {
            let a = rng.below(2) as usize;
            let oracle = if a == 0 { w.env.sol_oracle } else { w.env.btc_oracle };
            let ix = w.env.funding_ix(w.perps[a], oracle);
            w.env.send(&[ix], &[&p])
        } else if action < 94 {
            // liquidator (user 6) tries a random user
            let liq = w.owners[6].insecure_clone();
            let target = w.users[rng.below(6) as usize];
            let a = rng.below(2) as usize;
            let other = w.perps[1 - a];
            let ix = w.env.liquidate_ix_w(&liq, target, w.perps[a], 1 + rng.below(30_000), &ctx, &[other]);
            let r = w.env.send(&[ix], &[&p, &liq]);
            if r.is_ok() {
                // the keeper resolves a bankruptcy once the target is flat (often refused: fine)
                let ix = w.env.resolve_ix(target);
                if w.env.send(&[ix], &[&p]).is_ok() {
                    println!("{tag}: liquidation + bankruptcy resolved");
                }
            }
            if rng.chance(30) {
                // anyone may cancel the orders of an account that fails the initial check
                let m = w.perps[rng.below(2) as usize];
                let ctx2 = w.ctx();
                let ix = w.env.cancel_unbacked_ix(w.users[rng.below(6) as usize], m, &ctx2);
                let _ = w.env.send(&[ix], &[&p]);
                w.check(&format!("{tag} cancel_unbacked"));
            }
            r
        } else {
            // settle + claim expired outcome markets
            let mut any = None;
            for (k, m) in w.outcomes.clone().iter().enumerate() {
                let mk = w.env.market(m);
                if !w.settled[k] && w.env.now >= mk.expiry_ts {
                    let oracle = if mk.asset == 0 { w.env.sol_oracle } else { w.env.btc_oracle };
                    let ix = w.env.settle_ix(*m, oracle);
                    let r = w.env.send(&[ix], &[&p]);
                    if r.is_ok() {
                        w.settled[k] = true;
                    }
                    any = Some(r);
                } else if w.settled[k] {
                    for u in w.users.clone() {
                        let ix = w.env.claim_ix(*m, u);
                        let _ = w.env.send(&[ix], &[&p]);
                        w.check(&format!("{tag} claim"));
                    }
                }
            }
            match any {
                Some(r) => r,
                None => continue,
            }
        };
        match res {
            Ok(_) => ok += 1,
            Err(_) => failed += 1,
        }
        w.check(&tag);
    }
    // drain: settle everything, claim everything, markets must be closable
    w.env.set_time(t0 + 4_000);
    let now = w.env.now;
    w.env.set_price(0, w.px[0], now);
    w.env.set_price(1, w.px[1], now);
    for (k, m) in w.outcomes.clone().iter().enumerate() {
        if !w.settled[k] {
            let oracle = if w.env.market(m).asset == 0 { w.env.sol_oracle } else { w.env.btc_oracle };
            let ix = w.env.settle_ix(*m, oracle);
            w.env.ok(&[ix], &[&p]);
        }
        for u in w.users.clone() {
            let ix = w.env.claim_ix(*m, u);
            w.env.ok(&[ix], &[&p]);
        }
        let mk = w.env.market(m);
        assert_eq!((mk.escrow_e6, mk.open_pairs, mk.holders, mk.bid_count, mk.ask_count), (0, 0, 0, 0, 0), "seed {seed}: market not drained");
    }
    w.check(&format!("seed {seed} drained"));
    (ok, failed)
}

#[test]
fn fuzz_invariants() {
    let steps: usize = std::env::var("FUZZ_STEPS").ok().and_then(|s| s.parse().ok()).unwrap_or(300);
    let seeds: u64 = std::env::var("FUZZ_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(6);
    for s in 0..seeds {
        let seed = 0xA5A5_0000_0000_0001 ^ s.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let (ok, failed) = run(seed, steps);
        println!("seed {s}: {steps} steps, {ok} txs ok, {failed} rejected, invariants held (expired orders cancelled so far: {})", EXPIRED_CANCELS.load(Relaxed));
    }
}
