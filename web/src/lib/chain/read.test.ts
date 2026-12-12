// What a position owes that has not yet been taken from collateral (funding, and its side's share
// of a socialized loss). Indices are 1e-12 USDC per lot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { FUNDING_INTERVAL_SEC, live, owed, perpStats, type ChainOrder } from "./read";

const M = { cumFunding: 0, cumLossLong: 0, cumLossShort: 0 };

test("nothing has moved since the snapshots: nothing is owed", () => {
  assert.equal(owed(1000, 7, 3, 9, { cumFunding: 7, cumLossLong: 3, cumLossShort: 9 }), 0);
});

test("funding: a long pays when the index rose, a short receives", () => {
  assert.equal(owed(1000, 0, 0, 0, { ...M, cumFunding: 5e9 }), 5);
  assert.equal(owed(-1000, 0, 0, 0, { ...M, cumFunding: 5e9 }), -5);
});

test("socialized loss: only the position's own side counts, and it is rounded up to a micro-USDC against the account", () => {
  assert.equal(owed(2000, 0, 0, 0, { ...M, cumLossLong: 3e9, cumLossShort: 8e9 }), 6); // a long ignores the short index
  assert.equal(owed(-2000, 0, 0, 0, { ...M, cumLossLong: 3e9, cumLossShort: 8e9 }), 16);
  assert.equal(owed(1, 0, 0, 0, { ...M, cumLossLong: 1 }), 1e-6); // 1e-12 USDC owed is charged as 1e-6
  assert.equal(owed(1000, 0, 2e9, 0, { ...M, cumLossLong: 2e9 }), 0); // already settled up to the snapshot
});

test("a quote whose time has run out is not in the book: good-till-cancelled and unexpired orders stay", () => {
  const maker = PublicKey.default;
  const o = (price: number, expiresAt: number): ChainOrder => ({
    maker,
    price,
    size: 1,
    ticks: price * 1000,
    lots: 1000,
    expiresAt,
    orderId: 1,
    clientOrderId: "1",
  });
  const now = 1_000_000;
  const book = [o(72.1, 0), o(72.0, now + 30), o(71.9, now), o(71.8, now - 60)];
  assert.deepEqual(
    live(book, now).map((x) => x.price),
    [72.1, 72.0],
  );
  // a book made only of expired quotes is an empty book
  assert.equal(live([o(72, now - 1)], now).length, 0);
});

test("a perp market's own account says what its last funding charged, when the next is due, and its open interest", () => {
  // last_funding_rate_ppm -23 (a share of -0.000023 an hour: shorts paid longs), cranked at 03:00:07; 130.258 SOL open
  const st = perpStats({ lastFundingRate: -23 / 1e6, lastFundingTs: 1796266807, openInterest: 130.258 }, 500 / 1e6);
  assert.equal(st.fundingRate, -0.000023);
  assert.equal(st.lastFunding, 1796266807);
  // the program lets funding run again an hour after the last one (instructions/perp.rs FUNDING_INTERVAL_SEC)
  assert.equal(FUNDING_INTERVAL_SEC, 3600);
  assert.equal(st.nextFunding, 1796266807 + 3600);
  assert.equal(st.fundingCap, 0.0005);
  assert.equal(st.openInterest, 130.258);
});
