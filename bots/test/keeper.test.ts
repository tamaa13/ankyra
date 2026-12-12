import { test } from "node:test";
import assert from "node:assert/strict";
import { closable, dueForSettlement, fundingDue, planNewMarkets, seriesFor } from "../src/keeper/plan.ts";
import { pctLadder, pctStrikeUnit, protectOffsetsFor } from "@ankyra/shared";
// These planner and tick tests describe the 4-rungs-per-side ladder (daily on, 2 weekly expiries, 5 hourly strikes),
// passed explicitly; the running default (lean) is pinned by test/ladder.test.ts.
const DEFAULT_SERIES = seriesFor("full");
const PROTECT_OFFSETS = protectOffsetsFor("full");
import type { SeriesConfig } from "../src/keeper/plan.ts";
import { planRolls, rollTargetsToList, scanLiquidations } from "../src/keeper/risk.ts";
import type { AccountSnapshot, Market, OutcomeMarket } from "../src/chain/engine.ts";

const NOW = Date.UTC(2026, 11, 2, 13, 44) / 1000;
const spot = { SOL: 72.31, BTC: 59750 };
const sigma = { SOL: 0.65, BTC: 0.45 };

function om(p: Partial<OutcomeMarket> & Pick<OutcomeMarket, "id" | "strike" | "expiry" | "side">): OutcomeMarket {
  return { kind: "outcome", asset: "SOL", series: "protect-daily", settled: false, ...p };
}

test("plan lists every enabled series ladder once, and is idempotent", () => {
  const series: SeriesConfig[] = DEFAULT_SERIES.map((s) => ({ ...s, enabled: s.series !== "demo-10m" }));
  const first = planNewMarkets({ now: NOW, assets: ["SOL", "BTC"], spot, sigma, series, existing: [] });
  // Expiries at Wed 13:44Z: hourly 14:00 (5 near-the-money strikes per asset, lookahead 1);
  // daily Thu 08:00 and weekly Fri 08:00 (8 fixed-distance protect strikes per asset)
  // → 2×5 + 2×2×8 = 42, plus the second weekly expiry (lookahead 2): 2×8 more = 58
  assert.equal(first.length, 58);
  const keys = first.map((m) => `${m.asset}:${m.side}:${m.strike}:${m.expiry}`);
  assert.equal(new Set(keys).size, keys.length, "no duplicate (asset, side, strike, expiry): PDAs would collide");
  const fri = Date.UTC(2026, 11, 4, 8) / 1000;
  assert.ok(
    first.filter((m) => m.expiry === fri).every((m) => m.series === "protect-weekly"),
    "shared expiry labelled with the longest series",
  );
  assert.ok(first.filter((m) => m.series === "predict-hourly").every((m) => m.side === "above"));
  const prot = first.filter((m) => m.series.startsWith("protect") && m.asset === "SOL");
  const maxBelow = Math.max(...prot.filter((m) => m.side === "below").map((m) => m.strike));
  const minAbove = Math.min(...prot.filter((m) => m.side === "above").map((m) => m.strike));
  assert.ok(maxBelow < minAbove, "below strikes sit under above strikes");
  assert.equal(new Set(prot.map((m) => `${m.expiry}:${m.strike}`)).size, prot.length, "one market per strike");
  const existing: Market[] = first.map((m, i) => ({ kind: "outcome", id: `m${i}`, settled: false, ...m }));
  assert.equal(planNewMarkets({ now: NOW, assets: ["SOL", "BTC"], spot, sigma, series, existing }).length, 0);
  // an hour later only the new hourly expiry is missing
  const later = planNewMarkets({ now: NOW + 3600, assets: ["SOL", "BTC"], spot, sigma, series, existing });
  assert.equal(later.length, 10);
  assert.ok(later.every((m) => m.series === "predict-hourly"));
});

test("a daily and weekly ladder on the same Friday expiry merge into one set of markets", () => {
  const thu = Date.UTC(2026, 11, 3, 9) / 1000; // after Thursday's daily cut: next daily = Fri 08:00 = next weekly
  const series = DEFAULT_SERIES.filter((s) => s.series.startsWith("protect"));
  const plan = planNewMarkets({ now: thu, assets: ["SOL"], spot, sigma, series, existing: [] });
  const fri = Math.min(...plan.map((m) => m.expiry));
  assert.equal(
    plan.filter((m) => m.expiry === fri).length,
    8,
    "identical daily and weekly fixed-distance ladders merge to 8 markets on the shared Friday",
  );
  assert.equal(plan.length, 16, "plus the second weekly expiry (lookahead 2)");
  assert.ok(
    plan.every(
      (m) =>
        m.series === "protect-weekly" &&
        [Date.UTC(2026, 11, 4, 8), Date.UTC(2026, 11, 11, 8)].includes(m.expiry * 1000),
    ),
  );
});

test("protect ladder: fixed distances on both sides (SOL ±5/7.5/10/15%, BTC ±2.5/3.75/5/7.5%), rounded to ~0.25% of spot", () => {
  const sol = pctLadder(71.87, PROTECT_OFFSETS.SOL);
  assert.deepEqual(
    sol.filter((x) => x.side === "below").map((x) => x.strike),
    [68.2, 66.4, 64.6, 61],
  );
  assert.deepEqual(
    sol.filter((x) => x.side === "above").map((x) => x.strike),
    [75.4, 77.2, 79, 82.6],
  );
  const btc = pctLadder(59365, PROTECT_OFFSETS.BTC);
  assert.equal(pctStrikeUnit(59365), 200);
  assert.deepEqual(
    btc.filter((x) => x.side === "below").map((x) => x.strike),
    [57800, 57200, 56400, 55000],
  );
});

test("protect ladders re-centre at half a step by default (SOL 1.25%); new strikes only; off when recenter is unset", () => {
  const series = DEFAULT_SERIES.filter((s) => s.series.startsWith("protect"));
  const first = planNewMarkets({ now: NOW, assets: ["SOL"], spot, sigma, series, existing: [] });
  const existing: Market[] = first.map((m, i) => ({ kind: "outcome", id: `p${i}`, settled: false, ...m }));
  const at = (px: number, ser = series) =>
    planNewMarkets({ now: NOW + 600, assets: ["SOL"], spot: { ...spot, SOL: px }, sigma, series: ser, existing });
  assert.equal(at(spot.SOL * 0.995).length, 0, "0.5% drift: still covered");
  const moved = at(spot.SOL * 0.98);
  assert.ok(moved.length > 0, "2% drift re-lays");
  const keys = new Set(first.map((m) => `${m.side}:${m.strike}:${m.expiry}`));
  assert.ok(
    moved.every((m) => !keys.has(`${m.side}:${m.strike}:${m.expiry}`)),
    "never re-plans an existing market",
  );
  const off = series.map((s) =>
    s.ladder.kind === "pct" ? { ...s, ladder: { kind: "pct" as const, offsets: s.ladder.offsets } } : s,
  );
  assert.equal(at(spot.SOL * 0.9, off).length, 0, "PROTECT_RECENTER=0: never re-centres");
});

test("keeper closes superseded rungs only when nobody holds them, books are empty and T is > 6 min away", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick } = await import("../src/keeper/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const clock = NOW;
  const engine = simEngine({ now: () => clock });
  const T = NOW + 2 * 86400;
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 71, expiry: T, series: "protect-weekly" }, // 1.8% from spot: out of band
    { asset: "SOL", side: "below", strike: 70, expiry: T, series: "protect-weekly" },
    { asset: "SOL", side: "below", strike: 69, expiry: NOW + 200, series: "protect-daily" }, // inside T − 5 min
  ]);
  const ms = await engine.listMarkets();
  const byStrike = (k: number) => ms.find((m) => m.kind === "outcome" && m.strike === k)! as OutcomeMarket;
  // emulate on-chain header fields
  Object.assign(byStrike(71), { holders: 0, bookOrders: 0, openPairs: 0, escrow: 0 });
  Object.assign(byStrike(70), { holders: 2, bookOrders: 0, openPairs: 5, escrow: 5 });
  Object.assign(byStrike(69), { holders: 0, bookOrders: 0, openPairs: 0, escrow: 0 });
  const wrapped = { ...engine, listMarkets: async () => ms };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.31 : 59750,
      conf: 0.02,
      publishTime: clock,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: clock }) };
  const r = await keeperTick(
    { engine: wrapped, prices, settlement, log: quiet, assets: ["SOL", "BTC"] as const, series: [] },
    clock,
  );
  const closed = engine.events.filter((e) => e.kind === "closeMarket").map((e) => e.id);
  assert.deepEqual(closed, [byStrike(71).id], "only the empty, unheld, out-of-band rung far from expiry");
  assert.equal(r.closed, 1);
});

test("demo series is off by default and small when on", () => {
  const off = planNewMarkets({ now: NOW, assets: ["SOL"], spot, sigma, series: DEFAULT_SERIES, existing: [] });
  assert.ok(off.every((m) => m.series !== "demo-10m"));
  const demo = DEFAULT_SERIES.filter((s) => s.series === "demo-10m").map((s) => ({ ...s, enabled: true }));
  const on = planNewMarkets({ now: NOW, assets: ["SOL"], spot, sigma, series: demo, existing: [] });
  assert.equal(on.length, 4); // next expiry only × 2 strikes out of the money per side
  assert.equal(new Set(on.map((m) => m.expiry)).size, 1);
});

test("10-minute series: two strikes strictly out of the money on each side, so a long and a short each find one near the money", async () => {
  const { otmLadder } = await import("../src/keeper/plan.ts");
  const ten = 600;
  // SOL 70.39 (the old centred ladder had below 70.4/70.6 and above 70.8: none out of the money for a long)
  assert.deepEqual(otmLadder(70.39, 0.736, ten, 2, { sigmaStep: 0.75 }), [
    { side: "below", strike: 70.2 },
    { side: "above", strike: 70.4 },
    { side: "below", strike: 70 },
    { side: "above", strike: 70.6 },
  ]);
  // on the grid: the strike at spot is neither side's
  const on = otmLadder(70.4, 0.736, ten, 2, { sigmaStep: 0.75 });
  assert.deepEqual(on.map((r) => `${r.side} ${r.strike}`).sort(), [
    "above 70.6",
    "above 70.8",
    "below 70",
    "below 70.2",
  ]);
  for (const spot of [58621.6, 58600, 70.05, 141.97]) {
    const rs = otmLadder(spot, 0.6, ten, 2, { sigmaStep: 0.75 });
    assert.equal(rs.length, 4);
    for (const r of rs)
      assert.ok(r.side === "below" ? r.strike < spot : r.strike > spot, `${spot}: ${r.side} ${r.strike}`);
  }
});

test("settlement groups by asset+expiry after the grace period", () => {
  const T = Date.UTC(2026, 11, 2, 14) / 1000;
  const ms: Market[] = [
    om({ id: "a", strike: 70, expiry: T, side: "below" }),
    om({ id: "b", strike: 72, expiry: T, side: "above" }),
    om({ id: "c", strike: 72, expiry: T, side: "above", asset: "BTC" }),
    om({ id: "d", strike: 72, expiry: T, side: "above", settled: true }),
  ];
  assert.deepEqual(dueForSettlement(ms, T + 2), []);
  const due = dueForSettlement(ms, T + 6);
  assert.deepEqual(
    due.map((g) => [g.asset, g.marketIds.sort()]),
    [
      ["SOL", ["a", "b"]],
      ["BTC", ["c"]],
    ],
  );
  assert.equal(closable([{ ...ms[3]!, closable: true } as Market]).length, 1);
});

test("funding is due a full hour after the last crank (program: now >= last + 3600)", () => {
  const h = Date.UTC(2026, 11, 2, 14) / 1000;
  assert.equal(fundingDue(h - 10, h), false, "an hour boundary alone is not enough");
  assert.equal(fundingDue(h - 10, h + 3589), false);
  assert.equal(fundingDue(h - 10, h + 3590), true);
});

test("liquidation scan flags under-margined accounts, worst first; protection helps", () => {
  const perp = { marketId: "SOL-PERP", asset: "SOL" as const, entry: 80, fundingOwed: 0 };
  const accounts: AccountSnapshot[] = [
    { address: "healthy", owner: "x", collateral: 1000, perp: { ...perp, size: 1 }, outcomes: [] },
    { address: "bad", owner: "x", collateral: 70, perp: { ...perp, size: 10 }, outcomes: [] },
    { address: "worse", owner: "x", collateral: 60, perp: { ...perp, size: 10 }, outcomes: [] },
    {
      address: "hedged",
      owner: "x",
      collateral: 70,
      perp: { ...perp, size: 10 },
      outcomes: [{ marketId: "p", yes: 200, no: 0 }],
    },
    { address: "noperp", owner: "x", collateral: 0, outcomes: [] },
  ];
  const markets = new Map<string, Market>([["p", om({ id: "p", strike: 74, expiry: NOW + 86400, side: "below" })]]);
  const c = scanLiquidations(accounts, { now: NOW, spot, sigma, markets });
  assert.deepEqual(
    c.map((x) => x.address),
    ["worse", "bad"],
  );
  assert.ok(c.every((x) => x.healthRatio < 1));
});

test("auto-roll (program M2): opted-in legs only, inside [T − min(1h, life/4), T), SAME strike in the next daily expiry", () => {
  const T1 = Date.UTC(2026, 11, 3, 8) / 1000; // Thu 08:00
  const T2 = T1 + 86400; // Fri 08:00 (labelled weekly)
  const markets: Market[] = [
    om({ id: "old", strike: 69, expiry: T1, side: "below", createdTs: T1 - 86400 }),
    om({ id: "n68", strike: 68, expiry: T2, side: "below" }),
    om({ id: "n70", strike: 70, expiry: T2, side: "below" }),
    om({ id: "far", strike: 69, expiry: T2 + 86400, side: "below" }),
  ];
  const perp = { marketId: "SOL-PERP", asset: "SOL" as const, size: 5, entry: 72, fundingOwed: 0 };
  const accounts: AccountSnapshot[] = [
    { address: "opt", owner: "x", collateral: 100, perp, outcomes: [{ marketId: "old", yes: 40, no: 0, rollCap: 3 }] },
    { address: "off", owner: "x", collateral: 100, perp, outcomes: [{ marketId: "old", yes: 40, no: 0 }] },
    { address: "no", owner: "x", collateral: 100, outcomes: [{ marketId: "old", yes: 0, no: 25, rollCap: 2 }] },
  ];
  // Nearby strikes do not count any more: without "below 69" at T2 nothing is planned.
  assert.deepEqual(planRolls(accounts, markets, T1 - 600), [], "no same-strike market at T2, no roll");
  const withTarget = [...markets, om({ id: "n69", strike: 69, expiry: T2, side: "below", series: "protect-weekly" })];
  // life = 1 day → window = [T − 1h, T); the last 20 s are left out so the tx lands in time
  assert.deepEqual(planRolls(accounts, withTarget, T1 - 3601), [], "before the window");
  assert.deepEqual(planRolls(accounts, withTarget, T1 - 10), [], "too close to T");
  assert.deepEqual(planRolls(accounts, withTarget, T1 - 600), [
    { account: "opt", from: "old", to: "n69", contracts: 40, yesHeld: true },
    { account: "no", from: "old", to: "n69", contracts: 25, yesHeld: false },
  ]);
  // short-lived market: life 40 min → window = last 10 min
  const short = [
    om({ id: "h", strike: 69, expiry: T1, side: "below", createdTs: T1 - 2400 }),
    om({ id: "h2", strike: 69, expiry: T2, side: "below" }),
  ];
  const acc = [{ address: "p", owner: "x", collateral: 1, outcomes: [{ marketId: "h", yes: 1, no: 0, rollCap: 1 }] }];
  assert.deepEqual(planRolls(acc, short, T1 - 601), []);
  assert.equal(planRolls(acc, short, T1 - 599).length, 1);
});

test("roll targets: the keeper lists the same strike in the next daily expiry from 30 min before the window, even off-ladder; pinned rungs are never superseded-closed", async () => {
  const { rollTargetFor, rollTargetsToList, pinnedRollTargets } = await import("../src/keeper/risk.ts");
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick } = await import("../src/keeper/tick.ts");
  const T1 = Date.UTC(2026, 11, 3, 8) / 1000; // Thu 08:00 daily
  const old = om({ id: "old", strike: 63.1, expiry: T1, side: "below", createdTs: T1 - 86400 });
  assert.deepEqual(
    rollTargetFor(old),
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1 + 86400, series: "protect-weekly" },
    "Thu → Fri 08:00 (weekly label)",
  );
  assert.equal(
    rollTargetFor({ ...old, expiry: T1 + 86400, series: "protect-weekly" }).expiry,
    T1 + 2 * 86400,
    "weekly Fri → Sat daily",
  );
  assert.equal(rollTargetFor({ ...old, expiry: T1 + 86400, series: "protect-weekly" }).series, "protect-daily");
  const acct: AccountSnapshot = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: "old", yes: 30, no: 0, rollCap: 2 }],
  };
  assert.deepEqual(rollTargetsToList([acct], [old], T1 - 3600 - 1801), [], "too early");
  assert.equal(rollTargetsToList([acct], [old], T1 - 3600 - 1799).length, 1, "30 min before the window opens");
  assert.deepEqual(
    rollTargetsToList([{ ...acct, outcomes: [{ marketId: "old", yes: 30, no: 0 }] }], [old], T1 - 600),
    [],
    "not opted in",
  );

  // The planner lists it although 63.1 is on no ladder target (spot 72: targets 68.4/66.6/64.8/61.2).
  const now = T1 - 3000;
  const series = DEFAULT_SERIES.filter((x) => x.series.startsWith("protect"));
  const base = planNewMarkets({ now, assets: ["SOL"], spot: { ...spot, SOL: 72 }, sigma, series, existing: [old] });
  const listed = planNewMarkets({
    now,
    assets: ["SOL"],
    spot: { ...spot, SOL: 72 },
    sigma,
    series,
    existing: [old],
    rollTargets: rollTargetsToList([acct], [old], now),
  });
  const extra = listed.filter(
    (m) => !base.some((b) => b.side === m.side && b.strike === m.strike && b.expiry === m.expiry),
  );
  assert.deepEqual(extra, [
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1 + 86400, series: "protect-weekly" },
  ]);
  // ... listed once only
  const target = om({ id: "tgt", strike: 63.1, expiry: T1 + 86400, side: "below", series: "protect-weekly" });
  const again = planNewMarkets({
    now,
    assets: ["SOL"],
    spot: { ...spot, SOL: 72 },
    sigma,
    series,
    existing: [old, target],
    rollTargets: rollTargetsToList([acct], [old], now),
  });
  assert.ok(!again.some((m) => m.strike === 63.1), "not re-listed");
  assert.deepEqual([...pinnedRollTargets([acct], [old, target])], ["tgt"]);

  // keeperTick: the empty, off-ladder target is superseded by the rule but pinned, so it stays.
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1, series: "protect-daily" },
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1 + 86400, series: "protect-weekly" },
    { asset: "SOL", side: "below", strike: 62.9, expiry: T1 + 86400, series: "protect-weekly" }, // off-ladder, not a roll target
  ]);
  const ms = await engine.listMarkets();
  const get = (k: number, e: number) =>
    ms.find((m) => m.kind === "outcome" && m.strike === k && m.expiry === e)! as OutcomeMarket;
  Object.assign(get(63.1, T1), { createdTs: T1 - 86400, holders: 1, openPairs: 30, escrow: 30, bookOrders: 0 });
  for (const m of [get(63.1, T1 + 86400), get(62.9, T1 + 86400)])
    Object.assign(m, { holders: 0, openPairs: 0, escrow: 0, bookOrders: 0 });
  const holder: AccountSnapshot = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: get(63.1, T1).id, yes: 30, no: 0, rollCap: 2 }],
  };
  const wrapped = { ...engine, listMarkets: async () => ms, listAccounts: async () => [holder] };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: now }) };
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  await keeperTick(
    { engine: wrapped, prices, settlement, log: quiet, assets: ["SOL"] as const, series: [], autoRoll: false },
    now,
  );
  const closed = engine.events.filter((e) => e.kind === "closeMarket").map((e) => e.id);
  assert.deepEqual(
    closed,
    [get(62.9, T1 + 86400).id],
    "the pinned roll target survives; the other off-ladder rung is closed",
  );
});

test("settlement classification: wait before T, ready in window, late after (never an admin price)", async () => {
  const { classify, feedStale } = await import("../src/keeper/settlement.ts");
  const T = 1_000_000;
  assert.equal(classify(T - 1, T, 120), "wait");
  assert.equal(classify(T, T, 120), "ready");
  assert.equal(classify(T + 120, T, 120), "ready");
  assert.equal(classify(T + 121, T, 120), "late");
  assert.equal(feedStale(T, T + 1800), false);
  assert.equal(feedStale(T, T + 1801), true);
});

test("keeper tick on SimEngine: lists, settles after T (late flagged), cranks funding, closes", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick } = await import("../src/keeper/tick.ts");
  const { DEFAULT_SERIES: S } = await import("../src/keeper/plan.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  let clock = Date.UTC(2026, 11, 2, 13, 44) / 1000;
  const engine = simEngine({ now: () => clock });
  let publish = clock;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.31 : 59750,
      conf: 0.02,
      publishTime: publish,
      source: "oracle" as const,
    }),
  };
  const settlement = {
    resolve: async (asset: "SOL" | "BTC", expiry: number) =>
      publish < expiry
        ? { status: "wait" as const, publishTime: publish }
        : {
            status: "ready" as const,
            price: {
              asset,
              expiry,
              priceAccount: "feed",
              price: 72,
              publishTime: publish,
              late: publish > expiry + 120,
            },
          },
  };
  const deps = { engine, prices, settlement, log: quiet, assets: ["SOL", "BTC"] as const, series: S };
  const r1 = await keeperTick(deps, clock);
  assert.equal(r1.listed, 18); // the running (lean) ladder: 6 hourly + 4 daily + 8 weekly (4 and 11 Dec), one rung per side
  assert.equal(r1.errors.length, 0);
  // 14:00 expiry passes; feed publishes at 14:00:31 → normal settle of both assets' hourly ladders
  clock = Date.UTC(2026, 11, 2, 14, 0, 40) / 1000;
  publish = clock - 9;
  const r2 = await keeperTick(deps, clock);
  assert.equal(r2.settledGroups, 2);
  assert.equal(r2.late, 0);
  assert.equal(r2.funded, 0, "perps were cranked at 13:44; not due until 14:44");
  const r3 = await keeperTick(deps, clock + 5);
  assert.equal(r3.closed, 6, "settled markets (the two 3-strike hourly ladders) are closed for rent");
  assert.equal(r3.funded, 0);
  // keeper was down across 15:00; first update it sees is 5 minutes late → late flag
  clock = Date.UTC(2026, 11, 2, 15, 6) / 1000;
  publish = clock - 60;
  const r4 = await keeperTick(deps, clock);
  assert.equal(r4.late, r4.settledGroups);
  assert.equal(r4.funded, 2, "a full hour since the 13:44 crank → SOL-PERP and BTC-PERP cranked");
  assert.ok(r4.settledGroups >= 2);
  assert.ok(engine.events.some((e) => e.kind === "settleOutcomes" && e.late === true));
});

test("auto-roll crosses daily → weekly label for continuous cover, never into predict or demo", () => {
  const thu = Date.UTC(2026, 11, 3, 8) / 1000;
  const fri = thu + 86400;
  const markets: Market[] = [
    om({ id: "thu", strike: 69, expiry: thu, side: "below" }),
    om({ id: "demo", strike: 69, expiry: thu + 600, side: "below", series: "demo-10m" }),
    om({ id: "pred", strike: 69, expiry: thu + 3600, side: "below", series: "predict-hourly" }),
    om({ id: "fri", strike: 69, expiry: fri, side: "below", series: "protect-weekly" }),
  ];
  const acct: AccountSnapshot = {
    address: "a",
    owner: "x",
    collateral: 100,
    perp: { marketId: "SOL-PERP", asset: "SOL", size: 2, entry: 72, fundingOwed: 0 },
    outcomes: [{ marketId: "thu", yes: 10, no: 0, rollCap: 0.5 }],
  };
  assert.deepEqual(planRolls([acct], markets, thu - 600), [
    { account: "a", from: "thu", to: "fri", contracts: 10, yesHeld: true },
  ]);
  assert.deepEqual(planRolls([acct], markets, thu - 300), [], "attempts and retries stop at T − 5 min");
});

test("a failed market list ends the tick: nothing is listed, settled or closed from an empty view", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick } = await import("../src/keeper/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const engine = simEngine({ now: () => NOW });
  const broken = {
    ...engine,
    listMarkets: async () => {
      throw new Error("429 Too Many Requests");
    },
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.31 : 59750,
      conf: 0.02,
      publishTime: NOW,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: NOW }) };
  const r = await keeperTick(
    { engine: broken, prices, settlement, log: quiet, assets: ["SOL", "BTC"] as const, series: DEFAULT_SERIES },
    NOW,
  );
  assert.equal(r.listed, 0);
  assert.equal(r.errors.length, 1);
  assert.equal(engine.events.filter((e) => e.kind !== "setSigma").length, 0);
});

test("roll close limit is >= 90% of model value on the held side (program M2), clamped to 1..99 ticks", async () => {
  const { rollCloseTicks } = await import("../src/lib/rollPrice.ts");
  const { yesFairValue } = await import("@ankyra/shared");
  for (const [spotPx, strike, tau] of [
    [72, 64.8, 1800],
    [72, 71.5, 1800],
    [72, 72.5, 600],
    [72, 80, 3000],
    [60, 64.8, 1800],
  ] as const) {
    for (const side of ["below", "above"] as const) {
      const fv = { spot: spotPx, strike, sigma: 0.7, tauSeconds: tau, side };
      const vYes = yesFairValue(fv);
      const y = rollCloseTicks(true, fv);
      const n = rollCloseTicks(false, fv);
      assert.ok(y >= 1 && y <= 99 && n >= 1 && n <= 99);
      assert.ok(y / 100 >= 0.9 * vYes - 1e-12, `YES held: sell at ${y} vs v ${vYes}`);
      assert.ok(1 - n / 100 >= 0.9 * (1 - vYes) - 1e-12, `NO held: buy YES at ${n} vs v_no ${1 - vYes}`);
      // and not absurdly strict: within ~3 ticks of the 90% floor when the value is material
      if (vYes > 0.05) assert.ok(y / 100 <= 0.92 * vYes + 0.01 + 1e-12);
    }
  }
});

test("an hourly (Predict) roll target lists its whole ladder with it, and accounts without a perp are rolled too", () => {
  const T1 = Date.UTC(2026, 11, 2, 17) / 1000;
  const now = T1 - 1500;
  const old = om({ id: "h", strike: 72, expiry: T1, side: "above", series: "predict-hourly", createdTs: T1 - 3586 });
  const noPerp: AccountSnapshot = {
    address: "np",
    owner: "x",
    collateral: 50,
    outcomes: [{ marketId: "h", yes: 10, no: 0, rollCap: 5 }],
  };
  const targets = rollTargetsToList([noPerp], [old], now);
  assert.deepEqual(targets, [{ asset: "SOL", side: "above", strike: 72, expiry: T1 + 3600, series: "predict-hourly" }]);
  const series = DEFAULT_SERIES.filter((x) => x.series === "predict-hourly");
  const plan = planNewMarkets({
    now,
    assets: ["SOL"],
    spot: { ...spot, SOL: 72.1 },
    sigma,
    series,
    existing: [old],
    rollTargets: targets,
  });
  const next = plan.filter((m) => m.expiry === T1 + 3600);
  assert.ok(
    next.some((m) => m.strike === 72),
    "the roll target",
  );
  assert.ok(next.length >= 5, `and the 18:00 ladder (${next.length} markets)`);
  // window [T − life/4, T) = last ~15 min
  assert.equal(
    planRolls(
      [noPerp],
      [old, om({ id: "n", strike: 72, expiry: T1 + 3600, side: "above", series: "predict-hourly" })],
      T1 - 600,
    ).length,
    1,
  );
});

test("a skipped roll is retried every tick until T − 5 min, each attempt logged; then it lapses (counted)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick, newRollStats } = await import("../src/keeper/tick.ts");
  const T1 = Date.UTC(2026, 11, 3, 8) / 1000;
  let clock = T1 - 900;
  const engine = simEngine({
    now: () => clock,
    rollOutcome: () => ({ rolled: false, reason: 1, estPremium: 6.1, maxPremium: 5 }),
  });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 64.8, expiry: T1, series: "protect-daily" },
    { asset: "SOL", side: "below", strike: 64.8, expiry: T1 + 86400, series: "protect-weekly" },
  ]);
  const ms = await engine.listMarkets();
  const oldM = ms.find((m) => m.kind === "outcome" && m.expiry === T1)! as OutcomeMarket;
  Object.assign(oldM, { createdTs: T1 - 86400, openPairs: 16, holders: 2 });
  await engine.replaceQuotes(oldM.id, [{ side: "bid", price: 0.99, size: 1000, clientId: 1 }]); // the MM quotes the old book (F11 check)
  const holder: AccountSnapshot = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: oldM.id, yes: 16, no: 0, rollCap: 5 }],
  };
  const wrapped = { ...engine, listMarkets: async () => ms, listAccounts: async () => [holder] };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: clock,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: clock }) };
  const warns: Array<[string, Record<string, unknown>]> = [];
  const log = {
    debug() {},
    info() {},
    warn: (m: string, x?: Record<string, unknown>) => warns.push([m, x ?? {}]),
    error() {},
  };
  const rollStats = newRollStats(clock);
  for (; clock < T1 - 200; clock += 30)
    await keeperTick(
      {
        engine: wrapped,
        prices,
        settlement,
        log,
        assets: ["SOL"] as const,
        series: [],
        rollStats,
        closeSuperseded: false,
      },
      clock,
    );
  const tries = warns.filter(([m]) => m.startsWith("roll skipped"));
  assert.equal(tries.length, 20, "T−900 … T−330: one attempt per 30 s tick");
  assert.deepEqual([tries[0]![1].attempt, tries.at(-1)![1].attempt], [1, 20]);
  assert.equal(tries[0]![1].reasonText, "premium above the cap");
  assert.equal(rollStats.lapsed, 1);
  assert.deepEqual(rollStats.skips, { "1": 20 });
  assert.ok(warns.some(([m, x]) => m.startsWith("roll lapsed") && x.estPremium === 6.1 && x.maxPremium === 5));
});

test("roll window follows the program maximum: 1 h (v0.4) or 6 h (v0.5); rolls start at the first tick inside it", async () => {
  const { rollWindow } = await import("../src/keeper/risk.ts");
  const T = Date.UTC(2026, 11, 3, 8) / 1000;
  const daily = om({ id: "d", strike: 64.8, expiry: T, side: "below", createdTs: T - 86400 });
  assert.deepEqual(rollWindow(daily, 3600), [T - 3600, T]);
  assert.deepEqual(rollWindow(daily, 21600), [T - 21600, T], "v0.5: 6 h (life/4 = 6 h)");
  const hourly = om({ id: "h", strike: 72, expiry: T, side: "above", series: "predict-hourly", createdTs: T - 3600 });
  assert.deepEqual(rollWindow(hourly, 21600), [T - 900, T], "still min(6 h, life/4)");
  const acct: AccountSnapshot = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: "d", yes: 5, no: 0, rollCap: 2 }],
  };
  const tgt = om({ id: "n", strike: 64.8, expiry: T + 86400, side: "below", series: "protect-weekly" });
  assert.equal(planRolls([acct], [daily, tgt], T - 3600).length, 1, "first second of the (1 h) window");
  assert.equal(planRolls([acct], [daily, tgt], T - 3601).length, 0);
});

test('deterministic roll skips (cap, collateral) back off to every 5 min, then every tick in the last 30 min before T − 5 min; "not fillable" stays every tick', async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick, newRollStats } = await import("../src/keeper/tick.ts");
  const T = Date.UTC(2026, 11, 3, 8) / 1000;
  const start = T - 3600; // the 1 h window (default ROLL_WINDOW_MAX_SEC; 6 h with program v0.5 behaves the same, scaled)
  // before T − 35 min: 25 min. Backed off: one attempt every 5 min (~6). Not fillable: every 33 s tick (~46).
  for (const [reason, expectEarly, label] of [
    [3, 6, "collateral"],
    [2, 46, "not fillable"],
  ] as const) {
    let clock = start;
    const engine = simEngine({
      now: () => clock,
      rollOutcome: () => ({ rolled: false, reason, estPremium: 0.96, maxPremium: 5 }),
    });
    await engine.createOutcomeMarkets([
      { asset: "SOL", side: "below", strike: 66.6, expiry: T, series: "protect-daily" },
      { asset: "SOL", side: "below", strike: 66.6, expiry: T + 86400, series: "protect-weekly" },
    ]);
    const ms = await engine.listMarkets();
    const old = ms.find((m) => m.kind === "outcome" && m.expiry === T)! as OutcomeMarket;
    Object.assign(old, { createdTs: T - 86400, openPairs: 16, holders: 2 });
    await engine.replaceQuotes(old.id, [{ side: "bid", price: 0.99, size: 1000, clientId: 1 }]); // the MM quotes the old book (F11 check)
    const holder: AccountSnapshot = {
      address: "u",
      owner: "x",
      collateral: 0.014,
      outcomes: [{ marketId: old.id, yes: 16, no: 0, rollCap: 5 }],
    };
    const wrapped = { ...engine, listMarkets: async () => ms, listAccounts: async () => [holder] };
    const prices = {
      get: async (a: "SOL" | "BTC") => ({
        price: a === "SOL" ? 72 : 59750,
        conf: 0.02,
        publishTime: clock,
        source: "oracle" as const,
      }),
    };
    const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: clock }) };
    const quiet = { debug() {}, info() {}, warn() {}, error() {} };
    const rollStats = newRollStats(clock);
    const deps = {
      engine: wrapped,
      prices,
      settlement,
      log: quiet,
      assets: ["SOL"] as const,
      series: [],
      rollStats,
      closeSuperseded: false,
      maxSpotAgeForListing: 1e9,
    };
    let early = 0;
    let late = 0;
    for (; clock < T - 200; clock += 33) {
      const before = rollStats.attempts;
      await keeperTick(deps, clock);
      if (rollStats.attempts > before) T - clock > 35 * 60 ? early++ : late++;
    }
    assert.ok(
      Math.abs(early - expectEarly) <= 1,
      `${label}: ${early} attempts before T − 35 min (expected ~${expectEarly})`,
    );
    assert.ok(late >= 53 && late <= 56, `${label}: every tick in the last 30 min (${late})`);
  }
});

test("no auto-roll for the 10-minute series; no roll after the MM pulls the book (T - 135 s); a roll is held while the old book cannot absorb the leg at the close limit", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { keeperTick, newRollStats } = await import("../src/keeper/tick.ts");
  const { closeLiquidity } = await import("../src/keeper/risk.ts");
  // 1. the 10-minute series is never rolled, and says so once
  const T = Date.UTC(2026, 11, 3, 7, 30) / 1000;
  const ten = [
    om({ id: "d1", strike: 66.4, expiry: T, side: "below", series: "demo-10m", createdTs: T - 600 }),
    om({ id: "d2", strike: 66.4, expiry: T + 600, side: "below", series: "demo-10m" }),
  ];
  const acct: AccountSnapshot = {
    address: "a",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: "d1", yes: 92, no: 0, rollCap: 66.24 }],
  };
  const skipped: Array<{ account: string; from: string; reason: string }> = [];
  assert.deepEqual(planRolls([acct], ten, T - 100, undefined, skipped), []);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0]!.reason, /10-minute/);
  // 2. a short daily-style window: no roll in the last 135 s (the MM pulls at T - 120)
  const T8 = Date.UTC(2026, 11, 3, 8) / 1000;
  const short = [
    om({ id: "s1", strike: 69, expiry: T8, side: "below", createdTs: T8 - 800 }),
    om({ id: "s2", strike: 69, expiry: T8 + 86400, side: "below" }),
  ];
  const acc2: AccountSnapshot = {
    address: "b",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: "s1", yes: 5, no: 0, rollCap: 1 }],
  };
  assert.equal(planRolls([acc2], short, T8 - 150).length, 1, "window open (life/4 = 200 s), MM still quoting");
  assert.deepEqual(planRolls([acc2], short, T8 - 130), [], "after T - 135 s: the MM has pulled or is about to");
  // 3. liquidity check
  const book = {
    bids: [
      { price: 0.58, size: 150 },
      { price: 0.57, size: 250 },
    ],
    asks: [{ price: 0.68, size: 150 }],
  };
  assert.equal(closeLiquidity(book, true, 58, 92), true, "150 bid at 58c >= 92 contracts");
  assert.equal(closeLiquidity(book, true, 60, 92), false, "no bid at the 60c limit");
  assert.equal(closeLiquidity(book, false, 70, 92), true, "NO leg: buys from asks at <= limit");
  assert.equal(closeLiquidity(book, false, 66, 92), false);
  // 4. in the tick: held (logged once) while the old book has no bid, rolled once the MM quotes it
  const T1 = Date.UTC(2026, 11, 3, 8) / 1000;
  let clock = T1 - 600;
  const engine = simEngine({ now: () => clock });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 64.8, expiry: T1, series: "protect-daily" },
    { asset: "SOL", side: "below", strike: 64.8, expiry: T1 + 86400, series: "protect-weekly" },
  ]);
  const ms = await engine.listMarkets();
  const oldM = ms.find((m) => m.kind === "outcome" && m.expiry === T1)! as OutcomeMarket;
  Object.assign(oldM, { createdTs: T1 - 86400, openPairs: 16, holders: 1 });
  const holder: AccountSnapshot = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: oldM.id, yes: 16, no: 0, rollCap: 5 }],
  };
  let rolls = 0;
  const wrapped = {
    ...engine,
    listMarkets: async () => ms,
    listAccounts: async () => [holder],
    rollProtection: async (...x: Parameters<typeof engine.rollProtection>) => (
      (rolls += 1),
      engine.rollProtection(...x)
    ),
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: clock,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: clock }) };
  const warns: string[] = [];
  const log = { debug() {}, info() {}, warn: (m: string) => warns.push(m), error() {} };
  const rollStats = newRollStats(clock);
  const tick = () =>
    keeperTick(
      {
        engine: wrapped,
        prices,
        settlement,
        log,
        assets: ["SOL"] as const,
        series: [],
        rollStats,
        closeSuperseded: false,
      },
      clock,
    );
  await tick();
  clock += 30;
  await tick();
  assert.equal(rolls, 0, "held: no bid on the old book");
  assert.equal(warns.filter((m) => m.startsWith("roll held")).length, 1, "logged once");
  await engine.replaceQuotes(oldM.id, [{ side: "bid", price: 0.99, size: 1000, clientId: 1 }]);
  clock += 30;
  await tick();
  assert.equal(rolls, 1, "rolled once the old leg can be closed");
});

test("protect-weekly lists the next TWO Friday expiries: one always >= 7 days out", () => {
  const thuNight = Date.UTC(2026, 11, 3, 21) / 1000; // Thu 21:00Z: next Fri 08:00Z is 11 h away
  const plan = planNewMarkets({
    now: thuNight,
    assets: ["SOL"],
    spot: { SOL: 68, BTC: 51700 },
    sigma: { SOL: 0.77, BTC: 0.65 },
    series: DEFAULT_SERIES.filter((s) => s.series === "protect-weekly"),
    existing: [],
  });
  const expiries = [...new Set(plan.map((m) => m.expiry))].sort();
  assert.deepEqual(
    expiries.map((e) => new Date(e * 1000).toISOString().slice(0, 16)),
    ["2026-12-04T08:00", "2026-12-11T08:00"],
  );
  assert.ok(expiries[1]! - thuNight >= 7 * 86400);
});

test("market discovery boundaries: +40, +55 and +75 s past each 10-minute mark (keeper listings land at +30..+50 s)", async () => {
  const { lastListingBoundary } = await import("../src/chain/anchor.ts");
  const at = (hms: string) => Date.parse(`2026-12-04T${hms}Z`);
  assert.equal(lastListingBoundary(at("06:00:39")), at("05:51:15"));
  assert.equal(lastListingBoundary(at("06:00:40")), at("06:00:40"));
  assert.equal(lastListingBoundary(at("06:00:54")), at("06:00:40"));
  assert.equal(lastListingBoundary(at("06:00:55")), at("06:00:55"));
  assert.equal(lastListingBoundary(at("06:01:15")), at("06:01:15"));
  assert.equal(lastListingBoundary(at("06:09:59")), at("06:01:15"));
});

test("the hourly set is listed on the 08:00Z expiry even though the daily/weekly Protect rungs share it, under its own series (no hourly gap 07-08Z)", () => {
  const now = Date.UTC(2026, 11, 4, 7, 0, 30) / 1000;
  const T = Date.UTC(2026, 11, 4, 8) / 1000;
  const series = DEFAULT_SERIES.filter((s) => s.series !== "demo-10m");
  // the Protect ladder already listed at 08:00Z (merged daily+weekly, labelled weekly)
  const protect = planNewMarkets({
    now: now - 86400,
    assets: ["SOL"],
    spot: { SOL: 67.5, BTC: 51300 },
    sigma,
    series: series.filter((s) => s.series.startsWith("protect")),
    existing: [],
  }).filter((m) => m.expiry === T);
  assert.ok(protect.length >= 8);
  const existing: Market[] = protect.map((m, i) => ({ kind: "outcome", id: `p${i}`, settled: false, ...m }));
  const plan = planNewMarkets({ now, assets: ["SOL"], spot: { SOL: 67.5, BTC: 51300 }, sigma, series, existing });
  const hourly = plan.filter((m) => m.expiry === T && m.series === "predict-hourly");
  assert.equal(hourly.length, 5, "five near-the-money hourly strikes on 08:00Z");
  assert.ok(
    plan.filter((m) => m.expiry === T).every((m) => m.series === "predict-hourly"),
    "no extra Protect rungs: hourly books never count as Protect rungs",
  );
  // listed once: with them in place, nothing more
  const again = planNewMarkets({
    now: now + 30,
    assets: ["SOL"],
    spot: { SOL: 67.5, BTC: 51300 },
    sigma,
    series,
    existing: [...existing, ...hourly.map((m, i) => ({ kind: "outcome" as const, id: `h${i}`, settled: false, ...m }))],
  });
  assert.deepEqual(
    again.filter((m) => m.expiry === T),
    [],
  );
});
