// The mock venue as the pages see it: prices from the price store, σ from the σ store, and the listing and books of
// ./sim.ts (the keeper's and market maker's own rules). Replaced by a read of the program's accounts on devnet.

import type { Venue } from "@/lib/client/types";
import { DEFAULT_MARGIN_PARAMS } from "@ankyra/shared";
import { ASSETS, LIQ_FEE, TAKER_FEE, type Asset } from "@/lib/engine/params";
import { EMPTY_BOOK, listedMarkets, outcomeBook, perpBook, type Book, type OutcomeMarket } from "./sim";

/** the ten-minute demo series is listed unless NEXT_PUBLIC_DEMO_MODE=0 (the keeper's DEMO_MODE=1 on devnet) */
const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE !== "0";

export function mockVenue(
  price: Record<Asset, number | null>,
  sigma: Record<Asset, number>,
  now: number,
  demo = DEMO_MODE,
): Venue {
  const markets = { SOL: [], BTC: [] } as Record<Asset, OutcomeMarket[]>;
  for (const a of ASSETS) {
    const px = price[a];
    if (px && px > 0) markets[a] = listedMarkets(a, px, sigma[a], now, demo);
  }
  const books = new Map<string, Book>();
  return {
    source: "mock",
    now,
    price,
    sigma,
    params: DEFAULT_MARGIN_PARAMS,
    fees: { taker: TAKER_FEE, liquidation: LIQ_FEE },
    markets,
    book(m) {
      const px = price[m.asset];
      if (!px || px <= 0) return EMPTY_BOOK;
      let b = books.get(m.id);
      if (!b) {
        b = outcomeBook(m, px, sigma[m.asset], now);
        books.set(m.id, b);
      }
      return b;
    },
    perpBook(asset) {
      const px = price[asset];
      return px && px > 0 ? perpBook(asset, px) : EMPTY_BOOK;
    },
    // (the mock charges no funding and has one trader: there is no rate and no open interest to show)
    perpStats: () => null,
  };
}
