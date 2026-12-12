import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MARGIN_PARAMS, margin, liquidationPrice, scenarioMoves, yesFairValue } from "../src/index.ts";
import type { Portfolio } from "../src/index.ts";

const SOL = DEFAULT_MARGIN_PARAMS.SOL;
const BTC = DEFAULT_MARGIN_PARAMS.BTC;
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

test("scenarios: 13-point grid over ±range (program grid_n), primary 2.5% points included", () => {
  const m = scenarioMoves(SOL);
  assert.equal(m.length, 13);
  assert.ok(close(m[0]!, -0.075) && close(m[12]!, 0.075) && m[6] === 0);
  for (const x of [-0.075, -0.05, -0.025, 0.025, 0.05, 0.075]) assert.ok(m.some((y) => close(y, x)));
});

test("locked cash is excluded from equity", () => {
  const p: Portfolio = { collateral: 100, locked: 30, perpSize: 1, perpEntry: 72, outcomes: [] };
  assert.ok(close(margin(p, 72, SOL).equity, 70));
});

test("unprotected caps: SOL 10x, BTC 20x", () => {
  const sol = margin({ collateral: 1000, perpSize: 1, perpEntry: 100, outcomes: [] }, 100, SOL);
  assert.ok(close(sol.initialMargin, 10), `${sol.initialMargin}`);
  assert.ok(close(sol.effectiveLeverage, 10));
  assert.ok(close(sol.maintenanceMargin, 5));
  const btc = margin({ collateral: 1e5, perpSize: -0.5, perpEntry: 60000, outcomes: [] }, 60000, BTC);
  assert.ok(close(btc.effectiveLeverage, 20), `${btc.effectiveLeverage}`);
});

test("unprotected long liquidation price matches the closed form", () => {
  // E = 10 + (S − 100), MM = 0.5 × 10% × S → S* = 90 / 0.95
  const p: Portfolio = { collateral: 10, perpSize: 1, perpEntry: 100, outcomes: [] };
  const lp = liquidationPrice(p, 100, SOL)!;
  assert.ok(close(lp, 90 / 0.95, 1e-9), `${lp}`);
  // short: E = 10 − (S − 100), MM = 0.05 S → S* = 110 / 1.05
  const s = liquidationPrice({ ...p, perpSize: -1 }, 100, SOL)!;
  assert.ok(close(s, 110 / 1.05, 1e-9), `${s}`);
});

test("protection lowers IM (floored at the protected cap) and pushes liquidation away", () => {
  const spot = 72.31;
  const base: Portfolio = { collateral: 0, perpSize: 10, perpEntry: spot, outcomes: [] };
  const plain = margin(base, spot, SOL);
  // "SOL below 69 at the weekly expiry" × 60, σ 65%, 3 days left
  const hedge = { side: "below" as const, strike: 69, tauSeconds: 3 * 86400, sigma: 0.65, yes: 60, no: 0 };
  const cost = 60 * yesFairValue({ spot, strike: 69, sigma: 0.65, tauSeconds: 3 * 86400, side: "below" });
  const prot: Portfolio = { ...base, outcomes: [hedge] };
  const withP = margin(prot, spot, SOL);
  assert.ok(withP.initialMargin < plain.initialMargin, `${withP.initialMargin} !< ${plain.initialMargin}`);
  assert.ok(
    withP.initialMargin >= (SOL.bufferFrac + SOL.floorFrac) * withP.notional - 1e-9,
    "IM never below the 20x floor",
  );
  assert.ok(withP.effectiveLeverage <= 20 + 1e-9);
  // Same cash outlay: unprotected account posts IM; protected posts IM_p and pays `cost` for the hedge.
  const lpPlain = liquidationPrice({ ...base, collateral: plain.initialMargin }, spot, SOL)!;
  const lpProt = liquidationPrice({ ...prot, collateral: plain.initialMargin - cost }, spot, SOL)!;
  assert.ok(lpProt < lpPlain, `protected liq ${lpProt} should be below plain ${lpPlain}`);
});

test("no perp → no liquidation price; outcome-only account has zero IM (legs are fully paid, as in the program)", () => {
  const p: Portfolio = {
    collateral: 5,
    perpSize: 0,
    perpEntry: 0,
    outcomes: [{ side: "above", strike: 70, tauSeconds: 3600, sigma: 0.6, yes: 10, no: 0 }],
  };
  assert.equal(liquidationPrice(p, 72, SOL), null);
  const r = margin(p, 72, SOL);
  assert.equal(r.notional, 0);
  assert.equal(r.initialMargin, 0);
  assert.ok(r.legsCredit > 0 && r.equity > 5, "the leg still counts as credit");
});

test("YES and NO in one market are netted; NO credit uses 1 − best YES ask", () => {
  const o = { side: "below" as const, strike: 69, tauSeconds: 86400, sigma: 0.65 };
  const top = { bestYesBid: 0.05, bestYesAsk: 0.12 };
  const both = margin(
    { collateral: 0, perpSize: 1, perpEntry: 72, outcomes: [{ ...o, yes: 100, no: 30, top }] },
    72,
    SOL,
  );
  const net = margin({ collateral: 0, perpSize: 1, perpEntry: 72, outcomes: [{ ...o, yes: 70, no: 0, top }] }, 72, SOL);
  assert.ok(close(both.initialMargin, net.initialMargin) && close(both.equity, net.equity));
  const no = margin({ collateral: 0, perpSize: 1, perpEntry: 72, outcomes: [{ ...o, yes: 0, no: 10, top }] }, 72, SOL);
  const v = yesFairValue({ spot: 72, ...o });
  assert.ok(close(no.legsCredit, 10 * Math.min(1 - v - 1e-5, 1 - 0.12) * 0.9));
});

test("book bid below model reduces current equity but not scenario IM", () => {
  const o = { side: "below" as const, strike: 69, tauSeconds: 86400, sigma: 0.65, yes: 100, no: 0 };
  const p: Portfolio = { collateral: 100, perpSize: 1, perpEntry: 72, outcomes: [o] };
  const model = margin(p, 72, SOL);
  const thin = margin({ ...p, outcomes: [{ ...o, top: { bestYesBid: 0.01, bestYesAsk: 0.5 } }] }, 72, SOL);
  assert.ok(thin.equity < model.equity);
  assert.ok(close(thin.initialMargin, model.initialMargin));
});

test("interval mode is a sound bound: IM ≥ fine-grid worst loss, and ≥ points mode", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let trial = 0; trial < 200; trial++) {
    const spot = 50 + rnd() * 100;
    const p: Portfolio = {
      collateral: 0,
      perpSize: (rnd() - 0.5) * 20,
      perpEntry: spot,
      outcomes: Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({
        side: rnd() < 0.5 ? ("below" as const) : ("above" as const),
        strike: spot * (0.88 + rnd() * 0.24),
        tauSeconds: 600 + rnd() * 7 * 86400,
        sigma: 0.3 + rnd(),
        yes: Math.floor(rnd() * 200),
        no: Math.floor(rnd() * 50),
      })),
    };
    const interval = margin(p, spot, SOL);
    const points = margin(p, spot, { ...SOL, scenarioMode: "points" });
    const fine = margin(p, spot, { ...SOL, scenarioMode: "points", scenarioCount: 1501 });
    assert.ok(
      interval.worstLoss <= fine.worstLoss + 1e-9,
      `trial ${trial}: interval ${interval.worstLoss} > fine ${fine.worstLoss}`,
    );
    assert.ok(interval.initialMargin >= points.initialMargin - 1e-9);
  }
});

test("grid gap: a ~free near-expiry outcome struck just past a grid point buys points-only leverage; the interval bound does not", () => {
  // Short 5.39 SOL + 247 YES "above 76.04" (+5.2%), 262 s to expiry, costing ~$0.00.
  // At the +5% grid point (75.93) the contract is still worth ~0.22, so a points-only grid
  // credits it; just below (+4.55%) it is worth ~0. True worst = 4001-point brute force.
  const spot = 72.31;
  const p: Portfolio = {
    collateral: 0,
    perpSize: -5.39,
    perpEntry: spot,
    outcomes: [{ side: "above", strike: 76.04, tauSeconds: 262, sigma: 0.65, yes: 247, no: 0 }],
  };
  const points7 = margin(p, spot, { ...SOL, scenarioMode: "points", scenarioCount: 7 });
  const truth = margin(p, spot, { ...SOL, scenarioMode: "points", scenarioCount: 4001 });
  const interval = margin(p, spot, SOL);
  assert.ok(points7.effectiveLeverage > 19.99, `points-7 grants ${points7.effectiveLeverage}x`);
  assert.ok(truth.effectiveLeverage < 14.5, `true worst supports ${truth.effectiveLeverage}x`);
  assert.ok(interval.initialMargin >= truth.initialMargin, "interval bound is never less conservative than the truth");
});

test("a smooth (1-day) outcome inside the range is real protection, not a grid artefact", () => {
  // Long 10 SOL + 60 YES "below 67", 1 day: the points-only grid and the brute force agree.
  const spot = 72.31;
  const p: Portfolio = {
    collateral: 0,
    perpSize: 10,
    perpEntry: spot,
    outcomes: [{ side: "below", strike: 67, tauSeconds: 86400, sigma: 0.65, yes: 60, no: 0 }],
  };
  const points7 = margin(p, spot, { ...SOL, scenarioMode: "points", scenarioCount: 7 });
  const truth = margin(p, spot, { ...SOL, scenarioMode: "points", scenarioCount: 4001 });
  assert.ok(close(points7.initialMargin, truth.initialMargin, 1e-6));
  assert.ok(margin(p, spot, SOL).initialMargin >= truth.initialMargin);
});

test("cross-check against the LiteSVM numbers from the program tests (INTERFACE v0.1, maintenance = model-only credit)", () => {
  // 100 USDC; long 15 SOL @ 72 (taker fee 5 bps = 0.54); 100 YES "below 70" bought @ 0.20, T = now + 3600 s, σ 0.6.
  const collateral = 100 - 0.54 - 20;
  const leg = { side: "below" as const, strike: 70, sigma: 0.6, yes: 100, no: 0 };
  const atEntry = (outcomes: Portfolio["outcomes"]) =>
    margin({ collateral, perpSize: 15, perpEntry: 72, outcomes }, 72, SOL);
  assert.ok(close(atEntry([]).initialMargin, 108, 1e-9), "IM without protection 108");
  assert.ok(close(atEntry([{ ...leg, tauSeconds: 3600 }]).initialMargin, 54, 1e-9), "IM with protection 54 (floor)");
  // At $69, 60 s later: program E 123.405505 / MM 51.224103; without the leg E 34.46 / MM 51.75.
  const at69 = margin({ collateral, perpSize: 15, perpEntry: 72, outcomes: [{ ...leg, tauSeconds: 3540 }] }, 69, SOL);
  assert.ok(Math.abs(at69.maintenanceEquity - 123.405505) < 1e-3, `E ${at69.maintenanceEquity}`); // CDF table err ≤ 7.4e-6/contract
  assert.ok(Math.abs(at69.maintenanceMargin - 51.224103) < 2e-3, `MM ${at69.maintenanceMargin}`);
  const bare = margin({ collateral, perpSize: 15, perpEntry: 72, outcomes: [] }, 69, SOL);
  assert.ok(close(bare.maintenanceEquity, 34.46, 1e-9) && close(bare.maintenanceMargin, 51.75, 1e-9));
  assert.equal(bare.liquidatable, true);
  assert.equal(at69.liquidatable, false, "protection keeps the account alive through the drop");
});

test("maintenance credit ignores the book: pulling bids cannot make a protected account liquidatable", () => {
  const leg = { side: "below" as const, strike: 70, sigma: 0.6, yes: 100, no: 0, tauSeconds: 3540 };
  const p: Portfolio = {
    collateral: 79.46,
    perpSize: 15,
    perpEntry: 72,
    outcomes: [{ ...leg, top: { bestYesBid: null, bestYesAsk: null } }],
  };
  const r = margin(p, 69, SOL);
  assert.ok(r.equity < r.maintenanceEquity, "initial equity uses the (empty) book");
  assert.equal(r.liquidatable, false);
});
