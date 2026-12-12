/**
 * σ staleness (program INTERFACE): if the asset's σ was last set more than
 * MAX_SIGMA_AGE_SEC ago, INITIAL checks that use outcome legs fail with SigmaStale (placing
 * orders, place_protected, withdraw on accounts with legs + perp exposure). Maintenance /
 * liquidation keeps using the last σ. The web can use this to show "protection paused".
 */
export const MAX_SIGMA_AGE_SEC = 6 * 3600;

export function sigmaStale(sigmaUpdatedTs: number | null, nowSec: number, maxAge = MAX_SIGMA_AGE_SEC): boolean {
  return sigmaUpdatedTs === null || nowSec - sigmaUpdatedTs > maxAge;
}
