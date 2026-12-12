// The history sources with canned answers: what each asks CoinGecko, and what its answer becomes. The answers'
// shapes are CoinGecko's as documented and as read on 11 Dec 2026: OHLC rows [close time ms, open, high, low, close]
// oldest first; on-chain OHLCV rows [start s, open, high, low, close, volume] newest first; market chart prices
// [time ms, price].
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candle } from "@/lib/prices/timeframes";
import { DEX_POOL } from "@/lib/prices/gecko";
import {
  SET_ASIDE_MS,
  WANT,
  askOrder,
  candleSources,
  firstAnswer,
  fromLine,
  sameAsk,
  usable,
  type Api,
} from "./candles";

const H = 3600_000;
const NOW = Date.UTC(2026, 11, 3, 3, 30);

/** a fake CoinGecko: remembers what it was asked and answers from a function */
function upstream(answer: (api: Api, path: string) => unknown, paid = true) {
  const asked: string[] = [];
  const get = async (api: Api, path: string) => {
    asked.push(`${api} ${path}`);
    return answer(api, path);
  };
  return { asked, sources: candleSources(get, paid) };
}
const query = (asked: string) => new URL(asked.split(" ")[1], "https://x");

test("CoinGecko's OHLC: its close times become each candle's start, and nothing shorter than an hour is asked of it", async () => {
  const close = Date.UTC(2026, 11, 2, 12);
  const rows = [
    [close, 70.0, 71.0, 69.5, 70.5],
    [close + 4 * H, 70.5, 72.0, 70.1, 71.8],
  ];
  const up = upstream(() => rows);
  const out = await up.sources.ohlc.read("SOL", "4h", null);
  assert.equal(up.asked[0], "coingecko /coins/solana/ohlc?vs_currency=usd&days=30&precision=full");
  assert.deepEqual(out, [
    [close - 4 * H, 70.0, 71.0, 69.5, 70.5],
    [close, 70.5, 72.0, 70.1, 71.8],
  ]);
  for (const tf of ["1m", "5m", "15m"] as const) assert.equal(await up.sources.ohlc.read("SOL", tf, null), null);
  assert.equal(up.asked.length, 1);
});

test("the paid plan: hourly and daily OHLC, and older pages from /ohlc/range ending just before the time asked", async () => {
  const up = upstream(() => []);
  await up.sources.ohlc.read("BTC", "1h", null);
  assert.equal(up.asked[0], "coingecko /coins/bitcoin/ohlc?vs_currency=usd&days=14&interval=hourly&precision=full");
  await up.sources.ohlc.read("BTC", "1D", null);
  assert.equal(up.asked[1], "coingecko /coins/bitcoin/ohlc?vs_currency=usd&days=180&interval=daily&precision=full");
  const before = Date.UTC(2026, 10, 30);
  await up.sources.ohlc.read("SOL", "1h", before);
  const r = query(up.asked[2]);
  assert.equal(r.pathname, "/coins/solana/ohlc/range");
  assert.equal(r.searchParams.get("interval"), "hourly");
  assert.equal(r.searchParams.get("to"), String((before - 1000) / 1000));
  assert.equal(r.searchParams.get("from"), String((before - WANT * H) / 1000));
  await up.sources.ohlc.read("SOL", "1D", before);
  assert.equal(query(up.asked[3]).searchParams.get("interval"), "daily");
  // without the paid plan only the 4-hour newest page is CoinGecko OHLC's; the rest passes to the next source
  const free = upstream(() => [], false);
  for (const [tf, page] of [
    ["1h", null],
    ["1D", null],
    ["4h", before],
    ["1h", before],
  ] as const)
    assert.equal(await free.sources.ohlc.read("SOL", tf, page), null);
  assert.equal(free.asked.length, 0);
});

test("an older page of 4-hour candles is grouped from hours, and one cut short at its start is left out", async () => {
  // hours from 02:00 UTC on (as close times: candles from 01:00), so the first 4-hour candle (00:00) lacks hours
  const firstClose = Date.UTC(2026, 11, 1, 2);
  const rows = Array.from({ length: 12 }, (_, k) => [firstClose + k * H, 100 + k, 101 + k, 99 + k, 100.5 + k]);
  const up = upstream(() => rows);
  const out = (await up.sources.ohlc.read("SOL", "4h", Date.UTC(2026, 11, 1, 16))) as Candle[];
  assert.equal(query(up.asked[0]).searchParams.get("interval"), "hourly");
  // candles from 01:00 to 12:00 hold two whole 4-hour candles (04:00 and 08:00) and the start of a third (12:00)
  assert.deepEqual(
    out.map((c) => new Date(c[0]).getUTCHours()),
    [4, 8, 12],
  );
  assert.deepEqual(out[0], [Date.UTC(2026, 11, 1, 4), 103, 107, 102, 106.5]);
});

test("the on-chain candles: every size from the asset's Solana pool, newest-first rows made oldest first, older pages by time", async () => {
  const rows = [
    [1796268600, 71.0, 71.3, 70.9, 71.2, 1500],
    [1796267700, 70.9, 71.1, 70.8, 71.0, 1200],
  ];
  const up = upstream((api) => (api === "onchain" ? { data: { attributes: { ohlcv_list: rows } } } : null));
  const out = await up.sources.dex.read("SOL", "15m", null);
  assert.equal(
    up.asked[0],
    `onchain /networks/solana/pools/${DEX_POOL.SOL.address}/ohlcv/minute?aggregate=15&limit=${WANT}&currency=usd&token=base`,
  );
  assert.deepEqual(out, [
    [1796267700000, 70.9, 71.1, 70.8, 71.0],
    [1796268600000, 71.0, 71.3, 70.9, 71.2],
  ]);
  const before = Date.UTC(2026, 10, 30);
  await up.sources.dex.read("BTC", "4h", before);
  assert.equal(
    up.asked[1],
    `onchain /networks/solana/pools/${DEX_POOL.BTC.address}/ohlcv/hour?aggregate=4&limit=${WANT}&currency=usd&token=base&before_timestamp=${before / 1000}`,
  );
  await up.sources.dex.read("SOL", "1m", null);
  await up.sources.dex.read("SOL", "1D", null);
  assert.deepEqual(
    up.asked.slice(2).map((a) => query(a).pathname.split("/").pop() + " " + query(a).searchParams.get("aggregate")),
    ["minute 1", "day 1"],
  );
  // the legend names the pool, per asset
  assert.equal(up.sources.dex.label?.("SOL"), "Orca's SOL/USDC pool on Solana (CoinGecko on-chain data)");
  assert.equal(up.sources.dex.label?.("BTC"), "Orca's cbBTC/USDC pool on Solana (CoinGecko on-chain data)");
  // an answer without rows is no candles, not a crash
  const empty = upstream(() => ({ data: null }));
  assert.deepEqual(await empty.sources.dex.read("SOL", "5m", null), []);
});

test("the market chart gives prices, not candles: each candle is drawn from the prices in it and opens where the last closed", async () => {
  const t = Date.UTC(2026, 11, 3, 1);
  assert.deepEqual(
    fromLine(
      [
        [t + 60_000, 70],
        [t + 9 * 60_000, 70.5],
        [t + 16 * 60_000, 71],
        [t + 31 * 60_000, 0], // not a price
      ],
      15,
    ),
    [
      [t, 70, 70.5, 70, 70.5],
      [t + 15 * 60_000, 70.5, 71, 70.5, 71],
    ],
  );
  const up = upstream(() => ({ prices: [[t, 70]] }));
  // no 1-minute prices; no older pages
  assert.equal(await up.sources.chart.read("SOL", "1m", null), null);
  assert.equal(await up.sources.chart.read("SOL", "1h", 1796000000000), null);
  assert.equal(up.asked.length, 0);
  await up.sources.chart.read("SOL", "4h", null);
  assert.equal(up.asked[0], "coingecko /coins/solana/market_chart?vs_currency=usd&days=30&precision=full");
  await up.sources.chart.read("BTC", "15m", null);
  assert.equal(up.asked[1], "coingecko /coins/bitcoin/market_chart?vs_currency=usd&days=1&precision=full");
  assert.equal(up.sources.chart.kind, "prices");
  assert.equal(up.sources.chart.label?.("SOL"), "CoinGecko");
});

test("every source asks CoinGecko only (its coin API or its on-chain API), and each has its own name", async () => {
  const up = upstream((api) =>
    api === "onchain" ? { data: { attributes: { ohlcv_list: [] } } } : api === "coingecko" ? { prices: [] } : null,
  );
  const s = up.sources;
  assert.equal(new Set([s.ohlc.name, s.dex.name, s.chart.name]).size, 3);
  for (const tf of ["1m", "5m", "15m", "1h", "4h", "1D"] as const)
    for (const src of [s.ohlc, s.dex, s.chart]) await src.read("SOL", tf, null).catch(() => null);
  assert.ok(
    up.asked.every((a) => a.startsWith("coingecko /") || a.startsWith("onchain /networks/solana/")),
    up.asked.join("\n"),
  );
});

test("an answer is used only if it is fit: a newest page must have a run of candles and reach the present", () => {
  const run = (n: number, last: number, step: number): Candle[] =>
    Array.from({ length: n }, (_, k) => [last - (n - 1 - k) * step, 70, 71, 69, 70] as Candle);
  const m15 = 15 * 60_000;
  const good = run(300, NOW - m15, m15);
  assert.equal(usable(good, "15m", null, NOW).length, 300);
  // too few, or it stops well before now: refused, so the next source is asked
  assert.throws(() => usable(run(20, NOW - m15, m15), "15m", null, NOW), /only 20 recent candles/);
  assert.throws(() => usable(run(300, NOW - 3 * H, m15), "15m", null, NOW), /only 300 recent candles/);
  // a daily series whose newest candle is today's is not stale because the day is long
  assert.equal(usable(run(200, Date.UTC(2026, 11, 3), 86400_000), "1D", null, NOW).length, 200);
  // malformed rows, the future and anything at or past `before` are dropped; at most a page is kept
  const messy: Candle[] = [
    ...run(5, NOW - m15, m15),
    [NOW + H, 1, 1, 1, 1],
    [NOW - H, NaN, 1, 1, 1],
    [NOW - 2 * H, 1, 1, 1, 0],
  ];
  assert.equal(usable(messy, "15m", NOW - 2 * m15, NOW).length, 3);
  assert.equal(usable(run(400, NOW - 10 * H, m15), "15m", NOW, NOW).length, 300);
  // an older page may be empty: the history starts there
  assert.deepEqual(usable([], "1D", 1590000000000, NOW), []);
});

test("a size is never left with nobody to ask: sources set aside after a failure are asked last, not never", () => {
  const tiers = [["ohlc"], ["dex"], ["chart"]];
  // nothing has failed: CoinGecko's OHLC, then its on-chain candles, then its market chart
  assert.deepEqual(
    askOrder(tiers, () => false),
    [["ohlc"], ["dex"], ["chart"]],
  );
  // the on-chain API was refused a moment ago: it waits, behind everyone else
  assert.deepEqual(
    askOrder(tiers, (s) => s === "dex"),
    [["ohlc"], ["chart"], ["dex"]],
  );
  // 1-minute candles: only the on-chain candles have them, and they have just failed once. They are asked all the
  // same (a size never goes dark for the length of a set-aside).
  const minute = [["dex"], [] as string[]];
  assert.deepEqual(
    askOrder(minute, () => true),
    [["dex"]],
  );
  // everything has failed: everything is asked, in its usual order
  assert.deepEqual(
    askOrder(tiers, () => true),
    tiers,
  );
  assert.ok(SET_ASIDE_MS <= 60_000, "a failed source is not set aside for longer than an answer is kept");
});

test("the route repeats what it was asked, and the page checks it: asset, size and page", () => {
  const ask = { asset: "SOL" as const, tf: "4h" as const, before: null };
  assert.ok(sameAsk({ asset: "SOL", tf: "4h", before: null }, ask));
  assert.ok(sameAsk({ asset: "SOL", tf: "4h" }, ask));
  assert.ok(!sameAsk({ asset: "SOL", tf: "1h", before: null }, ask));
  assert.ok(!sameAsk({ asset: "BTC", tf: "4h", before: null }, ask));
  assert.ok(!sameAsk({ asset: "SOL", tf: "4h", before: 1796000000000 }, ask));
  assert.ok(!sameAsk(null, ask));
});

test("a source that hangs does not hold the others back: the next ones are asked after a short wait, and the first good answer wins", async () => {
  const after = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));
  const never = () => new Promise<string>(() => {});
  const fail = (ms: number) => new Promise<string>((_, reject) => setTimeout(() => reject(new Error("refused")), ms));
  const asked: string[] = [];
  const ask = (plan: Record<string, () => Promise<string>>) => (s: string) => {
    asked.push(s);
    return plan[s]();
  };
  // the exchanges answer at once: the feeds are never asked
  asked.length = 0;
  assert.equal(
    await firstAnswer(
      [["exchange"], ["feed"]],
      ask({ exchange: () => after(5, "candles"), feed: () => after(1, "prices") }),
      40,
    ),
    "candles",
  );
  assert.deepEqual(asked, ["exchange"]);
  // the exchange hangs: the feed is asked after the wait, and its answer is used
  asked.length = 0;
  const t0 = Date.now();
  assert.equal(
    await firstAnswer([["exchange"], ["feed"]], ask({ exchange: never, feed: () => after(5, "prices") }), 40),
    "prices",
  );
  assert.deepEqual(asked, ["exchange", "feed"]);
  assert.ok(Date.now() - t0 < 400);
  // the exchange is refused at once: the feed is asked at once, without the wait
  asked.length = 0;
  const t1 = Date.now();
  assert.equal(
    await firstAnswer([["exchange"], ["feed"]], ask({ exchange: () => fail(1), feed: () => after(5, "prices") }), 5000),
    "prices",
  );
  assert.ok(Date.now() - t1 < 1000);
  // slow but good beats a hedge that fails: the first GOOD answer wins
  assert.equal(
    await firstAnswer([["exchange"], ["feed"]], ask({ exchange: () => after(60, "candles"), feed: () => fail(1) }), 10),
    "candles",
  );
  // within a group, one failure is not the group's
  assert.equal(await firstAnswer([["a", "b"]], ask({ a: () => fail(1), b: () => after(10, "b's") }), 40), "b's");
  // everyone fails, or there is no one to ask: null, not a hang
  assert.equal(await firstAnswer([["a"], ["b"]], ask({ a: () => fail(1), b: () => fail(20) }), 5), null);
  assert.equal(await firstAnswer([], ask({}), 5), null);
});
