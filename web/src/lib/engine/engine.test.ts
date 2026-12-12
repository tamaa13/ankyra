import assert from "node:assert/strict";
import { test } from "node:test";
import * as shared from "@ankyra/shared";
import { EMPTY_ACCOUNT, type AccountState } from "@/lib/client/types";
import { summarize } from "@/lib/client/view";
import { night } from "@/lib/evidence/oct10";
import { mockVenue } from "@/lib/venue/mock";
import { listedMarkets, outcomeBook, take, walk } from "@/lib/venue/sim";
import { BUFFER, COST_CAP, marginParams, plainCap, protectedCap } from "./params";
import { payoff, quote } from "./quote";
import { payOf } from "./money";
import { atMost, roomLimit } from "./room";

const NOW = 1_796_220_000; // 2 Dec 2026 13:20 UTC
const SIGMA = { SOL: 0.737, BTC: 0.582 };
const venue = (sol: number | null, btc: number | null = null) => mockVenue({ SOL: sol, BTC: btc }, SIGMA, NOW, true);
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

test("leverage caps come out of the engine's parameters: SOL 10x / 20x, BTC 20x / 40x", () => {
  assert.equal(plainCap(marginParams("SOL")), 10);
  assert.equal(protectedCap(marginParams("SOL")), 20);
  assert.equal(plainCap(marginParams("BTC")), 20);
  assert.equal(protectedCap(marginParams("BTC")), 40);
  const bare = shared.margin({ collateral: 0, perpSize: 3, perpEntry: 72, outcomes: [] }, 72, marginParams("SOL"));
  assert.ok(close(bare.effectiveLeverage, 10));
});

test("the mock venue lists what the keeper's rules list: Protect strikes below the centre are 'below', above it 'above'", () => {
  const ms = listedMarkets("SOL", 72.4, 0.737, NOW, true);
  const protect = ms.filter((m) => m.series !== "predict-hourly");
  assert.ok(protect.length > 0);
  for (const m of ms) assert.ok(m.expiry > NOW && m.strike > 0);
  assert.ok(ms.filter((m) => m.series === "predict-hourly").every((m) => m.side === "above"));
  const byExpiry = new Map<number, typeof ms>();
  for (const m of protect) byExpiry.set(m.expiry, [...(byExpiry.get(m.expiry) ?? []), m]);
  for (const ladder of byExpiry.values()) {
    const below = ladder.filter((m) => m.side === "below").map((m) => m.strike);
    const above = ladder.filter((m) => m.side === "above").map((m) => m.strike);
    assert.ok(below.length && above.length && Math.max(...below) < Math.min(...above));
  }
  // ids are unique: series sharing an expiry share one ladder
  assert.equal(new Set(ms.map((m) => m.id)).size, ms.length);
});

test("the mock book is the market maker's quote: the ask is above the model value, the bid below", () => {
  // (a Protect rung of whichever Protect series the keeper lists: daily and weekly on the full ladder, weekly on the lean one)
  const m = listedMarkets("SOL", 72.4, 0.737, NOW, false).find(
    (x) => shared.isProtectSeries(x.series) && x.side === "below" && x.strike < 72.4,
  )!;
  const book = outcomeBook(m, 72.4, 0.737, NOW);
  const fair = shared.yesFairValue({
    spot: 72.4,
    strike: m.strike,
    sigma: 0.737,
    tauSeconds: m.expiry - NOW,
    side: m.side,
  });
  assert.ok(book.asks.length > 0 && book.asks[0].price > fair);
  if (book.bids.length) assert.ok(book.bids[0].price < fair);
  const f = take(book.asks, book.asks[0].size + 1);
  assert.equal(f.filled, book.asks[0].size + 1);
  assert.deepEqual(
    walk(book.asks, book.asks[0].size + 1).map((l) => l.size),
    [book.asks[0].size, 1],
  );
});

for (const side of ["long", "short"] as const) {
  test(`ticket, ${side}: protection lowers the margin required and moves liquidation at least twice the scenario range further`, () => {
    const v = venue(72.4);
    // (priced with the best strike picked by hand, so the test holds whether or not it is cheap enough to be the default)
    const best = quote(
      { asset: "SOL", side, notional: 500, leverage: 10, expiry: null, strike: null },
      EMPTY_ACCOUNT,
      v,
    )!.best!;
    const q = quote(
      { asset: "SOL", side, notional: 500, leverage: 10, expiry: best.market.expiry, strike: best.market.strike },
      EMPTY_ACCOUNT,
      v,
    )!;
    const w = q.with!;
    assert.equal(w.market.id, best.market.id);
    assert.ok(q.without.allowed && w.allowed && w.fillable);
    assert.ok(close(q.without.margin, q.notional / 10, 1e-9), "10x bare");
    assert.ok(w.margin < q.without.margin, "margin");
    assert.ok(w.reached && w.sizedBy === "room");
    assert.ok(
      w.room! >= q.without.room! + q.targetRoom - 1e-3,
      `room ${w.room} vs ${q.without.room} + ${q.targetRoom}`,
    );
    assert.equal(q.targetRoom, 2 * marginParams("SOL").scenarioRange);
    // the cost is what the book charges for exactly those contracts
    assert.ok(
      close(
        w.cost,
        w.fills.reduce((s, l) => s + l.price * l.size, 0),
      ),
    );
    assert.equal(
      w.fills.reduce((s, l) => s + l.size, 0),
      w.contracts,
    );
    // a fresh account pays everything from the wallet: margin, the price-move buffer, fee, spread, protection
    assert.ok(close(q.buffer, BUFFER * q.notional));
    // the order's limit has one cent of room over the worst level it reaches, never past 99¢, and "at most" is every
    // contract at that limit (./room.ts)
    assert.equal(w.limit, roomLimit(w.fills[w.fills.length - 1].price));
    assert.ok(close(w.maxCost, atMost(w.contracts, w.limit!)) && w.maxCost >= w.cost - 1e-9);
    // what leaves the wallet is the sum of the parts in whole cents (lib/engine/money): at most 3¢ over the
    // float sum, with the protection at its most (what it does not spend stays in the account)
    assert.equal(q.deposit.with, q.pay.with.total);
    assert.ok(
      q.deposit.with >= q.posted + q.buffer + q.fee + q.spread + w.maxCost - 1e-9 &&
        q.deposit.with <= q.posted + q.buffer + q.fee + q.spread + w.maxCost + 0.03 + 1e-9,
    );
    // one contract fewer does not reach the room target: the count is the fewest
    const fewer = quote(
      { asset: "SOL", side, notional: 500, leverage: 10, expiry: w.market.expiry, strike: w.market.strike },
      EMPTY_ACCOUNT,
      v,
    )!.with!;
    assert.equal(fewer.contracts, w.contracts);
    const dir = side === "long" ? 1 : -1;
    const P = marginParams("SOL");
    const pf = (n: number) => ({
      collateral: q.posted + q.buffer + q.spread,
      perpSize: dir * q.size,
      perpEntry: q.entry,
      outcomes: [
        {
          side: w.market.side,
          strike: w.market.strike,
          tauSeconds: w.market.expiry - NOW,
          sigma: 0.737,
          yes: n,
          no: 0,
        },
      ],
    });
    const target = q.without.liquidation! - dir * q.targetRoom * q.price;
    const at = (n: number) => shared.liquidationPrice(pf(n), q.price, P)!;
    assert.ok(dir > 0 ? at(w.contracts) <= target : at(w.contracts) >= target);
    assert.ok(dir > 0 ? at(w.contracts - 1) > target : at(w.contracts - 1) < target);
  });
}

test("ticket: 15x SOL is refused without protection and accepted with it; 20x reaches the protected cap", () => {
  const v = venue(72.4);
  const q15 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.equal(q15.without.allowed, false);
  assert.equal((q15.with ?? q15.best)!.allowed, true);
  const q20 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 20, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  const w20 = (q20.with ?? q20.best)!;
  assert.equal(w20.allowed, true);
  assert.ok(close(w20.margin, q20.notional / 20, 1e-6));
});

test("ticket: the size is a whole number of lots and the entry is the book's average, worse than the oracle price", () => {
  const q = quote(
    { asset: "BTC", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    venue(null, 59_800),
  )!;
  assert.ok(close(q.size / 0.0001, Math.round(q.size / 0.0001), 1e-9));
  assert.ok(q.entry > q.price && q.spread > 0 && q.fee > 0);
});

test("ticket: protection is only pre-selected when it costs at most 1% of the position a day; a pick by hand is always honoured", () => {
  const v = venue(72.4);
  const q = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.ok(q.best && q.best.reached, "the cheapest strike that reaches the target is always reported");
  if (q.best.costPerDay <= COST_CAP) assert.equal(q.with, q.best);
  else assert.equal(q.with, null, `best costs ${(q.best.costPerDay * 100).toFixed(2)}% a day: not pre-selected`);
  const picked = quote(
    {
      asset: "SOL",
      side: "long",
      notional: 500,
      leverage: 10,
      expiry: q.best.market.expiry,
      strike: q.best.market.strike,
    },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.equal(picked.with?.market.id, q.best.market.id);
  // the rule itself, on a book cheap enough: a far strike a week out, priced at a cent
  const cheap = { ...v, book: () => ({ bids: [], asks: [{ price: 0.01, size: 10_000 }] }) };
  const qc = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    cheap,
  )!;
  assert.ok(qc.with && qc.with.costPerDay <= COST_CAP && qc.with === qc.best);
});

test("payoff: protection pays its contracts past the strike and costs its price everywhere", () => {
  const q0 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    venue(72.4),
  )!;
  const q = { ...q0, with: q0.with ?? q0.best };
  const pts = payoff(q);
  const lo = pts[0];
  const hi = pts[pts.length - 1];
  assert.ok(lo.price < q.with!.market.strike && hi.price > q.price);
  assert.ok(close(lo.with - lo.without, q.with!.contracts - q.with!.cost));
  assert.ok(close(hi.without - hi.with, q.with!.cost));
});

test("account summary: equity counts legs at min(model, bid); maintenance equity at model value; free = equity - margin", () => {
  const v = venue(72.4);
  const q = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  const w = (q.with ?? q.best)!;
  const account: AccountState = {
    ...EMPTY_ACCOUNT,
    // (what the order leaves in the account: the deposit, in whole cents, less the fee and the protection's price)
    collateral:
      payOf({ posted: q.posted, cost: w.cost, costs: q.buffer + q.fee + q.spread, free: 0, cashFloor: 0 }).deposit -
      q.fee -
      w.cost,
    perps: { SOL: { asset: "SOL", size: q.size, entry: q.entry, openedAt: 0, bareLiquidation: null } },
    legs: [{ market: w.market, qty: w.contracts, cost: w.cost, openedAt: 0 }],
  };
  const s = summarize(account, v);
  assert.ok(s.maintenanceEquity >= s.equity - 1e-9);
  assert.ok(close(s.free, s.equity - s.marginUsed));
  assert.ok(close(s.marginUsed, w.margin, 1e-6));
  assert.ok(s.free >= -1e-6, "the order the ticket priced is admissible");
  assert.ok(close(s.liquidation.SOL!, w.liquidation!, 1e-6));
});

test("10 Oct 2025: the bare 10x SOL long is liquidated at 20:59 UTC; the ticket's default protection meets its room target", () => {
  const n = night("SOL");
  assert.equal(n.price, 205.44);
  // the closed form for a bare long: equity m + q(S - S0) meets maintenance 0.05 q S, with m = (1/L + buffer) of the position
  // (the deposit is whole cents, up to 3¢ over the float sum: the account holds that much more, and the price is at most that much lower)
  const closed = (205.44 * (1 - 1 / 10 - BUFFER)) / 0.95;
  const slack = 0.03 / (0.95 * n.quote.size);
  assert.ok(
    n.quote.without.liquidation! <= closed + 1e-9 && n.quote.without.liquidation! >= closed - slack,
    "S0 (1 - 1/L - buffer) / 0.95, less the deposit's cents",
  );
  assert.ok(n.bare.liquidated);
  assert.equal(new Date(n.bars[n.bare.liquidated!.i].t).toISOString(), "2025-10-10T20:59:00.000Z");
  assert.equal(n.low.price, 176.85);
  const p = n.protection;
  assert.ok(p.reached && p.fillable && p.allowed);
  assert.ok(p.liquidation! <= n.quote.without.liquidation! - n.quote.targetRoom * n.price + 1e-6);
  // the copy on the landing says "still open" or "gone" from this, whichever it is
  assert.equal(n.covered.liquidated === null, n.covered.minHealth >= 0);
  for (const alt of n.alternatives) assert.equal(alt.fate.liquidated === null, alt.fate.minHealth >= 0);
});

test("ticket: only rungs on the current ladder are offered; a rung left behind by a re-laid ladder is not", () => {
  const v = venue(72.4);
  // (the keeper's own ladder, whichever it runs: its rungs' distances from the price, one per side on the lean ladder,
  //  four on the full one)
  const offsets = shared.PROTECT_OFFSETS.SOL;
  const real = v.markets.SOL.filter((m) => shared.isProtectSeries(m.series) && m.side === "below");
  const expiry = real[0].expiry;
  assert.ok(
    real.filter((m) => m.expiry === expiry).length >= offsets.length && real.every((m) => shared.isActiveRung(m, 72.4)),
    "the keeper's own ladder is active",
  );
  // a strike inside the band that the keeper's ladder does not hold (not near any of its rungs: isActiveRung), the
  // nearest such to the price
  const band = shared.RUNG_BANDS.SOL;
  let strike = 0;
  for (let d = band.min + 0.001; d < band.max && !strike; d += 0.001) {
    const k = Math.round(72.4 * (1 - d) * 100) / 100;
    if (!shared.isActiveRung({ ...real[0], strike: k }, 72.4)) strike = k;
  }
  assert.ok(strike > 0, "the band has room between the rungs");
  const stale = { ...real[0], strike, id: "stale" };
  assert.equal(shared.isActiveRung(stale, 72.4), false);
  const withStale = { ...v, markets: { ...v.markets, SOL: [...v.markets.SOL, stale] } };
  const q = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry, strike: null },
    EMPTY_ACCOUNT,
    withStale,
  )!;
  assert.ok(q.options.length >= offsets.length);
  assert.ok(!q.options.some((o) => o.market.id === "stale"), "the stale rung is not offered");
  // picking it by hand does not bring it back either
  const forced = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry, strike },
    EMPTY_ACCOUNT,
    withStale,
  )!;
  assert.notEqual(forced.with?.market.id, "stale");
});

test("ticket: a strike nobody is quoting has no price; with every book empty, protection is not on offer and nothing is shown as free", () => {
  const v = venue(72.4);
  const full = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.equal(full.dry, false);
  assert.ok(full.best && full.best.cost > 0);
  // the market maker is away: the listed contracts are there, their books hold no ask
  const empty = { ...v, book: (m: Parameters<typeof v.book>[0]) => ({ ...v.book(m), asks: [] }) };
  const q = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    empty,
  )!;
  assert.ok(q.options.length >= shared.PROTECT_OFFSETS.SOL.length, "the strikes are still listed");
  assert.equal(q.dry, true);
  assert.equal(q.best, null, "no strike is shown as what protection would take");
  assert.equal(q.with, null);
  assert.equal(q.need.with, q.need.without, "nothing is added for protection that cannot be bought");
  // a pick by hand does not bring an unquoted strike into force either
  const picked = quote(
    {
      asset: "SOL",
      side: "long",
      notional: 500,
      leverage: 10,
      expiry: full.best!.market.expiry,
      strike: full.best!.market.strike,
    },
    EMPTY_ACCOUNT,
    empty,
  )!;
  assert.equal(picked.with, null);
  // one strike quoted, the rest empty: that one is the only one that can be shown
  const only = full.options[full.options.length - 1].market;
  const one = {
    ...v,
    book: (m: Parameters<typeof v.book>[0]) => (m.id === only.id ? v.book(m) : { ...v.book(m), asks: [] }),
  };
  const q1 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: only.expiry, strike: null },
    EMPTY_ACCOUNT,
    one,
  )!;
  assert.equal(q1.dry, false);
  assert.equal(q1.best?.market.id, only.id);
});

test("ticket: the deposit never leaves the account short of cash, whatever the contracts it already holds are worth", () => {
  const v = venue(72.4);
  const first = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  // (the strike nearest the price: the one with a bid, so holding it is worth something)
  const w = first.options[0];
  // an empty account: the deposit is what the order takes
  assert.ok(close(first.deposit.without, first.need.without));
  // an account with no cash that still holds contracts worth something (protection left after a close)
  const held: AccountState = {
    ...EMPTY_ACCOUNT,
    collateral: 0,
    legs: [{ market: w.market, qty: 400, cost: 20, openedAt: 0 }],
  };
  assert.ok(summarize(held, v).free > 1, "the contracts count towards free margin");
  const q = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 2, expiry: w.market.expiry, strike: w.market.strike },
    held,
    v,
  )!;
  // the fee and the protection's price leave the account in cash: the deposit covers them even where free margin would
  assert.ok(q.deposit.without >= q.fee - 1e-9);
  if (q.with)
    assert.ok(q.deposit.with >= q.fee + q.with.cost - 1e-9, "the fee and the protection's price are covered in cash");
  // and it is never less than what the order takes less what is free
  assert.ok(q.deposit.without >= q.need.without - summarize(held, v).free - 1e-9);
});

test("ticket: past the plain limit protection is not optional: a fairly priced default is in force; an overpriced one is not bought by itself", () => {
  // a venue where protection is dear: at 10x it is not pre-selected (over 1% of the position a day)
  const v = venue(72.4);
  const dear = {
    ...v,
    book: (m: Parameters<typeof v.book>[0]) => ({
      ...v.book(m),
      asks: v.book(m).asks.map((l) => ({ ...l, price: Math.min(0.99, l.price * 12) })),
    }),
  };
  const q10 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    dear,
  )!;
  assert.ok(q10.best && q10.best.costPerDay > COST_CAP);
  assert.equal(q10.with, null, "at the plain limit a dear protection is offered, not pre-selected");
  // at 15x the order only exists with protection. Fairly priced (the venue as it is), the best strike is in force
  const f15 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.ok(f15.with, "past the plain limit a fairly priced protection is in force by default");
  assert.equal(f15.with!.allowed, true);
  assert.ok(f15.with!.cost > 0 && f15.need.with > f15.need.without);
  assert.equal(f15.unfair, false);
  // at twelve times its value it is not bought by itself (never a silent overpay): the quote says why,
  // and what fairly priced protection allows (here none: the plain limit)
  const q15 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    dear,
  )!;
  assert.equal(q15.with, null, "no overpriced protection in force by default");
  assert.equal(q15.unfair, true);
  assert.equal(q15.fairMaxLeverage, 10);
  // picked by hand it is bought, at its real price
  const s15 = q15.options.find((o) => o.allowed && o.contracts > 0)!;
  const p15 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: s15.market.expiry, strike: s15.market.strike },
    EMPTY_ACCOUNT,
    dear,
  )!;
  assert.ok(p15.with && p15.with.contracts > 0 && p15.with.cost > 0 && p15.need.with > p15.need.without);
  // an account with funds already free would pass the margin check at 15x without protection: still no protection
  // is put in force at that price, and the quote says why, so the ticket offers less leverage and sends nothing
  // unprotected above the plain limit
  const rich: AccountState = { ...EMPTY_ACCOUNT, collateral: 300 };
  const r15 = quote(
    { asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null },
    rich,
    dear,
  )!;
  assert.equal(r15.with, null);
  assert.equal(r15.unfair, true);
  // fairly priced, the rich account gets its protection in force as before
  const rf15 = quote({ asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null }, rich, v)!;
  assert.ok(rf15.with && rf15.with.contracts > 0);
  // with nothing on offer there is nothing to put in force (the ticket then refuses to send above the limit)
  const empty = { ...v, book: (m: Parameters<typeof v.book>[0]) => ({ ...v.book(m), asks: [] }) };
  assert.equal(
    quote({ asset: "SOL", side: "long", notional: 500, leverage: 15, expiry: null, strike: null }, rich, empty)!.with,
    null,
  );
});
