import assert from "node:assert/strict";
import { test } from "node:test";
import { createBudget, dailyCalls, historyLife } from "./geckoBudget";

const T = Date.UTC(2026, 11, 12, 10, 0, 0);

test("each instance asks CoinGecko at most its daily budget, and starts again the next UTC day", () => {
  const b = createBudget(3);
  for (let i = 0; i < 3; i++) {
    assert.equal(b.allows(T + i), true);
    b.spend(T + i);
  }
  assert.equal(b.allows(T + 10), false, "the day's budget is used");
  assert.equal(b.state(T + 10).used, 3);
  assert.equal(b.allows(Date.UTC(2026, 11, 13, 0, 0, 1)), true, "a new UTC day");
});

test("after a 429 from CoinGecko nothing keyed goes out for fifteen minutes", () => {
  const b = createBudget(300);
  b.trip(T);
  assert.equal(b.allows(T + 60_000), false);
  assert.equal(b.allows(T + 15 * 60_000 - 1), false);
  assert.equal(b.allows(T + 15 * 60_000), true);
});

test("the budget comes from COINGECKO_DAILY_CALLS, else 300", () => {
  assert.equal(dailyCalls({}), 300);
  assert.equal(dailyCalls({ COINGECKO_DAILY_CALLS: "120" }), 120);
  assert.equal(dailyCalls({ COINGECKO_DAILY_CALLS: "nonsense" }), 300);
  assert.equal(dailyCalls({ COINGECKO_DAILY_CALLS: "0" }), 300);
});

test("candle histories are kept 5 to 30 minutes by timeframe, an older page 6 hours", () => {
  assert.equal(historyLife("1m", false), 300);
  assert.equal(historyLife("5m", false), 600);
  assert.equal(historyLife("15m", false), 900);
  for (const tf of ["1h", "4h", "1D"]) assert.equal(historyLife(tf, false), 1800);
  assert.equal(historyLife("1m", true), 6 * 3600);
});
