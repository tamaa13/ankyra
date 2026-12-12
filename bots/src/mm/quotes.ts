/**
 * Pure quoting for the market maker. No I/O.
 *
 * Perps: ladder around the oracle price, spread widened by its confidence (if any), skewed against
 * inventory, one side switched off at the inventory limit.
 * Outcomes: ladder around the lognormal fair value: ask = max(v + edge, v·(1+k)), bid =
 * min(v − edge, v − k·(1−v)), edge scaled by σ and time to expiry through |Δ| (see
 * DEFAULT_OUTCOME_QUOTES), 1-tick floor, pulled entirely shortly before expiry.
 */
import { MM_ROLL_FACTOR, rollCloseTicks } from "../lib/rollPrice.ts";
import { SECONDS_PER_YEAR, yesDelta, yesFairValue } from "@ankyra/shared";
import type { FairValueInput, OutcomeSide } from "@ankyra/shared";
import type { QuoteOrder } from "../chain/engine.ts";

const EPS = 1e-9;

function decimals(tick: number): number {
  const s = tick.toString();
  return s.includes(".") ? s.split(".")[1]!.length : 0;
}
export function floorTo(x: number, tick: number): number {
  return Number((Math.floor(x / tick + EPS) * tick).toFixed(decimals(tick)));
}
export function ceilTo(x: number, tick: number): number {
  return Number((Math.ceil(x / tick - EPS) * tick).toFixed(decimals(tick)));
}

export interface PerpQuoteConfig {
  /** Size of each level, base units, best level first (levels = sizes.length, ≤ 4 so 8 orders fit one place_orders). */
  sizes: number[];
  /** Half-spread at level 0, in bps of the oracle price. */
  halfSpreadBps: number;
  /** Extra distance per level, bps. */
  levelSpacingBps: number;
  /** |inventory| at which the inventory-increasing side is switched off, base units. */
  maxInventory: number;
  /** Mid shift at max inventory, bps (long inventory shifts quotes down). */
  skewBps: number;
  /** Half-spread is at least confMult × the oracle's confidence (the push oracle reports 0). */
  confMult: number;
  tick: number;
  lot: number;
}

/**
 * Ticks and lots per program INTERFACE §1: SOL $0.001 / 0.001 SOL, BTC $0.10 / 0.0001 BTC.
 * Depth: a single ~$10k order per side fills within the 4 levels.
 *   SOL 25+35+40+50 = 150 SOL ≈ $10.8k @ $72, worst level 5 + 3×5 = 20 bps from the oracle
 *   BTC 0.03+0.04+0.05+0.06 = 0.18 BTC ≈ $10.7k @ $59.6k, worst level 3 + 3×4 = 15 bps from the oracle
 */
export const DEFAULT_PERP_QUOTES: Readonly<Record<"SOL" | "BTC", PerpQuoteConfig>> = {
  SOL: {
    sizes: [25, 35, 40, 50],
    halfSpreadBps: 5,
    levelSpacingBps: 5,
    maxInventory: 1500,
    skewBps: 20,
    confMult: 1.5,
    tick: 0.001,
    lot: 0.001,
  },
  BTC: {
    sizes: [0.03, 0.04, 0.05, 0.06],
    halfSpreadBps: 3,
    levelSpacingBps: 4,
    maxInventory: 2,
    skewBps: 12,
    confMult: 1.5,
    tick: 0.1,
    lot: 0.0001,
  },
};

export function perpQuotes(oracle: number, conf: number, inventory: number, cfg: PerpQuoteConfig): QuoteOrder[] {
  const u = Math.max(-1, Math.min(1, inventory / cfg.maxInventory));
  const mid = oracle * (1 - (u * cfg.skewBps) / 1e4);
  const half = Math.max((oracle * cfg.halfSpreadBps) / 1e4, cfg.confMult * conf);
  const spacing = (oracle * cfg.levelSpacingBps) / 1e4;
  // Shrink the side that grows |inventory| linearly to zero at the limit.
  const out: QuoteOrder[] = [];
  for (let i = 0; i < cfg.sizes.length; i++) {
    const size = cfg.sizes[i]!;
    const bidSize = floorTo(size * (u > 0 ? 1 - u : 1), cfg.lot);
    const askSize = floorTo(size * (u < 0 ? 1 + u : 1), cfg.lot);
    const bid = floorTo(mid - half - i * spacing, cfg.tick);
    const ask = ceilTo(mid + half + i * spacing, cfg.tick);
    if (bidSize > 0 && bid > 0) out.push({ side: "bid", price: bid, size: bidSize, clientId: 100 + i });
    if (askSize > 0) out.push({ side: "ask", price: ask, size: askSize, clientId: 200 + i });
  }
  return out;
}

export interface OutcomeQuoteConfig {
  /** Contracts per level, best level first (levels = sizes.length; ≤ 4 per side). */
  sizes: number[];
  /** Minimum absolute edge, probability units. */
  minEdge: number;
  /** k: relative edge on the cheap side (ask ≥ v·(1+k); bid ≤ v − k·(1−v), i.e. NO ask ≥ (1−v)·(1+k)). */
  relEdge: number;
  /** Edge in standard deviations of the contract's value move over `horizonSec` (|Δ|·S·σ·√h). */
  edgeSigmas: number;
  /** Horizon for the σ edge: one oracle update + requote (push oracle: one CoinGecko update a minute). */
  horizonSec: number;
  /** Extra edge per unit of oracle confidence: confMult·|Δ|·conf (the push oracle reports conf 0). */
  confMult: number;
  levelSpacing: number;
  /** |net YES| at which the inventory-increasing side is switched off, contracts. */
  maxInventory: number;
  /** Mid shift at max inventory, probability units. */
  skew: number;
  tick: number;
  minPrice: number;
  maxPrice: number;
  /** Pull all quotes this many seconds before expiry. */
  stopBeforeExpiry: number;
  /**
   * Cap on the half-spread (probability units): `far` while expiry is at least
   * `nearSec` away, widening linearly to `near` at `stopBeforeExpiry`. The σ edge alone grows
   * without bound near the strike close to expiry (delta → ∞), which showed 40–74¢ spreads.
   */
  maxHalfSpread: { far: number; near: number; nearSec: number };
}

/**
 * Outcome quoting rule, around the model value v:
 *   edge = minEdge + edgeSigmas·|Δ|·S·σ·√(horizon) + confMult·|Δ|·conf
 *   ask  = max(v + edge, v·(1 + k))            rounded UP to the tick, floor 1 tick ($0.01)
 *   bid  = min(v − edge, v − k·(1 − v))        rounded DOWN; no bid below 1 tick
 * |Δ| is large near the strike close to expiry and ~0 far from it, so deep out-of-the-money
 * contracts are asked at the 1-tick floor (the program's minimum price), not cents above model.
 * Depth: 150 + 250 + 400 = 800 contracts per side covers a ~$5k protected ticket.
 */
export const DEFAULT_OUTCOME_QUOTES: OutcomeQuoteConfig = {
  sizes: [150, 250, 400],
  minEdge: 0.005,
  relEdge: 0.05,
  edgeSigmas: 1.5,
  horizonSec: 45,
  confMult: 1,
  levelSpacing: 0.01,
  maxInventory: 5000,
  skew: 0.01,
  tick: 0.01,
  minPrice: 0.01,
  maxPrice: 0.99,
  stopBeforeExpiry: 120,
  maxHalfSpread: { far: 0.035, near: 0.065, nearSec: 600 },
};

export interface OutcomeQuoteInput {
  spot: number;
  /** Oracle confidence, USD (0 for the push oracle). */
  conf: number;
  strike: number;
  side: OutcomeSide;
  sigma: number;
  tauSeconds: number;
  /** Net YES held (yes − no). */
  inventory: number;
}

/** Half-spread cap at τ seconds to expiry (see OutcomeQuoteConfig.maxHalfSpread). */
export function maxHalfSpreadAt(tauSeconds: number, cfg: OutcomeQuoteConfig): number {
  const c = cfg.maxHalfSpread;
  if (tauSeconds >= c.nearSec) return c.far;
  const x = Math.max(0, Math.min(1, (c.nearSec - tauSeconds) / Math.max(1, c.nearSec - cfg.stopBeforeExpiry)));
  return c.far + x * (c.near - c.far);
}

/** The edge (probability units) of DEFAULT rule for one contract, capped (maxHalfSpread). */
export function outcomeEdge(q: OutcomeQuoteInput, cfg: OutcomeQuoteConfig): number {
  const fv = { spot: q.spot, strike: q.strike, sigma: q.sigma, tauSeconds: q.tauSeconds, side: q.side };
  const delta = Math.abs(yesDelta(fv));
  const sdMove = q.spot * q.sigma * Math.sqrt(cfg.horizonSec / SECONDS_PER_YEAR);
  const raw = cfg.minEdge + cfg.edgeSigmas * delta * sdMove + cfg.confMult * delta * q.conf;
  return Math.min(raw, maxHalfSpreadAt(q.tauSeconds, cfg));
}

export function outcomeQuotes(
  q: OutcomeQuoteInput,
  cfg: OutcomeQuoteConfig,
): { fair: number; edge: number; orders: QuoteOrder[] } {
  const fv = { spot: q.spot, strike: q.strike, sigma: q.sigma, tauSeconds: q.tauSeconds, side: q.side };
  const fair = yesFairValue(fv);
  const edge = outcomeEdge(q, cfg);
  if (q.tauSeconds <= cfg.stopBeforeExpiry) return { fair, edge, orders: [] };
  const u = Math.max(-1, Math.min(1, q.inventory / cfg.maxInventory));
  const mid = Math.min(1, Math.max(0, fair - u * cfg.skew));
  const cap = maxHalfSpreadAt(q.tauSeconds, cfg);
  // The relative edge protects the cheap side; it never widens past the cap.
  // Never through the model value, even when inventory skew moves the mid: a bid is strictly below
  // fair, an ask strictly above (the market maker must not pay 1¢ for a worthless contract).
  const ask0 = Math.max(Math.min(Math.max(mid + edge, mid * (1 + cfg.relEdge)), mid + cap), fair + 1e-9);
  const bid0 = Math.min(Math.max(Math.min(mid - edge, mid - cfg.relEdge * (1 - mid)), mid - cap), fair - 1e-9);
  const orders: QuoteOrder[] = [];
  for (let i = 0; i < cfg.sizes.length; i++) {
    const bidSize = Math.floor(cfg.sizes[i]! * (u > 0 ? 1 - u : 1));
    const askSize = Math.floor(cfg.sizes[i]! * (u < 0 ? 1 + u : 1));
    const bid = floorTo(bid0 - i * cfg.levelSpacing, cfg.tick);
    const ask = Math.max(cfg.minPrice, ceilTo(ask0 + i * cfg.levelSpacing, cfg.tick));
    if (bidSize > 0 && bid >= cfg.minPrice && bid <= cfg.maxPrice)
      orders.push({ side: "bid", price: bid, size: bidSize, clientId: 100 + i });
    if (askSize > 0 && ask <= cfg.maxPrice) orders.push({ side: "ask", price: ask, size: askSize, clientId: 200 + i });
  }
  // Far from the strike the expensive side falls outside 1..99¢. Quote it at the limit (one level)
  // rather than leaving it blank, but only if that limit is still on the right side of fair:
  // no YES bid when fair < 1¢ (it would pay 1¢ for less), no YES ask when fair > 99¢.
  // If our other side already sits at that limit (near-certain / near-worthless contract), it
  // moves one tick inward to make room: bid 98¢ / ask 99¢, or ask 2¢ / bid 1¢ (ask sum ≈ $1.01).
  const size0 = cfg.sizes[0]!;
  const r = (x: number) => Number(x.toFixed(6));
  if (!orders.some((o) => o.side === "ask") && u > -1 && cfg.maxPrice > fair) {
    for (const o of orders) if (o.side === "bid" && o.price >= cfg.maxPrice) o.price = r(cfg.maxPrice - cfg.tick);
    orders.push({ side: "ask", price: cfg.maxPrice, size: Math.floor(size0 * (u < 0 ? 1 + u : 1)), clientId: 200 });
  }
  if (!orders.some((o) => o.side === "bid") && u < 1 && cfg.minPrice < fair) {
    for (const o of orders) if (o.side === "ask" && o.price <= cfg.minPrice) o.price = r(cfg.minPrice + cfg.tick);
    orders.push({ side: "bid", price: cfg.minPrice, size: Math.floor(size0 * (u > 0 ? 1 - u : 1)), clientId: 100 });
  }
  // Merge levels that landed on the same price (the shift above can collide with level 1).
  const merged = new Map<string, QuoteOrder>();
  for (const o of orders) {
    if (o.size <= 0) continue;
    const k = `${o.side}:${o.price}`;
    const m = merged.get(k);
    if (m) m.size += o.size;
    else merged.set(k, { ...o });
  }
  return { fair, edge, orders: [...merged.values()] };
}

/** Same set of (side, price, size)? Used to skip requotes that would change nothing. */
export function sameQuotes(a: readonly QuoteOrder[], b: readonly QuoteOrder[]): boolean {
  if (a.length !== b.length) return false;
  const key = (o: QuoteOrder) => `${o.side}:${o.price}:${o.size}`;
  const sa = a.map(key).sort();
  const sb = b.map(key).sort();
  return sa.every((x, i) => x === sb[i]);
}

/**
 * Roll-close quotes: on an EXPIRING market with opted-in auto-roll
 * legs, rest a bid (for YES holders) / an ask (for NO holders, who buy YES back) for exactly the
 * opted-in size at MM_ROLL_FACTOR (94%) of model in held-side terms. The keeper closes at 92%
 * (KEEPER_CLOSE_FACTOR) and the program floor is 90% (M2), so a roll's close always fills.
 * Costs the MM at most ~6–10% of the leg's model value.
 */
export function rollCloseQuotes(fv: FairValueInput, yesContracts: number, noContracts: number): QuoteOrder[] {
  const out: QuoteOrder[] = [];
  if (yesContracts > 0)
    out.push({ side: "bid", price: rollCloseTicks(true, fv, MM_ROLL_FACTOR) / 100, size: yesContracts, clientId: 300 });
  if (noContracts > 0)
    out.push({ side: "ask", price: rollCloseTicks(false, fv, MM_ROLL_FACTOR) / 100, size: noContracts, clientId: 301 });
  return out;
}

/**
 * Buy-back of protection the MM is short: a bid at >= 90% of model
 * value for up to the MM's short size, so a user closing a protected position sells all of it at a
 * fair price (before: the cap put the bid at mid - 3.5c, which floors at 1c on cheap protection,
 * and only 150 deep: a close sold 150 of 396 contracts at 1c that had cost 5-6c). Never above model value: when
 * no 1c tick lies in [0.9 v, v] (v under ~1.1c) the highest tick at or under v is bid, and none
 * when v is under 1c.
 */
export const MM_BUYBACK_FACTOR = 0.9;
export function buyBackQuote(
  fv: FairValueInput,
  shortContracts: number,
  factor = MM_BUYBACK_FACTOR,
): QuoteOrder | null {
  if (!(shortContracts > 0)) return null;
  const v = yesFairValue(fv);
  const hi = Math.min(99, Math.floor(v * 100 + 1e-9));
  const lo = Math.max(1, Math.ceil(factor * v * 100 - 1e-9));
  const t = lo <= hi ? lo : hi;
  if (t < 1) return null;
  return { side: "bid", price: t / 100, size: shortContracts, clientId: 302 };
}

/** Add the buy-back bid: at most 4 bids, best prices kept (roll-close and buy-back first). */
export function withBuyBack(orders: QuoteOrder[], bb: QuoteOrder | null): QuoteOrder[] {
  if (!bb) return orders;
  const asks = orders.filter((o) => o.side === "ask" && o.price > bb.price);
  const special = orders.filter((o) => o.side === "bid" && (o.clientId === 300 || o.clientId === 301));
  const normal = orders
    .filter((o) => o.side === "bid" && o.clientId !== 300 && o.clientId !== 301 && o.price !== bb.price)
    .sort((x, y) => y.price - x.price);
  return [...normal.slice(0, Math.max(0, 4 - 1 - special.length)), ...asks, ...special, bb];
}

/** Add roll-close quotes to a quote set without crossing our own other side. */
export function withRollClose(orders: QuoteOrder[], roll: QuoteOrder[]): QuoteOrder[] {
  if (!roll.length) return orders;
  const rb = roll.find((o) => o.side === "bid")?.price;
  const ra = roll.find((o) => o.side === "ask")?.price;
  const kept = orders.filter(
    (o) =>
      !(o.side === "ask" && rb !== undefined && o.price <= rb) &&
      !(o.side === "bid" && ra !== undefined && o.price >= ra),
  );
  const capped = (side: "bid" | "ask") => kept.filter((o) => o.side === side).slice(0, 3); // ≤ 4 per side in one place_orders
  return [...capped("bid"), ...capped("ask"), ...roll];
}
