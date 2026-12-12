// What closing a position will do, said before it is sent, and what it did, said after:
//   the perp       sold to the best bids (a long) or bought back from the best asks (a short), reduce-only
//   its protection sold back to whoever is bidding for it, at any price down to 1¢ (the close's own order); what
//                  nobody buys stays in the account, under Contracts, and still pays if the price ends past its strike;
//                  its auto-renew stops either way
//   the cash       stays in the margin account. Nothing is withdrawn by the close; taking it out is its own step.
// Pure: the confirmation and the result are written from this, in Simple and in Portfolio alike.

import { take } from "@/lib/venue/sim";
import type { Asset } from "@/lib/engine/params";
import { price as fmtPrice, size as fmtSize, usd, when } from "@/lib/format";
import type { AccountState, Leg, Venue } from "./types";
import { protectionOf } from "./view";

export type CloseLeg = { leg: Leg; qty: number; sellable: number; proceeds: number; renews: boolean };
export type ClosePlan = { asset: Asset; long: boolean; size: number; price: number | null; legs: CloseLeg[] };

/** what closing `asset` would do now (null: there is no position) */
export function closePlan(account: AccountState, venue: Venue, asset: Asset): ClosePlan | null {
  const p = account.perps[asset];
  if (!p) return null;
  const legs = protectionOf(account, asset).map((leg): CloseLeg => {
    const qty = Math.abs(leg.qty);
    const bids = venue.book(leg.market).bids.filter((b) => b.price >= 0.01 - 1e-9);
    const fill = take(bids, qty);
    return {
      leg,
      qty,
      sellable: Math.min(qty, Math.round(fill.filled)),
      proceeds: fill.cost,
      renews: (leg.roll ?? 0) > 0,
    };
  });
  return { asset, long: p.size > 0, size: Math.abs(p.size), price: venue.price[asset], legs };
}

const name = (l: Leg) =>
  `${l.market.asset} ${l.market.side} ${fmtPrice(l.market.asset, l.market.strike)} at ${when(l.market.expiry * 1000)}`;
const cond = (l: Leg) =>
  `if ${l.market.asset} is ${l.market.side} ${fmtPrice(l.market.asset, l.market.strike)} at ${when(l.market.expiry * 1000)}`;

/** the confirmation: one sentence for the position, one per protection leg, one for the cash */
export function closeLines(p: ClosePlan): string[] {
  const out = [
    p.long
      ? `Sells ${fmtSize(p.asset, p.size)} ${p.asset} to the best bids on the book${p.price ? ` (${p.asset} is ${fmtPrice(p.asset, p.price)} now)` : ""}.`
      : `Buys back ${fmtSize(p.asset, p.size)} ${p.asset} from the best offers on the book${p.price ? ` (${p.asset} is ${fmtPrice(p.asset, p.price)} now)` : ""}.`,
  ];
  for (const l of p.legs) {
    const stop = l.renews ? " Its auto-renew stops." : "";
    const kept = l.qty - l.sellable;
    if (l.sellable >= l.qty)
      out.push(
        `Sells its protection back: ${l.qty} contracts of ${name(l.leg)}, about ${usd(l.proceeds, true)} at today's bids.${stop}`,
      );
    else if (l.sellable > 0)
      out.push(
        `Sells ${l.sellable} of its ${l.qty} protection contracts (${name(l.leg)}) at today's bids, about ${usd(l.proceeds, true)}. The other ${kept} stay under Contracts and still pay ${usd(kept)} ${cond(l.leg)}.${stop}`,
      );
    else
      out.push(
        `Keeps its ${l.qty} protection contracts (${name(l.leg)}) under Contracts: nobody is buying them right now. They still pay ${usd(l.qty)} ${cond(l.leg)}.${stop}`,
      );
  }
  out.push("Nothing is withdrawn: the cash stays in your margin account, to take out or to use for your next order.");
  return out;
}

/** the result, once the close has landed: what became of the protection (`after`: the account's legs now) */
export function closedText(p: ClosePlan, after: readonly Leg[]): string {
  const head = `${p.asset} ${p.long ? "long" : "short"} closed`;
  if (!p.legs.length) return `${head}.`;
  const left = p.legs.map((l) => ({
    qty: l.qty,
    kept: Math.min(l.qty, Math.abs(after.find((x) => x.market.id === l.leg.market.id)?.qty ?? 0)),
  }));
  const qty = left.reduce((t, l) => t + l.qty, 0);
  const kept = left.reduce((t, l) => t + l.kept, 0);
  if (kept === 0) return `${head}, and its protection sold back.`;
  if (kept >= qty)
    return `${head}. Its ${qty} protection contracts are kept, under Contracts: nobody was buying them back.`;
  return `${head}. Sold ${qty - kept} of ${qty} protection contracts; ${kept} kept, under Contracts.`;
}
