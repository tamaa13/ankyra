/**
 * Reference scenario margin: a float mirror of the program's fixed-point engine
 * (program/programs/ankyra/src/math/margin.rs, `asset_risk`). The PROGRAM IS THE SOURCE
 * OF TRUTH. This mirror lets the web ticket show "without vs with protection" before
 * signing, and lets the keeper pre-filter liquidation candidates. Keep in step with the
 * program; the cross-check vectors (shared/vectors) exist for that.
 *
 * Per underlying, components are the perp and each outcome leg (YES and NO netted to one
 * signed quantity). Every component is monotone in S. Scenario points are a symmetric
 * 13-point grid over ±range plus K(1−δ), K(1+δ) for each leg strike strictly inside it,
 * sorted by price. For every interval between adjacent points, each component
 * contributes its WORSE endpoint:
 *   worst = min_i [ min(perp_i, perp_i+1) + (1 − h) Σ_legs min(leg_i, leg_i+1) ]
 * a true lower bound of ΔE over the whole range (no strike between grid points can buy
 * unearned credit).
 *   leg ΔE per contract at S = (v(S) − err) − (v(S0) + err)   (model error widened against the account)
 *   IM = buffer·N + max(worst_loss, floor·N)      N = |q|·S0; IM = 0 with no perp
 *   MM = IM / 2
 *   E  = C − locked + q·(S0 − entry) − funding + Σ credit
 *     credit (initial checks: orders, withdraw)  = |q_leg| · min(v0 − err, book bid of held side) · (1 − h)
 *     credit (maintenance: liquidation)          = |q_leg| · (v0 − err) · (1 − h)   (model only: the only
 *       bidder must not be able to pull its bids to make protected accounts liquidatable)
 *   liquidatable iff E_maintenance < MM
 * SOL: range 7.5%, buffer = floor = 2.5% → unprotected 10% IM (10x), minimum 5% (20x).
 * BTC: range 3.75%, buffer = floor = 1.25% → 20x / 40x.
 */
import type { Asset } from "./assets.ts";
import type { OutcomeSide } from "./fairValue.ts";
import { yesFairValue } from "./fairValue.ts";
import type { BookTop } from "./credit.ts";

export interface MarginParams {
  /** Scenario half-range as a fraction of spot (SOL 0.075, BTC 0.0375). */
  scenarioRange: number;
  /** Grid points (odd, includes 0). Program: grid_n = 13 (7 primary points + midpoints). */
  scenarioCount: number;
  /** Strike-adjacent offset δ (fraction). Program: 5 bps. */
  strikeEps: number;
  /** Buffer, fraction of perp notional. */
  bufferFrac: number;
  /** Floor on the worst loss, fraction of perp notional. Max leverage = 1 / (buffer + floor). */
  floorFrac: number;
  /** Outcome haircut h. */
  haircut: number;
  /** Model error per contract, widened against the account. Program: NCDF_ERR_E9 = 1e-5. */
  modelErr: number;
  /**
   * 'interval' (program): the interval bound above, with strike-adjacent points.
   * 'points': grid points only, no interval bound (DESIGN.md §4 as first written; gameable;
   *   kept only to demonstrate the gap).
   */
  scenarioMode: "points" | "interval";
}

/** Program constants per program/INTERFACE.md v0 §4. */
const COMMON = {
  scenarioCount: 13,
  strikeEps: 0.0005,
  haircut: 0.1,
  modelErr: 1e-5,
  scenarioMode: "interval",
} as const;

export const DEFAULT_MARGIN_PARAMS: Readonly<Record<Asset, MarginParams>> = {
  SOL: { ...COMMON, scenarioRange: 0.075, bufferFrac: 0.025, floorFrac: 0.025 },
  BTC: { ...COMMON, scenarioRange: 0.0375, bufferFrac: 0.0125, floorFrac: 0.0125 },
};

export interface OutcomeHolding {
  side: OutcomeSide;
  strike: number;
  /** Seconds to expiry. */
  tauSeconds: number;
  sigma: number;
  /** YES and NO are netted (YES + NO redeem for 1 USDC): the leg is yes − no. */
  yes: number;
  no: number;
  /** Book top for the min(book, model) credit rule. Omit to use the model only (previews). */
  top?: BookTop;
}

export interface Portfolio {
  /** USDC balance. */
  collateral: number;
  /** Cash reserved by resting outcome orders (excluded from equity). */
  locked?: number;
  /** Signed perp size in base units (SOL, BTC). */
  perpSize: number;
  perpEntry: number;
  /** Accrued funding owed (positive = owed by the user). */
  fundingOwed?: number;
  outcomes: OutcomeHolding[];
}

interface Leg {
  absQty: number;
  isYes: boolean;
  o: OutcomeHolding;
  v0: number;
}

function legsOf(p: Portfolio, spot: number): Leg[] {
  const out: Leg[] = [];
  for (const o of p.outcomes) {
    const q = o.yes - o.no;
    if (q === 0) continue;
    const isYes = q > 0;
    out.push({ absQty: Math.abs(q), isYes, o, v0: heldValue(o, isYes, spot) });
  }
  return out;
}

function heldValue(o: OutcomeHolding, isYes: boolean, s: number): number {
  const yes = yesFairValue({ spot: s, strike: o.strike, sigma: o.sigma, tauSeconds: o.tauSeconds, side: o.side });
  return isYes ? yes : 1 - yes;
}

function bookCap(leg: Leg): number | null {
  const t = leg.o.top;
  if (!t) return null; // model only
  if (leg.isYes) return t.bestYesBid ?? 0;
  return t.bestYesAsk === null ? 0 : 1 - t.bestYesAsk;
}

/**
 * Current outcome credit. 'initial': Σ |q| · min(v0 − err, book cap) · (1 − h).
 * 'maintenance': model only, Σ |q| · (v0 − err) · (1 − h).
 */
export function legsCredit(
  p: Portfolio,
  spot: number,
  params: MarginParams,
  mode: "initial" | "maintenance" = "initial",
): number {
  let c = 0;
  for (const leg of legsOf(p, spot)) {
    const vLo = Math.max(0, leg.v0 - params.modelErr);
    const cap = mode === "maintenance" ? null : bookCap(leg);
    c += leg.absQty * (cap === null ? vLo : Math.min(vLo, cap));
  }
  return c * (1 - params.haircut);
}

/** Equity at spot S: C + perp PnL − funding + current outcome credit. */
export function equity(p: Portfolio, spot: number, params: MarginParams): number {
  return (
    p.collateral -
    (p.locked ?? 0) +
    p.perpSize * (spot - p.perpEntry) -
    (p.fundingOwed ?? 0) +
    legsCredit(p, spot, params)
  );
}

/** Grid moves (fractions of S0). */
export function scenarioMoves(params: MarginParams): number[] {
  const n = params.scenarioCount;
  if (n < 3 || n % 2 === 0) throw new RangeError("scenarioCount must be odd and ≥ 3");
  const half = (n - 1) / 2;
  return Array.from({ length: n }, (_, i) => ((i - half) / half) * params.scenarioRange);
}

/** Sorted scenario prices: grid, plus strike-adjacent points in 'interval' mode. */
export function scenarioPrices(p: Portfolio, spot: number, params: MarginParams): number[] {
  const grid = scenarioMoves(params).map((m) => spot * (1 + m));
  if (params.scenarioMode === "points") return grid;
  const lo = grid[0]!;
  const hi = grid[grid.length - 1]!;
  const extra: number[] = [];
  for (const leg of legsOf(p, spot)) {
    for (const k of [leg.o.strike * (1 - params.strikeEps), leg.o.strike * (1 + params.strikeEps)])
      if (k > lo && k < hi) extra.push(k);
  }
  return [...grid, ...extra].sort((a, b) => a - b);
}

export interface MarginResult {
  /** Equity for initial checks (book-capped credit). */
  equity: number;
  /** Equity for the liquidation check (model-only credit). */
  maintenanceEquity: number;
  initialMargin: number;
  maintenanceMargin: number;
  /** Worst ΔE (≤ 0) and the move (fraction of S0) at the outer end of its interval. */
  worstLoss: number;
  worstMove: number;
  notional: number;
  legsCredit: number;
  /** notional / IM, or Infinity with no perp. */
  effectiveLeverage: number;
  liquidatable: boolean;
  freeCollateral: number;
  scenarios: number;
}

export function margin(p: Portfolio, spot: number, params: MarginParams): MarginResult {
  const credit = legsCredit(p, spot, params);
  const base = p.collateral - (p.locked ?? 0) + p.perpSize * (spot - p.perpEntry) - (p.fundingOwed ?? 0);
  const e = base + credit;
  const eM = base + legsCredit(p, spot, params, "maintenance");
  if (p.perpSize === 0) {
    // Outcome legs are fully paid: no IM without a perp (program behaviour).
    return {
      equity: e,
      maintenanceEquity: eM,
      initialMargin: 0,
      maintenanceMargin: 0,
      worstLoss: 0,
      worstMove: 0,
      notional: 0,
      legsCredit: credit,
      effectiveLeverage: Number.POSITIVE_INFINITY,
      liquidatable: false,
      freeCollateral: e,
      scenarios: 0,
    };
  }
  const legs = legsOf(p, spot);
  const keep = 1 - params.haircut;
  const prices = scenarioPrices(p, spot, params);
  const perp = prices.map((s) => p.perpSize * (s - spot));
  const legD = legs.map((leg) => {
    const v0Hi = Math.min(1, leg.v0 + params.modelErr);
    return prices.map((s) => leg.absQty * (Math.max(0, heldValue(leg.o, leg.isYes, s) - params.modelErr) - v0Hi));
  });
  let worst = 0;
  let worstAt = spot;
  if (params.scenarioMode === "points") {
    prices.forEach((s, i) => {
      const d = perp[i]! + keep * legD.reduce((acc, c) => acc + c[i]!, 0);
      if (d < worst) {
        worst = d;
        worstAt = s;
      }
    });
  } else {
    for (let i = 0; i + 1 < prices.length; i++) {
      const d = Math.min(perp[i]!, perp[i + 1]!) + keep * legD.reduce((acc, c) => acc + Math.min(c[i]!, c[i + 1]!), 0);
      if (d < worst) {
        worst = d;
        worstAt = Math.abs(prices[i]! - spot) > Math.abs(prices[i + 1]! - spot) ? prices[i]! : prices[i + 1]!;
      }
    }
  }
  const notional = Math.abs(p.perpSize) * spot;
  const im = params.bufferFrac * notional + Math.max(-worst, params.floorFrac * notional);
  const mm = im / 2;
  return {
    equity: e,
    maintenanceEquity: eM,
    initialMargin: im,
    maintenanceMargin: mm,
    worstLoss: worst,
    worstMove: worstAt / spot - 1,
    notional,
    legsCredit: credit,
    effectiveLeverage: notional / im,
    liquidatable: eM < mm,
    freeCollateral: e - im,
    scenarios: prices.length,
  };
}

/** Liquidation health at spot s (maintenance: model-only credit): E_maintenance − MM. */
function healthAt(p: Portfolio, s: number, params: MarginParams): number {
  const r = margin(p, s, params);
  return r.maintenanceEquity - r.maintenanceMargin;
}

/**
 * Spot at which the account first becomes liquidatable, moving against the perp from
 * `spot` (down for longs, up for shorts), holding time-to-expiry fixed. null = no perp, or
 * not liquidatable within [spot/20, spot·20]. Model-valued (see healthAt).
 */
export function liquidationPrice(p: Portfolio, spot: number, params: MarginParams): number | null {
  if (p.perpSize === 0) return null;
  const dir = p.perpSize > 0 ? -1 : 1;
  if (healthAt(p, spot, params) < 0) return spot;
  // Walk in 0.25% steps to bracket the first crossing, then bisect.
  let prev = spot;
  for (let i = 1; i <= 4000; i++) {
    const s = spot * (1 + dir * 0.0025 * i);
    if (s <= spot / 20 || s >= spot * 20) return null;
    if (healthAt(p, s, params) < 0) {
      let lo = prev;
      let hi = s;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2;
        if (healthAt(p, mid, params) < 0) hi = mid;
        else lo = mid;
      }
      return (lo + hi) / 2;
    }
    prev = s;
  }
  return null;
}
