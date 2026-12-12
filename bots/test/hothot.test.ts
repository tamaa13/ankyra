import { test } from "node:test";
import assert from "node:assert/strict";
import { alreadyDone, programErrorCode } from "../src/lib/txErrors.ts";
import { simEngine } from "../src/chain/sim.ts";
import { keeperTick } from "../src/keeper/tick.ts";
import { newSettleWatchState, settlePass } from "../src/keeper/settleWatch.ts";
import type { SettlementProvider } from "../src/keeper/settlement.ts";
import type { OutcomeMarket } from "../src/chain/engine.ts";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

test('already-done errors are recognised in both forms (preflight hex, on-chain JSON) and "already in use"', () => {
  assert.equal(
    programErrorCode(
      new Error("Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1783"),
    ),
    6019,
  );
  assert.equal(programErrorCode(new Error('transaction X failed: {"InstructionError":[1,{"Custom":6008}]}')), 6008);
  assert.equal(alreadyDone(new Error("custom program error: 0x1783")), "NotLiquidatable");
  assert.equal(alreadyDone(new Error('{"InstructionError":[0,{"Custom":6028}]}')), "FundingTooEarly");
  assert.equal(alreadyDone(new Error("custom program error: 0xbc4")), "AccountNotInitialized");
  assert.equal(
    alreadyDone(
      new Error(
        "Error processing Instruction 1: custom program error: 0xbbf. AnchorError caused by account: market. Error Code: AccountOwnedByWrongProgram",
      ),
    ),
    "AccountClosed",
  );
  assert.equal(alreadyDone(new Error("Allocate: account Address { 9x… } already in use")), "AccountAlreadyExists");
  assert.equal(alreadyDone(new Error("custom program error: 0x1770")), null, "NotImplemented is a real failure");
  assert.equal(alreadyDone(new Error("429 Too Many Requests")), null);
});

test("hot-hot: a step that another keeper already did is not an error and backs off for 60 s", async () => {
  const now = Date.UTC(2026, 11, 2, 18) / 1000;
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 60, expiry: now - 3600, series: "protect-daily" },
  ]);
  const ms = await engine.listMarkets();
  Object.assign(ms.find((m) => m.kind === "outcome") as OutcomeMarket, { settled: true, closable: true, holders: 0 });
  let closes = 0;
  const wrapped = {
    ...engine,
    listMarkets: async () => ms,
    closeMarket: async () => {
      closes++;
      throw new Error("Transaction simulation failed: custom program error: 0xbc4");
    },
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: now }) };
  const infos: string[] = [];
  const log = { ...quiet, info: (m: string) => infos.push(m) };
  const backoff = new Map<string, number>();
  const deps = { engine: wrapped, prices, settlement, log, assets: ["SOL"] as const, series: [], backoff };
  const r1 = await keeperTick(deps, now);
  assert.equal(r1.errors.length, 0);
  assert.ok(infos.includes("already done (another keeper?)"));
  await keeperTick(deps, now + 30);
  assert.equal(closes, 1, "backed off: not retried 30 s later");
  await keeperTick(deps, now + 61);
  assert.equal(closes, 2, "retried after the backoff");
});

test("hot-hot settlement: pre-check on chain skips a group another keeper settled; a standby waits before acting", async () => {
  const T = Date.UTC(2026, 11, 2, 18) / 1000;
  const engine = simEngine({ now: () => T + 20 });
  await engine.createOutcomeMarkets([{ asset: "SOL", side: "above", strike: 72, expiry: T, series: "predict-hourly" }]);
  const markets = await engine.listMarkets();
  const ready: SettlementProvider = {
    async resolve(asset, expiry) {
      return {
        status: "ready",
        price: { asset, expiry, priceAccount: "ORACLE", price: 72.1, publishTime: expiry + 6, late: false },
      };
    },
  };
  // standby: first seen ready at T+8, waits 20 s
  const sb = newSettleWatchState();
  const d = { engine, settlement: ready, log: quiet, standbyDelaySec: 20 };
  assert.equal(await settlePass(d, sb, markets, (T + 8) * 1000), 0);
  assert.equal(await settlePass(d, sb, markets, (T + 20) * 1000), 0, "still inside its delay");
  // meanwhile the primary settles
  await engine.settleOutcomes([markets.find((m) => m.kind === "outcome")!.id], {
    asset: "SOL",
    expiry: T,
    priceAccount: "ORACLE",
    price: 72.1,
    publishTime: T + 6,
    late: false,
  });
  const before = engine.events.filter((e) => e.kind === "settleOutcomes").length;
  assert.equal(await settlePass(d, sb, markets, (T + 29) * 1000), 0, "after the delay it finds it settled on chain");
  assert.equal(engine.events.filter((e) => e.kind === "settleOutcomes").length, before, "no duplicate send");
  assert.ok(sb.done.has(`SOL:${T}`));
});

test("KEEPER_PERMISSIONLESS: settles, claims, funds and liquidates, but never lists, closes or rolls (those need the keeper key)", async () => {
  const now = Date.UTC(2026, 11, 2, 18, 0, 30) / 1000;
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: now - 30, series: "predict-hourly" },
    { asset: "SOL", side: "below", strike: 60, expiry: now - 7200, series: "protect-daily" },
  ]);
  const ms = await engine.listMarkets();
  Object.assign(ms.find((m) => m.kind === "outcome" && m.strike === 60) as OutcomeMarket, {
    settled: true,
    closable: true,
    holders: 0,
  });
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.1 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const settlement = {
    resolve: async (asset: "SOL" | "BTC", expiry: number) => ({
      status: "ready" as const,
      price: { asset, expiry, priceAccount: "ORACLE", price: 72.1, publishTime: expiry + 5, late: false },
    }),
  };
  const { DEFAULT_SERIES } = await import("../src/keeper/plan.ts");
  const r = await keeperTick(
    {
      engine: { ...engine, listMarkets: async () => ms },
      prices,
      settlement,
      log: quiet,
      assets: ["SOL", "BTC"] as const,
      series: DEFAULT_SERIES,
      permissionlessOnly: true,
    },
    now,
  );
  assert.equal(r.listed, 0);
  assert.equal(r.closed, 0);
  assert.equal(r.settledGroups, 1, "settles (permissionless)");
  assert.ok(!engine.events.some((e) => e.kind === "createOutcomeMarkets" || e.kind === "closeMarket"));
});

test("liquidation watcher: liquidates an unhealthy account with a priority send, independent of the tick; the tick skips accounts in flight", async () => {
  const { liquidationPass } = await import("../src/keeper/liquidationWatch.ts");
  const now = Date.UTC(2026, 11, 3, 4) / 1000;
  const engine = simEngine({ now: () => now });
  // a 13 SOL long on 100 USDC at a −20% price: deep below maintenance
  engine.seedAccount({
    address: "A",
    owner: "x",
    collateral: 100,
    perp: { marketId: "SOL-PERP", asset: "SOL", size: 13, entry: 72.4, fundingOwed: 0 },
    outcomes: [],
  });
  engine.seedAccount({
    address: "B",
    owner: "y",
    collateral: 5000,
    perp: { marketId: "SOL-PERP", asset: "SOL", size: 1, entry: 72.4, fundingOwed: 0 },
    outcomes: [],
  });
  const calls: Array<{ a: string; priority?: boolean }> = [];
  const wrapped = {
    ...engine,
    liquidate: async (a: string, o?: { priority?: boolean }) => (
      calls.push({ a, ...(o?.priority !== undefined ? { priority: o.priority } : {}) }),
      "sig"
    ),
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 57.9 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const inflight = new Set<string>();
  const n = await liquidationPass(
    { engine: wrapped, prices, log: quiet, assets: ["SOL", "BTC"] as const, inflight },
    now,
  );
  assert.equal(n, 1);
  assert.deepEqual(calls, [{ a: "A", priority: true }]);
  // the tick skips an account the watcher has in flight
  inflight.add("A");
  const settlement = { resolve: async () => ({ status: "wait" as const, publishTime: now }) };
  const tickCalls: string[] = [];
  const e2 = { ...engine, liquidate: async (a: string) => (tickCalls.push(a), "sig") };
  await keeperTick(
    { engine: e2, prices, settlement, log: quiet, assets: ["SOL", "BTC"] as const, series: [], liquidating: inflight },
    now,
  );
  assert.deepEqual(tickCalls, []);
});
