// Pro mode's ticket and book math: pure functions, tested in math.test.ts. Every rule mirrors the program:
//   - a perp order's price must lie within ±2 × buffer of the oracle (SOL 5%, BTC 2.5%): the band;
//   - a RESTING perp order is backed by free CASH at (scenario range + buffer + band) of its notional
//     (SOL 15%, BTC 7.5%); protection credit does not count for it (program review 2, R2);
//   - a filled perp needs initial margin; without protection that is range + buffer (SOL 10%, BTC 5%);
//   - post-only is refused if it would cross the live book; reduce-only exists only for immediate orders;
//   - an order may carry expires_at: it is refused if it lands at or after that second, and a resting one cannot
//     fill after it.
// Market orders themselves are priced by the shared quote() the Simple ticket uses (lib/engine/quote.ts).

import type { MarginParams } from "@ankyra/shared";
import type { Book, Level } from "@/lib/venue/sim";
import { upCents } from "@/lib/engine/money";

export type Unit = "asset" | "usdc";
export type ProSide = "long" | "short";

/** the size in the asset, from what was typed in either unit */
export function sizeOf(amount: number, unit: Unit, price: number): number {
  if (!(amount > 0) || !(price > 0)) return 0;
  return unit === "asset" ? amount : amount / price;
}

/** a size rounded down to whole lots (the program trades whole lots) */
export const toLots = (size: number, lotsPerUnit: number) => Math.max(0, Math.floor(size * lotsPerUnit + 1e-9));

/** a limit price on the tick: a bid rounds down, an ask up (never more aggressive than what was typed) */
export function onTick(price: number, tick: number, side: ProSide): number {
  if (!(price > 0) || !(tick > 0)) return 0;
  const t = side === "long" ? Math.floor(price / tick + 1e-9) : Math.ceil(price / tick - 1e-9);
  return Number((t * tick).toFixed(10));
}

// ── the book ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type DepthRow = Level & { total: number; totalUsd: number; /** 0..1, for the depth bar */ share: number };
export type Depth = {
  bids: DepthRow[];
  asks: DepthRow[];
  spread: number | null;
  spreadBps: number | null;
  mid: number | null;
};

/** the top `rows` levels of each side with cumulative size and value, and the spread */
export function depthOf(book: Book, rows = 12): Depth {
  const run = (levels: readonly Level[]) => {
    let total = 0;
    let totalUsd = 0;
    return levels.slice(0, rows).map((l) => {
      total += l.size;
      totalUsd += l.size * l.price;
      return { ...l, total, totalUsd, share: 0 };
    });
  };
  const bids = run(book.bids);
  const asks = run(book.asks);
  const max = Math.max(bids.at(-1)?.total ?? 0, asks.at(-1)?.total ?? 0);
  for (const r of [...bids, ...asks]) r.share = max > 0 ? r.total / max : 0;
  const bb = book.bids[0]?.price;
  const ba = book.asks[0]?.price;
  const spread = bb != null && ba != null ? ba - bb : null;
  const mid = bb != null && ba != null ? (ba + bb) / 2 : null;
  return { bids, asks, spread, spreadBps: spread != null && mid ? (spread / mid) * 1e4 : null, mid };
}

/** what an immediate order of `size` takes from `levels` no further than `limit`: filled size, its value, and the worst level used */
export function walkTo(
  levels: readonly Level[],
  size: number,
  limit: number,
  side: ProSide,
): { filled: number; value: number; worst: number | null } {
  let left = size;
  let value = 0;
  let worst: number | null = null;
  for (const l of levels) {
    if (left <= 1e-12) break;
    const ok = side === "long" ? l.price <= limit + 1e-12 : l.price >= limit - 1e-12;
    if (!ok) break;
    const take = Math.min(left, l.size);
    value += take * l.price;
    left -= take;
    worst = l.price;
  }
  return { filled: size - left, value, worst };
}

// ── rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** the oracle band a perp price must lie in (±2 × buffer) */
export function band(oracle: number, p: MarginParams): [number, number] {
  const b = 2 * p.bufferFrac;
  return [oracle * (1 - b), oracle * (1 + b)];
}

/** the free cash a resting perp order needs, as a share of its notional: range + buffer + band */
export const restingRate = (p: MarginParams) => p.scenarioRange + p.bufferFrac + 2 * p.bufferFrac;
/** initial margin of a perp without protection, as a share of notional */
export const plainRate = (p: MarginParams) => p.scenarioRange + p.bufferFrac;

/** an order with protection may go past the plain limit; one without may not (the program's caps) */
export function leverageAllowed(
  leverage: number,
  plainCap: number,
  protectedCap: number,
  protectedOrder: boolean,
): boolean {
  return leverage <= (protectedOrder ? protectedCap : plainCap) + 1e-9;
}

// ── a limit order ───────────────────────────────────────────────────────────────────────────────────────────────────

export type LimitInput = {
  side: ProSide;
  /** in the asset */
  size: number;
  price: number;
  postOnly: boolean;
  oracle: number;
  book: Book;
  params: MarginParams;
  takerFee: number;
  /** free cash in the margin account (collateral less what resting orders and outcome bids already reserve) */
  freeCash: number;
  /** a share of the notional deposited on top, against a price move before the block (lib/engine/params BUFFER) */
  buffer: number;
};

export type LimitTicket = {
  notional: number;
  inBand: boolean;
  /** post-only and it would cross the live book */
  wouldCross: boolean;
  /** the part that fills at once (a plain limit crossing the book), and the part that rests */
  fills: number;
  rests: number;
  fee: number;
  /** cash the program will require: initial margin of the filled part + backing of the resting part + the fee */
  cashNeeded: number;
  deposit: number;
  /** the most leverage a fully resting order can carry: 1 / restingRate */
  maxRestingLeverage: number;
  reason: string | null;
};

export function limitTicket(i: LimitInput): LimitTicket {
  const notional = i.size * i.price;
  const [lo, hi] = band(i.oracle, i.params);
  const inBand = i.price >= lo - 1e-9 && i.price <= hi + 1e-9;
  const opposite = i.side === "long" ? i.book.asks : i.book.bids;
  const best = opposite[0]?.price;
  const crosses = best != null && (i.side === "long" ? i.price >= best : i.price <= best);
  const wouldCross = i.postOnly && crosses;
  const hit = crosses && !i.postOnly ? walkTo(opposite, i.size, i.price, i.side) : { filled: 0, value: 0, worst: null };
  const fills = hit.filled;
  const rests = Math.max(0, i.size - fills);
  const fee = hit.value * i.takerFee;
  // The program backs a resting perp order with free cash at the ORACLE price, not at the order's own price
  // (engine/risk.rs order_cash_required: lots x oracle x (range + buffer + band), rounded up): a bid under the oracle
  // needs more than its own price says (a 64.50 bid with the oracle at 67.0 deposits $14.92 at its own price against a
  // requirement of $15.01, and fails with InsufficientCollateral). The headroom for the
  // oracle moving before the block is taken on the larger of the two notionals.
  const cashNeeded = fills * i.price * plainRate(i.params) + rests * i.oracle * restingRate(i.params) + fee;
  const deposit =
    notional > 0 ? upCents(Math.max(0, cashNeeded + Math.max(notional, i.size * i.oracle) * i.buffer - i.freeCash)) : 0;
  let reason: string | null = null;
  if (!(i.size > 0)) reason = "Enter a size.";
  else if (!(i.price > 0)) reason = "Enter a price.";
  else if (!inBand)
    reason = `The program takes perp orders only within ${(2 * i.params.bufferFrac * 100).toFixed(1)}% of the oracle price.`;
  else if (wouldCross)
    reason =
      "Post-only would cross the book: it would trade at once, so the program refuses it. Move the price away from the other side.";
  return {
    notional,
    inBand,
    wouldCross,
    fills,
    rests,
    fee,
    cashNeeded,
    deposit,
    maxRestingLeverage: 1 / restingRate(i.params),
    reason,
  };
}

// ── expiry ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ExpiryChoice = "none" | "1m" | "5m" | "1h" | "1d";
const EXPIRY_SECONDS: Readonly<Record<Exclude<ExpiryChoice, "none">, number>> = {
  "1m": 60,
  "5m": 300,
  "1h": 3_600,
  "1d": 86_400,
};

/** expires_at (unix seconds) for a choice, or undefined for none. The program refuses an order landing at or after it. */
export function expiresAt(choice: ExpiryChoice, nowSec: number): number | undefined {
  return choice === "none" ? undefined : Math.floor(nowSec) + EXPIRY_SECONDS[choice];
}

// ── reduce-only ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** a reduce-only order closes up to the open position, on the opposite side; anything else is refused by the program */
export function reduceOnlySize(
  position: number,
  side: ProSide,
  wanted: number,
): { size: number; reason: string | null } {
  if (!position) return { size: 0, reason: "Reduce-only needs an open position." };
  const closes = position > 0 ? side === "short" : side === "long";
  if (!closes)
    return {
      size: 0,
      reason: `Reduce-only must be a ${position > 0 ? "sell" : "buy"}: it can only shrink the position.`,
    };
  return { size: Math.min(Math.abs(position), Math.max(0, wanted)), reason: null };
}

// ── trades from fill events ─────────────────────────────────────────────────────────────────────────────────────────

export type RawFill = {
  priceTicks: number;
  qtyLots: number;
  takerSide: number;
  at: number;
  sig: string;
  maker: string;
  taker: string;
};
export type Trade = {
  price: number;
  size: number;
  side: ProSide;
  at: number;
  sig: string;
  maker: string;
  taker: string;
};

/** Fill events (program units) as trades: the taker's side is the trade's side (0 = taker bought) */
export function tradesOf(fills: readonly RawFill[], tick: number, lotsPerUnit: number): Trade[] {
  return fills
    .map((f) => ({
      price: f.priceTicks * tick,
      size: f.qtyLots / lotsPerUnit,
      side: (f.takerSide === 0 ? "long" : "short") as ProSide,
      at: f.at,
      sig: f.sig,
      maker: f.maker,
      taker: f.taker,
    }))
    .sort((a, b) => b.at - a.at);
}
