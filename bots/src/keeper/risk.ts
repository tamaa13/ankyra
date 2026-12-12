/**
 * Pure liquidation pre-filter and auto-roll planning. The program re-checks everything;
 * the keeper only decides which transactions are worth sending.
 */
import { DEFAULT_MARGIN_PARAMS, isExpiryOf, margin, nextExpiries, seriesPeriodSeconds } from "@ankyra/shared";
import type { Asset, MarginParams, OutcomeHolding, Portfolio } from "@ankyra/shared";
import type { AccountSnapshot, BookSnapshot, Market, OutcomeMarket } from "../chain/engine.ts";
import { marketKey } from "./plan.ts";

export interface RiskContext {
  now: number;
  spot: Readonly<Record<Asset, number>>;
  sigma: Readonly<Record<Asset, number>>;
  markets: ReadonlyMap<string, Market>;
  books?: ReadonlyMap<string, BookSnapshot>;
  params?: Readonly<Record<Asset, MarginParams>>;
}

/** Shared-model portfolio of one sub-account for one asset (collateral counted separately). */
function assetPortfolio(a: AccountSnapshot, asset: Asset, ctx: RiskContext): Portfolio {
  const perp = [a.perp, ...(a.extraPerps ?? [])].find((p) => p?.asset === asset);
  const outcomes: OutcomeHolding[] = [];
  for (const pos of a.outcomes) {
    const m = ctx.markets.get(pos.marketId);
    if (!m || m.kind !== "outcome" || m.asset !== asset || m.settled) continue;
    const book = ctx.books?.get(m.id);
    const h: OutcomeHolding = {
      side: m.side,
      strike: m.strike,
      tauSeconds: Math.max(0, m.expiry - ctx.now),
      sigma: m.sigma ?? ctx.sigma[asset],
      yes: pos.yes,
      no: pos.no,
    };
    if (book) h.top = { bestYesBid: book.bids[0]?.price ?? null, bestYesAsk: book.asks[0]?.price ?? null };
    outcomes.push(h);
  }
  return {
    collateral: 0,
    perpSize: perp?.size ?? 0,
    perpEntry: perp?.entry ?? 0,
    fundingOwed: perp?.fundingOwed ?? 0,
    outcomes,
  };
}

/** Single-asset view (kept for callers that only care about the main perp). */
export function toPortfolio(a: AccountSnapshot, ctx: RiskContext): { asset: Asset; portfolio: Portfolio } | null {
  if (!a.perp || a.perp.size === 0) return null;
  const p = assetPortfolio(a, a.perp.asset, ctx);
  return {
    asset: a.perp.asset,
    portfolio: { ...p, collateral: a.collateral, ...(a.locked ? { locked: a.locked } : {}) },
  };
}

export interface AccountHealth {
  /** Maintenance equity: collateral − locked + Σ_assets (perp uPnL − funding + model-only leg credit). */
  equity: number;
  /** Σ_assets MM. */
  maintenance: number;
  mainAsset: Asset;
}

/**
 * Liquidation health of a sub-account, summed across assets the way the program does
 * (INTERFACE v0.1 §4): one equity, MM per asset with a perp, model-only leg credit.
 */
export function accountHealth(a: AccountSnapshot, ctx: RiskContext): AccountHealth | null {
  if (!a.perp || a.perp.size === 0) return null;
  const params = ctx.params ?? DEFAULT_MARGIN_PARAMS;
  let equity = a.collateral - (a.locked ?? 0);
  let maintenance = 0;
  for (const asset of ["SOL", "BTC"] as const) {
    const p = assetPortfolio(a, asset, ctx);
    if (p.perpSize === 0 && p.outcomes.length === 0) continue;
    const r = margin(p, ctx.spot[asset], params[asset]);
    equity += r.maintenanceEquity;
    maintenance += r.maintenanceMargin;
  }
  return { equity, maintenance, mainAsset: a.perp.asset };
}

export interface LiquidationCandidate {
  address: string;
  asset: Asset;
  equity: number;
  maintenance: number;
  /** equity / maintenance; < 1 means liquidatable. */
  healthRatio: number;
}

/**
 * Accounts at or below `threshold` × MM, worst first. threshold > 1 gives a watch list;
 * the keeper only sends liquidate for ratio < 1.
 */
export function scanLiquidations(
  accounts: readonly AccountSnapshot[],
  ctx: RiskContext,
  threshold = 1,
): LiquidationCandidate[] {
  const out: LiquidationCandidate[] = [];
  for (const a of accounts) {
    const h = accountHealth(a, ctx);
    if (!h) continue;
    const ratio = h.maintenance > 0 ? h.equity / h.maintenance : Number.POSITIVE_INFINITY;
    if (ratio < threshold)
      out.push({
        address: a.address,
        asset: h.mainAsset,
        equity: h.equity,
        maintenance: h.maintenance,
        healthRatio: ratio,
      });
  }
  return out.sort((x, y) => x.healthRatio - y.healthRatio);
}

export interface RollAction {
  account: string;
  from: string;
  to: string;
  contracts: number;
  /** The leg holds YES (closing it sells to bids) or NO (closing it buys from asks). */
  yesHeld: boolean;
}

/**
 * never roll a leg that cannot be closed. The MM pulls a book's quotes
 * MM_PULL_BEFORE_SEC before expiry, and a roll after that bought the new leg and closed none
 * (07:28:32Z: 92 new 10-minute contracts at 60c, closed_contracts 0). Rolls stop 15 s before the pull.
 */
export const MM_PULL_BEFORE_SEC = 120;
export const ROLL_STOP_AFTER_PULL_SEC = 15;
/** Auto-renew is for the daily/weekly Protect series: the 10-minute series is never rolled. */
export const NO_AUTO_ROLL_SERIES: readonly string[] = ["demo-10m"];

/** Enough resting liquidity on the old book to close the whole leg at the keeper's close limit. */
export function closeLiquidity(
  book: { bids: readonly { price: number; size: number }[]; asks: readonly { price: number; size: number }[] },
  yesHeld: boolean,
  limitTicks: number,
  contracts: number,
): boolean {
  const lim = limitTicks / 100 + 1e-9;
  const depth = yesHeld
    ? book.bids.filter((b) => b.price >= lim - 2e-9).reduce((s, b) => s + b.size, 0)
    : book.asks.filter((a) => a.price <= lim).reduce((s, a) => s + a.size, 0);
  return depth >= contracts;
}

/**
 * Where a leg rolls to (program v0.2.2, M2): the SAME asset, side and strike, at the next expiry
 * of its family. Protection (daily or weekly) rolls into the next daily expiry, T + 24 h: the
 * cheapest continuous cover (a Friday 08:00 expiry is labelled weekly, as in the planner).
 * Predict hourly and the demo series roll into their own next expiry.
 */
export interface RollTarget {
  asset: Asset;
  side: OutcomeMarket["side"];
  strike: number;
  expiry: number;
  series: OutcomeMarket["series"];
}
export function rollTargetFor(m: Pick<OutcomeMarket, "asset" | "side" | "strike" | "expiry" | "series">): RollTarget {
  if (m.series === "protect-daily" || m.series === "protect-weekly") {
    const expiry = nextExpiries("protect-daily", m.expiry)[0]!;
    return {
      asset: m.asset,
      side: m.side,
      strike: m.strike,
      expiry,
      series: isExpiryOf("protect-weekly", expiry) ? "protect-weekly" : "protect-daily",
    };
  }
  return {
    asset: m.asset,
    side: m.side,
    strike: m.strike,
    expiry: nextExpiries(m.series, m.expiry)[0]!,
    series: m.series,
  };
}

/** Open legs whose owner opted in to auto-roll (roll cap > 0, non-zero position, market unsettled). */
export function openRollLegs(
  accounts: readonly AccountSnapshot[],
  markets: readonly Market[],
): Array<{ account: string; market: OutcomeMarket; contracts: number; yesHeld: boolean }> {
  const byId = new Map(
    markets.filter((m): m is OutcomeMarket => m.kind === "outcome" && !m.settled).map((m) => [m.id, m]),
  );
  const out: Array<{ account: string; market: OutcomeMarket; contracts: number; yesHeld: boolean }> = [];
  for (const a of accounts) {
    for (const pos of a.outcomes) {
      const qty = pos.yes - pos.no;
      const m = byId.get(pos.marketId);
      if (m && pos.rollCap && pos.rollCap > 0 && qty !== 0)
        out.push({ account: a.address, market: m, contracts: Math.abs(qty), yesHeld: qty > 0 });
    }
  }
  return out;
}

/**
 * Roll targets the keeper must list, so the program's same-strike rule can be met: for every
 * open auto-roll leg, from `leadSec` before its roll window opens. Re-centring would otherwise
 * never list an off-ladder strike in the next expiry, and the roll would be skipped.
 */
export function rollTargetsToList(
  accounts: readonly AccountSnapshot[],
  markets: readonly Market[],
  now: number,
  leadSec = 1800,
): RollTarget[] {
  const out = new Map<string, RollTarget>();
  for (const l of openRollLegs(accounts, markets)) {
    const [start] = rollWindow(l.market);
    if (now < start - leadSec || now >= l.market.expiry) continue;
    const t = rollTargetFor(l.market);
    out.set(marketKey(t), t);
  }
  return [...out.values()];
}

/** Market ids that are the roll target of an open auto-roll leg: never pulled or closed early. */
export function pinnedRollTargets(accounts: readonly AccountSnapshot[], markets: readonly Market[]): Set<string> {
  const want = new Set(openRollLegs(accounts, markets).map((l) => marketKey(rollTargetFor(l.market))));
  return new Set(
    markets
      .filter((m) => m.kind === "outcome" && !m.settled && want.has(marketKey(m as OutcomeMarket)))
      .map((m) => m.id),
  );
}

/** Attempts (and retries after RollSkipped) stop this long before T: 5 min, at most half the window. */
export function rollStopBefore(start: number, end: number, override?: number): number {
  return override ?? Math.min(300, (end - start) / 2);
}

/**
 * Longest roll window the keeper uses (seconds), at most the program's 6 h; the keeper rolls at the
 * START of the window. Default 1 h; the services run with 6 h (scripts/svc.env). The keeper's attempts, the roll-target listing (30 min before the window) and the MM's
 * roll-close quotes (2 min before) all follow this one value.
 */
export const ROLL_WINDOW_MAX_SEC = Number(process.env.ROLL_WINDOW_MAX_SEC ?? 3600);

/**
 * The program's roll window: [T − min(ROLL_WINDOW_MAX_SEC, life / 4), T), with
 * life = T − created_ts. Without created_ts the series period stands in for life.
 * Rolls are attempted from the first tick inside it and retried every tick until T − 5 min.
 */
export function rollWindow(
  m: Pick<OutcomeMarket, "expiry" | "createdTs" | "series">,
  maxSec = ROLL_WINDOW_MAX_SEC,
): [number, number] {
  const life = m.createdTs !== undefined ? m.expiry - m.createdTs : seriesPeriodSeconds(m.series);
  return [m.expiry - Math.min(maxSec, life / 4), m.expiry];
}

/**
 * Legs whose owner opted in (per-leg roll cap > 0) and whose market is inside the program's
 * roll window are rolled into their roll target (rollTargetFor: same strike, next expiry of the
 * family), if that market is listed and active. The program enforces the cap, contracts <= old
 * size and a close >= 90% of model value; over-cap or unfillable rolls succeed without trading
 * and emit RollSkipped; the keeper then retries every tick until `rollStopBefore` (T − 5 min).
 */
export function planRolls(
  accounts: readonly AccountSnapshot[],
  markets: readonly Market[],
  now: number,
  stopBeforeSec?: number,
  skipped?: Array<{ account: string; from: string; reason: string }>,
): RollAction[] {
  const byKey = new Map(
    markets.filter((m): m is OutcomeMarket => m.kind === "outcome" && !m.settled).map((m) => [marketKey(m), m]),
  );
  const actions: RollAction[] = [];
  for (const l of openRollLegs(accounts, markets)) {
    if (NO_AUTO_ROLL_SERIES.includes(l.market.series)) {
      skipped?.push({
        account: l.account,
        from: l.market.id,
        reason: "10-minute series: auto-renew is for daily/weekly protection",
      });
      continue;
    }
    const [start, end] = rollWindow(l.market);
    const stop = Math.max(rollStopBefore(start, end, stopBeforeSec), MM_PULL_BEFORE_SEC + ROLL_STOP_AFTER_PULL_SEC);
    if (now < start || now >= end - stop) continue;
    const to = byKey.get(marketKey(rollTargetFor(l.market)));
    if (to)
      actions.push({ account: l.account, from: l.market.id, to: to.id, contracts: l.contracts, yesHeld: l.yesHeld });
  }
  return actions;
}
