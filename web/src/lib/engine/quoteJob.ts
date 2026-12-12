// A ticket's quote priced off the page's thread.
//
// Pricing a ticket (./quote.ts) is about a thousand runs of the margin engine: some 20 ms on a fast laptop, four
// times that on a phone. The Trade page prices again every time the venue changes, which is every second (the clock)
// and at every read of the chain. Done on the page's own thread, that is a frame of 70 ms and more once a second on
// a slow device, whatever else the page is doing (measured on a production build with the CPU slowed four
// times: a long task of 77 ms every second). So the refresh is priced in a worker (./quote.worker.ts), and the page
// keeps its frames.
//
// A venue has functions (the book of a market), which do not cross to a worker. This file turns the part of a venue
// one ticket reads into plain data and back. quoteJob.test.ts holds it to the rule that matters: a quote priced from
// the snapshot is the quote priced from the venue, to the last digit.

import type { AccountState, Venue } from "@/lib/client/types";
import { EMPTY_BOOK, type Book, type OutcomeMarket } from "@/lib/venue/sim";
import type { Asset } from "./params";
import type { Quote, TicketInput } from "./quote";

export type VenueSnapshot = Pick<Venue, "source" | "now" | "price" | "sigma" | "params" | "fees" | "markets"> & {
  /** by market id: the ticket's asset's markets and the markets the account holds */
  books: Record<string, Book>;
  /** the ticket's asset only */
  perpBooks: Partial<Record<Asset, Book>>;
};
export type QuoteJob = { seq: number; key: string; input: TicketInput; account: AccountState; venue: VenueSnapshot };
export type QuoteAnswer = { seq: number; key: string; q: Quote | null; failed?: string };

/** what is on the ticket, as one string: a quote belongs to the ticket it was priced for */
export const inputKey = (t: TicketInput): string =>
  `${t.asset}|${t.side}|${t.notional}|${t.leverage}|${t.expiry}|${t.strike}`;

/** the part of a venue that pricing a ticket on `asset` for this account reads, as plain data */
export function snapshotVenue(v: Venue, asset: Asset, account: AccountState): VenueSnapshot {
  const books: Record<string, Book> = {};
  const keep = (m: OutcomeMarket) => {
    if (!(m.id in books)) books[m.id] = v.book(m);
  };
  for (const m of v.markets[asset]) keep(m);
  // (the account's other positions count toward its margin, whichever asset they are on)
  for (const l of account.legs) keep(l.market);
  const none: OutcomeMarket[] = [];
  return {
    source: v.source,
    now: v.now,
    price: v.price,
    sigma: v.sigma,
    params: v.params,
    fees: v.fees,
    markets: { SOL: asset === "SOL" ? v.markets.SOL : none, BTC: asset === "BTC" ? v.markets.BTC : none },
    books,
    perpBooks: { [asset]: v.perpBook(asset) },
  };
}

/** a venue again, for the pricing to read */
export function venueOf(s: VenueSnapshot): Venue {
  return {
    source: s.source,
    now: s.now,
    price: s.price,
    sigma: s.sigma,
    params: s.params,
    fees: s.fees,
    markets: s.markets,
    book: (m) => s.books[m.id] ?? EMPTY_BOOK,
    perpBook: (a) => s.perpBooks[a] ?? EMPTY_BOOK,
    perpStats: () => null,
  };
}

/** the account as the pricing needs it: without its history, which it does not read */
export const accountForJob = (a: AccountState): AccountState => (a.events.length ? { ...a, events: [] } : a);
