// The line under the chart names what is on it: the candle size shown, the source that answered, and where the
// newest candle's price comes from. Never a fixed sentence.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chartLegend, dayNote } from "./legend";

const ok = (source: string, kind: "candles" | "prices" = "candles") => ({ status: "ok" as const, source, kind });
const POOL = "Orca's SOL/USDC pool on Solana (CoinGecko on-chain data)";
const CHAIN = "live candle from the on-chain oracle the program reads (CoinGecko's price), on devnet";

test("candles from CoinGecko, live candle from the chain's oracle (the devnet build)", () => {
  assert.equal(chartLegend("15m", ok(POOL), "chain"), `15-minute candles from ${POOL} · ${CHAIN}`);
  assert.equal(chartLegend("1m", ok(POOL), "chain"), `1-minute candles from ${POOL} · ${CHAIN}`);
  assert.equal(chartLegend("4h", ok("CoinGecko"), "chain"), `4-hour candles from CoinGecko · ${CHAIN}`);
  // a daily candle is a UTC day, whatever the reader's zone: it says so
  assert.equal(chartLegend("1D", ok("CoinGecko"), "chain"), `Daily candles (UTC days) from CoinGecko · ${CHAIN}`);
});

test("the mock build's live price is CoinGecko's, or the on-chain oracle when CoinGecko did not answer: the line says which", () => {
  assert.equal(
    chartLegend("1h", ok("CoinGecko"), "coingecko"),
    "1-hour candles from CoinGecko · live candle from CoinGecko's price",
  );
  assert.equal(
    chartLegend("1h", ok("CoinGecko"), "oracle"),
    "1-hour candles from CoinGecko · live candle from the on-chain oracle on devnet (CoinGecko did not answer)",
  );
  // nothing live read yet: nothing is claimed about it
  assert.equal(chartLegend("5m", ok(POOL), null), `5-minute candles from ${POOL}`);
});

test("prices are not candles: when only the market chart answered, the line does not call them trades", () => {
  assert.equal(
    chartLegend("5m", ok("CoinGecko", "prices"), "chain"),
    `5-minute candles drawn from CoinGecko's prices (prices, not trades: no true highs and lows) · ${CHAIN}`,
  );
});

test("no history, or not yet: it says that, and still says where the live candle comes from", () => {
  assert.equal(
    chartLegend("15m", { status: "none", source: null, kind: null }, "chain"),
    `Price history is unavailable right now: the chart starts from when this page was opened · ${CHAIN}`,
  );
  // (on their way: the plot itself shows that, so the line only names the candles)
  assert.equal(chartLegend("15m", { status: "loading", source: null, kind: null }, null), "15-minute candles");
});

test("the 24-hour figures say what they are made of, and that the program does not keep them", () => {
  assert.equal(
    dayNote(POOL, "chain"),
    `Worked out here from the last 24 hours of five-minute candles from ${POOL} and the oracle price the program reads. Not a figure the program keeps.`,
  );
  assert.equal(
    dayNote("CoinGecko", "coingecko"),
    "Worked out here from the last 24 hours of five-minute candles from CoinGecko and CoinGecko's price. Not a figure the program keeps.",
  );
  assert.equal(
    dayNote(null, null),
    "Worked out here from the last 24 hours of five-minute candles and the live price. Not a figure the program keeps.",
  );
});

test("no source but CoinGecko and the program's own oracle is ever named", () => {
  for (const live of ["chain", "coingecko", "oracle", null] as const) {
    const line = chartLegend("15m", ok(POOL), live) + " " + dayNote(POOL, live);
    assert.ok(!/pyth|coinbase|binance|llama/i.test(line), line);
  }
});
