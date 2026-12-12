/**
 * Pure planning for the keeper: which outcome markets should exist, which are due for
 * settlement, which can be closed. No I/O, so it is unit-tested directly.
 */
import {
  LADDER,
  isProtectSeries,
  protectOffsetsFor,
  recenterTolFor,
  nextExpiries,
  pctLadder,
  seriesPeriodSeconds,
  strikeLadder,
} from "@ankyra/shared";
import type { Asset, ExpirySeries, LadderOptions, LadderProfile, OutcomeSide } from "@ankyra/shared";
import type { Market, NewOutcomeMarket, OutcomeMarket } from "../chain/engine.ts";

/**
 * Which side to list per strike (ONE market per strike: in the merged YES/NO book,
 * "above K" YES is "below K" NO, except at S_T == K, so listing both would split liquidity):
 *   'above'   every strike is "ASSET above K at T" (Predict: "SOL > X at 21:00?")
 *   'protect' strikes below spot are "below K" (protects longs), strikes above are "above K"
 *             (protects shorts).
 */
export type SidePolicy = "above" | "protect";

/**
 * How strikes are laid out for a series:
 *   'sigma'  near-the-money ladder, step scaled to σ√τ (Predict: "SOL > X at 21:00?")
 *   'pct'    fixed distances from spot on BOTH sides (Protect): "below" strikes protect longs,
 *            "above" strikes protect shorts. Re-laid when spot drifts by `recenter` (fraction).
 *   'otm'    `perSide` strikes STRICTLY out of the money on each side, on the σ√τ grid: the
 *            nearest grid points under spot are "below" rungs, those over it "above" rungs.
 *            (10-minute series: a long and a short ticket each find one near the money; the
 *            centred 3-strike ladder made the centre a "below" rung, and a 0.2 move left the long
 *            side with nothing out of the money, so no 10-minute expiry for a long.)
 */
export type LadderSpec =
  | { kind: "sigma"; opts: LadderOptions }
  | { kind: "otm"; perSide: number; opts: LadderOptions }
  | { kind: "pct"; offsets: Readonly<Record<Asset, readonly number[]>>; recenter?: Readonly<Record<Asset, number>> };

export interface SeriesConfig {
  series: ExpirySeries;
  enabled: boolean;
  /** How many upcoming expiries to keep listed. */
  lookahead: number;
  sides: SidePolicy;
  ladder: LadderSpec;
}

/** Protect ladder constants and helpers live in @ankyra/shared (src/rungs.ts) so web and MM agree. */
/**
 * Re-centring: a 'pct' ladder is re-laid when spot has moved more than its `recenter` tolerance; superseded rungs are
 * closed by the keeper (tick.ts) once flat, which keeps the rent float bounded. PROTECT_RECENTER=0 turns it off.
 */

/**
 * Long Tail set (rent float ≤ ~0.5 SOL at ~0.022 SOL per market): Predict hourly 3 strikes per
 * asset; Protect daily one near rung per side (SOL ±5%, BTC ±2.5%: cheap short-term protection) and weekly one rung
 * per side (SOL ±10%, BTC ±5%) on the next TWO Friday expiries, so one is always ≥ 7 days out (protected 15–30x
 * tickets need it); the 10-minute series (DEMO_MODE=1) one strike per side. About 22 markets standing (~0.48 SOL). Settled markets are claimed and closed;
 * rungs that leave the ladder are closed once flat (the MM pulls its quotes first).
 */
const LEAN_SERIES: readonly SeriesConfig[] = [
  {
    series: "predict-hourly",
    enabled: true,
    lookahead: 1,
    sides: "above",
    ladder: { kind: "sigma", opts: { levels: 1, sigmaStep: 0.5 } },
  },
  {
    series: "protect-daily",
    enabled: true,
    lookahead: 1,
    sides: "protect",
    ladder: {
      kind: "pct",
      offsets: protectOffsetsFor("lean", "protect-daily"),
      recenter: recenterTolFor("lean", "protect-daily"),
    },
  },
  // Two weekly expiries: one always at least 7 days out, so protection near the 10x-20x
  // liquidation distance has real value (the night before a Friday, the only expiry was < 24 h away and
  // a -10% SOL rung was worth 0.01c, so it could only trade at the 1c floor).
  {
    series: "protect-weekly",
    enabled: true,
    lookahead: 2,
    sides: "protect",
    ladder: { kind: "pct", offsets: protectOffsetsFor("lean"), recenter: recenterTolFor("lean") },
  },
  // 10-minute series (DEMO_MODE=1): next expiry only, 1 strike out of the money
  // on each side per asset (a long and a short both find one near the money).
  {
    series: "demo-10m",
    enabled: false,
    lookahead: 1,
    sides: "protect",
    ladder: { kind: "otm", perSide: 1, opts: { sigmaStep: 0.75 } },
  },
];
/** The earlier ladder (4 rungs per side, daily on, 2 weeks, 5 hourly strikes); the test suite's profile. */
const FULL_SERIES: readonly SeriesConfig[] = [
  {
    series: "predict-hourly",
    enabled: true,
    lookahead: 1,
    sides: "above",
    ladder: { kind: "sigma", opts: { levels: 2, sigmaStep: 0.5 } },
  },
  {
    series: "protect-daily",
    enabled: true,
    lookahead: 1,
    sides: "protect",
    ladder: { kind: "pct", offsets: protectOffsetsFor("full"), recenter: recenterTolFor("full") },
  },
  // Two weekly expiries: one always at least 7 days out, so protection near the 10x-20x
  // liquidation distance has real value (the night before a Friday, the only expiry was < 24 h away and
  // a -10% SOL rung was worth 0.01c, so it could only trade at the 1c floor).
  {
    series: "protect-weekly",
    enabled: true,
    lookahead: 2,
    sides: "protect",
    ladder: { kind: "pct", offsets: protectOffsetsFor("full"), recenter: recenterTolFor("full") },
  },
  // 10-minute series (DEMO_MODE=1, lean): next expiry only, 2 strikes out of the money
  // on each side per asset (4; a long and a short both find one near the money).
  {
    series: "demo-10m",
    enabled: false,
    lookahead: 1,
    sides: "protect",
    ladder: { kind: "otm", perSide: 2, opts: { sigmaStep: 0.75 } },
  },
];
export const seriesFor = (p: LadderProfile): readonly SeriesConfig[] => (p === "full" ? FULL_SERIES : LEAN_SERIES);
export const DEFAULT_SERIES: readonly SeriesConfig[] = seriesFor(LADDER);

/** `perSide` grid strikes strictly below spot ("below") and strictly above it ("above"), nearest first. */
export function otmLadder(
  spot: number,
  sigma: number,
  tauSeconds: number,
  perSide: number,
  opts: LadderOptions = {},
): Array<{ side: OutcomeSide; strike: number }> {
  const { step } = strikeLadder(spot, sigma, tauSeconds, { ...opts, levels: 0 });
  const k = (x: number) => Number(x.toPrecision(12));
  let lo = Math.floor(spot / step) * step;
  if (k(lo) >= spot) lo -= step;
  let hi = Math.ceil(spot / step) * step;
  if (k(hi) <= spot) hi += step;
  const out: Array<{ side: OutcomeSide; strike: number }> = [];
  for (let i = 0; i < perSide; i++) {
    if (k(lo - i * step) > 0) out.push({ side: "below", strike: k(lo - i * step) });
    out.push({ side: "above", strike: k(hi + i * step) });
  }
  return out;
}

function sideFor(policy: SidePolicy, strike: number, center: number): OutcomeSide {
  if (policy === "above") return "above";
  return strike <= center ? "below" : "above";
}

/** Identity of a market by (asset, side, strike, expiry): the same tuple the market PDA uses. */
export function marketKey(m: { asset: Asset; side: OutcomeSide; strike: number; expiry: number }): string {
  return `${m.asset}:${m.side}:${Math.round(m.strike * 1e6)}:${m.expiry}`;
}

export interface PlanInput {
  now: number;
  assets: readonly Asset[];
  spot: Readonly<Record<Asset, number>>;
  sigma: Readonly<Record<Asset, number>>;
  series: readonly SeriesConfig[];
  existing: readonly Market[];
  /** Same-strike roll targets of open auto-roll legs (keeper/risk.ts rollTargetsToList). */
  rollTargets?: readonly NewOutcomeMarket[];
}

/**
 * Markets to create. The listing unit is (asset, expiry). Series can share an expiry
 * (Friday 08:00 is both daily and weekly), so the ladders of every series that has the expiry
 * in its lookahead are merged into one set of (side, strike) markets, labelled with the
 * longest series; identical (asset, side, strike, expiry) PDAs must never be planned twice.
 *   - first listing: every member ladder, centered on spot.
 *   - later: 'sigma' ladders are never moved (short-lived). 'pct' ladders are re-laid when no
 *     existing "below" strike is within `recenter` of the first rung's target; only (side,
 *     strike) pairs not already listed are created. Old strikes stay until they settle.
 */
export function planNewMarkets(input: PlanInput): NewOutcomeMarket[] {
  const existingBy = new Map<string, Array<{ side: OutcomeSide; strike: number; series: ExpirySeries }>>();
  for (const m of input.existing) {
    if (m.kind !== "outcome") continue;
    const k = `${m.asset}:${m.expiry}`;
    existingBy.set(k, [
      ...(existingBy.get(k) ?? []),
      { side: m.side, strike: m.strike, series: (m as OutcomeMarket).series },
    ]);
  }
  const members = new Map<number, SeriesConfig[]>();
  for (const cfg of input.series) {
    if (!cfg.enabled) continue;
    for (const e of nextExpiries(cfg.series, input.now, cfg.lookahead))
      members.set(e, [...(members.get(e) ?? []), cfg]);
  }
  // A roll target in a 'sigma' (Predict) series lists its expiry's whole ladder at the same
  // time: that ladder is only listed while the expiry has no markets, so a lone early roll
  // target would otherwise block it.
  for (const t of input.rollTargets ?? []) {
    const cfg = input.series.find(
      (c) => c.enabled && c.series === t.series && (c.ladder.kind === "sigma" || c.ladder.kind === "otm"),
    );
    const cur = members.get(t.expiry) ?? [];
    if (cfg && !cur.includes(cfg)) members.set(t.expiry, [...cur, cfg]);
  }
  const out: NewOutcomeMarket[] = [];
  for (const expiry of [...members.keys()].sort((a, b) => a - b)) {
    const cfgs = members.get(expiry)!.sort((a, b) => seriesPeriodSeconds(b.series) - seriesPeriodSeconds(a.series));
    const label = cfgs[0]!.series;
    for (const asset of input.assets) {
      const spot = input.spot[asset];
      const have = existingBy.get(`${asset}:${expiry}`) ?? [];
      const seen = new Set(have.map((x) => `${x.side}:${x.strike}`));
      const add = (side: OutcomeSide, strike: number, series: ExpirySeries = label) => {
        const k = `${side}:${strike}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ asset, side, strike, expiry, series });
      };
      // A near-the-money ladder (hourly, 10-minute) is listed once per expiry under its OWN series,
      // also when Protect rungs already share that expiry (otherwise the 08:00Z hourly set is never
      // listed, because the daily/weekly Protect expiry is 08:00Z too: no hourly questions 07-08Z).
      const hasSeries = (series: ExpirySeries) =>
        have.some((x) => x.series === series) ||
        out.some((x) => x.asset === asset && x.expiry === expiry && x.series === series);
      for (const cfg of cfgs) {
        if (cfg.ladder.kind === "sigma") {
          if (hasSeries(cfg.series)) continue;
          const ladder = strikeLadder(spot, input.sigma[asset], expiry - input.now, cfg.ladder.opts);
          for (const strike of ladder.strikes) add(sideFor(cfg.sides, strike, ladder.center), strike, cfg.series);
          continue;
        }
        if (cfg.ladder.kind === "otm") {
          if (hasSeries(cfg.series)) continue;
          for (const r of otmLadder(spot, input.sigma[asset], expiry - input.now, cfg.ladder.perSide, cfg.ladder.opts))
            add(r.side, r.strike, cfg.series);
          continue;
        }
        const offsets = cfg.ladder.offsets[asset];
        // Without re-centring a listed ladder never moves.
        if (have.length && !cfg.ladder.recenter) continue;
        // Every target with no same-side rung within the re-lay tolerance gets one. This is the
        // same test as isActiveRung (@ankyra/shared), so each target always has exactly one
        // active rung: rungs off every target are superseded and closed, and their targets are
        // filled here, not only when the nearest rung drifts.
        const tolNear = cfg.ladder.recenter?.[asset] ?? 0;
        for (const t of pctLadder(spot, offsets)) {
          const near = [...have, ...out.filter((x) => x.asset === asset && x.expiry === expiry)].some(
            (x) => isProtectSeries(x.series) && x.side === t.side && Math.abs(x.strike / t.strike - 1) <= tolNear,
          );
          if (!near) add(t.side, t.strike);
        }
      }
    }
  }
  // Roll targets (program M2: a roll needs the same strike in the next expiry). Listed even when
  // re-centring would not list that strike.
  const exists = new Set(input.existing.filter((m) => m.kind === "outcome").map((m) => marketKey(m as OutcomeMarket)));
  for (const t of input.rollTargets ?? []) {
    const k = marketKey(t);
    if (exists.has(k) || out.some((x) => marketKey(x) === k)) continue;
    exists.add(k);
    out.push({ ...t });
  }
  return out;
}

export interface SettlementGroup {
  asset: Asset;
  expiry: number;
  marketIds: string[];
}

/**
 * Unsettled outcome markets past expiry, grouped by (asset, expiry) so one price account
 * settles the whole ladder. `graceSeconds` waits for the first oracle push at/after T.
 */
export function dueForSettlement(markets: readonly Market[], now: number, graceSeconds = 5): SettlementGroup[] {
  const groups = new Map<string, SettlementGroup>();
  for (const m of markets) {
    if (m.kind !== "outcome" || m.settled || m.expiry > now - graceSeconds) continue;
    const k = `${m.asset}:${m.expiry}`;
    let g = groups.get(k);
    if (!g) {
      g = { asset: m.asset, expiry: m.expiry, marketIds: [] };
      groups.set(k, g);
    }
    g.marketIds.push(m.id);
  }
  return [...groups.values()].sort((a, b) => a.expiry - b.expiry);
}

export function closable(markets: readonly Market[]): OutcomeMarket[] {
  return markets.filter((m): m is OutcomeMarket => m.kind === "outcome" && m.settled && m.closable === true);
}

/**
 * Funding is due a full interval after the last crank: the program requires
 * now ≥ last_funding_ts + FUNDING_INTERVAL_SEC (3600), else FundingTooEarly (perp.rs).
 */
export function fundingDue(lastFundingTs: number, now: number, periodSeconds = 3600): boolean {
  return now >= lastFundingTs + periodSeconds;
}
