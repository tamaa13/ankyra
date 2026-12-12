// The chart's window, scale and labels, as numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GAP,
  clampView,
  decimalsOf,
  edgeNote,
  followsLatest,
  inView,
  niceTicks,
  panView,
  prepended,
  priceScale,
  restView,
  stackTags,
  stamp,
  timeTicks,
  zoomView,
} from "./scale";
import type { Candle } from "./timeframes";

const LIM = { minCount: 20, maxCount: 600 };
const M = 60_000;
const H = 3600_000;
const D = 24 * H;
/** a reader at UTC+7 (Jakarta): the clock is 420 minutes ahead, so the offset is -420 */
const WIB = () => -420;
const UTC = () => 0;

test("at rest the window holds the newest candles, with a little room to their right", () => {
  const v = restView(300, 120);
  assert.deepEqual(v, { right: 300 + GAP, count: 120 });
  assert.deepEqual(inView(v, 300), [182, 299]);
  assert.ok(followsLatest(v, 300));
});

test("dragging goes back through the history, and stops with the oldest candle a fifth of the way in", () => {
  let v = restView(300, 120);
  v = panView(v, 100, 300, LIM);
  assert.equal(v.right, 202.5);
  assert.deepEqual(inView(v, 300), [82, 202]);
  assert.equal(followsLatest(v, 300), false);
  v = panView(v, 10_000, 300, LIM);
  assert.equal(v.right, 96); // 0.8 of the window: the first candle sits at 20% from the left
  assert.deepEqual(inView(v, 300), [0, 95]);
  // and forward again: the newest candle can be pulled in to 40% from the right, no further
  v = panView(v, -10_000, 300, LIM);
  assert.equal(v.right, 300 + 0.4 * 120);
});

test("a series shorter than the window does not move", () => {
  const v = panView(restView(30, 120), 50, 30, LIM);
  assert.deepEqual(v, { right: 30 + GAP, count: 120 });
});

test("zooming keeps the candle under the pointer where it is, within the limits", () => {
  const v = { right: 250, count: 100 };
  // the pointer is a quarter of the way across: over index 175
  const z = zoomView(v, 0.5, 0.25, 300, LIM);
  assert.equal(z.count, 50);
  assert.equal(z.right - (1 - 0.25) * z.count, 175);
  // out again by the same factor: back where it was
  const back = zoomView(z, 2, 0.25, 300, LIM);
  assert.deepEqual(back, v);
  // never fewer than 20 candles, never more than the limit
  assert.equal(zoomView(v, 0.01, 0.5, 300, LIM).count, 20);
  assert.equal(zoomView(v, 100, 0.5, 300, LIM).count, 600);
});

test("older candles put in front: the window is told how many, so it stays on the same candles", () => {
  const series: Candle[] = [];
  for (let k = 0; k < 10; k += 1) series.push([1000 + k * M, 1, 1, 1, 1]);
  assert.equal(prepended(1000, series), 0);
  assert.equal(prepended(1000 + 4 * M, series), 4);
  assert.equal(prepended(999, series), null); // that candle is gone: start over
  assert.equal(prepended(null, series), null);
  assert.equal(clampView({ right: 0, count: 10 }, 0, LIM).count, 20);
});

test("the scale belongs to the candles: a level far away is left outside it, a near one is taken in", () => {
  // candles between 70 and 72; liquidation at 59.4 (far) and at 69.5 (near)
  const far = priceScale(70, 72, 71, [59.4], false);
  assert.deepEqual(far.inScale, [false]);
  assert.ok(far.lo > 69.8 && far.lo < 70 && far.hi > 72 && far.hi < 72.2);
  const near = priceScale(70, 72, 71, [69.5], false);
  assert.deepEqual(near.inScale, [true]);
  assert.ok(near.lo < 69.5);
});

test("asked to show the liquidation levels, the scale takes both in, with air beyond them", () => {
  const s = priceScale(70, 72, 71, [59.41, 48.65], true);
  assert.deepEqual(s.inScale, [true, true]);
  assert.ok(s.lo < 48.65 && s.lo > 46.5);
  assert.ok(s.hi > 72);
  // a short: the levels are above
  const up = priceScale(70, 72, 71, [79.2, 88], true);
  assert.ok(up.hi > 88 && up.lo < 70);
});

test("a flat series still has a scale: a quarter of a percent of the price", () => {
  const s = priceScale(71, 71, 71, [], false);
  assert.ok(s.hi - s.lo > 71 * 0.0025 && s.hi - s.lo < 71 * 0.004);
  assert.ok(Math.abs((s.hi + s.lo) / 2 - 71) < 1e-9);
});

test("the price labels: four to six round values, evenly spaced, with the decimals the step needs", () => {
  const sol = niceTicks(69.84, 72.16);
  assert.deepEqual(sol.ticks, [70, 70.5, 71, 71.5, 72]);
  assert.equal(sol.decimals, 1);
  const btc = niceTicks(58_210, 60_480);
  assert.deepEqual(btc.ticks, [58_500, 59_000, 59_500, 60_000]);
  assert.equal(btc.decimals, 0);
  const wide = niceTicks(46.9, 72.2);
  assert.deepEqual(wide.ticks, [50, 55, 60, 65, 70]);
  // (no step of that family gives four to six here: three round ones, not seven with a third decimal)
  const tight = niceTicks(70.91, 71.09);
  assert.deepEqual(tight.ticks, [70.95, 71, 71.05]);
  assert.equal(tight.decimals, 2);
  assert.equal(decimalsOf(0.25), 2);
  assert.equal(decimalsOf(2.5), 1);
  assert.equal(decimalsOf(500), 0);
});

test("every range gets between three and seven labels (and four to six nearly always)", () => {
  let outside = 0;
  let total = 0;
  for (let lo = 1; lo < 100_000; lo *= 1.37) {
    for (const rel of [0.003, 0.0071, 0.013, 0.021, 0.034, 0.05, 0.083, 0.11, 0.19, 0.31, 0.45, 0.77]) {
      const { ticks, step } = niceTicks(lo, lo * (1 + rel));
      total += 1;
      assert.ok(ticks.length >= 3 && ticks.length <= 7, `${lo} +${rel}: ${ticks.length} ticks`);
      if (ticks.length > 6 || ticks.length < 4) outside += 1;
      for (let k = 1; k < ticks.length; k += 1) assert.ok(Math.abs(ticks[k] - ticks[k - 1] - step) < step * 1e-6);
      assert.ok(ticks[0] >= lo - 1e-9 && ticks[ticks.length - 1] <= lo * (1 + rel) + 1e-9);
    }
  }
  assert.ok(outside / total < 0.12, `${outside} of ${total} ranges have three or seven labels`);
});

test("time labels on 15-minute candles: round hours in the reader's own time, the date where a day begins", () => {
  // 3 Dec 2026 14:00 UTC is 21:00 in Jakarta; 60 candles to 4 Dec 04:45 UTC (11:45 in Jakarta)
  const t0 = Date.UTC(2026, 11, 3, 14);
  const at = (i: number) => t0 + i * 15 * M;
  const ticks = timeTicks(at, 0, 59, 15, 12, WIB);
  // 12 px a candle: a label needs 92 px, so every two hours at least
  assert.deepEqual(
    ticks.map((t) => t.label),
    ["22:00", "4 Dec", "02:00", "04:00", "06:00", "08:00", "10:00"],
  );
  assert.deepEqual(
    ticks.map((t) => t.major),
    [false, true, false, false, false, false, false],
  );
  // the same candles read in UTC put the day's start elsewhere
  assert.deepEqual(
    timeTicks(at, 0, 59, 15, 12, UTC).map((t) => t.label),
    ["16:00", "18:00", "20:00", "22:00", "4 Dec", "02:00", "04:00"],
  );
});

test("time labels on 1-minute candles are minutes; on daily candles they are dates, and months when zoomed far out", () => {
  const m0 = Date.UTC(2026, 11, 3, 3, 7);
  const minute = timeTicks((i) => m0 + i * M, 0, 119, 1, 6, UTC);
  assert.deepEqual(
    minute.map((t) => t.label),
    ["03:30", "04:00", "04:30", "05:00"],
  );
  const d0 = Date.UTC(2026, 10, 20);
  const daily = timeTicks((i) => d0 + i * D, 0, 29, 1440, 8, WIB);
  // (daily candles are UTC days: the date is the candle's own, whatever the reader's zone)
  assert.deepEqual(
    daily.map((t) => t.label),
    ["3 Dec", "17 Dec"],
  );
  const far = timeTicks((i) => Date.UTC(2025, 8, 1) + i * D, 0, 499, 1440, 1.6, UTC);
  assert.deepEqual(
    far.map((t) => t.label),
    ["Nov", "2026", "Mar", "May", "Jul", "Sep", "Nov", "2027"],
  );
  assert.deepEqual(
    timeTicks((i) => i, 5, 4, 1, 6, UTC),
    [],
  );
});

test("a candle's time written out: date and clock under a day, the date and year for a day", () => {
  assert.equal(stamp(Date.UTC(2026, 11, 3, 14, 30), 15, WIB), "3 Dec 21:30");
  assert.equal(stamp(Date.UTC(2026, 11, 3, 20, 0), 240, WIB), "4 Dec 03:00");
  assert.equal(stamp(Date.UTC(2026, 11, 3), 1440, WIB), "3 Dec 2026");
});

test("tags on the axis do not cover each other: each stays as near its price as it can, in order, inside the plot", () => {
  // far apart: nothing moves
  assert.deepEqual(stackTags([40, 200, 300], 21, 30, 354), [40, 200, 300]);
  // the newest price and a level 6 px under it: the level's tag steps down
  assert.deepEqual(stackTags([100, 106], 21, 30, 354), [100, 121]);
  // (given in another order, each still gets its own place back)
  assert.deepEqual(stackTags([106, 100], 21, 30, 354), [121, 100]);
  // three crowded at the bottom edge: the pile is pushed up from the edge, none leaves the plot
  assert.deepEqual(stackTags([340, 345, 352], 21, 30, 354), [312, 333, 354]);
  // one beyond the plot is brought to its edge
  assert.deepEqual(stackTags([500], 21, 30, 354), [354]);
  assert.deepEqual(stackTags([], 21, 30, 354), []);
  // the newest price's tag (the first here) stays on its price: a level just above it gives way upwards
  assert.deepEqual(stackTags([106, 100], 21, 30, 354, 0), [106, 85]);
  assert.deepEqual(stackTags([100, 106, 110], 21, 30, 354, 0), [100, 121, 142]);
  // ...unless that pushes a tag out of the plot: then it moves too
  assert.deepEqual(stackTags([40, 36], 21, 30, 354, 0), [51, 30]);
});

test("whatever window is asked for, one that holds no candle is never kept: it is brought back onto the series", () => {
  // (a window left over from another series or another screen, garbage from storage, a drag far past either end)
  for (const n of [1, 2, 19, 40, 300, 3000]) {
    for (const count of [-5, 0, 3, 20, 77.7, 115, 600, 5000, NaN]) {
      for (const right of [-1e9, -50, 0, 0.4, n / 2, n, n + 2.5, n + 400, 1e9, NaN]) {
        const v = clampView({ right, count }, n, LIM);
        assert.ok(
          Number.isFinite(v.right) && Number.isFinite(v.count),
          `finite for n ${n}, count ${count}, right ${right}`,
        );
        assert.ok(v.count >= LIM.minCount && v.count <= LIM.maxCount);
        const seen = inView(v, n);
        assert.ok(
          seen && seen[1] >= seen[0],
          `n ${n}, count ${count}, right ${right}: ${JSON.stringify(v)} shows no candle`,
        );
      }
    }
  }
  // and with nothing loaded there is simply nothing in view, not an error
  assert.equal(inView(clampView({ right: 500, count: 100 }, 0, LIM), 0), null);
});

test("a level beyond the plot is named at its edge with how far it is from the price now", () => {
  // a 5x long at 70.90: liquidated at 59.36 without protection, at 48.61 with it
  assert.deepEqual(edgeNote(59.36, 70.9), { long: "16.3% below", short: "16.3%" });
  assert.deepEqual(edgeNote(48.61, 70.9), { long: "31.4% below", short: "31.4%" });
  // a short's levels lie above
  assert.deepEqual(edgeNote(92.03, 70.9), { long: "29.8% above", short: "29.8%" });
  // (the same share the ticket shows as room before liquidation: |level - price| / price)
  assert.equal(edgeNote(54_473, 59_342)!.long, "8.2% below");
  // nothing to say without a price, or for a level that is the price
  assert.equal(edgeNote(59.36, 0), null);
  assert.equal(edgeNote(70.9, 70.9), null);
  assert.equal(edgeNote(NaN, 70.9), null);
});
