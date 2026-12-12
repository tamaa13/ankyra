import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarginParams } from "@ankyra/shared";
import {
  band,
  depthOf,
  expiresAt,
  leverageAllowed,
  limitTicket,
  onTick,
  plainRate,
  reduceOnlySize,
  restingRate,
  sizeOf,
  toLots,
  tradesOf,
  walkTo,
} from "./math";

// the program's devnet parameters (Config): SOL range 7.5%, buffer 2.5%, floor 2.5%; BTC half of each
const SOL: MarginParams = {
  scenarioRange: 0.075,
  scenarioCount: 13,
  strikeEps: 0.0005,
  bufferFrac: 0.025,
  floorFrac: 0.025,
  haircut: 0.1,
  modelErr: 1e-5,
  scenarioMode: "interval",
};
const BTC: MarginParams = { ...SOL, scenarioRange: 0.0375, bufferFrac: 0.0125, floorFrac: 0.0125 };
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("size in SOL or USDC", () => {
  near(sizeOf(10, "asset", 72), 10);
  near(sizeOf(720, "usdc", 72), 10);
  assert.equal(sizeOf(-1, "asset", 72), 0);
  assert.equal(sizeOf(100, "usdc", 0), 0);
  assert.equal(toLots(13.8605, 1000), 13860); // whole lots, rounded down
  assert.equal(toLots(0.0167, 10000), 167);
});

test("limit prices go on the tick, never more aggressive than typed", () => {
  assert.equal(onTick(72.1234, 0.001, "long"), 72.123); // a bid rounds down
  assert.equal(onTick(72.1231, 0.001, "short"), 72.124); // an ask rounds up
  assert.equal(onTick(59123.47, 0.1, "long"), 59123.4);
  assert.equal(onTick(59123.41, 0.1, "short"), 59123.5);
  assert.equal(onTick(72.5, 0.001, "long"), 72.5); // already on the tick
});

test("the program's rates: plain IM, resting cash backing, band", () => {
  near(plainRate(SOL), 0.1);
  near(plainRate(BTC), 0.05);
  near(restingRate(SOL), 0.15);
  near(restingRate(BTC), 0.075);
  const [lo, hi] = band(72, SOL);
  near(lo, 68.4);
  near(hi, 75.6);
  const [blo, bhi] = band(60000, BTC);
  near(blo, 58500);
  near(bhi, 61500);
});

test("leverage: past the plain cap only with protection", () => {
  assert.equal(leverageAllowed(10, 10, 20, false), true);
  assert.equal(leverageAllowed(15, 10, 20, false), false);
  assert.equal(leverageAllowed(15, 10, 20, true), true);
  assert.equal(leverageAllowed(21, 10, 20, true), false);
});

test("book depth: cumulative totals, shares and spread", () => {
  const d = depthOf({
    bids: [
      { price: 71.9, size: 2 },
      { price: 71.8, size: 3 },
    ],
    asks: [
      { price: 72.1, size: 1 },
      { price: 72.2, size: 1 },
    ],
  });
  assert.deepEqual(
    d.bids.map((r) => r.total),
    [2, 5],
  );
  assert.deepEqual(
    d.asks.map((r) => r.total),
    [1, 2],
  );
  near(d.bids[1].totalUsd, 2 * 71.9 + 3 * 71.8);
  near(d.bids[1].share, 1);
  near(d.asks[1].share, 0.4);
  near(d.spread!, 0.2);
  near(d.mid!, 72);
  near(d.spreadBps!, (0.2 / 72) * 1e4);
  const empty = depthOf({ bids: [], asks: [{ price: 1, size: 1 }] });
  assert.equal(empty.spread, null);
  assert.equal(depthOf({ bids: [{ price: 1, size: 1 }], asks: [] }, 0).bids.length, 0);
});

test("walking the book to a limit", () => {
  const asks = [
    { price: 72.1, size: 1 },
    { price: 72.2, size: 2 },
    { price: 72.5, size: 5 },
  ];
  const w = walkTo(asks, 2.5, 72.2, "long");
  near(w.filled, 2.5);
  near(w.value, 72.1 + 1.5 * 72.2);
  assert.equal(w.worst, 72.2);
  const partial = walkTo(asks, 10, 72.2, "long");
  near(partial.filled, 3);
  const bids = [
    { price: 71.9, size: 1 },
    { price: 71.5, size: 1 },
  ];
  near(walkTo(bids, 2, 71.6, "short").filled, 1); // a sell stops at its limit
});

test("a resting limit order needs cash at the resting rate; post-only refuses to cross", () => {
  const book = { bids: [{ price: 71.9, size: 5 }], asks: [{ price: 72.1, size: 5 }] };
  const base = {
    side: "long" as const,
    size: 10,
    price: 71.5,
    postOnly: true,
    oracle: 72,
    book,
    params: SOL,
    takerFee: 0.0005,
    freeCash: 0,
    buffer: 0.005,
  };
  const rest = limitTicket(base);
  assert.equal(rest.reason, null);
  near(rest.notional, 715);
  near(rest.fills, 0);
  near(rest.rests, 10);
  // a resting order is backed at the oracle (72), not at its own price (71.5): as the program's order_cash_required
  near(rest.cashNeeded, 10 * 72 * 0.15); // 108: cash, not leg credit
  near(rest.deposit, Math.ceil((10 * 72 * 0.15 + 720 * 0.005) * 100) / 100);
  near(rest.maxRestingLeverage, 1 / 0.15);
  // with enough free cash nothing is deposited
  assert.equal(limitTicket({ ...base, freeCash: 500 }).deposit, 0);
  // post-only at or through the best ask: refused before sending
  const cross = limitTicket({ ...base, price: 72.1 });
  assert.equal(cross.wouldCross, true);
  assert.match(cross.reason ?? "", /Post-only/);
  // a plain limit through the ask fills what it crosses (taker fee) and rests the rest
  const mixed = limitTicket({ ...base, price: 72.1, postOnly: false });
  near(mixed.fills, 5);
  near(mixed.rests, 5);
  near(mixed.fee, 5 * 72.1 * 0.0005);
  near(mixed.cashNeeded, 5 * 72.1 * 0.1 + 5 * 72 * 0.15 + 5 * 72.1 * 0.0005);
  // outside the band: refused before sending
  const far = limitTicket({ ...base, price: 68 });
  assert.equal(far.inBand, false);
  assert.match(far.reason ?? "", /within 5\.0%/);
  assert.match(limitTicket({ ...base, size: 0 }).reason ?? "", /size/);
});

test("expiry choices become expires_at; none sends none", () => {
  assert.equal(expiresAt("none", 1000), undefined);
  assert.equal(expiresAt("1m", 1000.7), 1060);
  assert.equal(expiresAt("1h", 1000), 4600);
  assert.equal(expiresAt("1d", 0), 86400);
});

test("reduce-only only shrinks the position", () => {
  assert.deepEqual(reduceOnlySize(2, "short", 5), { size: 2, reason: null });
  assert.deepEqual(reduceOnlySize(2, "short", 1), { size: 1, reason: null });
  assert.equal(reduceOnlySize(2, "long", 1).size, 0);
  assert.match(reduceOnlySize(2, "long", 1).reason ?? "", /sell/);
  assert.match(reduceOnlySize(-3, "short", 1).reason ?? "", /buy/);
  assert.equal(reduceOnlySize(-3, "long", 9).size, 3);
  assert.match(reduceOnlySize(0, "long", 1).reason ?? "", /open position/);
});

test("fill events become trades, newest first, the taker's side", () => {
  const t = tradesOf(
    [
      { priceTicks: 72_201, qtyLots: 13_860, takerSide: 0, at: 100, sig: "a", maker: "m", taker: "t" },
      { priceTicks: 593_982, qtyLots: 167, takerSide: 1, at: 200, sig: "b", maker: "m", taker: "t" },
    ],
    0.001,
    1000,
  );
  assert.equal(t[0].sig, "b");
  assert.equal(t[1].side, "long");
  near(t[1].price, 72.201);
  near(t[1].size, 13.86);
  assert.equal(t[0].side, "short");
});

test("a resting bid under the oracle deposits at least what the program requires", () => {
  // SOL-PERP: Long, Limit 64.50, 1.492 SOL, post-only, $0 free, oracle 67.0. The program's order_cash_required:
  // ceil(lots x oracle_e6 x (range + buffer + 2 buffer) bps / (lots_per_unit x 10_000)), in micro-USDC
  const book = { bids: [{ price: 66.99, size: 25 }], asks: [{ price: 67.11, size: 25 }] };
  for (const oracle of [67.0, 67.05, 66.5, 64.6]) {
    const t = limitTicket({
      side: "long",
      size: 1.492,
      price: 64.5,
      postOnly: true,
      oracle,
      book,
      params: SOL,
      takerFee: 0.0005,
      freeCash: 0,
      buffer: 0.005,
    });
    assert.equal(t.reason, null);
    const lots = 1492;
    const bps = 750 + 250 + 2 * 250;
    const required = Math.ceil((lots * Math.round(oracle * 1e6) * bps) / (1000 * 10_000)) / 1e6;
    assert.ok(t.deposit >= required, `oracle ${oracle}: deposit ${t.deposit} < program's ${required}`);
    // and it still holds if the oracle moves up 2% before the block
    const moved = Math.ceil((lots * Math.round(oracle * 1.02 * 1e6) * bps) / (1000 * 10_000)) / 1e6;
    assert.ok(t.deposit >= moved, `oracle ${oracle} +2%: deposit ${t.deposit} < ${moved}`);
  }
});
