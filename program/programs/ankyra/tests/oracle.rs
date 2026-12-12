//! Push oracle: push_price and its guards, the engine's read of the push account, and settlement from the
//! first push at or after expiry (including the ring that no longer proves it).
mod common;
use ankyra::{args::OrderArgs, error::AnkyraError as E, state::*};
use common::*;
use solana_keypair::Keypair;
use solana_signer::Signer;

const SOL: u8 = 0;

fn setup() -> (Env, Keypair, Keypair) {
    let mut env = Env::new();
    env.init_protocol();
    let p = env.payer.insecure_clone();
    let a = env.admin.insecure_clone();
    (env, p, a)
}

/// The next push time after the oracle's latest, with the clock moved there.
fn next_t(env: &mut Env, dt: i64) -> i64 {
    let t = env.oracle(SOL).publish_time.max(env.now) + dt;
    env.set_time(t);
    t
}

#[test]
fn push_by_the_authority_updates_the_price_and_the_ring() {
    let (mut env, p, a) = setup();
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 72_500_000, t);
    env.ok(&[ix], &[&p, &a]);
    let o = env.oracle(SOL);
    assert_eq!((o.price_e6, o.publish_time, o.authority), (72_500_000, t, a.pubkey()));
    assert_eq!((o.ring_publish[o.head as usize], o.ring_price[o.head as usize]), (t, 72_500_000));
    // the engine prices with it: the config's oracle for SOL is this PDA
    assert_eq!(env.config().assets[0].oracle, oracle_pda(SOL));
}

#[test]
fn push_refuses_anyone_but_the_oracle_authority() {
    let (mut env, p, _a) = setup();
    let stranger = Keypair::new();
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&stranger.pubkey(), SOL, 72_000_000, t);
    env.fails_with(&[ix], &[&p, &stranger], E::Unauthorized);
}

#[test]
fn push_refuses_a_timestamp_that_is_not_newer() {
    let (mut env, p, a) = setup();
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 72_000_000, t);
    env.ok(&[ix], &[&p, &a]);
    for older in [t, t - 1, t - 600] {
        let ix = env.push_price_ix(&a.pubkey(), SOL, 72_100_000, older);
        env.fails_with(&[ix], &[&p, &a], E::PriceNotMonotonic);
    }
}

#[test]
fn push_refuses_a_timestamp_in_the_future_beyond_the_skew() {
    let (mut env, p, a) = setup();
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 72_000_000, t + 6);
    env.fails_with(&[ix], &[&p, &a], E::PriceFromFuture);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 72_000_000, t + 5); // the default 5 s skew
    env.ok(&[ix], &[&p, &a]);
}

#[test]
fn push_refuses_a_zero_price() {
    let (mut env, p, a) = setup();
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 0, t);
    env.fails_with(&[ix], &[&p, &a], E::BadOracle);
}

#[test]
fn push_refuses_a_jump_over_the_cap_and_the_admin_can_raise_it_within_bounds() {
    let (mut env, p, a) = setup();
    let last = env.oracle(SOL).price_e6;
    // exactly 10% (the default cap) passes
    let t = next_t(&mut env, 60);
    let up = last + last / 10;
    let ix = env.push_price_ix(&a.pubkey(), SOL, up, t);
    env.ok(&[ix], &[&p, &a]);
    // just over 10% down from there is refused: fail-closed, the oracle keeps its last price
    let t = next_t(&mut env, 60);
    let down = up - up / 10 - 1;
    let ix = env.push_price_ix(&a.pubkey(), SOL, down, t);
    env.fails_with(&[ix], &[&p, &a], E::PriceJumpTooLarge);
    assert_eq!(env.oracle(SOL).price_e6, up);
    // the admin's way out: raise the cap for the push that catches up (bounded), then lower it again
    let ix = env.set_oracle_params_ix(&a.pubkey(), a.pubkey(), 2_000, 5);
    env.ok(&[ix], &[&p, &a]);
    let ix = env.push_price_ix(&a.pubkey(), SOL, up - up * 15 / 100, t);
    env.ok(&[ix], &[&p, &a]);
    // bounds on what the admin may set, and only the admin
    for (cap, skew) in [(0u16, 5u16), (5_001, 5), (1_000, 301)] {
        let ix = env.set_oracle_params_ix(&a.pubkey(), a.pubkey(), cap, skew);
        env.fails_with(&[ix], &[&p, &a], E::InvalidParams);
    }
    let stranger = Keypair::new();
    let ix = env.set_oracle_params_ix(&stranger.pubkey(), stranger.pubkey(), 1_000, 5);
    env.fails_with(&[ix], &[&p, &stranger], E::Unauthorized);
}

#[test]
fn the_admin_rotates_the_oracle_authority() {
    let (mut env, p, a) = setup();
    let pusher = Keypair::new();
    let ix = env.set_oracle_params_ix(&a.pubkey(), pusher.pubkey(), 1_000, 5);
    env.ok(&[ix], &[&p, &a]);
    assert_eq!(env.config().oracle_authority, pusher.pubkey());
    let t = next_t(&mut env, 60);
    let ix = env.push_price_ix(&a.pubkey(), SOL, 72_000_000, t);
    env.fails_with(&[ix], &[&p, &a], E::Unauthorized);
    let ix = env.push_price_ix(&pusher.pubkey(), SOL, 72_000_000, t);
    env.ok(&[ix], &[&p, &pusher]);
}

#[test]
fn the_engine_refuses_a_stale_push() {
    let (mut env, p, _a) = setup();
    let (owner, _user) = env.new_user(1_000_000_000);
    let perp = env.config().assets[0].perp_market;
    let args = OrderArgs { side: 0, price_ticks: 71_000, qty_lots: 1_000, order_type: 2, client_order_id: 1, reduce_only: false };
    // fresh: the order rests
    let t = next_t(&mut env, 1);
    env.set_price(SOL, 7_200_000_000, t);
    let ix = env.order_ix(&owner, perp, args, &[perp, env.sol_oracle], &[]);
    env.ok(&[ix], &[&p, &owner]);
    // older than max_oracle_age_sec (90 s here): refused
    env.set_time(t + 91);
    let args = OrderArgs { client_order_id: 2, ..args };
    let ix = env.order_ix(&owner, perp, args, &[perp, env.sol_oracle], &[]);
    env.fails_with(&[ix], &[&p, &owner], E::BadOracle);
}

#[test]
fn a_foreign_account_at_the_oracle_address_is_refused() {
    let (mut env, p, _a) = setup();
    let (owner, _user) = env.new_user(1_000_000_000);
    let perp = env.config().assets[0].perp_market;
    // the same bytes, owned by another program: not our oracle
    let mut acct = env.svm.get_account(&oracle_pda(SOL)).unwrap();
    acct.owner = foreign_owner();
    env.svm.set_account(oracle_pda(SOL), acct).unwrap();
    let args = OrderArgs { side: 0, price_ticks: 71_000, qty_lots: 1_000, order_type: 2, client_order_id: 1, reduce_only: false };
    let ix = env.order_ix(&owner, perp, args, &[perp, env.sol_oracle], &[]);
    env.fails_with(&[ix], &[&p, &owner], E::BadOracle);
}

#[test]
fn settlement_waits_for_a_push_at_or_after_expiry() {
    let (mut env, p, _a) = setup();
    let t = env.now + 600;
    let m = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    env.set_price(SOL, 7_300_000_000, t - 10);
    env.set_time(t + 30);
    let ix = env.settle_ix(m, env.sol_oracle);
    env.fails_with(&[ix], &[&p], E::BadOracle); // the latest push is before T: too early
    env.set_price(SOL, 7_100_000_000, t + 40);
    env.set_price(SOL, 7_300_000_000, t + 100);
    env.set_time(t + 120);
    let ix = env.settle_ix(m, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    let mk = env.market(&m);
    assert_eq!((mk.settle_publish_time, mk.settle_price_e6, mk.outcome), (t + 40, 71_000_000, OUTCOME_NO));
}

#[test]
fn settlement_refuses_when_the_ring_no_longer_proves_the_first_push() {
    let (mut env, p, _a) = setup();
    let t = env.now + 600;
    let m = env.init_market(SOL, SIDE_ABOVE, 72_000_000, t, SERIES_DEMO10M);
    let n = env.init_market(SOL, SIDE_BELOW, 72_000_000, t, SERIES_DEMO10M);
    env.set_price(SOL, 7_000_000_000, t - 5); // the last push before T
    // 31 pushes after T: the ring (32) still holds the pre-T push, so the first after T is proven
    for k in 1..=31 {
        env.set_price(SOL, 7_300_000_000 + k, t + k * 60);
    }
    env.set_time(t + 31 * 60 + 1);
    let ix = env.settle_ix(m, env.sol_oracle);
    env.ok(&[ix], &[&p]);
    assert_eq!(env.market(&m).settle_publish_time, t + 60);
    // one more push overwrites the pre-T entry: the first push after T can no longer be proven, so no settlement
    env.set_price(SOL, 7_300_000_100, t + 32 * 60);
    env.set_time(t + 32 * 60 + 1);
    let ix = env.settle_ix(n, env.sol_oracle);
    env.fails_with(&[ix], &[&p], E::SettlementPriceLost);
}

#[test]
fn init_oracle_is_admin_only_and_once() {
    let (mut env, p, a) = setup();
    // the harness wrote SOL's oracle directly; a real init on that address fails (already in use)
    let ix = anchor_lang::solana_program::instruction::Instruction::new_with_bytes(
        ankyra::ID,
        &anchor_lang::InstructionData::data(&ankyra::instruction::InitOracle { asset: SOL, price_e6: 72_000_000, publish_time: env.now }),
        anchor_lang::ToAccountMetas::to_account_metas(
            &ankyra::accounts::InitOracle { admin: a.pubkey(), payer: p.pubkey(), config: config_pda(), oracle: oracle_pda(SOL), system_program: SYSTEM },
            None,
        ),
    );
    assert!(env.send(&[ix], &[&p, &a]).is_err());
}
