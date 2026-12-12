// MOCK VENUE (disclosed in the README): what the app shows for "which outcome markets exist" and "what is on the
// book" until it reads the program's Market accounts. Nothing here invents rules. It runs the bots' own pure
// functions, so the mock offers the strikes the keeper would list and the prices the market maker would quote:
//   listing  bots/src/keeper/plan.ts   DEFAULT_SERIES (which ladder, lookahead, side policy): Predict strikes near the
//                                       money (@ankyra/shared ladders), Protect strikes at fixed distances on both sides
//   books    bots/src/mm/quotes.ts     outcomeQuotes / perpQuotes at zero inventory
// Two simplifications, because the mock has no listing history: a ladder is centred on the CURRENT price (on-chain it
// is fixed when the keeper lists it), and the oracle's confidence the maker would widen by is 0 (CoinGecko publishes none).

import {
  nextExpiries,
  pctLadder,
  seriesPeriodSeconds,
  strikeLadder,
  type Asset,
  type ExpirySeries,
  type OutcomeSide,
} from "@ankyra/shared";
import { DEFAULT_SERIES, marketKey } from "@ankyra/bots/keeper/plan";
import { DEFAULT_OUTCOME_QUOTES, DEFAULT_PERP_QUOTES, outcomeQuotes, perpQuotes } from "@ankyra/bots/mm/quotes";

export type OutcomeMarket = {
  id: string;
  asset: Asset;
  side: OutcomeSide;
  strike: number;
  /** unix seconds */
  expiry: number;
  series: ExpirySeries;
};

export type Level = { price: number; size: number };
/** best first on both sides. Outcome books are in YES terms: a bid buys YES, an ask sells YES (= buys NO at 1 − p). */
export type Book = { bids: Level[]; asks: Level[] };
export const EMPTY_BOOK: Book = { bids: [], asks: [] };

/**
 * The outcome markets the keeper keeps listed for one asset: for each series, its next `lookahead` expiries, each with
 * a ladder of strikes spaced for the time the keeper had when it listed that expiry (lookahead × period). Series that
 * share an expiry share one ladder, labelled with the longest (as the keeper does, or their PDAs would collide).
 */
export function listedMarkets(
  asset: Asset,
  spot: number,
  sigma: number,
  nowSec: number,
  demo: boolean,
): OutcomeMarket[] {
  const byExpiry = new Map<number, { series: ExpirySeries; seen: Map<string, OutcomeMarket> }>();
  const cfgs = DEFAULT_SERIES.filter((c) => c.enabled || (demo && c.series === "demo-10m"));
  // (longest series first, so a shared expiry takes its label)
  for (const cfg of [...cfgs].sort((a, b) => seriesPeriodSeconds(b.series) - seriesPeriodSeconds(a.series))) {
    for (const expiry of nextExpiries(cfg.series, nowSec, cfg.lookahead)) {
      const slot = byExpiry.get(expiry) ?? { series: cfg.series, seen: new Map<string, OutcomeMarket>() };
      byExpiry.set(expiry, slot);
      let targets: { side: OutcomeSide; strike: number }[];
      if (cfg.ladder.kind === "pct") {
        // Protect: fixed distances from the price, "below" strikes for longs and "above" strikes for shorts
        targets = pctLadder(spot, cfg.ladder.offsets[asset]);
      } else {
        const ladder = strikeLadder(spot, sigma, cfg.lookahead * seriesPeriodSeconds(cfg.series), cfg.ladder.opts);
        targets = ladder.strikes.map((strike) => ({
          strike,
          side: cfg.sides === "above" ? "above" : strike <= ladder.center ? "below" : "above",
        }));
      }
      for (const t of targets) {
        const m = { asset, side: t.side, strike: t.strike, expiry };
        const id = marketKey(m);
        if (!slot.seen.has(id)) slot.seen.set(id, { ...m, id, series: slot.series });
      }
    }
  }
  return [...byExpiry.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([, s]) => [...s.seen.values()].sort((a, b) => a.strike - b.strike));
}

const toBook = (orders: { side: "bid" | "ask"; price: number; size: number }[]): Book => ({
  bids: orders
    .filter((o) => o.side === "bid")
    .sort((a, b) => b.price - a.price)
    .map(({ price, size }) => ({ price, size })),
  asks: orders
    .filter((o) => o.side === "ask")
    .sort((a, b) => a.price - b.price)
    .map(({ price, size }) => ({ price, size })),
});

/** the market maker's quotes on one outcome market, flat inventory */
export function outcomeBook(
  m: Pick<OutcomeMarket, "side" | "strike" | "expiry">,
  spot: number,
  sigma: number,
  nowSec: number,
): Book {
  return toBook(
    outcomeQuotes(
      { spot, conf: 0, strike: m.strike, side: m.side, sigma, tauSeconds: m.expiry - nowSec, inventory: 0 },
      DEFAULT_OUTCOME_QUOTES,
    ).orders,
  );
}

/** the market maker's quotes on a perp, flat inventory */
export function perpBook(asset: Asset, spot: number): Book {
  return toBook(perpQuotes(spot, 0, 0, DEFAULT_PERP_QUOTES[asset]));
}

export type Fill = {
  /** how much of `qty` the levels can fill */
  filled: number;
  /** what the filled part costs (price × size, summed) */
  cost: number;
  /** the last level reached: the limit price an immediate-or-cancel order needs */
  worst: number | null;
};

/** take `qty` from a side of a book, best level first */
export function take(levels: readonly Level[], qty: number): Fill {
  let left = qty;
  let cost = 0;
  let worst: number | null = null;
  for (const l of levels) {
    if (left <= 1e-12) break;
    const q = Math.min(left, l.size);
    cost += q * l.price;
    worst = l.price;
    left -= q;
  }
  return { filled: qty - Math.max(0, left), cost, worst };
}

/** the levels `qty` consumes, best first: what was bought at which price */
export function walk(levels: readonly Level[], qty: number): Level[] {
  const out: Level[] = [];
  let left = qty;
  for (const l of levels) {
    if (left <= 1e-12) break;
    const q = Math.min(left, l.size);
    out.push({ price: l.price, size: q });
    left -= q;
  }
  return out;
}

/** total size resting on a side */
export const depth = (levels: readonly Level[]) => levels.reduce((s, l) => s + l.size, 0);

export const topOf = (b: Book) => ({ bestYesBid: b.bids[0]?.price ?? null, bestYesAsk: b.asks[0]?.price ?? null });
