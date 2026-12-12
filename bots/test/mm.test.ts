import { test } from "node:test";
import assert from "node:assert/strict";
import { yesFairValue } from "@ankyra/shared";
import {
  DEFAULT_OUTCOME_QUOTES,
  DEFAULT_PERP_QUOTES,
  ceilTo,
  floorTo,
  outcomeEdge,
  outcomeQuotes,
  perpQuotes,
  sameQuotes,
} from "../src/mm/quotes.ts";
import type { OutcomeMarket } from "../src/chain/engine.ts";

test("tick rounding never crosses and has no float noise", () => {
  assert.equal(floorTo(0.29999999999999993, 0.01), 0.3);
  assert.equal(floorTo(0.305, 0.01), 0.3);
  assert.equal(ceilTo(0.301, 0.01), 0.31);
  assert.equal(ceilTo(72.3, 0.001), 72.3);
});

test("perp quotes straddle the oracle, ladder outward, respect tick", () => {
  const q = perpQuotes(72.31, 0.02, 0, DEFAULT_PERP_QUOTES.SOL);
  const bids = q.filter((o) => o.side === "bid").map((o) => o.price);
  const asks = q.filter((o) => o.side === "ask").map((o) => o.price);
  assert.equal(bids.length, DEFAULT_PERP_QUOTES.SOL.sizes.length);
  assert.equal(asks.length, DEFAULT_PERP_QUOTES.SOL.sizes.length);
  assert.ok(Math.max(...bids) < 72.31 && Math.min(...asks) > 72.31);
  assert.ok(bids[0]! > bids[1]! && asks[0]! < asks[1]!);
  for (const p of [...bids, ...asks]) assert.equal(Number((p / 0.001).toFixed(6)) % 1, 0);
});

test("perp inventory skews quotes and switches off the growing side at the limit", () => {
  const cfg = DEFAULT_PERP_QUOTES.SOL;
  const flat = perpQuotes(72.31, 0.02, 0, cfg);
  const long = perpQuotes(72.31, 0.02, cfg.maxInventory / 2, cfg);
  assert.ok(
    long.find((o) => o.side === "ask")!.price < flat.find((o) => o.side === "ask")!.price,
    "long → cheaper asks",
  );
  assert.ok(long.find((o) => o.side === "bid")!.size < cfg.sizes[0]!);
  const maxed = perpQuotes(72.31, 0.02, cfg.maxInventory, cfg);
  assert.ok(maxed.every((o) => o.side === "ask"));
  const short = perpQuotes(72.31, 0.02, -cfg.maxInventory * 2, cfg);
  assert.ok(short.every((o) => o.side === "bid"));
});

test("depth: one ~$10k order per side fits inside the perp ladder; 800 contracts per side on outcome books", () => {
  for (const [asset, px, conf] of [
    ["SOL", 72.31, 0.026],
    ["BTC", 59750, 44.65],
  ] as const) {
    const q = perpQuotes(px, conf, 0, DEFAULT_PERP_QUOTES[asset]);
    assert.ok(q.length <= 8, "fits one place_orders (≤ 8 orders)");
    for (const side of ["bid", "ask"] as const) {
      const lv = q.filter((o) => o.side === side);
      const notional = lv.reduce((s, o) => s + o.size * o.price, 0);
      const worstBps = Math.max(...lv.map((o) => Math.abs(o.price / px - 1) * 1e4));
      assert.ok(notional >= 10_000, `${asset} ${side} depth ${notional.toFixed(0)}`);
      assert.ok(worstBps <= 30, `${asset} ${side} worst level ${worstBps.toFixed(1)} bps`);
    }
  }
  const o = outcomeQuotes(
    { spot: 72.31, conf: 0.026, strike: 70, side: "below", sigma: 0.74, tauSeconds: 86400, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  assert.ok(o.orders.length <= 8);
  assert.equal(
    o.orders.filter((x) => x.side === "ask").reduce((s, x) => s + x.size, 0),
    800,
  );
});

test("outcome rule: ask = min(max(v + edge, v(1+k)), v + cap), 1-tick floor; bid mirrors; never through fair", async () => {
  const { outcomeEdge, maxHalfSpreadAt } = await import("../src/mm/quotes.ts");
  const cfg = DEFAULT_OUTCOME_QUOTES;
  // Deep OTM: model ~0.0004 → asked at the 1-tick floor ($0.01); no bid (a 1¢ bid would pay more than it is worth).
  const otm = outcomeQuotes(
    { spot: 72.31, conf: 0.026, strike: 64, side: "below", sigma: 0.737, tauSeconds: 86400, inventory: 0 },
    cfg,
  );
  assert.ok(otm.fair < 0.005, `${otm.fair}`);
  assert.equal(Math.min(...otm.orders.filter((o) => o.side === "ask").map((o) => o.price)), 0.01);
  assert.equal(otm.orders.filter((o) => o.side === "bid").length, 0);
  // Mid-value contracts: best ask is the rule rounded up to the tick, best bid rounded down.
  for (const [strike, tau] of [
    [70.5, 86400],
    [68.5, 7 * 86400],
    [72.5, 3600],
  ] as const) {
    const input = {
      spot: 72.31,
      conf: 0.026,
      strike,
      side: "below" as const,
      sigma: 0.737,
      tauSeconds: tau,
      inventory: 0,
    };
    const q = outcomeQuotes(input, cfg);
    const e = outcomeEdge(input, cfg);
    const ask = Math.min(...q.orders.filter((o) => o.side === "ask").map((o) => o.price));
    const bid = Math.max(...q.orders.filter((o) => o.side === "bid").map((o) => o.price));
    const cap = maxHalfSpreadAt(tau, cfg);
    const wantAsk = ceilTo(Math.min(Math.max(q.fair + e, q.fair * (1 + cfg.relEdge)), q.fair + cap), cfg.tick);
    const wantBid = floorTo(
      Math.max(Math.min(q.fair - e, q.fair - cfg.relEdge * (1 - q.fair)), q.fair - cap),
      cfg.tick,
    );
    assert.equal(ask, Math.max(0.01, wantAsk));
    assert.equal(bid, wantBid);
    assert.ok(bid < q.fair && q.fair < ask);
  }
  // NO side mirrors YES: a deep ITM contract (model ~0.9996) is bid at 0.99 (NO asked at the 1-tick floor); no YES ask.
  const itm = outcomeQuotes(
    { spot: 72.31, conf: 0.026, strike: 64, side: "above", sigma: 0.737, tauSeconds: 86400, inventory: 0 },
    cfg,
  );
  assert.equal(Math.max(...itm.orders.filter((o) => o.side === "bid").map((o) => o.price)), 0.99);
  assert.equal(itm.orders.filter((o) => o.side === "ask").length, 0);
});

test("wide oracle confidence widens the perp spread", () => {
  const tight = perpQuotes(72.31, 0.001, 0, DEFAULT_PERP_QUOTES.SOL);
  const wide = perpQuotes(72.31, 0.5, 0, DEFAULT_PERP_QUOTES.SOL);
  assert.ok(wide.find((o) => o.side === "bid")!.price < tight.find((o) => o.side === "bid")!.price);
});

test("outcome quotes straddle fair value within [0.01, 0.99]", () => {
  const input = {
    spot: 72.31,
    conf: 0.02,
    strike: 72,
    side: "above" as const,
    sigma: 0.65,
    tauSeconds: 1800,
    inventory: 0,
  };
  const { fair, orders } = outcomeQuotes(input, DEFAULT_OUTCOME_QUOTES);
  assert.ok(Math.abs(fair - yesFairValue(input)) < 1e-15);
  const bestBid = Math.max(...orders.filter((o) => o.side === "bid").map((o) => o.price));
  const bestAsk = Math.min(...orders.filter((o) => o.side === "ask").map((o) => o.price));
  assert.ok(bestBid < fair && fair < bestAsk, `${bestBid} < ${fair} < ${bestAsk}`);
  assert.ok(orders.every((o) => o.price >= 0.01 && o.price <= 0.99));
});

test("deep OTM outcome: asked from 1¢, no bid (fair is under a tick); quotes pulled in the last 2 minutes", () => {
  const otm = outcomeQuotes(
    { spot: 72.31, conf: 0.02, strike: 60, side: "below", sigma: 0.65, tauSeconds: 3600, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  assert.ok(otm.fair < 0.001);
  assert.ok(otm.orders.length > 0 && otm.orders.every((o) => o.side === "ask"));
  const late = outcomeQuotes(
    { spot: 72.31, conf: 0.02, strike: 72, side: "above", sigma: 0.65, tauSeconds: 110, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  assert.deepEqual(late.orders, []);
});

test("outcome spread widens near the strike close to expiry (higher |delta|)", () => {
  const far = outcomeQuotes(
    { spot: 72.31, conf: 0.02, strike: 72.3, side: "above", sigma: 0.65, tauSeconds: 86400, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  const near = outcomeQuotes(
    { spot: 72.31, conf: 0.02, strike: 72.3, side: "above", sigma: 0.65, tauSeconds: 300, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  const width = (o: typeof far) =>
    Math.min(...o.orders.filter((x) => x.side === "ask").map((x) => x.price)) -
    Math.max(...o.orders.filter((x) => x.side === "bid").map((x) => x.price));
  assert.ok(width(near) > width(far), `${width(near)} > ${width(far)}`);
});

test("sameQuotes ignores order and clientId", () => {
  const a = [
    { side: "bid" as const, price: 0.3, size: 5, clientId: 1 },
    { side: "ask" as const, price: 0.4, size: 5, clientId: 2 },
  ];
  assert.ok(sameQuotes(a, [a[1]!, { ...a[0]!, clientId: 9 }]));
  assert.ok(!sameQuotes(a, [a[0]!]));
});

test("mm tick on SimEngine: quotes perps + outcomes, skips unchanged, holds then pulls on a stale price, pulls near expiry", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  let now = Date.UTC(2026, 11, 2, 14, 10) / 1000;
  const engine = simEngine({ now: () => now });
  const T = Date.UTC(2026, 11, 2, 15) / 1000;
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: T, series: "predict-hourly" },
    { asset: "SOL", side: "below", strike: 60, expiry: T, series: "predict-hourly" },
  ]);
  let publish = now;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.31 : 59750,
      conf: 0.02,
      publishTime: publish,
      source: "oracle" as const,
    }),
  };
  const deps = { engine, prices, log: quiet, assets: ["SOL", "BTC"] as const, clock: () => now };
  const state = newMmState();
  const markets = await engine.listMarkets();
  const r1 = await mmTick(deps, state, now, markets);
  assert.equal(r1.errors.length, 0, r1.errors.join());
  assert.equal(r1.requoted, 4, "2 perps + 2 outcomes");
  const book = await engine.getBook("SOL-above-72-" + T);
  assert.ok(book.bids[0]!.price < book.asks[0]!.price);
  const r2 = await mmTick(deps, state, now + 1, markets);
  assert.equal(r2.requoted, 0);
  assert.equal(r2.skipped, 4);
  // stale SOL price → hold: resting SOL quotes stay (they expire on their own), nothing new is placed
  publish = now - 1000;
  const stale = {
    ...deps,
    prices: {
      get: async (a: "SOL" | "BTC") => ({ ...(await prices.get(a)), publishTime: a === "SOL" ? now - 1000 : now }),
    },
  };
  const r3 = await mmTick(stale, state, now + 20, markets);
  assert.equal(r3.pulled, 0, "held");
  assert.ok((await engine.getBook("SOL-above-72-" + T)).bids.length > 0, "resting quotes still there");
  // still stale after 5 min → SOL perp + SOL outcomes pulled, BTC stays
  const r3b = await mmTick(stale, state, now + 20 + 301, markets);
  assert.equal(r3b.pulled, 3);
  // fresh again, 20 s before expiry → outcomes stay pulled, SOL perp requoted
  publish = T - 20;
  now = T - 20;
  const r4 = await mmTick(deps, state, now, markets);
  assert.equal((await engine.getBook("SOL-above-72-" + T)).bids.length, 0);
  assert.equal(r4.requoted, 1);
});

test("mm pulls quotes on a superseded protect rung (re-centred ladder) so the keeper can close it", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const now = Date.UTC(2026, 11, 2, 16) / 1000;
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 68.4, expiry: now + 2 * 86400, series: "protect-weekly" },
  ]);
  let px = 72;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const deps = { engine, prices, log: quiet, ladder: "full" as const, assets: ["SOL"] as const, clock: () => now };
  const state = newMmState();
  const markets = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  const id = markets[0]!.id;
  await mmTick(deps, state, now, markets);
  assert.ok((await engine.getBook(id)).asks.length > 0, "active −5% rung is quoted");
  px = 72 * 0.97; // rung is now ~2% below spot: out of band, nobody holds it → superseded
  const r = await mmTick(deps, state, now + 60, markets);
  assert.equal(r.pulled, 1);
  const b = await engine.getBook(id);
  assert.equal(b.bids.length + b.asks.length, 0);
});

test("after an MM restart, quotes left on a superseded rung by the previous run are still pulled", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const now = Date.UTC(2026, 11, 2, 16) / 1000;
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 68.4, expiry: now + 2 * 86400, series: "protect-weekly" },
  ]);
  let px = 72;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const deps = { engine, prices, log: quiet, ladder: "full" as const, assets: ["SOL"] as const, clock: () => now };
  const markets = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  const id = markets[0]!.id;
  await mmTick(deps, newMmState(), now, markets); // previous run quotes it
  px = 72 * 0.97;
  const fresh = newMmState(); // restart: no memory of placed quotes
  const r = await mmTick(deps, fresh, now + 60, markets);
  assert.equal(r.pulled, 1);
  const b = await engine.getBook(id);
  assert.equal(b.bids.length + b.asks.length, 0);
  assert.equal((await mmTick(deps, fresh, now + 120, markets)).pulled, 0, "no repeat cancel");
});

test("mm keeps quoting a superseded rung that is the roll target of an open auto-roll leg", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const T1 = Date.UTC(2026, 11, 3, 8) / 1000;
  const now = T1 - 3000;
  const engine = simEngine({ now: () => now });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1, series: "protect-daily" },
    { asset: "SOL", side: "below", strike: 63.1, expiry: T1 + 86400, series: "protect-weekly" },
  ]);
  const markets = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  const oldM = markets.find((m) => m.kind === "outcome" && m.expiry === T1)!;
  const tgt = markets.find((m) => m.kind === "outcome" && m.expiry === T1 + 86400)!;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  const holder = {
    address: "u",
    owner: "x",
    collateral: 100,
    outcomes: [{ marketId: oldM.id, yes: 30, no: 0, rollCap: 2 }],
  };
  const withHolder = { ...engine, listAccounts: async () => [holder] };
  await mmTick(
    { engine: withHolder, prices, log: quiet, assets: ["SOL"] as const, clock: () => now },
    newMmState(),
    now,
    markets,
  );
  assert.ok((await engine.getBook(tgt.id)).asks.length > 0, "pinned target quoted although off-ladder");
  // nobody opted in → the same rung is superseded and pulled
  const noHolder = { ...engine, listAccounts: async () => [] };
  const r = await mmTick(
    { engine: noHolder, prices, log: quiet, assets: ["SOL"] as const, clock: () => now },
    newMmState(),
    now + 60,
    markets,
  );
  assert.ok(r.pulled >= 1);
  assert.equal((await engine.getBook(tgt.id)).asks.length, 0);
});

test("decision A: on an expiring market with opted-in legs the MM rests roll-close quotes at or through the keeper close limit (>= 90% of model)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const { rollCloseTicks, KEEPER_CLOSE_FACTOR } = await import("../src/lib/rollPrice.ts");
  const { yesFairValue } = await import("@ankyra/shared");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const T1 = Date.UTC(2026, 11, 2, 17) / 1000;
  const now = T1 - 1767; // the live case: 16:30:33Z, SOL 72.02, "above 72" model 0.522
  const engine = simEngine({ now: () => now, sigma: { SOL: 0.7364 } });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: T1, series: "predict-hourly" },
    { asset: "SOL", side: "below", strike: 64.8, expiry: T1, series: "protect-daily" },
  ]);
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome") as OutcomeMarket[];
  for (const m of ms) m.createdTs = T1 - 7192;
  const atm = ms.find((m) => m.strike === 72)!;
  const otm = ms.find((m) => m.strike === 64.8)!;
  const accounts = [
    { address: "y", owner: "x", collateral: 50, outcomes: [{ marketId: atm.id, yes: 10, no: 0, rollCap: 5 }] },
    { address: "n", owner: "x", collateral: 50, outcomes: [{ marketId: otm.id, yes: 0, no: 40, rollCap: 5 }] },
  ];
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.02294503 : 59750,
      conf: 0.02,
      publishTime: now,
      source: "oracle" as const,
    }),
  };
  await mmTick(
    {
      engine: { ...engine, listAccounts: async () => accounts },
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => now,
    },
    newMmState(),
    now,
    ms,
  );
  const fvAtm = { spot: 72.02294503, strike: 72, sigma: 0.7364, tauSeconds: T1 - now, side: "above" as const };
  const v = yesFairValue(fvAtm);
  const b = await engine.getBook(atm.id);
  const best = b.bids[0]!;
  assert.ok(
    best.price * 100 >= rollCloseTicks(true, fvAtm, KEEPER_CLOSE_FACTOR),
    `roll bid ${best.price} >= keeper limit`,
  );
  assert.ok(best.price >= 0.9 * v, "clears the program floor");
  assert.ok(
    b.bids.filter((x) => x.price >= best.price).reduce((s, x) => s + x.size, 0) >= 10,
    "for the full opted-in size",
  );
  assert.ok(
    b.asks.every((a) => a.price > best.price),
    "no self-cross",
  );
  // NO holders buy YES back: the MM's ask is at or below the keeper's buy-back limit
  const fvOtm = { spot: 72.02294503, strike: 64.8, sigma: 0.7364, tauSeconds: T1 - now, side: "below" as const };
  const bo = await engine.getBook(otm.id);
  assert.ok(bo.asks[0]!.price * 100 <= rollCloseTicks(false, fvOtm, KEEPER_CLOSE_FACTOR));
  assert.ok(bo.asks.filter((x) => x.price <= bo.asks[0]!.price).reduce((s, x) => s + x.size, 0) >= 40);
  // the live case: roll bid 0.50 → premium 10 × (0.61 − 0.50) = 1.10, under the 5.00 cap
  assert.equal(best.price, 0.5);
});

test("failover heartbeat: with heartbeatSec the primary re-places unchanged perp quotes every 60 s; without it, it skips", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 18) / 1000;
  const engine = simEngine({ now: () => t0 });
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const perps = (await engine.listMarkets()).filter((m) => m.kind === "perp");
  const run = async (hb: number | undefined) => {
    const st = newMmState();
    const deps = {
      engine,
      prices,
      log: quiet,
      assets: ["SOL", "BTC"] as const,
      clock: () => t0,
      minRequoteSec: { perp: 10, outcome: 30 },
      ...(hb ? { heartbeatSec: hb } : {}),
    };
    await mmTick(deps, st, t0, perps);
    const a = await mmTick(deps, st, t0 + 30, perps);
    const b = await mmTick(deps, st, t0 + 61, perps);
    return [a.requoted, b.requoted];
  };
  assert.deepEqual(await run(60), [0, 2], "unchanged at +30 s; heartbeat at +61 s for both perps");
  assert.deepEqual(await run(undefined), [0, 0]);
});

test("v0.5 order expiry: quotes carry expires_at = now + ttl and are re-placed 60 s before it, unchanged or not", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 18) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 68.4, expiry: t0 + 2 * 86400, series: "protect-weekly" },
  ]);
  let wall = t0;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const ms = await engine.listMarkets();
  const out = ms.find((m) => m.kind === "outcome")!;
  const perp = ms.find((m) => m.kind === "perp" && m.asset === "SOL")!;
  const st = newMmState();
  const deps = {
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => wall,
    minRequoteSec: { perp: 10, outcome: 30 },
    quoteTtlSec: { perp: 180, outcome: 600 },
    heartbeatSec: 60,
  };
  await mmTick(deps, st, t0, [perp, out]);
  assert.equal(engine.quoteExpiry(out.id), t0 + 600);
  assert.equal(engine.quoteExpiry(perp.id), t0 + 180);
  wall = t0 + 500;
  const a = await mmTick(deps, st, t0 + 500, [perp, out]);
  assert.equal(engine.quoteExpiry(out.id), t0 + 600, "outcome quotes not yet due at 500 s");
  assert.ok(a.requoted >= 1, "the perp heartbeat");
  wall = t0 + 541;
  await mmTick(deps, st, t0 + 541, [perp, out]);
  assert.equal(engine.quoteExpiry(out.id), t0 + 541 + 600, "re-placed 59 s before expiry");
});

test("Predict quote quality: spread ≤ 10¢ / ask sum ≤ ~1.09 when ≥ 10 min out, ≤ 15¢ near expiry, pulled in the last 2 min; both sides whenever a 1..99¢ price exists on each side of fair; never through fair", () => {
  const S = 72.06;
  for (const tau of [3 * 3600, 3600, 1800, 900, 600, 420, 300, 180, 125]) {
    for (const k of [70, 71, 71.5, 72, 72.5, 73, 74]) {
      for (const inv of [0, 3000, -3000]) {
        const { orders, fair } = outcomeQuotes(
          { spot: S, conf: 0.03, strike: k, side: "above", sigma: 0.737, tauSeconds: tau, inventory: inv },
          DEFAULT_OUTCOME_QUOTES,
        );
        const bids = orders.filter((o) => o.side === "bid");
        const asks = orders.filter((o) => o.side === "ask");
        if (fair > 0.01) assert.ok(bids.length > 0, `a bid at K ${k}, τ ${tau}, inv ${inv} (fair ${fair.toFixed(4)})`);
        if (fair < 0.99) assert.ok(asks.length > 0, `an ask at K ${k}, τ ${tau}, inv ${inv} (fair ${fair.toFixed(4)})`);
        assert.ok(
          bids.every((o) => o.price < fair) && asks.every((o) => o.price > fair),
          `through fair at K ${k}, τ ${tau}, inv ${inv}`,
        );
        if (!bids.length || !asks.length) continue;
        const bb = Math.max(...bids.map((o) => o.price));
        const ba = Math.min(...asks.map((o) => o.price));
        assert.ok(ba > bb, "never crossed");
        const spread = ba - bb;
        const nearMoney = fair > 0.05 && fair < 0.95;
        if (nearMoney) {
          const limit = tau >= 600 ? 0.1 : 0.15;
          assert.ok(spread <= limit + 1e-9, `spread ${spread.toFixed(2)} > ${limit} at K ${k}, τ ${tau}, inv ${inv}`);
          if (tau >= 600) assert.ok(1 + spread <= 1.09 + 1e-9, `ask sum ${(1 + spread).toFixed(2)}`);
        }
      }
    }
  }
  // a reported case: SOL 72.06, "above 72", 7 min left: model ≈ 0.62–0.65; was ask 0.92 / bid 0.50
  const q = outcomeQuotes(
    { spot: 72.06, conf: 0.03, strike: 72, side: "above", sigma: 0.737, tauSeconds: 420, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  const ask = Math.min(...q.orders.filter((o) => o.side === "ask").map((o) => o.price));
  const bid = Math.max(...q.orders.filter((o) => o.side === "bid").map((o) => o.price));
  assert.ok(
    ask - bid <= 0.15 && ask > q.fair && bid < q.fair,
    `reported case: ${bid}/${ask} around ${q.fair.toFixed(3)}`,
  );
  // last 2 minutes: pulled
  assert.equal(
    outcomeQuotes(
      { spot: 72.06, conf: 0.03, strike: 72, side: "above", sigma: 0.737, tauSeconds: 119, inventory: 0 },
      DEFAULT_OUTCOME_QUOTES,
    ).orders.length,
    0,
  );
});

test("far rungs: the 1¢/99¢ limit is quoted only on the right side of fair (no 1¢ bid on a contract worth less); protection pricing unchanged", () => {
  // the web test's case (SOL 72.4, σ 0.737, protect-daily below): 65.2 fair 0.0016 → no bid; 67 fair 0.0145 → bid 1¢ (below fair)
  const tau = Date.UTC(2026, 11, 4, 8) / 1000 - Date.UTC(2026, 11, 3, 4) / 1000;
  const q = (k: number) =>
    outcomeQuotes(
      { spot: 72.4, conf: 0, strike: k, side: "below", sigma: 0.737, tauSeconds: tau, inventory: 0 },
      DEFAULT_OUTCOME_QUOTES,
    );
  for (const k of [61.6, 65.2, 67, 68.8]) {
    const r = q(k);
    assert.ok(
      r.orders.filter((o) => o.side === "bid").every((o) => o.price < r.fair),
      `K ${k}: bids below fair ${r.fair.toFixed(4)}`,
    );
    assert.ok(r.orders.filter((o) => o.side === "ask").every((o) => o.price > r.fair));
    if (r.fair < 0.01)
      assert.equal(r.orders.filter((o) => o.side === "bid").length, 0, `K ${k}: no bid under one tick`);
  }
  // a near-worthless rung 6 min out keeps its cheap ask; a near-certain one keeps its bid, without the other side
  const far = outcomeQuotes(
    { spot: 72, conf: 0.03, strike: 74, side: "above", sigma: 0.737, tauSeconds: 360, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  assert.ok(far.orders.some((o) => o.side === "ask" && o.price === 0.01) && !far.orders.some((o) => o.side === "bid"));
  const deep = outcomeQuotes(
    { spot: 72, conf: 0.03, strike: 70, side: "above", sigma: 0.737, tauSeconds: 360, inventory: 0 },
    DEFAULT_OUTCOME_QUOTES,
  );
  assert.ok(
    deep.orders.some((o) => o.side === "bid" && o.price === 0.99) && !deep.orders.some((o) => o.side === "ask"),
  );
  // a weekly protection rung (small delta): the cap does not bind, so pricing is as before
  const prot = {
    spot: 72,
    conf: 0.03,
    strike: 64.8,
    side: "below" as const,
    sigma: 0.737,
    tauSeconds: 2 * 86400,
    inventory: 0,
  };
  const raw = DEFAULT_OUTCOME_QUOTES.minEdge; // floor of the edge
  assert.ok(
    outcomeEdge(prot, DEFAULT_OUTCOME_QUOTES) < DEFAULT_OUTCOME_QUOTES.maxHalfSpread.far &&
      outcomeEdge(prot, DEFAULT_OUTCOME_QUOTES) >= raw,
  );
});

test("per-tick budget: perps and near-expiry books always requoted, the rest deferred; near-expiry quotes live 150 s and never past T − 2 min", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 18) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: t0 + 150, series: "predict-hourly" }, // 2.5 min left: urgent
    ...[64, 65, 66, 67, 68].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  ]);
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.06 : 59750,
      conf: 0.02,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const ms = await engine.listMarkets();
  const deps = {
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL", "BTC"] as const,
    clock: () => t0,
    quoteTtlSec: { perp: 180, outcome: 600 },
    maxRequotesPerTick: 2,
    catchUpPerTick: 0,
    concurrency: 1,
  };
  const r = await mmTick(deps, newMmState(), t0, ms);
  assert.equal(r.requoted, 2 + 1 + 2, "both perps + the urgent hourly + 2 of the 5 weekly rungs");
  assert.equal(r.deferred, 3);
  const hourly = ms.find((m) => m.kind === "outcome" && m.expiry === t0 + 150)!;
  assert.equal(engine.quoteExpiry(hourly.id), t0 + 30, "min(now + 150, T − 120)");
  const weekly = ms.find((m) => m.kind === "outcome" && m.strike === 64)!;
  assert.equal(engine.quoteExpiry(weekly.id), t0 + 600);
});

test("regression: protection books are refreshed before their quotes expire even while near-money hourly books change every tick", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 17, 0) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets([
    ...[71.5, 72, 72.5].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 7200,
      series: "predict-hourly" as const,
    })),
    ...[68.4, 66.6, 64.8, 61.2].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  ]);
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  let px = 72;
  let wall = t0;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const deps = (budget: number) => ({
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600 },
    maxRequotesPerTick: budget,
    minRequoteSec: { perp: 10, outcome: 30 },
  });
  await mmTick(deps(100), st, wall, ms); // everything placed at t0
  const weekly = ms.filter((m) => m.expiry === t0 + 2 * 86400);
  // every 35 s the price moves a little: the hourly books change, the weekly ones do not
  for (wall = t0 + 35; wall <= t0 + 700; wall += 35) {
    px = px === 72 ? 72.05 : 72;
    await mmTick(deps(2), st, wall, ms);
    for (const m of weekly)
      assert.ok((engine.quoteExpiry(m.id) ?? 0) > wall, `weekly ${m.id} quotes still live at +${wall - t0} s`);
  }
});

test("the MM reports active books whose quotes lapsed (watchdog signal); 0 while it keeps up", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 17, 0) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets(
    [64, 65, 66].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  );
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  let wall = t0;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const deps = (b: number) => ({
    engine,
    prices,
    log: quiet,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600 },
    maxRequotesPerTick: b,
    catchUpPerTick: 0,
  });
  assert.equal((await mmTick(deps(10), st, wall, ms)).expiredBooks, 0);
  wall = t0 + 601;
  assert.equal((await mmTick(deps(0), st, wall, ms)).expiredBooks, 3, "budget 0: nothing refreshed, all three lapsed");
  wall = t0 + 631;
  assert.equal((await mmTick(deps(10), st, wall, ms)).expiredBooks, 0, "refreshed");
});

test("regression: quote expiry counts from the send, not the tick start (a tick can take ~55 s)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 2, 18, 0) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "above", strike: 72, expiry: t0 + 420, series: "predict-hourly" },
  ]); // 7 min left
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72.06 : 59750,
      conf: 0.02,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  // the send happens 50 s after the tick started (pacing queue)
  await mmTick(
    {
      engine,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => t0 + 50,
      quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
    },
    newMmState(),
    t0,
    ms,
  );
  assert.equal(engine.quoteExpiry(ms[0]!.id), Math.min(t0 + 50 + 150, t0 + 420 - 120), "min(send + 150, T − 120)");
});

test("a failed price read is not staleness: the last good price is used and nothing is pulled; catch-up lets many refreshes through after a gap", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 1, 0) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets(
    [59.2, 59.4, 59.6, 59.8, 60, 60.2].map((k) => ({
      asset: "BTC" as const,
      side: "above" as const,
      strike: k * 1000,
      expiry: t0 + 3 * 3600,
      series: "predict-hourly" as const,
    })),
  );
  const ms = await engine.listMarkets();
  let fail = false;
  let wall = t0;
  const prices = {
    get: async (a: "SOL" | "BTC") => {
      if (fail && a === "BTC") throw new Error("failed to get info about account H9ywJNPj…: 429 Too Many Requests");
      return { price: a === "SOL" ? 72 : 59700, conf: 0.02, publishTime: wall, source: "oracle" as const };
    },
  };
  const st = newMmState();
  const deps = {
    engine,
    prices,
    log: quiet,
    assets: ["SOL", "BTC"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600 },
    maxRequotesPerTick: 2,
  };
  const r1 = await mmTick(deps, st, wall, ms);
  assert.equal(r1.requoted, 2 + 6, "perps + all 6 unplaced books in one tick (catch-up)");
  fail = true;
  wall = t0 + 30;
  const r2 = await mmTick(deps, st, wall, ms);
  assert.equal(r2.pulled, 0, "one failed BTC read pulled nothing (before: every BTC book)");
  assert.ok(r2.errors.some((e) => e.includes("using the last good price")));
});

test("regression: protection books keep live quotes when their inventory reads fail (RPC 429) on some ticks and ticks run long", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 4, 40) / 1000;
  let wall = t0;
  const sim = simEngine({ now: () => wall });
  const protection = new Set<string>();
  let tickNo = 0;
  const engine = new Proxy(sim, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      // every send takes 6 s (paced sends); a protection book's read fails on 3 ticks out of 4 (429)
      if (k === "replaceQuotes" || k === "cancelAll") return async (...a: unknown[]) => ((wall += 6), v.apply(t, a));
      if (k === "ownAccount")
        return async (id: string) => {
          if (protection.has(id) && tickNo % 4 !== 0) {
            wall += 7.5; // web3.js retries before giving up
            throw new Error("failed to get info about account: 429 Too Many Requests");
          }
          return v.call(t, id);
        };
      return v;
    },
  });
  await sim.createOutcomeMarkets([
    ...[71.2, 71.4, 71.6, 71.8, 72, 72.2, 72.4, 72.6, 72.8, 73].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 3 * 3600,
      series: "predict-hourly" as const,
    })),
    ...[68.4, 66.6, 64.8, 61.2].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const weekly = ms.filter((m) => m.expiry === t0 + 2 * 86400);
  for (const m of weekly) protection.add(m.id);
  let px = 72;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const deps = {
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
    maxRequotesPerTick: 10,
    minRequoteSec: { perp: 10, outcome: 10 },
  };
  let lapsed = 0;
  for (; wall < t0 + 2 * 3600; tickNo++) {
    const start = wall;
    const r = await mmTick(deps, st, wall, ms);
    lapsed += r.lapsed ?? 0;
    // live throughout the tick and the pause after it (sampled every 5 s)
    for (let x = start; x < wall + 20; x += 5)
      for (const m of weekly)
        if (x > t0 + 120)
          assert.ok((sim.quoteExpiry(m.id) ?? 0) > x, `weekly ${m.strike} without quotes at +${x - t0} s`);
    px = px === 72 ? 72.06 : 72; // the hourly books change every tick
    wall += 20; // MM_TICK_MS
  }
  assert.equal(lapsed, 0);
});

test("a quote decided before T − 2 min but sent after it (long tick) is pulled, not sent with an expiry in the past (OrderExpired, 6035)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 4, 40) / 1000;
  let wall = t0;
  const sim = simEngine({ now: () => wall });
  const engine = new Proxy(sim, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      if (k === "replaceQuotes" || k === "cancelAll") return async (...a: unknown[]) => ((wall += 6), v.apply(t, a));
      return v;
    },
  });
  // 2 min 15 s left when the tick decides: the first quote lives 15 s, the later ones would live
  // under 10 s after their send (the tx lands ~6 s later, past the cap for the third)
  await sim.createOutcomeMarkets(
    [71.8, 72, 72.2].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 135,
      series: "demo-10m" as const,
    })),
  );
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const r = await mmTick(
    {
      engine,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => wall,
      quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
      concurrency: 1,
    },
    newMmState(),
    wall,
    ms,
  );
  assert.deepEqual(r.errors, []);
  assert.equal(r.requoted, 1, "the first one, sent before the cap");
  assert.equal(r.pulled, 2);
});

test("regression: an empty protection book that should be quoted (new rung, or active again after a pull) is filled first, ahead of older deferred changes", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 5, 0) / 1000;
  let wall = t0;
  const engine = simEngine({ now: () => wall });
  await engine.createOutcomeMarkets([
    ...[71.5, 71.75, 72, 72.25, 72.5].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 7200,
      series: "predict-hourly" as const,
    })),
    { asset: "SOL", side: "below", strike: 68.4, expiry: t0 + 2 * 86400, series: "protect-weekly" },
  ]);
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  const rung = ms.find((m) => m.strike === 68.4)!;
  let px = 72;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const deps = (budget: number) => ({
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600 },
    maxRequotesPerTick: budget,
    catchUpPerTick: 0,
    minRequoteSec: { perp: 10, outcome: 10 },
  });
  await mmTick(deps(100), st, wall, ms); // all quoted at t0
  // the rung was pulled 20 s ago (superseded at that price) and is active again now
  wall = t0 + 280;
  await engine.cancelAll(rung.id);
  st.placed.set(rung.id, { orders: [], at: wall });
  wall = t0 + 300;
  px = 72.06; // the hourly books changed since t0 (age 300 s, older than the pull)
  await mmTick(deps(1), st, wall, ms);
  assert.ok((await engine.getBook(rung.id)).asks.length > 0, "the empty protection book is quoted in this tick");
});

test("the MM bids back protection it is short at >= 90% of model, up to its short size, never above model", async () => {
  const { buyBackQuote, withBuyBack, outcomeQuotes, DEFAULT_OUTCOME_QUOTES } = await import("../src/mm/quotes.ts");
  const { yesFairValue } = await import("@ankyra/shared");
  // a recorded close: 396 x "SOL below 63.80" with 1.1 days left at spot 68.7 (sold 150 at 1c before)
  const fv = { spot: 68.7, strike: 63.8, sigma: 0.7366, tauSeconds: 1.1 * 86400, side: "below" as const };
  const v = yesFairValue(fv);
  const bb = buyBackQuote(fv, 396)!;
  assert.equal(bb.side, "bid");
  assert.equal(bb.size, 396);
  // the rule: the first cent at or above 0.9 v if it is not above v, else the highest cent at or under v
  const want = (vv: number) =>
    (Math.ceil(0.9 * vv * 100 - 1e-9) <= Math.floor(vv * 100 + 1e-9)
      ? Math.ceil(0.9 * vv * 100 - 1e-9)
      : Math.floor(vv * 100 + 1e-9)) / 100;
  assert.equal(bb.price, want(v), `v = ${v.toFixed(4)}`);
  assert.ok(bb.price <= v + 1e-9 && bb.price >= v - 0.01, "within a cent under model");
  for (const v0 of [0.012, 0.03, 0.055, 0.3, 0.62, 0.97]) {
    // find a strike with that model value, then check the rule
    let lo = 1,
      hi = 200;
    for (let i = 0; i < 80; i++) {
      const k = (lo + hi) / 2;
      yesFairValue({ ...fv, strike: k }) < v0 ? (lo = k) : (hi = k);
    }
    const f = { ...fv, strike: (lo + hi) / 2 };
    const vv = yesFairValue(f);
    const q = buyBackQuote(f, 10)!;
    assert.ok(q.price <= vv + 1e-9, `never above model (${q.price} vs ${vv})`);
    if (Math.ceil(0.9 * vv * 100 - 1e-9) <= Math.floor(vv * 100 + 1e-9))
      assert.ok(q.price >= 0.9 * vv - 1e-9, `>= 90% of model (${q.price} vs ${vv})`);
  }
  assert.equal(buyBackQuote({ ...fv, strike: 40 }, 10), null, "model value under 1c: no bid");
  assert.equal(buyBackQuote(fv, 0), null, "not short: no bid");
  // merged into the normal quotes: at most 4 bids, the buy-back among them, asks untouched
  const { orders } = outcomeQuotes({ ...fv, conf: 0.02, inventory: -396 }, DEFAULT_OUTCOME_QUOTES);
  const merged = withBuyBack(orders, bb);
  assert.ok(merged.filter((o) => o.side === "bid").length <= 4);
  assert.ok(merged.some((o) => o.clientId === 302 && o.size === 396));
  assert.deepEqual(
    merged.filter((o) => o.side === "ask"),
    orders.filter((o) => o.side === "ask"),
  );
});

test("F8 in the tick: with the MM short 396 YES on a protection rung, its book bids 396 at >= 90% of model; flat, it does not", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const { yesFairValue } = await import("@ankyra/shared");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 6, 0) / 1000;
  const engine = simEngine({ now: () => t0 });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 66.6, expiry: t0 + 2 * 86400, series: "protect-weekly" },
  ]);
  const [m] = (await engine.listMarkets()).filter((x) => x.kind === "outcome");
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 72 : 59750,
      conf: 0.02,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const deps = {
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => t0,
    quoteTtlSec: { perp: 180, outcome: 600 },
  };
  await mmTick(deps, newMmState(), t0, [m!]);
  const flat = await engine.getBook(m!.id);
  engine.seedAccount({
    address: `mm:${m!.id}`,
    owner: "mm",
    collateral: 10_000,
    outcomes: [{ marketId: m!.id, yes: 0, no: 396 }],
  });
  await mmTick(deps, newMmState(), t0, [m!]);
  const short = await engine.getBook(m!.id);
  const v = yesFairValue({
    spot: 72,
    strike: 66.6,
    sigma: await engine.getSigma("SOL"),
    tauSeconds: 2 * 86400,
    side: "below",
  });
  const floorPx = Math.min(0.9 * v, Math.floor(v * 100 + 1e-9) / 100); // >= 90% of model, or the cent under model
  const depth = (b: typeof short, min: number) =>
    b.bids.filter((x) => x.price >= min - 1e-9).reduce((s, x) => s + x.size, 0);
  assert.ok(
    depth(short, floorPx) >= 396,
    `396 bid at >= ${floorPx.toFixed(4)} (v ${v.toFixed(4)}): ${JSON.stringify(short.bids)}`,
  );
  assert.ok(depth(flat, floorPx) < 396, `flat MM: no buy-back ${JSON.stringify(flat.bids)}`);
  assert.ok(
    short.bids.every((x) => x.price <= v + 1e-9),
    "never above model",
  );
});

test("near-expiry books are sent first and priced with the price at send time, not the tick start", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 7, 0) / 1000;
  let wall = t0;
  const sim = simEngine({ now: () => wall });
  const order: string[] = [];
  const engine = new Proxy(sim, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      if (k === "replaceQuotes" || k === "cancelAll")
        return async (...a: unknown[]) => (order.push(String(a[0])), (wall += 6), v.apply(t, a));
      return v;
    },
  });
  await sim.createOutcomeMarkets([
    ...[64.8, 66.6, 68.4].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
    ...[67.4, 67.6, 67.8, 68].map((k) => ({
      asset: "SOL" as const,
      side: (k < 67.7 ? "below" : "above") as "below" | "above",
      strike: k,
      expiry: t0 + 600,
      series: "demo-10m" as const,
    })),
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  // SOL falls 0.05% every 6 s (a sell-off)
  const px = () => 67.71 * (1 - 0.0005 * Math.floor((wall - t0) / 6));
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px() : 59750,
      conf: 0.01,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const r = await mmTick(
    {
      engine,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => wall,
      quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
      concurrency: 1,
    },
    st,
    t0,
    ms,
  );
  const ten = new Set(ms.filter((m) => m.expiry === t0 + 600).map((m) => m.id));
  assert.ok(
    order.slice(0, 4).every((id) => ten.has(id)),
    `near-expiry books first: ${order.join(",")}`,
  );
  assert.ok(
    (r.repricedAtSend ?? 0) >= 4,
    "all four priced at send (more if the falling price crossed their quotes again mid-tick)",
  );
  const spots = [...ten].map((id) => st.placed.get(id)!.spot!);
  assert.ok(spots[3]! < spots[0]!, "each priced at its own send time (the price fell between sends)");
});

test("F10 fast-market rule: a resting near-expiry book is re-priced mid-tick once spot moves > 2 sigma of its remaining time; with no fresh price it is pulled", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 7, 0) / 1000;
  let wall = t0;
  const sim = simEngine({ now: () => wall });
  const engine = new Proxy(sim, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      if (k === "replaceQuotes" || k === "cancelAll") return async (...a: unknown[]) => ((wall += 6), v.apply(t, a));
      return v;
    },
  });
  await sim.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 67.4, expiry: t0 + 600, series: "demo-10m" },
    ...[61.2, 62.2, 63, 64.8, 66.6, 68.4].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const ten = ms.find((m) => m.expiry === t0 + 600)!;
  let spot = 67.71;
  let fail = false;
  const prices = {
    get: async (a: "SOL" | "BTC") => {
      if (fail) throw new Error("429");
      return { price: a === "SOL" ? spot : 59750, conf: 0.01, publishTime: wall, source: "oracle" as const };
    },
  };
  const st = newMmState();
  const deps = {
    engine,
    prices,
    log: quiet,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
    concurrency: 1,
    maxRequotesPerTick: 2,
    catchUpPerTick: 0,
  };
  await mmTick({ ...deps, maxRequotesPerTick: 100 }, st, wall, ms); // everything placed at 67.71
  // next tick: the price is unchanged when the tick decides; protection books changed (new sigma) keep it busy;
  // after the first send SOL drops 1% (2 sigma of 9 min is ~0.6%)
  wall += 20;
  for (const m of ms) if (m.expiry !== ten.expiry) st.placed.set(m.id, { orders: [], at: wall - 400 }); // empty: fills to send
  const t1 = wall;
  const dropAfterFirst = new Proxy(engine, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      if (k === "replaceQuotes")
        return async (...a: unknown[]) => {
          const out = await v.apply(t, a);
          spot = 67.03;
          return out;
        };
      return v;
    },
  });
  const r = await mmTick({ ...deps, engine: dropAfterFirst }, st, t1, ms);
  assert.ok((r.fastRepriced ?? 0) >= 1, "the 10-minute book was re-priced mid-tick");
  assert.equal(st.placed.get(ten.id)!.spot, 67.03);
  // no fresh price at send: the book is pulled until it can be re-priced
  wall += 20;
  spot = 66.3;
  fail = true;
  const st2 = {
    ...st,
    lastQuote: new Map([["SOL", { price: 66.3, conf: 0.01, publishTime: wall, source: "oracle" as const }]]),
  } as typeof st;
  const r2 = await mmTick(deps, st2, wall, [ten]);
  assert.ok((r2.fastPulled ?? 0) >= 1);
  assert.equal((await sim.getBook(ten.id)).asks.length, 0);
});

test("F10 replay of a 07:00-07:05Z-shaped sell-off (SOL -1% in 5 min): 10-minute asks under model by > 1c stay under 60 book-seconds, worst under 8c (was 116 / 13.1c)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const { yesFairValue } = await import("@ankyra/shared");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 7, 0, 30) / 1000;
  let wall = t0;
  const path = (t: number) => {
    const k = Math.min(1, Math.max(0, (t - t0) / 300));
    return 67.71 * (1 - 0.0099 * k + 0.0006 * Math.sin((t - t0) / 7) * k);
  };
  const sim = simEngine({ now: () => wall });
  const engine = new Proxy(sim, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r) as (...x: unknown[]) => unknown;
      if (k === "replaceQuotes" || k === "cancelAll") return async (...a: unknown[]) => ((wall += 2.5), v.apply(t, a));
      return v;
    },
  });
  const T = Date.UTC(2026, 11, 3, 7, 10) / 1000;
  await sim.createOutcomeMarkets([
    ...[67.4, 67.6].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: T,
      series: "demo-10m" as const,
    })),
    ...[67.8, 68].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: T,
      series: "demo-10m" as const,
    })),
    ...[61.2, 62.2, 63, 64.8, 66.6, 68.4, 71.2, 73, 74.4, 76.8].map((k) => ({
      asset: "SOL" as const,
      side: (k < 67.7 ? "below" : "above") as "below" | "above",
      strike: k,
      expiry: t0 + 2 * 86400,
      series: "protect-weekly" as const,
    })),
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const ten = ms.filter((m) => m.expiry === T);
  const prices = {
    get: async () => ({ price: path(wall), conf: 0.01, publishTime: wall - 5, source: "oracle" as const }),
  };
  const sigma = await sim.getSigma("SOL");
  const st = newMmState();
  let under = 0,
    worst = 0,
    last = wall;
  const sample = async (to: number) => {
    for (let x = last; x < to; x += 1)
      for (const m of ten) {
        const b = await sim.getBook(m.id);
        if (!b.asks.length) continue;
        const gap =
          yesFairValue({ spot: path(x), strike: m.strike, sigma, tauSeconds: T - x, side: m.side }) - b.asks[0]!.price;
        if (gap > 0.01) {
          under++;
          worst = Math.max(worst, gap);
        }
      }
    last = to;
  };
  while (wall < t0 + 300) {
    const start = wall;
    await mmTick(
      {
        engine,
        prices,
        log: quiet,
        ladder: "full" as const,
        assets: ["SOL"] as const,
        clock: () => wall,
        quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
        maxRequotesPerTick: 10,
        minRequoteSec: { perp: 10, outcome: 10 },
        concurrency: 1,
      },
      st,
      wall,
      ms,
    );
    await sample(wall);
    wall += Math.max(0, 20 - (wall - start)); // MM_TICK_MS 20 s
    await sample(wall);
  }
  assert.ok(under <= 60, `ask under model: ${under} book-seconds`);
  assert.ok(worst < 0.08, `worst ${worst.toFixed(3)}`);
});

test("bounded near-expiry sends (115-122 s ticks): at most 10 near-expiry price changes per tick, worst-priced first; the rest wait a tick", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 7, 50) / 1000;
  const sim = simEngine({ now: () => t0 });
  const T = t0 + 600; // the daily expiry: everything near-expiry
  await sim.createOutcomeMarkets(
    Array.from({ length: 30 }, (_, i) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: Number((66 + i * 0.1).toFixed(1)),
      expiry: T,
      series: "predict-hourly" as const,
    })),
  );
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  let px = 67.4;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.01,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  const deps = {
    engine: sim,
    prices,
    log: quiet,
    assets: ["SOL"] as const,
    clock: () => t0,
    quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
    minRequoteSec: { perp: 0, outcome: 0 },
  };
  await mmTick(deps, st, t0, ms); // first placement: empty books are fills, all go
  px = 67.46; // every near-money book changes
  const r = await mmTick(deps, st, t0, ms);
  assert.ok(r.requoted <= 10, `requoted ${r.requoted}`);
  assert.ok((r.deferred ?? 0) > 0);
});

test("hourly books are re-priced at send for their whole hour, not only in the last 15 min", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 20, 1) / 1000;
  const sim = simEngine({ now: () => t0 });
  await sim.createOutcomeMarkets(
    [66, 66.5, 67].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 59 * 60,
      series: "predict-hourly" as const,
    })),
  );
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 66.5 : 51000,
      conf: 0.01,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const r = await mmTick(
    {
      engine: sim,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => t0,
      quoteTtlSec: { perp: 180, outcome: 600, near: 150 },
    },
    newMmState(),
    t0,
    ms,
  );
  assert.equal(r.repricedAtSend, 3, "59 min to expiry, still priced at send");
});

test("cut (b): a Protect book whose resting quotes a fair move put on the wrong side of the model is re-priced first, ahead of older changes (quote life 1200 s)", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 3, 22, 0) / 1000;
  let wall = t0;
  const engine = simEngine({ now: () => wall });
  await engine.createOutcomeMarkets([
    { asset: "SOL", side: "below", strike: 68.4, expiry: t0 + 7 * 86400, series: "protect-weekly" },
  ]);
  const ms = (await engine.listMarkets()).filter((m) => m.kind === "outcome");
  const rung = ms.find((m) => m.strike === 68.4)!;
  let px = 72;
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? px : 59750,
      conf: 0.02,
      publishTime: wall,
      source: "oracle" as const,
    }),
  };
  const st = newMmState();
  // budget 0: an ordinary price change is deferred; only empty or wrong-side books go (catch-up allowance)
  const deps = (budget: number) => ({
    engine,
    prices,
    log: quiet,
    ladder: "full" as const,
    assets: ["SOL"] as const,
    clock: () => wall,
    quoteTtlSec: { perp: 180, outcome: 1200 },
    maxRequotesPerTick: budget,
    minRequoteSec: { perp: 10, outcome: 10 },
  });
  await mmTick(deps(100), st, wall, ms);
  const askBefore = (await engine.getBook(rung.id)).asks[0]!.price;
  wall += 300;
  px = 71.3; // a ~1% drop (still on the re-centred ladder): "below 68.4" is now worth more than its resting ask
  const { yesFairValue } = await import("@ankyra/shared");
  const fairNow = yesFairValue({
    spot: 71.3,
    strike: 68.4,
    sigma: await engine.getSigma("SOL"),
    tauSeconds: 7 * 86400 - 300,
    side: "below",
  });
  assert.ok(askBefore < fairNow - 0.01, `the resting ask ${askBefore} is now under the model ${fairNow.toFixed(4)}`);
  await mmTick(deps(0), st, wall, ms);
  const askAfter = (await engine.getBook(rung.id)).asks[0]!.price;
  assert.ok(askAfter > askBefore, `re-priced in this tick despite budget 1 (${askBefore} -> ${askAfter})`);
});

test("a failed batched read (prefetch) ends the tick: no per-book read burst", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 4, 6, 11) / 1000;
  const sim = simEngine({ now: () => t0 });
  await sim.createOutcomeMarkets(
    [66.25, 66.5, 66.75].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 3000,
      series: "predict-hourly" as const,
    })),
  );
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  let reads = 0;
  const engine = {
    ...sim,
    prefetch: async () => {
      throw new Error("429 Too Many Requests");
    },
    ownAccount: async (id: string) => ((reads += 1), sim.ownAccount(id)),
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 66.5 : 51000,
      conf: 0.01,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const r = await mmTick(
    {
      engine,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => t0,
      quoteTtlSec: { perp: 180, outcome: 1200, near: 150 },
    },
    newMmState(),
    t0,
    ms,
  );
  assert.equal(reads, 0, "no per-book reads after a failed prefetch");
  assert.equal(r.requoted, 0);
  assert.match(r.errors[0]!, /tick skipped/);
});

test("at the hour, new hourly books get their first quotes before new 10-minute books", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 4, 7, 0, 45) / 1000;
  const sim = simEngine({ now: () => t0 });
  await sim.createOutcomeMarkets([
    ...[67.4, 67.6, 67.8].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 555,
      series: "demo-10m" as const,
    })),
    ...[67.25, 67.5, 67.75].map((k) => ({
      asset: "SOL" as const,
      side: "above" as const,
      strike: k,
      expiry: t0 + 3555,
      series: "predict-hourly" as const,
    })),
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const order: string[] = [];
  const engine = {
    ...sim,
    replaceQuotes: async (
      id: string,
      o: Parameters<typeof sim.replaceQuotes>[1],
      q?: Parameters<typeof sim.replaceQuotes>[2],
    ) => (order.push(id), sim.replaceQuotes(id, o, q)),
  };
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 67.5 : 51000,
      conf: 0.01,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  await mmTick(
    {
      engine,
      prices,
      log: quiet,
      assets: ["SOL"] as const,
      clock: () => t0,
      quoteTtlSec: { perp: 180, outcome: 1200, near: 150 },
      concurrency: 1,
    },
    newMmState(),
    t0,
    ms,
  );
  const hourly = new Set(ms.filter((m) => m.expiry === t0 + 3555).map((m) => m.id));
  assert.deepEqual(
    order.slice(0, 3).map((id) => hourly.has(id)),
    [true, true, true],
    order.join(","),
  );
});

test("Protect rungs in their last 15 min keep the normal treatment (a rollover overload); hourly and 10-minute books get the near one", async () => {
  const { simEngine } = await import("../src/chain/sim.ts");
  const { mmTick, newMmState } = await import("../src/mm/tick.ts");
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };
  const t0 = Date.UTC(2026, 11, 4, 7, 50) / 1000;
  const T = t0 + 590; // the daily/weekly expiry, just under 10 min away
  const sim = simEngine({ now: () => t0 });
  await sim.createOutcomeMarkets([
    ...[64.8, 63.8].map((k) => ({
      asset: "SOL" as const,
      side: "below" as const,
      strike: k,
      expiry: T,
      series: "protect-weekly" as const,
    })),
    { asset: "SOL", side: "above", strike: 67.5, expiry: T, series: "predict-hourly" },
    { asset: "SOL", side: "above", strike: 67.6, expiry: T, series: "demo-10m" },
  ]);
  const ms = (await sim.listMarkets()).filter((m) => m.kind === "outcome");
  const prices = {
    get: async (a: "SOL" | "BTC") => ({
      price: a === "SOL" ? 67.5 : 51000,
      conf: 0.01,
      publishTime: t0,
      source: "oracle" as const,
    }),
  };
  const r = await mmTick(
    {
      engine: sim,
      prices,
      log: quiet,
      ladder: "full" as const,
      assets: ["SOL"] as const,
      clock: () => t0,
      quoteTtlSec: { perp: 180, outcome: 1200, near: 150 },
    },
    newMmState(),
    t0,
    ms,
  );
  assert.equal(r.repricedAtSend, 2, "only the hourly and the 10-minute book are priced at send");
  for (const m of ms) {
    const exp = sim.quoteExpiry(m.id)!;
    if (m.series.startsWith("protect")) assert.equal(exp, T - 120, "Protect: normal life, capped at T - 2 min");
    else assert.ok(exp <= t0 + 150, `${m.series}: the 150 s near life`);
  }
});
