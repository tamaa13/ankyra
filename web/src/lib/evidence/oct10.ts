// The evidence the landing quotes: the app's own ticket, asked at 20:00 UTC on 10 Oct 2025, and then that night's
// real one-minute prices run past the two accounts it would have opened (the long alone, and the long with the
// protection the ticket picks by default). Nothing is tuned to the outcome:
//   prices      Coinbase 1-minute candles, cut from the bots' fixture (src/content/oct10-2025.json)
//   σ           the fixture's 30-day realized volatility up to the event (what the keeper would have posted)
//   markets     the Protect ladder the keeper's rules list at that price and σ (lib/venue/sim)
//   prices paid the market maker's quote function at that price (lib/venue/sim)
//   margin      the shared engine (@ankyra/shared), through the same quote() the ticket uses
// It is an engine preview of that night, not a record of on-chain transactions.

import tape from "@/content/oct10-2025.json";
import { EMPTY_ACCOUNT, type AccountState, type Venue } from "@/lib/client/types";
import { summarize } from "@/lib/client/view";
import { plainCap, type Asset } from "@/lib/engine/params";
import { quote, rollWindow, type Protection, type Quote } from "@/lib/engine/quote";
import { mockVenue } from "@/lib/venue/mock";

export type Bar = { t: number; open: number; high: number; low: number; close: number };
export const SOURCE: string = tape.source;
export const SIGMA_NOTE: string = `${tape.sigma.method}; ${tape.sigma.window}`;
/** 20:00 UTC: about fifty minutes before the fall starts */
const START = Date.UTC(2025, 9, 10, 20, 0);
const NOTIONAL = 500;

const barsOf = (asset: Asset): Bar[] =>
  (tape[asset] as number[][]).map(([t, open, high, low, close]) => ({ t: t * 1000, open, high, low, close }));

export type Fate = {
  /** index of the bar in which it was liquidated, and the price the keeper would have closed it at */
  liquidated: { i: number; price: number } | null;
  /** the least maintenance equity above maintenance margin seen over the night (negative: liquidated) */
  minHealth: number;
  /** the bar where that was seen */
  worst: number;
  /** maintenance equity above maintenance margin right after the order, at the price it opened at */
  atOpen: number;
  /** the same at each bar's low, by bar index (null up to and including the bar the order opens on). After a
   *  liquidation the figures go on as if the account had not been closed: read them only up to `liquidated`. */
  path: (number | null)[];
};

export type Night = {
  asset: Asset;
  bars: Bar[];
  /** index of the bar the position opens on */
  open: number;
  /** oracle price at the open, leverage, and the volatility in force */
  price: number;
  leverage: number;
  sigma: number;
  /** the ticket's own answer at 20:00 UTC */
  quote: Quote;
  /** the protection run through the night: the ticket's default, or (when none is cheap enough to be pre-selected) the cheapest that reaches the target */
  protection: Protection;
  /** it costs more per day than the ticket pre-selects: it would have had to be picked by hand */
  overCap: boolean;
  bare: Fate;
  covered: Fate;
  /** every strike listed that evening, priced by the same rule, and how each would have fared */
  alternatives: { protection: Protection; fate: Fate }[];
  low: { i: number; price: number };
  /** the objection "why not a stop-loss": a stop at the protection's strike, the bar it would have fired in (the first
   *  whose low reaches it) and the result it locks in at that price, before slippage and fees */
  stop: { level: number; i: number | null; fill: number; result: number };
  /** the long with protection at the end of the record: its perp result, what its contracts count for then (the lower
   *  of model value and the book's bid, as the engine counts them), and the two less what the contracts cost */
  heldEnd: { i: number; pnl: number; legs: number; result: number };
  /** "why not more margin": the margin the long alone would post for the protected liquidation price, by the engine's
   *  own rule (null when there is no protected liquidation price to match) */
  marginForSameLiq: number | null;
};

export function night(asset: Asset = "SOL"): Night {
  const bars = barsOf(asset);
  const open = bars.findIndex((b) => b.t >= START);
  const price = bars[open].close;
  const sigma = { SOL: tape.sigma.SOL, BTC: tape.sigma.BTC };
  const venueAt = (px: number, ms: number): Venue =>
    mockVenue(
      { SOL: asset === "SOL" ? px : null, BTC: asset === "BTC" ? px : null },
      sigma,
      Math.floor(ms / 1000),
      false,
    );
  const v0 = venueAt(price, bars[open].t);
  const leverage = plainCap(v0.params[asset]);
  // The protection runs on the nearest expiry listed that evening, 12 hours away: the rule this page, the landing and the
  // film were made and approved with. (The ticket's default is the expiry that costs least per day, which
  // that evening is the weekly one: a different strike and cost. The evidence keeps the nearest expiry.)
  const ticket = { asset, side: "long" as const, notional: NOTIONAL, leverage, expiry: null, strike: null };
  const nearest = quote(ticket, EMPTY_ACCOUNT, v0)?.terms.find(
    (x) => x.series !== "demo-10m" && x.left > rollWindow(x.series),
  );
  const q = quote(nearest ? { ...ticket, expiry: nearest.expiry } : ticket, EMPTY_ACCOUNT, v0);
  const protection = q?.with ?? q?.best;
  if (!q || !protection) throw new Error("no protection listed for the 10 Oct 2025 open");

  // the two accounts as they stand right after the order: the fee and the protection's cost have left the deposit
  const perp = { asset, size: q.size, entry: q.entry, openedAt: bars[open].t, bareLiquidation: q.without.liquidation };
  const bareAccount: AccountState = {
    ...EMPTY_ACCOUNT,
    collateral: q.posted + q.buffer + q.spread,
    perps: { [asset]: perp },
  };
  const withLegs = (p: Protection): AccountState => ({
    ...bareAccount,
    legs: [{ market: p.market, qty: p.contracts, cost: p.cost, openedAt: bars[open].t }],
  });

  const healthAt = (account: AccountState, px: number, ms: number) => {
    const s = summarize(account, venueAt(px, ms));
    return s.maintenanceEquity - s.maintenance;
  };
  const run = (account: AccountState, levelAtOpen: number | null): Fate => {
    const fate: Fate = {
      liquidated: null,
      minHealth: Infinity,
      worst: open,
      atOpen: healthAt(account, price, bars[open].t),
      path: bars.map(() => null),
    };
    for (let i = open + 1; i < bars.length; i += 1) {
      const b = bars[i];
      // the worst moment of the minute for a long is its low
      const health = healthAt(account, b.low, b.t);
      fate.path[i] = health;
      if (health < fate.minHealth) {
        fate.minHealth = health;
        fate.worst = i;
      }
      if (health < 0 && !fate.liquidated) {
        // the keeper closes it where maintenance margin was crossed, or at the open of the minute if that is already past it
        const at = levelAtOpen === null ? b.low : Math.min(b.open, levelAtOpen);
        fate.liquidated = { i, price: Math.max(b.low, Math.min(at, b.high)) };
      }
    }
    return fate;
  };

  let low = { i: open, price: bars[open].low };
  for (let i = open; i < bars.length; i += 1) if (bars[i].low < low.price) low = { i, price: bars[i].low };

  // a stop at the strike the protection uses: it fires in the first minute whose low reaches it (a long's stop)
  const level = protection.market.strike;
  let stopAt: number | null = null;
  for (let i = open + 1; i < bars.length && stopAt === null; i += 1) if (bars[i].low <= level) stopAt = i;
  // the long with protection where the record ends: the same perp, and what its contracts count for then
  const end = bars.length - 1;
  const vEnd = venueAt(bars[end].close, bars[end].t);
  const bareEnd = summarize(bareAccount, vEnd);
  const legsEnd = summarize(withLegs(protection), vEnd).equity - bareEnd.equity;
  const pnlEnd = bareEnd.pnl[asset] ?? 0;
  // the collateral at which the long alone is liquidated where the protected one is (liquidation falls as collateral
  // rises: halve the interval until it is a hundredth of a cent wide)
  let marginForSameLiq: number | null = null;
  if (protection.liquidation !== null) {
    const liqAt = (c: number) => summarize({ ...bareAccount, collateral: c }, v0).liquidation[asset] ?? null;
    let lo = bareAccount.collateral;
    let hi = bareAccount.collateral + q.notional;
    for (let k = 0; k < 80 && hi - lo > 1e-4; k += 1) {
      const mid = (lo + hi) / 2;
      const l = liqAt(mid);
      if (l === null || l <= protection.liquidation) hi = mid;
      else lo = mid;
    }
    marginForSameLiq = q.posted + (hi - bareAccount.collateral);
  }

  return {
    asset,
    bars,
    open,
    price,
    leverage,
    sigma: sigma[asset],
    quote: q,
    protection,
    overCap: !q.with,
    bare: run(bareAccount, q.without.liquidation),
    covered: run(withLegs(protection), protection.liquidation),
    alternatives: q.options.map((p) => ({ protection: p, fate: run(withLegs(p), p.liquidation) })),
    low,
    // (it sells at its level, or at the minute's opening price if the price opened already past it, as a liquidation does)
    stop: (() => {
      const fill = stopAt === null ? level : Math.min(level, bars[stopAt].open);
      return { level, i: stopAt, fill, result: q.size * (fill - q.entry) };
    })(),
    heldEnd: { i: end, pnl: pnlEnd, legs: legsEnd, result: pnlEnd + legsEnd - protection.cost },
    marginForSameLiq,
  };
}

/** the first bar after the night's low, and after the long alone was liquidated, that closes back above that long's
 *  liquidation price (null: it was not liquidated, or the price did not come back within the record) */
export function backAbove(n: Night): number | null {
  const liq = n.bare.liquidated;
  const level = n.quote.without.liquidation;
  if (!liq || level === null) return null;
  for (let i = Math.max(liq.i + 1, n.low.i + 1); i < n.bars.length; i += 1) if (n.bars[i].close > level) return i;
  return null;
}
