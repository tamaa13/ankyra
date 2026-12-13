import { test } from "node:test";
import assert from "node:assert/strict";
import { TtlCache } from "../src/lib/ttlCache.ts";

/** Long-running services must not keep state for markets that no longer exist (markets are listed all day). */

test("the account cache stays bounded while new accounts keep appearing; reads respect their max age", () => {
  let t = 0;
  const cache = new TtlCache<number>(120_000, () => t);
  let peak = 0;
  // 48 cycles of 10 minutes (8 h), each reading 30 new accounts (a 10-minute set, a book, its users) and 5 that stay
  for (let cycle = 0; cycle < 48; cycle++) {
    for (let i = 0; i < 30; i++) cache.set(`c${cycle}-${i}`, i);
    for (let i = 0; i < 5; i++) cache.set(`config-${i}`, i);
    peak = Math.max(peak, cache.size);
    t += 600_000;
  }
  assert.ok(peak <= 2 * 30 + 5, `peak ${peak}`); // at most the last cycle's accounts and the ones read again, not 48 cycles' worth
  cache.set("x", 1);
  assert.deepEqual(cache.get("x", 3000), { value: 1 });
  t += 3000;
  assert.equal(cache.get("x", 3000), undefined, "older than the read's max age");
  assert.deepEqual(cache.get("x", 60_000), { value: 1 }, "still kept for a longer max age");
  cache.delete("x");
  assert.equal(cache.get("x", 60_000), undefined);
});

test("the MM keeps per-market state only for listed markets: N ticks of rotating markets, the maps do not grow", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  let now = Date.UTC(2026, 11, 14, 8) / 1000;
  const engine = simEngine({ now: () => now });
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 57 : 47_000,
      conf: 0,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const deps = { engine, prices, log: quiet, assets: ["SOL"] as const, clock: () => now };
  const state = newMmState();
  let peak = 0;
  for (let tick = 0; tick < 24; tick++) {
    // a new 10-minute market each tick; the bot sees only the last three (older ones are settled and closed)
    await engine.createOutcomeMarkets([
      { asset: "SOL", side: "above", strike: 57 + tick * 0.1, expiry: now + 3600, series: "demo-10m" },
    ]);
    const outcomes = (await engine.listMarkets()).filter((m) => m.kind === "outcome").slice(-3);
    await mmTick(deps, state, now, outcomes);
    peak = Math.max(peak, state.placed.size, state.inventory?.size ?? 0);
    now += 600;
  }
  assert.ok(peak <= 3, `per-market state peaked at ${peak} entries for 3 listed markets`);
});
