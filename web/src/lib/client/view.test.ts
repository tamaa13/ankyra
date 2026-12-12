import assert from "node:assert/strict";
import { test } from "node:test";
import type { Leg } from "./types";
import { health, outcomeDeposit, settleState, skippedLine } from "./view";

test("upkeep, from accounts only: liquidity paused when a perp book has no quote on a side; keeper delayed when funding or a settlement is late", () => {
  const now = 100_000;
  const ok = { asset: "SOL" as const, bids: 4, asks: 4, lastFundingTs: now - 1800 };
  assert.deepEqual(health([ok, { ...ok, asset: "BTC" }], [{ expiry: now + 600, active: true }], now), {
    liquidityPaused: [],
    keeperDelayedSince: null,
    oracleLate: [],
  });
  // the market maker has pulled one side of BTC
  assert.deepEqual(health([ok, { ...ok, asset: "BTC", asks: 0 }], [], now).liquidityPaused, ["BTC"]);
  // funding is due an hour after the last crank, and counted late three minutes after that: since when it was due
  assert.equal(health([{ ...ok, lastFundingTs: now - 3600 - 120 }], [], now).keeperDelayedSince, null);
  assert.equal(health([{ ...ok, lastFundingTs: now - 3600 - 600 }], [], now).keeperDelayedSince, now - 600);
  // a market a minute past its time and still not settled: since its time. Settled ones do not count.
  // a market past its time is not the keeper's to settle until the oracle has a price at or after that time
  assert.equal(health([ok], [{ expiry: now - 30, active: true }], now).keeperDelayedSince, null);
  assert.equal(health([ok], [{ expiry: now - 90, active: true, settleableSince: null }], now).keeperDelayedSince, null);
  assert.equal(
    health([ok], [{ expiry: now - 600, active: true, settleableSince: null }], now).keeperDelayedSince,
    null,
    "no price past its time: nothing was missed",
  );
  // the ordinary case: the price came 65 s after the time, and the keeper has had it for 13 s
  assert.equal(
    health([ok], [{ expiry: now - 78, active: true, settleableSince: now - 13 }], now).keeperDelayedSince,
    null,
  );
  assert.equal(
    health([ok], [{ expiry: now - 110, active: true, settleableSince: now - 45 }], now).keeperDelayedSince,
    null,
  );
  // a 10-minute contract settled 70 s after its time, seen on the next read of its book: not late
  assert.equal(
    health([ok], [{ expiry: now - 100, active: true, settleableSince: now - 90 }], now).keeperDelayedSince,
    null,
  );
  assert.equal(
    health([ok], [{ expiry: now - 185, active: true, settleableSince: now - 120 }], now).keeperDelayedSince,
    null,
  );
  // the price has been there for 121 s and the market is still open: late, since the market's time
  assert.equal(
    health(
      [ok],
      [
        { expiry: now - 186, active: true, settleableSince: now - 121 },
        { expiry: now - 5000, active: false, settleableSince: now - 4990 },
      ],
      now,
    ).keeperDelayedSince,
    now - 186,
  );
  assert.equal(
    health(
      [{ ...ok, lastFundingTs: now - 3600 - 600 }],
      [{ expiry: now - 900, active: true, settleableSince: now - 800 }],
      now,
    ).keeperDelayedSince,
    now - 900,
  );
});

test("oracle late: a price older than the program's bound is said, with its time, as the program counts it (a stale oracle left the trade page reading 'Reading the price' with no word why)", () => {
  const now = 100_000;
  const at = (asset: "SOL" | "BTC", age: number) => ({ asset, publishTime: now - age, maxAge: 300 });
  // the pushes land every minute or two: an ordinary age is not late, nor the bound itself (publish + max >= now passes)
  assert.deepEqual(health([], [], now, [at("SOL", 119), at("BTC", 300)]).oracleLate, []);
  // one second past the bound the program refuses: late, since that price's own time
  assert.deepEqual(health([], [], now, [at("SOL", 301), at("BTC", 40)]).oracleLate, [
    { asset: "SOL", since: now - 301, maxAge: 300 },
  ]);
  assert.deepEqual(
    health([], [], now, [at("SOL", 3600), at("BTC", 900)]).oracleLate.map((o) => o.asset),
    ["SOL", "BTC"],
  );
  // an oracle not read yet (no publish time) says nothing
  assert.deepEqual(health([], [], now, [{ asset: "SOL", publishTime: 0, maxAge: 300 }]).oracleLate, []);
  // the other signals are unchanged by it
  assert.equal(health([], [], now, [at("SOL", 3600)]).keeperDelayedSince, null);
});

const leg = (side: "above" | "below", strike: number, qty: number, settled?: Leg["settled"]): Leg => ({
  market: { id: "m", asset: "SOL", side, strike, expiry: 1000, series: "predict-hourly" },
  qty,
  cost: 1,
  openedAt: 0,
  settled,
});
const px = (x: number) => x.toFixed(2);
const pay = (x: number) => "$" + x.toFixed(0);

test("an outcome position around its expiry: running, settling, then settled with the price, the lag and what it pays", () => {
  assert.equal(settleState(leg("above", 72, 5), 999, px, pay).state, "open");
  assert.deepEqual(settleState(leg("above", 72, 5), 1000, px, pay), {
    state: "settling",
    text: "Settling: waiting for the oracle price at the expiry.",
  });
  // Yes on "above 72", settled at 72.31 on a price published 4 s after the expiry: right, 5 contracts pay $5
  assert.equal(
    settleState(leg("above", 72, 5, { price: 72.31, lag: 4, late: false }), 1010, px, pay).text,
    "Settled at 72.31, a price published 4 s after the expiry. You were right: $5 is being paid.",
  );
  // No on the same market loses
  assert.equal(
    settleState(leg("above", 72, -5, { price: 72.31, lag: 4, late: false }), 1010, px, pay).text,
    "Settled at 72.31, a price published 4 s after the expiry. It went the other way: nothing is paid.",
  );
  // "below 64.8" held as protection, price ended under it, and the program flagged the settlement late
  assert.equal(
    settleState(leg("below", 64.8, 16, { price: 63.9, lag: 150, late: true }), 2000, px, pay).text,
    "Settled at 63.90, a price published 150 s after the expiry (late: over 120 s). You were right: $16 is being paid.",
  );
  // exactly at the strike neither side is paid
  assert.match(
    settleState(leg("above", 72, 5, { price: 72, lag: 1, late: false }), 1010, px, pay).text,
    /nothing is paid/,
  );
  assert.match(
    settleState(leg("above", 72, -5, { price: 72, lag: 1, late: false }), 1010, px, pay).text,
    /nothing is paid/,
  );
});

const money = (x: number) => "$" + x.toFixed(2);
const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const T = Date.UTC(2026, 11, 3, 8, 0) / 1000; // the leg ends 08:00 UTC

test("a skipped renewal says why, in money, and until when the keeper keeps trying", () => {
  const sk = { reason: 1 as const, est: 6.1, cap: 5, at: 0 };
  assert.equal(
    skippedLine(sk, T, T - 1800, money, hm),
    "Protection did not renew: it would cost $6.10, above your cap of $5.00. Trying again until 07:55.",
  );
  // inside the last five minutes it is final: the leg simply ends
  assert.equal(
    skippedLine(sk, T, T - 120, money, hm),
    "Protection did not renew: it would cost $6.10, above your cap of $5.00. It ends at 08:00 as it is.",
  );
  assert.equal(
    skippedLine({ ...sk, reason: 2 }, T, T - 1800, money, hm),
    "Protection did not renew: nobody was selling the next one at a fair price. Trying again until 07:55.",
  );
  assert.equal(
    skippedLine({ ...sk, reason: 3, est: 3.2 }, T, T - 1800, money, hm),
    "Protection did not renew: not enough free collateral ($3.20 needed). Trying again until 07:55.",
  );
});

test("an outcome purchase is paid in cash: the deposit covers the order at its limit, and contracts already held do not count", () => {
  // The account held 50 YES worth $0.05 and no cash; a second purchase of 20 contracts at 5 cents was
  // sent with a $0.95 deposit and refused. Cash that can leave (the smaller of cash and free margin) is zero there.
  assert.equal(outcomeDeposit(0, 20, 0.05), 1);
  // cash already in the account is used first
  assert.equal(outcomeDeposit(0.4, 20, 0.05), 0.6);
  assert.equal(outcomeDeposit(5, 20, 0.05), 0);
  // rounded up to the cent, never down; a negative figure counts as nothing there
  assert.equal(outcomeDeposit(0.001, 3, 0.333), 1);
  assert.equal(outcomeDeposit(-2, 10, 0.5), 5);
  assert.equal(outcomeDeposit(0, 0, 0.5), 0);
});
