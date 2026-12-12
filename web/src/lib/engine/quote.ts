// What the Trade ticket shows before you sign: the same order priced twice, without and with protection.
//
// No margin math lives here. Every requirement, credit and liquidation price comes from the shared engine
// (@ankyra/shared, the float mirror of the program's fixed-point risk check). This file only decides WHAT to price:
//   - the perp fills against the perp book, best level first (its average price is the entry);
//   - protection is YES on a listed "below K" market for a long ("above K" for a short);
//   - how many contracts: the fewest that (1) make the order admissible at the margin you post and (2) move
//     liquidation at least twice the engine's scenario range further away than without protection
//     (SOL 15%, BTC 7.5%), never more than a ceiling of four times that range in payout;
//   - which strike by default: the cheapest listed one that manages both, if it costs no more than 1% of the
//     position per day. If none does, nothing is pre-selected (the strikes can still be picked by hand).

import {
  isActiveRung,
  liquidationPrice,
  margin,
  seriesPeriodSeconds,
  yesFairValue,
  type ExpirySeries,
  type Portfolio,
} from "@ankyra/shared";
import { atMost, roomLimit } from "./room";
import type { AccountState, PerpPosition, Venue } from "@/lib/client/types";
import { portfolioOf, protectiveSide, summarize } from "@/lib/client/view";
import { depth, take, topOf, walk, type Level, type OutcomeMarket } from "@/lib/venue/sim";
import { ASSET_INFO, BUFFER, COST_CAP, DAY_S, plainCap, protectedCap, type Asset } from "./params";
import { payOf, type Pay } from "./money";

export type Side = "long" | "short";

export type TicketInput = {
  asset: Asset;
  side: Side;
  /** position value in USDC, at the oracle price */
  notional: number;
  leverage: number;
  /** the protection term (an expiry, unix seconds) and strike chosen; null picks the default */
  expiry: number | null;
  strike: number | null;
};

export type Column = {
  /** initial margin this order adds, by the engine */
  margin: number;
  /** notional / margin */
  maxLeverage: number;
  /** the margin you post covers it */
  allowed: boolean;
  /** where the perp is liquidated after this order. null: nowhere in range. */
  liquidation: number | null;
  /** distance from the price to liquidation, as a share of the price */
  room: number | null;
};

export type Protection = Column & {
  market: OutcomeMarket;
  contracts: number;
  /** model value of one contract now */
  fair: number;
  /** what one contract costs on the book (on average for `contracts`, else the best ask) over its model value: at most
   *  FAIR_MULTIPLE is fairly priced */
  markup: number;
  /** what the book charges for `contracts`: total, and per contract on average */
  cost: number;
  avgPrice: number;
  /** the book levels the order takes: how many at which price */
  fills: Level[];
  /** the order's limit: the worst price reached on the book plus one cent of room, at most 99¢ (./room.ts) */
  limit: number | null;
  /** the most the protection can cost at that limit (every contract at it): what "at most" shows and the deposit covers */
  maxCost: number;
  /** contracts resting on the ask side; below `contracts` the order cannot fill whole */
  available: number;
  fillable: boolean;
  /** the room target is met */
  reached: boolean;
  /** what set the count: "room" the room target, "margin" admissibility at this leverage, "cap" the ceiling, "none" nothing to protect */
  sizedBy: "room" | "margin" | "cap" | "none";
  /** seconds until it ends */
  left: number;
  /** cost for one day of it, as a share of the position's value */
  costPerDay: number;
};

export type Term = { expiry: number; series: ExpirySeries; left: number };

export type Quote = {
  asset: Asset;
  side: Side;
  price: number;
  /** size in the asset, a whole number of lots, and its value at the oracle price */
  size: number;
  notional: number;
  /** average fill price on the perp book, and the worst level reached (the order's limit) */
  entry: number;
  perpLimit: number | null;
  /** the perp book can fill the size; and how much rests on the side this order takes */
  perpFillable: boolean;
  perpAvailable: number;
  /** taker fee, and what crossing the spread costs against the oracle price */
  fee: number;
  spread: number;
  /** margin you post for this order: notional / leverage */
  posted: number;
  /** extra collateral deposited against a price move before the block (params.BUFFER): stays free in the account */
  buffer: number;
  /** the extra room protection is sized for, as a share of the price (twice the scenario range) */
  targetRoom: number;
  without: Column;
  /** protection terms on offer, nearest first, and the one in force */
  terms: Term[];
  term: Term | null;
  /** every listed strike of that term, priced */
  options: Protection[];
  /** the protection in force: the one picked, else the default (null when no strike is worth pre-selecting) */
  with: Protection | null;
  /** the cheapest strike that reaches the room target, whatever it costs: what protection would take right now */
  best: Protection | null;
  /** strikes are listed but none has anything on offer (their books hold no live ask): protection cannot be bought right now */
  dry: boolean;
  /** protection is needed for this leverage and is on offer, but only at more than FAIR_MULTIPLE times its value: the
   *  ticket says so and offers `fairMaxLeverage` instead of buying it (a strike picked by hand is still bought) */
  unfair: boolean;
  /** the most leverage this order can have with fairly priced protection (the plain limit when there is none) */
  fairMaxLeverage: number;
  /** USDC this order takes: posted margin + buffer + fee + spread (+ protection), in whole cents (lib/engine/money) */
  need: { without: number; with: number };
  /** of which from the wallet, after what is already free in the margin account: what the transaction deposits */
  deposit: { without: number; with: number };
  /** the same, part by part, each in whole cents: what the ticket lists, summing to `need` and to `deposit` */
  pay: { without: Pay; with: Pay };
};

const EPS = 1e-9;
export const PROTECT_SERIES: readonly ExpirySeries[] = ["protect-daily", "protect-weekly", "demo-10m"];
/**
 * A strike is fairly priced when the book asks at most this many times its model value. The program's outcome tick
 * is a fixed 1¢ (OUTCOME_TICK_E6), so a contract worth 0.003¢ can only be sold at the 1¢ floor, some 300 times its
 * value: the ticket never buys that by itself. With the floor, "fair" means a model value of 0.5¢ or more.
 */
export const FAIR_MULTIPLE = 2;
export const fairlyPriced = (o: Protection) => o.markup <= FAIR_MULTIPLE + 1e-9;
/**
 * Whether a cost per day says anything about protection of this series: only for the daily and the weekly. A
 * 10-minute contract's cost "per day" reads as hundreds of percent and means nothing; it is shown as
 * its total and its price per contract.
 */
export const costPerDayMeans = (series: ExpirySeries) => series === "protect-daily" || series === "protect-weekly";
/**
 * Whether protection of this series is ever renewed by itself: only the daily and the weekly. A
 * 10-minute contract is not: the market maker pulls its book minutes before the end, so a renewal near then could buy
 * the new contracts without selling the old ones. The keeper skips such legs, and the app never offers it.
 */
export const autoRenewable = (series: ExpirySeries) => series === "protect-daily" || series === "protect-weekly";
export const AUTO_RENEW_WHY = "Auto-renew is for daily and weekly protection.";

/** the keeper renews a leg inside the last min(6 h, life / 4) before it ends (INTERFACE §5.1); life is taken as one period of its series */
export const rollWindow = (series: ExpirySeries) => Math.min(6 * 3600, seriesPeriodSeconds(series) / 4);

export function quote(t: TicketInput, account: AccountState, v: Venue): Quote | null {
  const price = v.price[t.asset];
  if (!price || !(t.notional > 0) || !(t.leverage > 0)) return null;
  const P = v.params[t.asset];
  const dir = t.side === "long" ? 1 : -1;
  const info = ASSET_INFO[t.asset];
  const size = Number((Math.floor(t.notional / price / info.lot + EPS) * info.lot).toFixed(info.sizeDecimals));
  if (!(size > 0)) return null;
  const notional = size * price;

  // the perp, against the book
  const pb = v.perpBook(t.asset);
  const levels = t.side === "long" ? pb.asks : pb.bids;
  const pf = take(levels, size);
  const entry = pf.filled > 0 ? pf.cost / pf.filled : price;
  const spread = Math.abs(entry - price) * size;
  const fee = v.fees.taker * entry * size;
  const posted = notional / t.leverage;
  const buffer = BUFFER * notional;

  // the account as it is, and the perp as it will be (an order the other way is refused by the ticket, not netted here)
  const before = summarize(account, v);
  const freeBefore = Math.max(0, before.free);
  const held = account.perps[t.asset];
  const cur = held && Math.sign(held.size) === dir ? held : undefined;
  const merged: PerpPosition = {
    asset: t.asset,
    size: (cur?.size ?? 0) + dir * size,
    entry: cur ? (cur.entry * cur.size + entry * dir * size) / (cur.size + dir * size) : entry,
    openedAt: 0,
    bareLiquidation: null,
  };
  const other: Asset = t.asset === "SOL" ? "BTC" : "SOL";
  const rest = before.perAsset[other];
  const imBefore = before.perAsset[t.asset]?.initialMargin ?? 0;
  /**
   * what the order brings from the wallet: what it takes, less what is already free in the margin account. And never
   * less than what leaves the account in cash (the fee and the protection's price): the program requires the account's
   * cash to stay at zero or above, whatever the contracts it holds are worth
   */
  // (in whole cents, by the one rule the ticket shows and the transaction deposits: lib/engine/money)
  const payFor = (cost: number): Pay =>
    payOf({
      posted,
      cost,
      costs: buffer + fee + spread,
      free: freeBefore,
      cashFloor: fee + cost - Math.max(0, account.collateral),
    });
  const depositFor = (cost: number) => payFor(cost).deposit;
  /** collateral after the order: what is there, plus the deposit, less the fee and the protection's cost */
  const collateralAfter = (cost: number) => account.collateral + depositFor(cost) - fee - cost;

  /** the order's asset after the order, holding `n` contracts of `m` on top of the legs already there */
  const after = (m: OutcomeMarket | null, n: number): Portfolio => {
    const base = portfolioOf(merged, account.legs, t.asset, v);
    if (!m || n <= 0) return base;
    return {
      ...base,
      outcomes: [
        ...base.outcomes,
        {
          side: m.side,
          strike: m.strike,
          tauSeconds: Math.max(0, m.expiry - v.now),
          sigma: v.sigma[t.asset],
          yes: n,
          no: 0,
          top: topOf(v.book(m)),
        },
      ],
    };
  };
  // (admissible on the margin posted alone: the buffer is there to survive a price move before the block, not to add leverage)
  const admissible = (p: Portfolio, cost: number) => {
    const r = margin(p, price, P);
    return (
      collateralAfter(cost) - buffer + r.equity + (rest?.equity ?? 0) >=
      r.initialMargin + (rest?.initialMargin ?? 0) - 1e-6
    );
  };
  // (liquidation is judged on model values: the other market backs this one with its maintenance equity above its maintenance margin)
  const restBacking = rest ? (before.modelEquity[other] ?? 0) - rest.maintenanceMargin : 0;
  const liquidation = (p: Portfolio, cost: number) =>
    liquidationPrice({ ...p, collateral: collateralAfter(cost) + restBacking }, price, P);
  /** the initial margin this order adds (the program's requirement, shared margin()) */
  const needOf = (p: Portfolio) => Math.max(0, margin(p, price, P).initialMargin - imBefore);
  /**
   * The leverage shown is real: the order's requirement fits in the margin it posts (notional ÷ leverage). The
   * program would also accept a requirement above the posted margin when the protection's own credit covers the gap
   * (e.g. 20x SOL with 115 contracts of 'below 67': requirement 26.03 on 25.00 posted). The ticket does not label that
   * '20x': it sizes the protection until the requirement fits, or says the leverage is not allowed with that strike.
   */
  const fits = (p: Portfolio) => needOf(p) <= posted + 1e-6;
  const column = (p: Portfolio, cost: number): Column => {
    const need = needOf(p);
    const liq = liquidation(p, cost);
    return {
      margin: need,
      maxLeverage: need > 0 ? notional / need : Infinity,
      allowed: admissible(p, cost) && fits(p),
      liquidation: liq,
      room: liq === null ? null : Math.abs(liq - price) / price,
    };
  };

  const without = column(after(null, 0), 0);
  without.maxLeverage = Math.min(without.maxLeverage, plainCap(P));

  // protection on offer: Protect series, on the side that hurts, out of the money, with more than a minute left
  const hurt = protectiveSide(t.side);
  // Only rungs the keeper keeps and the market maker quotes (@ankyra/shared isActiveRung: inside the band, on the current
  // ladder). A rung left behind by a re-laid ladder is about to be closed, so it is not offered for new protection.
  const listed = v.markets[t.asset].filter(
    (m) =>
      PROTECT_SERIES.includes(m.series) &&
      m.side === hurt &&
      (hurt === "below" ? m.strike < price : m.strike > price) &&
      m.expiry - v.now > 60 &&
      (m.series === "demo-10m" || isActiveRung(m, price)),
  );
  const terms: Term[] = [];
  for (const m of listed)
    if (!terms.some((x) => x.expiry === m.expiry))
      terms.push({ expiry: m.expiry, series: m.series, left: m.expiry - v.now });
  terms.sort((a, b) => a.expiry - b.expiry);
  // the expiry: the one picked by hand; else, by default, the one whose protection costs least per day (below)
  const explicit = terms.find((x) => x.expiry === t.expiry) ?? null;

  const targetRoom = 2 * P.scenarioRange;
  const target = without.liquidation === null ? null : without.liquidation - dir * targetRoom * price;
  const ceiling = Math.max(1, Math.ceil(notional * 4 * P.scenarioRange));
  // (large tickets are sized in steps, so the search stays a few hundred engine calls)
  const step = Math.max(1, Math.ceil(ceiling / 400));

  const priceOne = (m: OutcomeMarket): Protection => {
    const asks = v.book(m).asks;
    const costOf = (n: number) => take(asks, n).cost;
    const ok = (n: number) => {
      const p = after(m, n);
      return admissible(p, costOf(n)) && fits(p);
    };
    const far = (n: number) => {
      if (target === null) return true;
      const liq = liquidation(after(m, n), costOf(n));
      return liq === null || (dir > 0 ? liq <= target : liq >= target);
    };
    // (1) the counts that are admissible form one stretch [a, b]: the requirement is convex in the count
    let a = -1;
    let b = -1;
    for (let n = 0; n <= ceiling; n += step) {
      if (ok(n)) {
        if (a < 0) a = n;
        b = n;
      } else if (a >= 0) break;
    }
    let contracts: number;
    let reached = false;
    let sizedBy: Protection["sizedBy"];
    if (a < 0) {
      // no count makes the order admissible at this leverage: show the count that asks for the least margin
      let best = 0;
      let bestIm = Infinity;
      for (let n = 0; n <= ceiling; n += step) {
        const im = margin(after(m, n), price, P).initialMargin;
        if (im < bestIm - 1e-9) {
          bestIm = im;
          best = n;
        }
      }
      contracts = best;
      sizedBy = "margin";
    } else if (far(a)) {
      contracts = a;
      reached = true;
      sizedBy = a === 0 ? "none" : "margin";
    } else if (!far(b)) {
      contracts = b;
      sizedBy = "cap";
    } else {
      // (2) the fewest in (a, b] that reach the room target: more contracts only move liquidation further
      let lo = a;
      let hi = b;
      while (hi - lo > step) {
        const mid = lo + Math.floor((hi - lo) / step / 2) * step;
        if (mid === lo) break;
        if (far(mid)) hi = mid;
        else lo = mid;
      }
      contracts = hi;
      reached = true;
      sizedBy = "room";
    }
    const fill = take(asks, contracts);
    const left = m.expiry - v.now;
    const fairOne = yesFairValue({
      spot: price,
      strike: m.strike,
      sigma: v.sigma[t.asset],
      tauSeconds: Math.max(0, left),
      side: m.side,
    });
    const col = column(after(m, contracts), fill.cost);
    return {
      ...col,
      maxLeverage: Math.min(col.maxLeverage, protectedCap(P)),
      market: m,
      contracts,
      fair: fairOne,
      markup:
        fairOne > 1e-12
          ? (fill.filled > 0 ? fill.cost / fill.filled : (asks[0]?.price ?? Infinity)) / fairOne
          : Infinity,
      cost: fill.cost,
      avgPrice: fill.filled > 0 ? fill.cost / fill.filled : 0,
      fills: walk(asks, contracts),
      limit: fill.worst === null ? null : roomLimit(fill.worst),
      maxCost: fill.worst === null ? fill.cost : atMost(contracts, roomLimit(fill.worst)),
      available: depth(asks),
      fillable: fill.filled >= contracts - EPS,
      reached,
      sizedBy,
      left,
      costPerDay: fill.cost / notional / (Math.max(left, 60) / DAY_S),
    };
  };

  const byCost = (x: Protection, y: Protection) => x.cost - y.cost;
  // the cheapest that reaches the room target; failing that, the one that leaves the most room. Fairly priced strikes
  // first: an overpriced one is only "what it would take", never the default.
  const pick = (pool: Protection[]) =>
    pool.filter((o) => o.reached).sort(byCost)[0] ?? [...pool].sort((x, y) => (y.room ?? 0) - (x.room ?? 0))[0] ?? null;
  // In force: the strike picked by hand; else the best one, if it reaches the target at no more than the cost cap.
  // Past the plain limit the order exists only with protection, so there the best one is in force whatever it costs
  // (as long as it makes the order admissible and can be bought): the ticket shows its price, and another strike
  // can be picked.
  const mandatory = t.leverage > plainCap(P) + 1e-9;
  /** one expiry's strikes, priced, and the strike it would put in force by default */
  const evaluate = (term: Term | null) => {
    const options = term
      ? listed
          .filter((m) => m.expiry === term.expiry)
          .sort((x, y) => dir * (y.strike - x.strike))
          .map(priceOne)
      : [];
    // (a strike with nothing on offer cannot be bought and has no price: it is never the one shown or in force.
    //  Walking its empty book costs nothing, which must not be read as "free")
    const offered = options.filter((o) => o.available > EPS);
    const usable = offered.filter((o) => o.allowed && o.fillable && o.contracts > 0);
    const fairUsable = usable.filter(fairlyPriced);
    const best =
      pick(fairUsable) ?? pick(usable) ?? offered.filter((o) => o.allowed).sort(byCost)[0] ?? offered[0] ?? null;
    const byDefault =
      best &&
      best.fillable &&
      best.contracts > 0 &&
      fairlyPriced(best) &&
      (mandatory ? best.allowed : best.reached && best.costPerDay <= COST_CAP + 1e-12)
        ? best
        : null;
    return { term, options, offered, usable, fairUsable, best, byDefault };
  };
  // By default, of the Protect expiries not about to be renewed (never the ten-minute demo series), the one whose
  // default protection costs least per day, within the fair rule and the cost cap: a week's protection can cost less
  // a day than the night's (the keeper lists two weekly expiries). When none has a default, the nearest, as
  // before, so the ticket can still say what protection would take.
  const ev = (() => {
    if (explicit) return evaluate(explicit);
    const candidates = terms.filter((x) => x.series !== "demo-10m" && x.left > rollWindow(x.series));
    const evs = candidates.map(evaluate);
    const cheapest = evs
      .filter((e) => e.byDefault)
      .sort((x, y) => x.byDefault!.costPerDay - y.byDefault!.costPerDay || x.term!.expiry - y.term!.expiry)[0];
    return cheapest ?? evs[0] ?? evaluate(terms.find((x) => x.left > rollWindow(x.series)) ?? terms[0] ?? null);
  })();
  const { term, options, offered, usable, fairUsable, best, byDefault } = ev;
  // the most leverage fairly priced protection allows this order (a strike's maxLeverage is what its margin allows)
  const fairMaxLeverage = Math.max(
    plainCap(P),
    ...offered
      .filter((o) => fairlyPriced(o) && o.fillable && o.contracts > 0)
      .map((o) => Math.floor(Math.min(o.maxLeverage, protectedCap(P)) * 2 + 1e-9) / 2),
  );
  const unfair = mandatory && !byDefault && usable.length > 0 && fairUsable.length === 0;
  const chosen = offered.find((o) => o.market.strike === t.strike) ?? byDefault;

  const payWithout = payFor(0);
  // (the deposit covers the protection at its limit, every contract at it: what it does not spend stays in the account)
  const payWith = payFor(chosen?.maxCost ?? 0);
  return {
    asset: t.asset,
    side: t.side,
    price,
    size,
    notional,
    entry,
    perpLimit: pf.worst,
    perpFillable: pf.filled >= size - EPS,
    perpAvailable: depth(levels),
    fee,
    spread,
    posted,
    buffer,
    targetRoom,
    without,
    terms,
    term,
    options,
    with: chosen,
    best,
    dry: options.length > 0 && offered.length === 0,
    unfair,
    fairMaxLeverage,
    need: { without: payWithout.total, with: payWith.total },
    deposit: { without: payWithout.deposit, with: payWith.deposit },
    pay: { without: payWithout, with: payWith },
  };
}

export type PayoffPoint = { price: number; without: number; with: number };

/** profit or loss when the protection ends, across prices: the perp alone, and with protection (its cost included) */
export function payoff(q: Quote, points = 97): PayoffPoint[] {
  const span = Math.max(q.targetRoom * 1.2, q.with ? Math.abs(q.with.market.strike / q.price - 1) * 1.6 : 0);
  const dir = q.side === "long" ? 1 : -1;
  const out: PayoffPoint[] = [];
  const w = q.with;
  for (let i = 0; i < points; i += 1) {
    const price = q.price * (1 - span + (2 * span * i) / (points - 1));
    const perp = dir * q.size * (price - q.entry) - q.fee;
    const hit = w ? (w.market.side === "below" ? price < w.market.strike : price > w.market.strike) : false;
    out.push({ price, without: perp, with: perp + (w && hit ? w.contracts : 0) - (w?.cost ?? 0) });
  }
  return out;
}
