// What the app needs to know about each market that is not margin math: names, display precision, lot sizes, and the
// leverage caps the margin parameters imply. The margin parameters themselves come from @ankyra/shared
// (DEFAULT_MARGIN_PARAMS, program/INTERFACE.md §4) until they are read from the program's Config account.

import { DEFAULT_MARGIN_PARAMS, type Asset, type MarginParams } from "@ankyra/shared";
import { upCents } from "./money";

export type { Asset };
export const ASSETS: readonly Asset[] = ["SOL", "BTC"];

export type AssetInfo = {
  asset: Asset;
  name: string;
  priceDecimals: number;
  sizeDecimals: number;
  /** perp lot in base units (program/INTERFACE.md §1) */
  lot: number;
};

export const ASSET_INFO: Readonly<Record<Asset, AssetInfo>> = {
  SOL: { asset: "SOL", name: "Solana", priceDecimals: 2, sizeDecimals: 3, lot: 0.001 },
  BTC: { asset: "BTC", name: "Bitcoin", priceDecimals: 0, sizeDecimals: 4, lot: 0.0001 },
};

const round = (x: number) => Math.round(x * 1e6) / 1e6;
/** the most leverage a perp gets on its own: 1 / (buffer + scenario range). SOL 10x, BTC 20x. */
export const plainCap = (p: MarginParams) => round(1 / (p.bufferFrac + p.scenarioRange));
/** the most it gets with protection: 1 / (buffer + floor). SOL 20x, BTC 40x. */
export const protectedCap = (p: MarginParams) => round(1 / (p.bufferFrac + p.floorFrac));

export const marginParams = (asset: Asset): MarginParams => DEFAULT_MARGIN_PARAMS[asset];

/**
 * σ per asset until it is read from the program's Config (the keeper's vol service posts it there): that service's
 * estimate on 2 Dec 2026, 30-day realized vol of hourly closes (bots/README.md, "vol"). /api/sigma recomputes it
 * the same way every hour; these values stand in only if that route cannot reach its source.
 */
export const FALLBACK_SIGMA: Readonly<Record<Asset, number>> = { SOL: 0.737, BTC: 0.582 };

/** perp taker fee, as a share of notional (program Config `taker_fee_bps`, proposal 5) */
export const TAKER_FEE = 0.0005;
/** liquidation fee, as a share of the liquidated notional (program Config `liq_fee_bps`, proposal 100) */
export const LIQ_FEE = 0.01;
/**
 * Extra collateral the ticket deposits with every order, as a share of the position: the margin check runs on the
 * oracle price in the block, a few seconds after the preview, and at full leverage any move against the order would
 * fail it. The buffer stays in the margin account, free, and comes back when the position is closed.
 */
export const BUFFER = 0.005;
/** the ticket only pre-selects protection that costs at most this share of the position per day; dearer has to be picked by hand */
export const COST_CAP = 0.01;
/** what switching auto-renew on sets as the most one renewal may spend: three times what the protection cost, at least $5
 *  (up to the cent with money's tolerance: 96 contracts at $0.10 cost 9.600000000000001 in floats, three times that is
 *  $28.80, not $28.81) */
export const rollCeiling = (cost: number) => Math.max(5, upCents(cost * 3));
/** a sub-account holds at most this many outcome positions (program UserAccount.legs) */
export const MAX_LEGS = 8;

export const DAY_S = 86_400;
