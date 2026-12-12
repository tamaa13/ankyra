// A series of candles kept from two kinds of input: pages of history from an exchange, and live prices rolled into
// the newest candle of whatever candle size is on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_TF,
  TIMEFRAMES,
  aggregate,
  bucket,
  dayOf,
  fold,
  isTf,
  leavesGap,
  minutesOf,
  prepend,
  splice,
  type Candle,
} from "./timeframes";

const M = 60_000;
const H = 3600_000;
/** 2026-12-03 00:00:00 UTC */
const T0 = Date.UTC(2026, 11, 3);

test("the candle sizes on offer: 1m, 5m, 15m, 1h, 4h, 1D, and 15m unless the reader chose another", () => {
  assert.deepEqual(
    TIMEFRAMES.map((t) => t.key),
    ["1m", "5m", "15m", "1h", "4h", "1D"],
  );
  assert.equal(DEFAULT_TF, "15m");
  assert.equal(minutesOf("4h"), 240);
  assert.equal(minutesOf("1D"), 1440);
  assert.ok(isTf("1h") && !isTf("2h") && !isTf(null));
});

test("candles sit on the UTC clock: a 4-hour candle starts at 00, 04, 08…, a daily one at midnight UTC", () => {
  assert.equal(bucket(T0 + 5 * H + 7 * M, 240), T0 + 4 * H);
  assert.equal(bucket(T0 + 23 * H + 59 * M, 1440), T0);
  assert.equal(bucket(T0 + 14 * M + 59_000, 15), T0);
  assert.equal(bucket(T0 + 15 * M, 15), T0 + 15 * M);
});

test("hourly candles grouped into 4-hour ones: first open, highest high, lowest low, last close", () => {
  const hours: Candle[] = [
    [T0, 100, 103, 99, 102],
    [T0 + H, 102, 108, 101, 107],
    [T0 + 2 * H, 107, 107.5, 95, 96],
    [T0 + 3 * H, 96, 99, 94, 98],
    [T0 + 4 * H, 98, 100, 97, 99],
  ];
  assert.deepEqual(aggregate(hours, 240), [
    [T0, 100, 108, 94, 98],
    [T0 + 4 * H, 98, 100, 97, 99],
  ]);
  // (the input is not changed)
  assert.equal(hours[0][2], 103);
});

test("a live price is rolled into the candle of the size on screen: the same price, a different candle per size", () => {
  const at = T0 + 4 * H + 37 * M;
  let m15: Candle[] = [[T0 + 4 * H + 30 * M, 70, 70.4, 69.9, 70.2]];
  m15 = fold(m15, 15, at, 70.6);
  assert.deepEqual(m15, [[T0 + 4 * H + 30 * M, 70, 70.6, 69.9, 70.6]]);
  m15 = fold(m15, 15, at + 20_000, 69.5);
  assert.deepEqual(m15, [[T0 + 4 * H + 30 * M, 70, 70.6, 69.5, 69.5]]);
  // the next quarter of an hour opens where this one closed
  m15 = fold(m15, 15, T0 + 4 * H + 45 * M + 1000, 69.8);
  assert.deepEqual(m15[1], [T0 + 4 * H + 45 * M, 69.5, 69.8, 69.5, 69.8]);
  // the same prices in a 4-hour series stay one candle
  let h4: Candle[] = [[T0 + 4 * H, 71, 71.2, 69.9, 70.2]];
  h4 = fold(fold(h4, 240, at, 70.6), 240, T0 + 4 * H + 45 * M + 1000, 69.8);
  assert.deepEqual(h4, [[T0 + 4 * H, 71, 71.2, 69.8, 69.8]]);
  // a price older than the newest candle changes nothing; an empty series starts at the price
  assert.equal(fold(m15, 15, T0, 1), m15);
  assert.deepEqual(fold([], 60, T0 + 10 * M, 5), [[T0, 5, 5, 5, 5]]);
  // at most `max` candles are kept
  assert.equal(
    fold(
      [
        [T0, 1, 1, 1, 1],
        [T0 + M, 1, 1, 1, 1],
      ],
      1,
      T0 + 2 * M,
      2,
      2,
    ).length,
    2,
  );
});

test("a price that would leave a hole (a candle with no price at all) is noticed, so the history can be read again", () => {
  const s: Candle[] = [[T0, 70, 70, 70, 70]];
  assert.equal(leavesGap(s, 1, T0 + 59_000), false); // the same minute
  assert.equal(leavesGap(s, 1, T0 + M + 5000), false); // the next one
  assert.equal(leavesGap(s, 1, T0 + 2 * M + 5000), true); // a minute went by with no price
  assert.equal(leavesGap([], 1, T0), false);
});

test("a page of history under live candles: older candles from the page, and the forming candle opens where the page's did", () => {
  const page: Candle[] = [
    [T0, 70, 71, 69, 70.5],
    [T0 + 15 * M, 70.5, 72, 70.2, 71.8],
    [T0 + 30 * M, 71.8, 71.9, 71, 71.2],
  ];
  // the live series began a moment ago, inside the page's newest candle, at its own first price
  const live: Candle[] = [[T0 + 30 * M, 71.3, 71.6, 71.25, 71.5]];
  assert.deepEqual(splice(live, page, 15), [
    [T0, 70, 71, 69, 70.5],
    [T0 + 15 * M, 70.5, 72, 70.2, 71.8],
    [T0 + 30 * M, 71.8, 71.9, 71, 71.5],
  ]);
  // live candles past the page stay, and the first of them opens where the page closed
  const later: Candle[] = [[T0 + 45 * M, 71.4, 71.6, 71.3, 71.5]];
  assert.deepEqual(splice(later, page, 15)[3], [T0 + 45 * M, 71.2, 71.6, 71.2, 71.5]);
  assert.equal(splice([], page, 15), page);
  assert.equal(splice(live, [], 15), live);
});

test("a page read again after a hole replaces what it covers; older candles stay only if they join it", () => {
  // the series: an old stretch, then a hole (the tab slept), then one live candle
  const series: Candle[] = [
    [T0, 70, 70.5, 69.5, 70.2],
    [T0 + M, 70.2, 70.3, 70, 70.1],
    [T0 + 30 * M, 70.1, 72, 70.1, 72],
  ];
  // the page reaches back far enough to join the old stretch
  const joined: Candle[] = [];
  for (let k = 1; k <= 30; k += 1)
    joined.push([T0 + k * M, 70 + k / 100, 70.5 + k / 100, 69.9 + k / 100, 70.2 + k / 100]);
  const a = splice(series, joined, 1);
  assert.equal(a.length, 31);
  assert.deepEqual(a[0], series[0]);
  assert.deepEqual(a[1], joined[0]); // the page's candle, not the series' own, for a minute both have
  assert.equal(a[30][4], 72); // the forming candle keeps the live close
  assert.equal(a[30][1], joined[29][1]);
  // the page starts after the hole: the old stretch would not join it, so it goes
  const short = joined.slice(10);
  const b = splice(series, short, 1);
  assert.equal(b[0][0], T0 + 11 * M);
  assert.equal(b.length, 20);
});

test("an older page goes in front; candles the series already has are not taken twice", () => {
  const series: Candle[] = [
    [T0 + 2 * H, 3, 3, 3, 3],
    [T0 + 3 * H, 4, 4, 4, 4],
  ];
  const older: Candle[] = [
    [T0, 1, 1, 1, 1],
    [T0 + H, 2, 2, 2, 2],
    [T0 + 2 * H, 9, 9, 9, 9],
  ];
  assert.deepEqual(
    prepend(series, older).map((c) => c[1]),
    [1, 2, 3, 4],
  );
  assert.equal(prepend(series, [[T0 + 2 * H, 9, 9, 9, 9]]), series);
  assert.equal(prepend([], older), older);
});

test("the 24-hour figures: where the price was a day ago, the highest and the lowest since; none until a day is covered", () => {
  const now = T0 + 30 * H;
  const fiveMin: Candle[] = [];
  for (let k = 0; k < 30 * 12; k += 1) fiveMin.push([T0 + k * 5 * M, 100 + k, 100 + k + 2, 100 + k - 1, 100 + k + 1]);
  const d = dayOf(fiveMin, 5, now)!;
  // a day before `now` is T0 + 6 h: candle 72 holds it
  assert.equal(d.open, 100 + 72);
  assert.equal(d.low, 100 + 72 - 1);
  assert.equal(d.high, 100 + 359 + 2);
  assert.equal(dayOf(fiveMin.slice(200), 5, now), null);
  assert.equal(dayOf([], 5, now), null);
});
