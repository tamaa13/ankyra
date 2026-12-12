/**
 * Pins the 10 Oct 2025 numbers the landing page quotes to the committed fixtures
 * (fixtures/replay-2025-10-10.{coinbase,binance}.json; bars are [t, open, high, low, close]).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Bar = [number, number, number, number, number];
interface Fixture {
  assets: Record<"SOL" | "BTC", { candles: Bar[]; bars: number; missingBars: number }>;
}
const load = (src: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/replay-2025-10-10.${src}.json`, import.meta.url), "utf8")) as Fixture;
const cb = load("coinbase");
const bn = load("binance");
const at = (bars: Bar[], iso: string) => bars.find((b) => b[0] === Date.parse(iso) / 1000)!;
const window = (bars: Bar[], from: string, to: string) =>
  bars.filter((b) => b[0] >= Date.parse(from) / 1000 && b[0] < Date.parse(to) / 1000);

test("fixtures are complete: 2880 one-minute bars per asset per source, no gaps", () => {
  for (const f of [cb, bn]) {
    for (const a of ["SOL", "BTC"] as const) {
      assert.equal(f.assets[a].candles.length, 2880);
      assert.equal(f.assets[a].missingBars, 0);
    }
  }
});

test("Coinbase SOL wick: 207.56 at 20:45Z → low 176.85 at 21:25Z (−14.8%)", () => {
  const sol = cb.assets.SOL.candles;
  assert.equal(at(sol, "2025-10-10T20:45:00Z")[1], 207.56);
  const crash = window(sol, "2025-10-10T20:30:00Z", "2025-10-10T22:30:00Z");
  const low = crash.reduce((m, b) => (b[3] < m[3] ? b : m));
  assert.equal(low[3], 176.85);
  assert.equal(new Date(low[0] * 1000).toISOString(), "2025-10-10T21:25:00.000Z");
  assert.equal(((176.85 / 207.56 - 1) * 100).toFixed(1), "-14.8");
});

test("max venue divergence quoted in the README", () => {
  const s = at(cb.assets.SOL.candles, "2025-10-10T21:33:00Z")[4];
  const sb = at(bn.assets.SOL.candles, "2025-10-10T21:33:00Z")[4];
  assert.deepEqual([s, sb], [207.34, 185.48]);
  assert.equal((((sb - s) / s) * 100).toFixed(1), "-10.5");
  const b = at(cb.assets.BTC.candles, "2025-10-10T21:19:00Z")[4];
  const bb = at(bn.assets.BTC.candles, "2025-10-10T21:19:00Z")[4];
  assert.deepEqual([b, bb], [108922.31, 103975.26]);
  assert.equal((((bb - b) / b) * 100).toFixed(1), "-4.5");
});
