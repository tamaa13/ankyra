/**
 * Protection ladder rungs. Shared by the keeper (listing, closing),
 * the MM (which books to quote) and the web ticket (which rungs to offer), so all three agree.
 *
 *   PROTECT_OFFSETS  fixed distances from spot, both sides (SOL ±5/7.5/10/15%, BTC ±2.5/3.75/5/7.5%)
 *   RECENTER_TOL     half a step: the keeper re-lays the ladder when spot drifts this far
 *   RUNG_BANDS       a protect rung is only useful between min and max distance from spot
 *
 * isActiveRung(m, spot): offer / quote this rung. Unsettled, and for protect series: inside the
 *   band AND within RECENTER_TOL of a current ladder target (the same tolerance the keeper re-lays
 *   at), so a re-laid ladder replaces old rungs instead of piling up rent.
 * superseded(m, spot): a protect rung with no open position (openPairs == 0) that is no longer
 *   active. The MM pulls its quotes; the keeper closes it once both books are empty (program
 *   refuses inside T − 5 min). Note: the program's `holders` also counts accounts that only have
 *   resting orders (the MM's own quotes), and cancel_all frees them, so `holders` is not the
 *   right test here; any YES/NO position implies openPairs > 0.
 */
import type { Asset } from "./assets.ts";
import type { OutcomeSide } from "./fairValue.ts";
import { niceStep } from "./ladder.ts";

/**
 * Ladder profile. 'lean' (default): one rung per side, so the keeper's rent float stays small
 * (~0.022 SOL per market). 'full' (ANKYRA_LADDER=full): four rungs per side; the test suite runs on it, since
 * the re-centring, pull and refresh tests were written against it.
 */
export type LadderProfile = "lean" | "full";
export const LADDER: LadderProfile =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.ANKYRA_LADDER === "full"
    ? "full"
    : "lean";
export type ProtectSeries = "protect-daily" | "protect-weekly";
const PROTECT_SERIES: readonly ProtectSeries[] = ["protect-daily", "protect-weekly"];
const FULL_OFFSETS = { SOL: [0.05, 0.075, 0.1, 0.15], BTC: [0.025, 0.0375, 0.05, 0.075] } as const;
/**
 * lean: daily one near rung per side (SOL ±5%, BTC ±2.5%: cheap short-term protection), weekly one rung
 * per side (SOL ±10%, BTC ±5%). full: the same four rungs per side on both.
 */
const OFFSETS: Record<LadderProfile, Record<ProtectSeries, Readonly<Record<Asset, readonly number[]>>>> = {
  lean: { "protect-daily": { SOL: [0.05], BTC: [0.025] }, "protect-weekly": { SOL: [0.1], BTC: [0.05] } },
  full: { "protect-daily": FULL_OFFSETS, "protect-weekly": FULL_OFFSETS },
};
/** lean: a quarter of the rung distance (daily SOL 1.25% / BTC 0.625%, weekly 2.5% / 1.25%); full: half of the smallest step (SOL 1.25%, BTC 0.625%). */
const TOL: Record<LadderProfile, Record<ProtectSeries, Readonly<Record<Asset, number>>>> = {
  lean: { "protect-daily": { SOL: 0.0125, BTC: 0.00625 }, "protect-weekly": { SOL: 0.025, BTC: 0.0125 } },
  full: { "protect-daily": { SOL: 0.0125, BTC: 0.00625 }, "protect-weekly": { SOL: 0.0125, BTC: 0.00625 } },
};
export const protectOffsetsFor = (p: LadderProfile, series: ProtectSeries = "protect-weekly") => OFFSETS[p][series];
export const recenterTolFor = (p: LadderProfile, series: ProtectSeries = "protect-weekly") => TOL[p][series];
/** The running ladder's weekly offsets and tolerance (the daily ones: protectOffsetsFor(LADDER, 'protect-daily')). */
export const PROTECT_OFFSETS: Readonly<Record<Asset, readonly number[]>> = OFFSETS[LADDER]["protect-weekly"];
export const RECENTER_TOL: Readonly<Record<Asset, number>> = TOL[LADDER]["protect-weekly"];
export const RUNG_BANDS: Readonly<Record<Asset, { min: number; max: number }>> = {
  SOL: { min: 0.025, max: 0.2 },
  BTC: { min: 0.0125, max: 0.1 },
};
/** Active if within this multiple of RECENTER_TOL of a current target. 1 = the same tolerance the re-lay uses, so every target has exactly one rung and stale rungs close (keeps the rent float ≤ ~1.5 SOL). */
export const ACTIVE_TOL_MULT = 1;

/** Strike rounding unit for fixed-distance ladders: a "nice" number near 0.25% of spot (SOL $0.2, BTC $200). */
export function pctStrikeUnit(spot: number): number {
  return niceStep(spot * 0.0025);
}

/** (side, strike) targets of the fixed-distance ladder around `spot`. */
export function pctLadder(spot: number, offsets: readonly number[]): Array<{ side: OutcomeSide; strike: number }> {
  const unit = pctStrikeUnit(spot);
  const r = (x: number) => Number((Math.round(x / unit) * unit).toPrecision(12));
  return [
    ...offsets.map((o) => ({ side: "below" as const, strike: r(spot * (1 - o)) })),
    ...offsets.map((o) => ({ side: "above" as const, strike: r(spot * (1 + o)) })),
  ];
}

export function isProtectSeries(series: string): boolean {
  return series === "protect-daily" || series === "protect-weekly";
}

/** Distance of a rung from spot on its protective side: "below K" → (S − K)/S, "above K" → (K − S)/S. */
export function rungDistance(side: OutcomeSide, strike: number, spot: number): number {
  return side === "below" ? (spot - strike) / spot : (strike - spot) / spot;
}

export interface RungMarket {
  asset: Asset;
  side: OutcomeSide;
  strike: number;
  series: string;
  settled?: boolean;
  /** Outstanding YES/NO pairs (the market's open interest). */
  openPairs?: number;
}

/** Is the rung on the ladder around `spot`? `profile` defaults to the running ladder (LADDER). */
export function isActiveRung(m: RungMarket, spot: number, profile: LadderProfile = LADDER): boolean {
  if (m.settled) return false;
  if (!isProtectSeries(m.series)) return true;
  const d = rungDistance(m.side, m.strike, spot);
  const band = RUNG_BANDS[m.asset];
  if (d < band.min || d > band.max) return false;
  // Active on ANY of the profile's Protect ladders: on Friday the daily and weekly expiries coincide and the planner
  // labels every rung with the longer series, so a near (daily) rung there carries the weekly label.
  return PROTECT_SERIES.some((ser) => {
    const tol = TOL[profile][ser][m.asset] * ACTIVE_TOL_MULT;
    return pctLadder(spot, OFFSETS[profile][ser][m.asset]).some(
      (t) => t.side === m.side && Math.abs(m.strike / t.strike - 1) <= tol,
    );
  });
}

export function superseded(m: RungMarket, spot: number, profile: LadderProfile = LADDER): boolean {
  return isProtectSeries(m.series) && !m.settled && (m.openPairs ?? 0) === 0 && !isActiveRung(m, spot, profile);
}
