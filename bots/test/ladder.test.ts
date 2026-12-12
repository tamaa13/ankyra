import { test } from "node:test";
import assert from "node:assert/strict";
import { protectOffsetsFor, recenterTolFor } from "@ankyra/shared";
import { planNewMarkets, seriesFor } from "../src/keeper/plan.ts";

const DAILY = [
  "BTC 2026-12-12T08 above 47000",
  "BTC 2026-12-12T08 below 44800",
  "SOL 2026-12-12T08 above 59",
  "SOL 2026-12-12T08 below 53.4",
];

/** The Long Tail set keeps the keeper's rent float ≤ ~0.5 SOL (~0.022 SOL per market). */
test("lean ladder (production default): ~22 markets standing (hourly 3, daily 1 near rung per side, weekly 1 rung per side on the next two Fridays, 10-min 1 per side)", () => {
  assert.deepEqual(protectOffsetsFor("lean"), { SOL: [0.1], BTC: [0.05] });
  assert.deepEqual(recenterTolFor("lean"), { SOL: 0.025, BTC: 0.0125 });
  assert.deepEqual(protectOffsetsFor("lean", "protect-daily"), { SOL: [0.05], BTC: [0.025] }); // cheap short-term protection
  const series = seriesFor("lean").map((s) => (s.series === "demo-10m" ? { ...s, enabled: true } : s));
  assert.equal(series.find((s) => s.series === "protect-daily")?.enabled, true);
  const now = Date.UTC(2026, 11, 11, 15, 25) / 1000; // Friday 15:25Z: next 10-min 15:30, next hourly 16:00, next weekly 18 Dec 08:00
  const plan = planNewMarkets({
    now,
    assets: ["SOL", "BTC"],
    spot: { SOL: 56.2, BTC: 45900 },
    sigma: { SOL: 0.7, BTC: 0.5 },
    series,
    existing: [],
  });
  const by = (s: string) => plan.filter((m) => m.series === s).length;
  assert.deepEqual(
    { hourly: by("predict-hourly"), weekly: by("protect-weekly"), daily: by("protect-daily"), tenMin: by("demo-10m") },
    { hourly: 6, weekly: 8, daily: 4, tenMin: 4 },
  );
  assert.ok(plan.length * 0.022 <= 0.5, `${plan.length} markets ≈ ${(plan.length * 0.022).toFixed(2)} SOL rent`);
  const weekly = plan
    .filter((m) => m.series === "protect-weekly" && m.asset === "SOL")
    .map((m) => `${new Date(m.expiry * 1000).toISOString().slice(0, 10)} ${m.side} ${m.strike}`)
    .sort();
  // two Friday expiries, so one is always >= 7 days out for protected 15-30x tickets
  assert.deepEqual(weekly, [
    "2026-12-18 above 61.8",
    "2026-12-18 below 50.6",
    "2026-12-25 above 61.8",
    "2026-12-25 below 50.6",
  ]);
  const daily = plan
    .filter((m) => m.series === "protect-daily")
    .map((m) => `${m.asset} ${new Date(m.expiry * 1000).toISOString().slice(0, 13)} ${m.side} ${m.strike}`)
    .sort();
  assert.deepEqual(daily, DAILY);
});
