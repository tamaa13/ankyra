import { normCdf } from "./normal.ts";

/**
 * Lognormal digital ("outcome contract") fair value, DESIGN.md §4.
 *
 *   YES "above K":  v = N(d)
 *   YES "below K":  v = N(-d)
 *   d = [ln(S/K) - σ²τ/2] / (σ√τ)      (zero rates, τ in years)
 *   NO = 1 - v
 *   τ → 0 (or σ → 0): intrinsic value.
 *
 * Settlement convention used here (must match the program's settle_binary):
 *   "above K" pays 1 iff S_T > K;  "below K" pays 1 iff S_T < K.
 *   At S_T == K both pay 0.
 */

export type OutcomeSide = "above" | "below";

/** Crypto trades 24/7, so a year is 365 calendar days. */
export const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;

/** Below this σ√τ the model collapses to intrinsic (avoids 0/0 near expiry). */
export const MIN_SIGMA_SQRT_TAU = 1e-9;

export function yearFraction(seconds: number): number {
  return seconds / SECONDS_PER_YEAR;
}

export interface FairValueInput {
  /** Oracle spot, USD. */
  spot: number;
  /** Strike, USD. */
  strike: number;
  /** Annualized volatility, e.g. 0.65 for 65%. */
  sigma: number;
  /** Seconds until expiry T. Zero or negative means expired. */
  tauSeconds: number;
  side: OutcomeSide;
}

function assertInputs(spot: number, strike: number, sigma: number): void {
  if (!(spot > 0) || !Number.isFinite(spot)) throw new RangeError(`spot must be a positive finite number, got ${spot}`);
  if (!(strike > 0) || !Number.isFinite(strike))
    throw new RangeError(`strike must be a positive finite number, got ${strike}`);
  if (!(sigma >= 0) || !Number.isFinite(sigma))
    throw new RangeError(`sigma must be a non-negative finite number, got ${sigma}`);
}

/** Payoff at expiry of one YES contract (0 or 1). */
export function intrinsicValue(spot: number, strike: number, side: OutcomeSide): number {
  if (side === "above") return spot > strike ? 1 : 0;
  return spot < strike ? 1 : 0;
}

/** The `d` term of DESIGN.md §4. Returns ±Infinity when σ√τ is ~0. */
export function dTerm(spot: number, strike: number, sigma: number, tauYears: number): number {
  const sst = sigma * Math.sqrt(Math.max(tauYears, 0));
  const lnMoneyness = Math.log(spot / strike);
  if (sst < MIN_SIGMA_SQRT_TAU) {
    if (lnMoneyness > 0) return Number.POSITIVE_INFINITY;
    if (lnMoneyness < 0) return Number.NEGATIVE_INFINITY;
    return 0;
  }
  return (lnMoneyness - (sigma * sigma * tauYears) / 2) / sst;
}

/** Fair value of one YES contract, in [0, 1] (USD per contract paying $1). */
export function yesFairValue(input: FairValueInput): number {
  const { spot, strike, sigma, tauSeconds, side } = input;
  assertInputs(spot, strike, sigma);
  const tau = yearFraction(tauSeconds);
  if (tau <= 0 || sigma * Math.sqrt(tau) < MIN_SIGMA_SQRT_TAU) return intrinsicValue(spot, strike, side);
  const d = dTerm(spot, strike, sigma, tau);
  return side === "above" ? normCdf(d) : normCdf(-d);
}

/** Fair value of one NO contract: 1 - YES. */
export function noFairValue(input: FairValueInput): number {
  return 1 - yesFairValue(input);
}

/**
 * Probability-space sensitivity dv/dS of a YES contract (per $1 of spot).
 * Useful for the market maker's hedge ratio and for UI "protection delta".
 */
export function yesDelta(input: FairValueInput): number {
  const { spot, strike, sigma, tauSeconds, side } = input;
  assertInputs(spot, strike, sigma);
  const tau = yearFraction(tauSeconds);
  const sst = sigma * Math.sqrt(Math.max(tau, 0));
  if (tau <= 0 || sst < MIN_SIGMA_SQRT_TAU) return 0;
  const d = dTerm(spot, strike, sigma, tau);
  const pdf = Math.exp((-d * d) / 2) / Math.sqrt(2 * Math.PI);
  const dAbove = pdf / (spot * sst);
  return side === "above" ? dAbove : -dAbove;
}
