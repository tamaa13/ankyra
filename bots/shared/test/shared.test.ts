import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normCdf,
  yesFairValue,
  noFairValue,
  yesDelta,
  intrinsicValue,
  outcomeCredit,
  realizedVol,
  niceStep,
  strikeLadder,
  nextExpiries,
  isExpiryOf,
  SECONDS_PER_YEAR,
} from "../src/index.ts";

// Reference values: Python 3.14 `0.5 * math.erfc(-x / math.sqrt(2))`.
const CDF_REF: Array<[number, number]> = [
  [-38, 2.88542835e-316],
  [-10, 7.619853024160593e-24],
  [-7.5, 3.1908916729109203e-14],
  [-6, 9.865876450377014e-10],
  [-3, 0.0013498980316300957],
  [-1.96, 0.02499789514822043],
  [-1, 0.15865525393145705],
  [-0.5, 0.30853753872598694],
  [-1e-9, 0.49999999960105773],
  [0, 0.5],
  [0.25, 0.5987063256829237],
  [1, 0.8413447460685429],
  [1.96, 0.9750021048517795],
  [3, 0.9986501019683699],
  [6, 0.9999999990134123],
  [7.5, 0.9999999999999681],
  [10, 1.0],
];

test("normCdf matches erfc reference to 1e-14 absolute", () => {
  for (const [x, want] of CDF_REF) {
    const got = normCdf(x);
    assert.ok(Math.abs(got - want) < 1e-14, `N(${x}) = ${got}, want ${want}`);
  }
});

test("normCdf is monotone and symmetric", () => {
  let prev = -1;
  for (let x = -12; x <= 12; x += 0.01) {
    const v = normCdf(x);
    assert.ok(v >= prev, `not monotone at ${x}`);
    assert.ok(Math.abs(v + normCdf(-x) - 1) < 1e-15, `not symmetric at ${x}`);
    prev = v;
  }
});

test("digital fair value matches closed form (Python reference)", () => {
  // S=100, K=95, σ=0.6, τ=1 day
  const day = SECONDS_PER_YEAR / 365;
  const above = yesFairValue({ spot: 100, strike: 95, sigma: 0.6, tauSeconds: day, side: "above" });
  const below = yesFairValue({ spot: 100, strike: 95, sigma: 0.6, tauSeconds: day, side: "below" });
  assert.ok(Math.abs(above - 0.9471211614032659) < 1e-12, `above ${above}`);
  assert.ok(Math.abs(below - 0.05287883859673417) < 1e-12, `below ${below}`);
  // S=72.39, K=70, σ=0.65, τ=1h
  const h = yesFairValue({ spot: 72.39, strike: 70, sigma: 0.65, tauSeconds: 3600, side: "below" });
  assert.ok(Math.abs(h - 6.800504144068384e-7) < 1e-12, `below 1h ${h}`);
});

test("above + below = 1 before expiry; NO = 1 - YES", () => {
  for (const strike of [60, 70, 72.39, 75, 90]) {
    for (const tauSeconds of [60, 3600, 86400, 7 * 86400]) {
      const base = { spot: 72.39, strike, sigma: 0.7, tauSeconds };
      const a = yesFairValue({ ...base, side: "above" });
      const b = yesFairValue({ ...base, side: "below" });
      assert.ok(Math.abs(a + b - 1) < 1e-14);
      assert.equal(noFairValue({ ...base, side: "above" }), 1 - a);
      assert.ok(a >= 0 && a <= 1 && b >= 0 && b <= 1);
    }
  }
});

test("expiry and zero vol fall back to intrinsic, strict inequality at K", () => {
  assert.equal(yesFairValue({ spot: 101, strike: 100, sigma: 0.5, tauSeconds: 0, side: "above" }), 1);
  assert.equal(yesFairValue({ spot: 99, strike: 100, sigma: 0.5, tauSeconds: -5, side: "above" }), 0);
  assert.equal(yesFairValue({ spot: 99, strike: 100, sigma: 0, tauSeconds: 3600, side: "below" }), 1);
  assert.equal(intrinsicValue(100, 100, "above"), 0);
  assert.equal(intrinsicValue(100, 100, "below"), 0);
});

test("fair value is monotone in spot and converges to intrinsic as τ → 0", () => {
  let prev = -1;
  for (let s = 50; s <= 100; s += 0.5) {
    const v = yesFairValue({ spot: s, strike: 72, sigma: 0.7, tauSeconds: 86400, side: "above" });
    assert.ok(v >= prev);
    prev = v;
  }
  const near = yesFairValue({ spot: 73, strike: 72, sigma: 0.7, tauSeconds: 1, side: "above" });
  assert.ok(near > 0.999999, `${near}`);
});

test("delta matches a finite difference", () => {
  const base = { strike: 72, sigma: 0.7, tauSeconds: 6 * 3600, side: "below" as const };
  const s = 71.3;
  const h = 1e-4;
  const fd = (yesFairValue({ ...base, spot: s + h }) - yesFairValue({ ...base, spot: s - h })) / (2 * h);
  const an = yesDelta({ ...base, spot: s });
  assert.ok(Math.abs(fd - an) < 1e-6, `fd ${fd} analytic ${an}`);
  assert.ok(an < 0, "below-K YES gains as spot falls");
});

test("invalid inputs throw", () => {
  assert.throws(() => yesFairValue({ spot: 0, strike: 1, sigma: 0.5, tauSeconds: 1, side: "above" }), RangeError);
  assert.throws(() => yesFairValue({ spot: 1, strike: -1, sigma: 0.5, tauSeconds: 1, side: "above" }), RangeError);
  assert.throws(
    () => yesFairValue({ spot: 1, strike: 1, sigma: Number.NaN, tauSeconds: 1, side: "above" }),
    RangeError,
  );
});

test("outcome credit = min(best bid, model) × (1 − h), capped", () => {
  const top = { bestYesBid: 0.3, bestYesAsk: 0.36 };
  // YES: min(0.30, 0.33) = 0.30; NO: min(1 − 0.36, 0.67) = 0.64
  const c = outcomeCredit({ yes: 100, no: 10, modelYes: 0.33, top, haircut: 0.2 });
  assert.ok(Math.abs(c - (100 * 0.3 + 10 * 0.64) * 0.8) < 1e-12, `${c}`);
  // model below bid: model wins
  const c2 = outcomeCredit({ yes: 100, no: 0, modelYes: 0.1, top, haircut: 0 });
  assert.ok(Math.abs(c2 - 10) < 1e-12);
  // empty bid side → zero credit
  assert.equal(
    outcomeCredit({ yes: 100, no: 0, modelYes: 0.5, top: { bestYesBid: null, bestYesAsk: 0.6 }, haircut: 0 }),
    0,
  );
  // cap
  assert.equal(
    outcomeCredit({
      yes: 1000,
      no: 0,
      modelYes: 0.5,
      top: { bestYesBid: 0.5, bestYesAsk: 0.55 },
      haircut: 0,
      capUsd: 100,
    }),
    100,
  );
});

test("realized vol recovers the sigma of a synthetic GBM-like path", () => {
  // Deterministic alternating ±r path: sample stdev of log returns = r * sqrt(n/(n-1)) ≈ r.
  const r = 0.001;
  const prices = [100];
  for (let i = 0; i < 10000; i++) prices.push(prices[prices.length - 1]! * Math.exp(i % 2 === 0 ? r : -r));
  const vol = realizedVol(prices, 60);
  const want = r * Math.sqrt(SECONDS_PER_YEAR / 60);
  assert.ok(Math.abs(vol / want - 1) < 1e-3, `${vol} vs ${want}`);
  assert.ok(Math.abs(realizedVol(prices, 60, { demean: false }) / want - 1) < 1e-9);
});

test("niceStep and strike ladder", () => {
  assert.equal(niceStep(0.72), 1); // log-nearest: ln(1/0.72)=0.33 < ln(0.72/0.5)=0.36
  assert.equal(niceStep(0.6), 0.5);
  assert.equal(niceStep(0.8), 1);
  assert.equal(niceStep(230), 250);
  assert.equal(niceStep(1600), 2000);
  const l = strikeLadder(72.39, 0.65, 3600);
  assert.equal(l.strikes.length, 11);
  assert.ok(l.strikes.every((k, i) => i === 0 || k > l.strikes[i - 1]!));
  assert.ok(Math.abs(l.center - 72.39) <= l.step / 2);
  const w = strikeLadder(72.39, 0.65, 7 * 86400);
  assert.ok(w.step > l.step, "weekly ladder is wider than hourly");
});

test("expiry schedule", () => {
  // 2026-12-02T13:44:00Z
  const now = Date.UTC(2026, 11, 2, 13, 44) / 1000;
  assert.deepEqual(nextExpiries("predict-hourly", now, 2), [
    Date.UTC(2026, 11, 2, 14) / 1000,
    Date.UTC(2026, 11, 2, 15) / 1000,
  ]);
  assert.deepEqual(nextExpiries("demo-10m", now), [Date.UTC(2026, 11, 2, 13, 50) / 1000]);
  assert.deepEqual(nextExpiries("protect-daily", now), [Date.UTC(2026, 11, 3, 8) / 1000]);
  // 2026-12-04 is a Friday
  assert.deepEqual(nextExpiries("protect-weekly", now), [Date.UTC(2026, 11, 4, 8) / 1000]);
  assert.equal(new Date(nextExpiries("protect-weekly", now)[0]! * 1000).getUTCDay(), 5);
  // exactly on an expiry → the next one
  const onHour = Date.UTC(2026, 11, 2, 14) / 1000;
  assert.deepEqual(nextExpiries("predict-hourly", onHour), [onHour + 3600]);
  assert.ok(isExpiryOf("protect-weekly", Date.UTC(2026, 11, 11, 8) / 1000));
  assert.ok(!isExpiryOf("protect-weekly", Date.UTC(2026, 11, 10, 8) / 1000));
});

test("rungs: active = unsettled, inside the band and near a current target; superseded = no open position and not active", async () => {
  const { isActiveRung, superseded, pctLadder, PROTECT_OFFSETS } = await import("../src/index.ts");
  const spot = 72;
  const [t5] = pctLadder(spot, PROTECT_OFFSETS.SOL); // below, −5%
  const rung = { asset: "SOL" as const, side: "below" as const, strike: t5!.strike, series: "protect-weekly" };
  assert.equal(isActiveRung(rung, spot), true);
  assert.equal(superseded(rung, spot), false);
  // spot drops 3%: the old −5% rung is now ~2% below spot → out of band (min 2.5%)
  assert.equal(isActiveRung(rung, spot * 0.97), false);
  assert.equal(superseded(rung, spot * 0.97), true);
  assert.equal(
    superseded({ ...rung, openPairs: 1 }, spot * 0.97),
    false,
    "rungs with open positions are never superseded",
  );
  // spot rises 2%: in band (~6.9%) but not near any target (targets 5/7.5/10/15% of the new spot)
  assert.equal(
    isActiveRung({ ...rung, strike: 68.4 }, 72 * 1.02),
    Math.abs(68.4 / pctLadder(72 * 1.02, PROTECT_OFFSETS.SOL)[1]!.strike - 1) <= 0.0125 * 1.25,
  );
  // predict and settled
  assert.equal(isActiveRung({ ...rung, series: "predict-hourly", strike: 72 }, spot), true);
  assert.equal(superseded({ ...rung, series: "predict-hourly", strike: 10 }, spot), false);
  assert.equal(isActiveRung({ ...rung, settled: true }, spot), false);
});
