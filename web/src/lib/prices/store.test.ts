// One asset's candles in one size, as the store keeps them: history pages and live prices, step by step.
// (The arithmetic underneath is tested in timeframes.test.ts.)
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  KEEP,
  answers,
  retryDelay,
  withNewest,
  withOlder,
  withPrice,
  type Candle,
  type HistoryBody,
  type Series,
} from "./store";

const M = 60_000;
const T0 = Date.UTC(2026, 11, 3, 3);
const empty = (minutes: number): Series => ({
  candles: [],
  minutes,
  status: "loading",
  source: null,
  kind: null,
  loadingMore: false,
  exhausted: false,
  failures: 0,
});
const run = (n: number, first: number, minutes: number, p = 70): Candle[] =>
  Array.from({ length: n }, (_, k) => [first + k * minutes * M, p, p + 1, p - 1, p] as Candle);
const body = (candles: Candle[], more = true, source = "CoinGecko"): HistoryBody => ({
  source,
  kind: "candles",
  candles,
  more,
});

test("live prices arrive before the history: the series starts from them, and the history is laid under it when it comes", () => {
  let s = empty(15);
  s = withPrice(s, T0 + 31 * M, 71.3).series;
  s = withPrice(s, T0 + 33 * M, 71.6).series;
  assert.deepEqual(s.candles, [[T0 + 30 * M, 71.3, 71.6, 71.3, 71.6]]);
  assert.equal(s.status, "loading");
  // the newest page: three candles, the last one the quarter of an hour that is still forming
  const page: Candle[] = [
    [T0, 70, 71, 69, 70.5],
    [T0 + 15 * M, 70.5, 72, 70.2, 71.8],
    [T0 + 30 * M, 71.8, 71.9, 71, 71.2],
  ];
  s = withNewest(s, body(page));
  assert.equal(s.status, "ok");
  assert.equal(s.source, "CoinGecko");
  assert.equal(s.candles.length, 3);
  // it opens where the exchange's candle did, and closes on the live price
  assert.deepEqual(s.candles[2], [T0 + 30 * M, 71.8, 71.9, 71, 71.6]);
});

test("no source has the history: the series says so and keeps drawing from the live price; a later answer mends it", () => {
  let s = withNewest(empty(5), null);
  assert.equal(s.status, "none");
  s = withPrice(s, T0 + M, 70).series;
  assert.equal(s.candles.length, 1);
  s = withNewest(s, body([], false, "none"));
  assert.equal(s.status, "none");
  s = withNewest(s, body(run(3, T0 - 10 * M, 5)));
  assert.equal(s.status, "ok");
  assert.equal(s.candles.length, 3);
  // (and once it has been read, a read that fails later does not take it away)
  assert.equal(withNewest(s, null).status, "ok");
});

test("a candle goes by with no price (the tab slept): the series reports the hole so the history is read again, and nothing is made up", () => {
  let s: Series = { ...empty(1), status: "ok", candles: run(3, T0, 1) };
  const next = withPrice(s, T0 + 3 * M + 5000, 70.4);
  assert.equal(next.gap, false);
  s = next.series;
  const late = withPrice(s, T0 + 9 * M, 72);
  assert.equal(late.gap, true);
  // the price is still shown, in its own minute; the five minutes without a price have no candles
  assert.equal(late.series.candles.length, 5);
  assert.equal(late.series.candles[4][0], T0 + 9 * M);
  // the newest page read again fills them with the exchange's own
  const mended = withNewest(late.series, body(run(10, T0, 1, 71)));
  assert.equal(mended.candles.length, 10);
  assert.deepEqual(
    mended.candles.map((c) => c[0]),
    run(10, T0, 1).map((c) => c[0]),
  );
  assert.equal(mended.candles[9][4], 72);
});

test("going back: an older page goes in front; an empty one, or one that adds nothing, ends the history", () => {
  let s: Series = { ...empty(60), status: "ok", candles: run(4, T0, 60), loadingMore: true };
  s = withOlder(s, body(run(3, T0 - 3 * 60 * M, 60, 60)));
  assert.equal(s.candles.length, 7);
  assert.equal(s.candles[0][0], T0 - 3 * 60 * M);
  assert.equal(s.loadingMore, false);
  assert.equal(s.exhausted, false);
  // a read that failed is not the end of the history
  const failed = withOlder({ ...s, loadingMore: true }, null);
  assert.equal(failed.exhausted, false);
  assert.equal(failed.loadingMore, false);
  assert.equal(withOlder(s, body([], false)).exhausted, true);
  assert.equal(withOlder(s, body(run(2, T0, 60))).exhausted, true);
  // and the series stops growing at what it keeps
  const full: Series = { ...s, candles: run(KEEP - 1, T0, 60) };
  assert.equal(withOlder(full, body(run(5, T0 - 5 * 60 * M, 60))).exhausted, true);
});

test("after a hole too long for one page to bridge, what was older goes, and can be read again", () => {
  const old: Series = {
    ...empty(1),
    status: "ok",
    candles: [...run(5, T0 - 1000 * M, 1), [T0 + 4 * M, 70, 70, 70, 70]],
    exhausted: true,
  };
  const s = withNewest(old, body(run(5, T0, 1)));
  assert.equal(s.candles[0][0], T0);
  assert.equal(s.candles.length, 5);
  assert.equal(s.exhausted, false);
});

test("an answer is taken only if it is the answer to what was asked: the asset, the candle size and the page must agree", () => {
  const ask = { asset: "SOL" as const, tf: "1h" as const, before: null };
  const good = {
    asset: "SOL",
    tf: "1h",
    before: null,
    minutes: 60,
    source: "CoinGecko",
    kind: "candles",
    candles: run(3, T0, 60),
    more: true,
  };
  assert.equal(answers(good, ask), true);
  // the reader went from 1h to 4h and the 1h answer came late: it is not the 4h series' answer
  assert.equal(answers(good, { ...ask, tf: "4h" }), false);
  // nor BTC's, nor another page's
  assert.equal(answers(good, { ...ask, asset: "BTC" }), false);
  assert.equal(answers(good, { ...ask, before: T0 }), false);
  assert.equal(answers({ ...good, before: T0 }, { ...ask, before: T0 }), true);
  assert.equal(answers({ ...good, minutes: 15 }, ask), false);
  // something that is not an answer at all (an error page, a proxy's HTML read as JSON)
  assert.equal(answers(null, ask), false);
  assert.equal(answers({ error: "bad gateway" }, ask), false);
  assert.equal(answers("<html>", ask), false);
  // (an answer that does not say what it answers is taken on trust: every field it does give must agree)
  assert.equal(answers({ source: "CoinGecko", kind: "candles", candles: [], more: false }, ask), true);
});

test("a history that cannot be read is read again by itself: after 2 s, 5 s, 15 s, then every 30 s, and the count starts over once one is read", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 20].map(retryDelay), [2000, 5000, 15_000, 30_000, 30_000, 30_000]);
  assert.equal(retryDelay(0), 2000);
  let s = empty(60);
  s = withNewest(s, null);
  assert.deepEqual([s.status, s.failures], ["none", 1]);
  s = withNewest(s, body([], false, "none"));
  assert.deepEqual([s.status, s.failures], ["none", 2]);
  s = withNewest(s, body(run(5, T0, 60)));
  assert.deepEqual([s.status, s.failures, s.candles.length], ["ok", 0, 5]);
  // a later read that fails (after a hole, say) does not take the history away
  s = withNewest(s, null);
  assert.deepEqual([s.status, s.candles.length], ["ok", 5]);
});

test("an older page is put in front only if the series still begins where it did when the page was asked for", () => {
  const s: Series = { ...empty(60), status: "ok", candles: run(4, T0, 60), loadingMore: true };
  const older = body(run(3, T0 - 3 * 60 * M, 60));
  // asked with the series' first candle, and it still is the first: taken
  assert.equal(withOlder(s, older, T0).candles.length, 7);
  // meanwhile the series was read again and begins elsewhere: the page would leave a hole, so it is dropped
  const reread: Series = { ...s, candles: run(4, T0 + 10 * 60 * M, 60) };
  const kept = withOlder(reread, older, T0);
  assert.equal(kept.candles, reread.candles);
  assert.equal(kept.loadingMore, false);
  assert.equal(kept.exhausted, false);
  // and a series emptied meanwhile takes nothing
  assert.equal(withOlder({ ...s, candles: [] }, older, T0).candles.length, 0);
});
