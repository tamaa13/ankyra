// The landing's live example: one reference trade, priced by the trade ticket's own engine (lib/engine/quote) for an
// account with nothing in it yet, as a newcomer's is. The hero's sentence takes its daily cost from it and the table
// under the headline its two columns, so every figure there is one the ticket shows for the same order ($100 at 10x,
// Protect on, on SOL). Pure: the venue is passed in (the server builds it from the chain: lib/server/liveVenue).
import { EMPTY_ACCOUNT, type Venue } from "@/lib/client/types";
import type { Asset } from "@/lib/engine/params";
import { costPerDayMeans, quote, type Side } from "@/lib/engine/quote";

/** the reference trade: a $1,000 SOL long at 10x, the plain cap, so it can be priced both ways */
export const REFERENCE = { asset: "SOL" as Asset, side: "long" as Side, notional: 1000, leverage: 10 };

export type Reference = {
  /** unix ms: when it was priced */
  at: number;
  asset: Asset;
  side: Side;
  notional: number;
  leverage: number;
  /** what goes in the ticket's Amount field for it (notional / leverage) */
  amount: number;
  /** the oracle price it was priced at */
  price: number;
  without: { margin: number; liquidation: number | null; room: number | null };
  /** null: no protection on offer right now */
  protection: {
    margin: number;
    liquidation: number | null;
    room: number | null;
    contracts: number;
    /** the contract: pays $1 if `asset` is `side` `strike` at `expiry` (unix s) */
    strike: number;
    side: "above" | "below";
    expiry: number;
    /** what it costs in all, and a day (null for a contract shorter than a day, as the ticket shows it) */
    cost: number;
    perDay: number | null;
  } | null;
};

export function referenceOf(venue: Venue, at = Date.now()): Reference | null {
  const { asset, side, notional, leverage } = REFERENCE;
  const price = venue.price[asset];
  if (!price) return null;
  const q = quote({ asset, side, notional, leverage, expiry: null, strike: null }, EMPTY_ACCOUNT, venue);
  if (!q) return null;
  // (the ticket's pick: the protection that reaches its room target, or the cheapest when none is pre-selected)
  const w = q.with ?? q.best ?? null;
  return {
    at,
    asset,
    side,
    notional: q.notional,
    leverage,
    amount: notional / leverage,
    price,
    without: { margin: q.without.margin, liquidation: q.without.liquidation, room: q.without.room },
    protection:
      w && w.contracts > 0 && w.fillable
        ? {
            margin: w.margin,
            liquidation: w.liquidation,
            room: w.room,
            contracts: w.contracts,
            strike: w.market.strike,
            side: w.market.side,
            expiry: w.market.expiry,
            cost: w.cost,
            // (as the ticket: a day only for daily and weekly protection)
            perDay: costPerDayMeans(w.market.series) ? w.costPerDay * q.notional : null,
          }
        : null,
  };
}
