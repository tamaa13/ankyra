// Pro's state as its pages read it. A module of its own so that the mock build, which does not load the devnet
// client (./proChain), starts from the same empty state.

import type { Asset } from "@/lib/engine/params";
import type { OutcomeMarket } from "@/lib/venue/sim";
import type { RawFill } from "./math";

/** one of the account's own resting orders */
export type MyOrder = {
  market: string;
  kind: "perp" | "outcome";
  asset: Asset;
  /** outcome markets: their terms */
  outcome?: OutcomeMarket;
  side: "bid" | "ask";
  price: number;
  size: number;
  orderId: number;
  clientOrderId: string;
  /** unix seconds; 0 = good till cancelled */
  expiresAt: number;
};
export type FundingPoint = { at: number; ratePpm: number; mid: number; oracle: number; sig: string };

export type ProState = {
  ready: boolean;
  owner: string | null;
  orders: MyOrder[];
  fills: Record<Asset, RawFill[]>;
  funding: Record<Asset, FundingPoint[]>;
  /** perp market units, from Config */
  units: Partial<Record<Asset, { tick: number; lotsPerUnit: number; perpMarket: string }>>;
  /** per open perp: funding and socialized loss it owes that the program has not yet taken from collateral (USDC; negative = it is owed) */
  owedNow: Partial<Record<Asset, number>>;
  /** per perp market: how many of its transactions have been read for fills (0 = not yet) */
  scanned: Record<Asset, number>;
  /** per perp market: the last funding rate (ppm per hour) and when it was cranked (unix s) */
  lastFunding: Partial<Record<Asset, { ratePpm: number; at: number }>>;
  error: string | null;
};

export const EMPTY_PRO: ProState = {
  ready: false,
  owner: null,
  orders: [],
  fills: { SOL: [], BTC: [] },
  funding: { SOL: [], BTC: [] },
  units: {},
  owedNow: {},
  lastFunding: {},
  scanned: { SOL: 0, BTC: 0 },
  error: null,
};
