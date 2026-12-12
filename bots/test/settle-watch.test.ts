import { test } from "node:test";
import assert from "node:assert/strict";
import { simEngine } from "../src/chain/sim.ts";
import { newSettleWatchState, nextExpiryAfter, settlePass } from "../src/keeper/settleWatch.ts";
import type { SettlementProvider } from "../src/keeper/settlement.ts";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const T = Date.UTC(2026, 11, 2, 17) / 1000;

function feed(first: { at: number }) {
  // the price account's publish_time: before `first.at` an update < T, after it the first update ≥ T
  const settlement: SettlementProvider = {
    async resolve(asset, expiry) {
      const pub = Date.now() / 1000 >= first.at ? expiry + 7 : expiry - 25;
      if (pub < expiry) return { status: "wait", publishTime: pub };
      return {
        status: "ready",
        price: { asset, expiry, priceAccount: "ORACLE", price: 72.1, publishTime: pub, late: false },
      };
    },
  };
  return settlement;
}

test("settlement watcher: waits for the first update >= T, then settles at once with priority and reads back the update used", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: (T - 30) * 1000 });
  const engine = simEngine({ now: () => Math.floor(Date.now() / 1000) });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: T, series: "predict-hourly" },
    { asset: "SOL", side: "above", strike: 73, expiry: T, series: "predict-hourly" },
    { asset: "SOL", side: "above", strike: 72, expiry: T + 3600, series: "predict-hourly" },
  ]);
  const markets = await engine.listMarkets();
  assert.equal(nextExpiryAfter(markets, T - 30), T);
  const s = newSettleWatchState();
  const logged: Array<Record<string, unknown>> = [];
  const log = { ...quiet, info: (m: string, x?: Record<string, unknown>) => m === "settled" && logged.push(x!) };
  const d = { engine, settlement: feed({ at: T + 7.4 }), log };

  assert.equal(await settlePass(d, s, markets, (T - 30) * 1000), 0, "before T: nothing due");
  t.mock.timers.setTime((T + 2) * 1000);
  assert.equal(
    await settlePass(d, s, markets, (T + 2) * 1000),
    0,
    "after T, but the account still holds the update before T",
  );
  t.mock.timers.setTime((T + 8) * 1000);
  assert.equal(await settlePass(d, s, markets, (T + 8) * 1000), 1, "first update >= T seen: settled");
  const ev = engine.events.filter((e) => e.kind === "settleOutcomes");
  assert.equal(ev.length, 1);
  assert.equal((ev[0] as { priority?: boolean }).priority, true);
  assert.equal(logged[0]!.publishTime, T + 7);
  assert.equal(logged[0]!.sameUpdate, true);
  assert.equal(logged[0]!.seenLagSec, 1);
  // the cached list still shows the group unsettled: never settled twice
  assert.equal(await settlePass(d, s, markets, (T + 9) * 1000), 0);
  assert.equal(engine.events.filter((e) => e.kind === "settleOutcomes").length, 1);
});

test("settlement watcher leaves groups older than maxAgeSec to the tick fallback, and skips groups in flight", async () => {
  const engine = simEngine({ now: () => T + 3600 });
  await engine.createOutcomeMarkets([
    { asset: "BTC", side: "above", strike: 60000, expiry: T, series: "predict-hourly" },
  ]);
  const markets = await engine.listMarkets();
  const s = newSettleWatchState();
  assert.equal(
    await settlePass({ engine, settlement: feed({ at: 0 }), log: quiet, maxAgeSec: 600 }, s, markets, (T + 601) * 1000),
    0,
  );
  s.inflight.add(`BTC:${T}`);
  assert.equal(await settlePass({ engine, settlement: feed({ at: 0 }), log: quiet }, s, markets, (T + 30) * 1000), 0);
});
