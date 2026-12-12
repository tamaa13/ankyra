// Reading an account: its portfolio per asset as the engine sees it, and the account-wide totals. Pure functions over
// the shared engine (@ankyra/shared); used by the pages, the ticket and the mock alike.

import { liquidationPrice, margin, type MarginResult, type Portfolio } from "@ankyra/shared";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { topOf } from "@/lib/venue/sim";
import type { AccountState, Leg, PerpPosition, Venue } from "./types";

/** one asset's slice of an account, as the engine's Portfolio. `collateral` is whatever backs it. */
export function portfolioOf(
  perp: PerpPosition | undefined,
  legs: readonly Leg[],
  asset: Asset,
  v: Venue,
  collateral = 0,
): Portfolio {
  return {
    collateral,
    perpSize: perp?.size ?? 0,
    perpEntry: perp?.entry ?? 0,
    outcomes: legs
      .filter((l) => l.market.asset === asset && l.qty !== 0)
      .map((l) => ({
        side: l.market.side,
        strike: l.market.strike,
        tauSeconds: Math.max(0, l.market.expiry - v.now),
        sigma: v.sigma[asset],
        yes: Math.max(l.qty, 0),
        no: Math.max(-l.qty, 0),
        // equity counts a leg at min(model, the book's bid for the held side): program/INTERFACE.md §4
        top: topOf(v.book(l.market)),
      })),
  };
}

export type Summary = {
  /** collateral + unrealized perp result + what the legs count for when opening or withdrawing: min(model, book bid) */
  equity: number;
  /** the same with legs at their model value alone: what the liquidation check uses, so that a market maker pulling
   *  its bids cannot make a protected account liquidatable (@ankyra/shared, margin.ts) */
  maintenanceEquity: number;
  /** initial margin the open perps require */
  marginUsed: number;
  maintenance: number;
  /** equity − margin used */
  free: number;
  /** what can go back to the wallet now */
  withdrawable: number;
  /** per asset: where its perp is liquidated, holding the other market still. null: nowhere in range. */
  liquidation: Partial<Record<Asset, number | null>>;
  /** per asset: unrealized perp result */
  pnl: Partial<Record<Asset, number>>;
  perAsset: Partial<Record<Asset, MarginResult>>;
  /** per asset: its part of maintenance equity (perp result + legs at model value) */
  modelEquity: Partial<Record<Asset, number>>;
};

export function summarize(a: AccountState, v: Venue): Summary {
  const perAsset: Summary["perAsset"] = {};
  const pnl: Summary["pnl"] = {};
  let equity = a.collateral;
  let maintenanceEquity = a.collateral;
  const model: Partial<Record<Asset, number>> = {};
  let marginUsed = 0;
  let maintenance = 0;
  for (const asset of ASSETS) {
    const px = v.price[asset];
    if (!px || px <= 0) continue;
    const perp = a.perps[asset];
    if (!perp && !a.legs.some((l) => l.market.asset === asset)) continue;
    const pf = portfolioOf(perp, a.legs, asset, v);
    const r = margin(pf, px, v.params[asset]);
    perAsset[asset] = r;
    equity += r.equity;
    // (model only = the same portfolio with no book tops; holds for either version of the shared engine)
    model[asset] = margin(
      { ...pf, outcomes: pf.outcomes.map((o) => ({ ...o, top: undefined })) },
      px,
      v.params[asset],
    ).equity;
    maintenanceEquity += model[asset]!;
    marginUsed += r.initialMargin;
    maintenance += r.maintenanceMargin;
    if (perp) pnl[asset] = perp.size * (px - perp.entry);
  }
  const liquidation: Summary["liquidation"] = {};
  for (const asset of ASSETS) {
    const px = v.price[asset];
    const perp = a.perps[asset];
    if (!px || !perp) continue;
    // the rest of the account (the other market's equity above its maintenance margin) backs this perp too
    let rest = a.collateral;
    for (const other of ASSETS)
      if (other !== asset && perAsset[other]) rest += model[other]! - perAsset[other]!.maintenanceMargin;
    liquidation[asset] = liquidationPrice(portfolioOf(perp, a.legs, asset, v, rest), px, v.params[asset]);
  }
  const free = equity - marginUsed;
  return {
    equity,
    maintenanceEquity,
    marginUsed,
    maintenance,
    free,
    withdrawable: Math.max(0, Math.min(a.collateral, free)),
    liquidation,
    pnl,
    perAsset,
    modelEquity: model,
  };
}

/** the side of an outcome market that protects a perp: a long is hurt below, a short above */
/** What the chain itself says about the venue's upkeep (no server of ours is asked): see health(). */
export type Health = {
  /** assets whose perp book has no quote on one side right now */
  liquidityPaused: Asset[];
  /** unix seconds since when the keeper's work has been late (funding not cranked, or a market not settled), or null */
  keeperDelayedSince: number | null;
  /** assets whose oracle price is older than the program accepts (Config max_oracle_age_sec): since = that price's
   *  publish time, maxAge = the bound, both in seconds */
  oracleLate: { asset: Asset; since: number; maxAge: number }[];
};
/** an asset's oracle as last read, with the program's age bound for it */
export type OracleAge = { asset: Asset; publishTime: number; maxAge: number };

/**
 * Upkeep signals, read from accounts only:
 *   liquidity paused   a perp book with no bid or no ask (an order may not fill)
 *   keeper delayed     what the keeper has actually missed. Funding is cranked every hour: late three minutes after
 *                      it was due. A market is settled with the first oracle price published at or after its time,
 *                      and the oracle is pushed every minute or two (as often as CoinGecko updates its price), so
 *                      up to two minutes after the time is the ordinary case and none of the keeper's doing. A settlement is late only once such a price
 *                      has been there for 120 s (`settleableSince`: when this browser first saw the oracle's price
 *                      at or past the market's time), the program's own line for a late settlement, and the market
 *                      is still not settled. Until a price exists the keeper has missed nothing. (A shorter bound,
 *                      a minute after the time or 45 s after the price, would call most 10-minute expiries late:
 *                      the keeper's tick and this page's 30 s read of the books it does not hold come on top.)
 *   oracle late        an oracle price older than the program's bound for it (max_oracle_age_sec). The program then
 *                      refuses anything that reads that price: an order on the asset, and the margin check of an
 *                      account that holds it. It is the pusher's to fix, not the keeper's.
 * Nothing here blocks anything: deposits, closes and withdrawals do not depend on the keeper or the market maker.
 */
const SETTLE_GRACE_SEC = 120;
export function health(
  perps: readonly { asset: Asset; bids: number; asks: number; lastFundingTs: number }[],
  outcomes: readonly { expiry: number; active: boolean; settleableSince?: number | null }[],
  nowSec: number,
  oracles: readonly OracleAge[] = [],
): Health {
  const liquidityPaused = perps.filter((p) => p.bids === 0 || p.asks === 0).map((p) => p.asset);
  const late: number[] = [];
  for (const p of perps)
    if (p.lastFundingTs > 0 && nowSec > p.lastFundingTs + 3600 + 180) late.push(p.lastFundingTs + 3600);
  for (const o of outcomes)
    if (o.active && o.settleableSince != null && nowSec > o.settleableSince + SETTLE_GRACE_SEC) late.push(o.expiry);
  // (the program's own test, publish_time + max_age >= now, so late is strictly past the bound)
  const oracleLate = oracles
    .filter((o) => o.publishTime > 0 && nowSec > o.publishTime + o.maxAge)
    .map((o) => ({ asset: o.asset, since: o.publishTime, maxAge: o.maxAge }));
  return { liquidityPaused, keeperDelayedSince: late.length ? Math.min(...late) : null, oracleLate };
}

/**
 * Where a held outcome position stands around its expiry: still running, past its time and waiting for the oracle
 * price to settle it, or settled (with the price, how long after the expiry it was published, and what it pays).
 * "Above K" pays if the price is above K, "below K" if it is below; at exactly K neither does.
 */
export function settleState(
  l: Leg,
  nowSec: number,
  price: (x: number) => string,
  money: (x: number) => string,
): { state: "open" | "settling" | "settled"; text: string } {
  if (l.settled) {
    const yes = l.market.side === "above" ? l.settled.price > l.market.strike : l.settled.price < l.market.strike;
    const won = l.qty > 0 ? yes : !yes && l.settled.price !== l.market.strike;
    const lag = Math.max(0, Math.round(l.settled.lag));
    return {
      state: "settled",
      text: `Settled at ${price(l.settled.price)}, a price published ${lag} s after the expiry${l.settled.late ? " (late: over 120 s)" : ""}. ${won ? `You were right: ${money(Math.abs(l.qty))} is being paid.` : "It went the other way: nothing is paid."}`,
    };
  }
  if (l.market.expiry <= nowSec)
    return { state: "settling", text: "Settling: waiting for the oracle price at the expiry." };
  return { state: "open", text: "" };
}

/** Why a renewal did not happen, and what comes next. The keeper tries again every tick until five minutes before the end. */
export function skippedLine(
  sk: NonNullable<Leg["skipped"]>,
  expiry: number,
  nowSec: number,
  money: (x: number) => string,
  clockOf: (ms: number) => string,
): string {
  const why =
    sk.reason === 1
      ? `Protection did not renew: it would cost ${money(sk.est)}, above your cap of ${money(sk.cap)}.`
      : sk.reason === 2
        ? "Protection did not renew: nobody was selling the next one at a fair price."
        : `Protection did not renew: not enough free collateral (${money(sk.est)} needed).`;
  const until = expiry - 300;
  return nowSec < until
    ? `${why} Trying again until ${clockOf(until * 1000)}.`
    : `${why} It ends at ${clockOf(expiry * 1000)} as it is.`;
}

/** where `asset`'s perp would be liquidated without its protection: the account with that asset's contracts left out */
export function bareLiquidation(a: AccountState, v: Venue, asset: Asset): number | null {
  if (!v.price[asset] || !a.perps[asset]) return null;
  return summarize({ ...a, legs: a.legs.filter((l) => l.market.asset !== asset) }, v).liquidation[asset] ?? null;
}

export const protectiveSide = (side: "long" | "short") => (side === "long" ? "below" : "above") as "below" | "above";

/**
 * What an outcome purchase brings from the wallet. The program takes the price in cash from the margin account and
 * then requires that cash to be zero or more: the value of contracts already held does not count, and with a perp
 * open the account's free margin has to cover it too. Both are in `withdrawable` (the smaller of cash and free
 * margin). The order can cost up to its limit price on every contract, so that is what is covered; whatever it costs
 * less stays in the account.
 */
export function outcomeDeposit(withdrawable: number, contracts: number, limit: number): number {
  return Math.max(0, Math.ceil((contracts * limit - Math.max(0, withdrawable)) * 100 - 1e-9) / 100);
}

/** legs that protect the perp on `asset`: YES on the side that hurts it, in a Protect series */
export function protectionOf(a: AccountState, asset: Asset): Leg[] {
  const p = a.perps[asset];
  if (!p) return [];
  const side = protectiveSide(p.size > 0 ? "long" : "short");
  return a.legs.filter(
    (l) => l.market.asset === asset && l.qty > 0 && l.market.side === side && l.market.series !== "predict-hourly",
  );
}
