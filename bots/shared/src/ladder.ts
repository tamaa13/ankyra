import { yearFraction } from "./fairValue.ts";

/** Round a positive number to the nearest of {1, 2, 2.5, 5} × 10^k (in log space). */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) throw new RangeError(`step must be positive, got ${raw}`);
  const exp = Math.floor(Math.log10(raw));
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const k of [exp - 1, exp, exp + 1]) {
    for (const m of [1, 2, 2.5, 5]) {
      const c = m * 10 ** k;
      const dist = Math.abs(Math.log(c / raw));
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
  }
  // Strip binary float noise like 0.30000000000000004.
  return Number(best.toPrecision(12));
}

export interface LadderOptions {
  /** Strikes on each side of the center strike. DESIGN.md §3: ±5. */
  levels?: number;
  /** Step between strikes as a multiple of the 1σ move to expiry (S·σ·√τ). */
  sigmaStep?: number;
  /** Floor on the step as a fraction of spot (keeps very short expiries apart). */
  minStepFrac?: number;
}

export interface Ladder {
  step: number;
  center: number;
  strikes: number[];
}

/**
 * Strikes centered on spot, spaced by a "nice" step scaled to the expected move to expiry,
 * so short (hourly) and long (weekly) expiries both get a ladder that spans useful
 * probabilities instead of all-0/all-1 contracts.
 */
export function strikeLadder(spot: number, sigma: number, tauSeconds: number, opts: LadderOptions = {}): Ladder {
  const levels = opts.levels ?? 5;
  const sigmaStep = opts.sigmaStep ?? 0.5;
  const minStepFrac = opts.minStepFrac ?? 0.0025;
  if (!(spot > 0)) throw new RangeError("spot must be positive");
  const oneSigmaMove = spot * sigma * Math.sqrt(Math.max(yearFraction(tauSeconds), 0));
  const step = niceStep(Math.max(spot * minStepFrac, sigmaStep * oneSigmaMove));
  const center = Math.round(spot / step) * step;
  const strikes: number[] = [];
  for (let i = -levels; i <= levels; i++) {
    const k = Number((center + i * step).toPrecision(12));
    if (k > 0) strikes.push(k);
  }
  return { step, center: Number(center.toPrecision(12)), strikes };
}
