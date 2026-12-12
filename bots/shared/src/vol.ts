import { SECONDS_PER_YEAR } from "./fairValue.ts";

export interface RealizedVolOptions {
  /**
   * Subtract the sample mean of log returns (classic sample stdev, n − 1).
   * false = zero-mean estimator sqrt(Σr²/n), common for short-horizon risk.
   * Default true.
   */
  demean?: boolean;
}

/** Log returns of a price series; skips non-positive prices by throwing. */
export function logReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1]!;
    const b = prices[i]!;
    if (!(a > 0) || !(b > 0)) throw new RangeError(`non-positive price at index ${a > 0 ? i : i - 1}`);
    out.push(Math.log(b / a));
  }
  return out;
}

/**
 * Annualized realized volatility of an evenly spaced price series.
 * @param prices closes, oldest first, spaced `intervalSeconds` apart
 */
export function realizedVol(prices: readonly number[], intervalSeconds: number, opts: RealizedVolOptions = {}): number {
  if (!(intervalSeconds > 0)) throw new RangeError("intervalSeconds must be positive");
  const r = logReturns(prices);
  const demean = opts.demean ?? true;
  if (r.length < (demean ? 2 : 1)) throw new RangeError("need more prices to estimate volatility");
  const mean = demean ? r.reduce((s, x) => s + x, 0) / r.length : 0;
  const ss = r.reduce((s, x) => s + (x - mean) * (x - mean), 0);
  const variancePerInterval = ss / (demean ? r.length - 1 : r.length);
  return Math.sqrt(variancePerInterval * (SECONDS_PER_YEAR / intervalSeconds));
}
