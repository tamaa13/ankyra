/**
 * One keeper pass: list → settle → fund → liquidate → roll → close. Each step is isolated
 * so one failing RPC call never stops the others.
 */
import type { LadderProfile } from "@ankyra/shared";
import type { Asset } from "@ankyra/shared";
import { MAX_SIGMA_AGE_SEC, superseded } from "@ankyra/shared";
import type { AccountSnapshot, Engine, Market, OutcomeMarket } from "../chain/engine.ts";
import type { PriceSource } from "../price/sources.ts";
import type { Logger } from "../lib/log.ts";
import { errMsg } from "../lib/log.ts";
import { alreadyDone } from "../lib/txErrors.ts";
import { closable, dueForSettlement, fundingDue, planNewMarkets } from "./plan.ts";
import type { SeriesConfig } from "./plan.ts";
import { closeLiquidity, pinnedRollTargets, planRolls, rollTargetsToList, scanLiquidations } from "./risk.ts";
import { rollCloseTicks } from "../lib/rollPrice.ts";
import { SETTLE_AT_RISK_SEC, feedStale } from "./settlement.ts";
import type { SettlementProvider } from "./settlement.ts";

export interface KeeperDeps {
  /** Protect ladder whose rungs count as active (default: the running ladder, LADDER). */
  ladder?: LadderProfile;
  engine: Engine;
  prices: PriceSource;
  settlement: SettlementProvider;
  log: Logger;
  assets: readonly Asset[];
  series: readonly SeriesConfig[];
  /** Do not lay new ladders off a price older than this (wall seconds). */
  maxSpotAgeForListing?: number;
  /** Cap per pass so one bad pass cannot flood the cluster. */
  maxLiquidationsPerTick?: number;
  /** Send roll_protection for opted-in legs (program v0.2). Default on. */
  autoRoll?: boolean;
  /** Close superseded protect rungs (re-centring). Default true; PROTECT_RECENTER=0 turns it off. */
  closeSuperseded?: boolean;
  /**
   * When the fast settlement watcher runs (settleWatch.ts), the tick only settles groups older
   * than this (fallback) and skips groups the watcher has in flight. Default 5 s (tick settles).
   */
  settleGraceSec?: number;
  settling?: Set<string>;
  /** Accounts the liquidation watcher is liquidating right now. */
  liquidating?: Set<string>;
  /**
   * Run only what any wallet may send (settle, claim, funding, liquidate, resolve_bankruptcy,
   * prune_expired). Listing, closing and rolling need the program's configured keeper key and
   * are skipped (KEEPER_PERMISSIONLESS=1: "run your own keeper").
   */
  permissionlessOnly?: boolean;
  /** v0.5 prune_expired cadence (mutable lastAt). */
  prune?: { everySec: number; lastAt: number };
  /** Steps that hit an "already done" error (another keeper) are skipped until this time (s). */
  backoff?: Map<string, number>;
  alreadyDoneBackoffSec?: number;
  /** Auto-roll outcome counters (keeper main logs them hourly; the README reports the skip rate). */
  rollStats?: RollStats;
  /** Back-off for deterministic roll skips (default ROLL_BACKOFF_SEC). */
  rollBackoffSec?: number;
  /** Remembers (account, market) rolls already attempted, so a RollSkipped is retried at most every 5 min. */
}

export interface TickReport {
  listed: number;
  settledGroups: number;
  /** Groups still unsettled SETTLE_AT_RISK_SEC after T, and groups whose settlement price the ring lost. */
  settleAtRisk: string[];
  settleLost: string[];
  late: number;
  funded: number;
  liquidated: number;
  rolled: number;
  claimed: number;
  closed: number;
  unwound: number;
  errors: string[];
}

/** Back-off for deterministic roll skips (cap, collateral), and when every-tick retries resume (T − 35 min = 30 min before T − 5 min). */
export const ROLL_BACKOFF_SEC = 300;
export const ROLL_EVERY_TICK_BEFORE_SEC = 35 * 60;

export const ROLL_SKIP_REASON: Record<number, string> = {
  1: "premium above the cap",
  2: "not fillable",
  3: "not enough free collateral",
};

export interface RollLegStat {
  expiry: number;
  attempts: number;
  rolled: boolean;
  done: boolean;
  /** Deterministic skips (cap, collateral) back off: no attempt before this time (s). */
  nextAttemptAt?: number;
  last?: { reason?: number; estPremium?: number; maxPremium?: number };
  /** Last time a 'roll held: no close liquidity' line was logged for this leg. */
  noBidLoggedAt?: number;
}
export interface RollStats {
  since: number;
  attempts: number;
  rolled: number;
  lapsed: number;
  skips: Record<string, number>;
  legs: Map<string, RollLegStat>;
}
export function newRollStats(now: number): RollStats {
  return { since: now, attempts: 0, rolled: 0, lapsed: 0, skips: {}, legs: new Map() };
}

export async function keeperTick(d: KeeperDeps, now: number): Promise<TickReport> {
  const r: TickReport = {
    listed: 0,
    settledGroups: 0,
    settleAtRisk: [],
    settleLost: [],
    late: 0,
    funded: 0,
    liquidated: 0,
    rolled: 0,
    claimed: 0,
    closed: 0,
    unwound: 0,
    errors: [],
  };
  const step = async (name: string, f: () => Promise<void>) => {
    const until = d.backoff?.get(name);
    if (until !== undefined && until > now) return;
    try {
      await f();
    } catch (e) {
      // Hot-hot keepers: the other keeper got there first. Not a failure; back off this step.
      const done = alreadyDone(e);
      if (done) {
        d.backoff?.set(name, now + (d.alreadyDoneBackoffSec ?? 60));
        d.log.info("already done (another keeper?)", { step: name, reason: done });
        return;
      }
      r.errors.push(`${name}: ${errMsg(e)}`);
      d.log.warn(`${name} failed`, { err: errMsg(e) });
    }
  };
  if (d.backoff) for (const [k, t] of d.backoff) if (t <= now) d.backoff.delete(k);

  let markets: Market[] = [];
  let marketsOk = false;
  await step("listMarkets", async () => {
    markets = await d.engine.listMarkets();
    marketsOk = true;
  });
  // Without a market list every step below would act on "no markets" (e.g. re-list existing
  // ones). Nothing to do this tick.
  if (!marketsOk) return r;

  const spot: Partial<Record<Asset, number>> = {};
  const sigma: Partial<Record<Asset, number>> = {};
  await step("prices", async () => {
    for (const a of d.assets) {
      const q = await d.prices.get(a);
      if (feedStale(q.publishTime, now))
        d.log.error("price feed stale > 30 min: admin may pause markets (program side)", {
          asset: a,
          age: now - q.publishTime,
        });
      if (now - q.publishTime <= (d.maxSpotAgeForListing ?? 300)) spot[a] = q.price;
      const st = await d.engine.getSigmaState(a);
      sigma[a] = st.sigma;
      if (st.updatedTs !== null && now - st.updatedTs > MAX_SIGMA_AGE_SEC - 3600) {
        d.log.error(
          "σ is close to or past the 6 h limit: protected users cannot add risk (SigmaStale). Is the vol updater running?",
          { asset: a, ageSec: now - st.updatedTs },
        );
      }
    }
  });
  const haveAll = d.assets.every((a) => spot[a] !== undefined && sigma[a] !== undefined);

  // Accounts (cached scan): needed for roll targets before listing, for liquidations and rolls,
  // and to keep roll targets from being closed as superseded.
  let accounts: AccountSnapshot[] | null = null;
  await step("accounts", async () => {
    accounts = await d.engine.listAccounts({ all: true }); // auto-roll legs may sit on accounts without a perp
  });
  const accts = (): AccountSnapshot[] => accounts ?? [];

  await step("list", async () => {
    if (!haveAll || d.permissionlessOnly) return;
    const rollTargets = d.autoRoll === false ? [] : rollTargetsToList(accts(), markets, now);
    const plan = planNewMarkets({
      now,
      assets: d.assets,
      spot: spot as Record<Asset, number>,
      sigma: sigma as Record<Asset, number>,
      series: d.series,
      existing: markets,
      rollTargets,
    });
    if (plan.length === 0) return;
    const sigs = await d.engine.createOutcomeMarkets(plan);
    r.listed = plan.length;
    d.log.info("listed outcome markets", {
      count: plan.length,
      txs: sigs.length,
      expiries: [...new Set(plan.map((m) => m.expiry))],
    });
  });

  for (const g of dueForSettlement(markets, now, d.settleGraceSec ?? 5)) {
    if (d.settling?.has(`${g.asset}:${g.expiry}`)) continue;
    await step(`settle ${g.asset}@${g.expiry}`, async () => {
      const s = await d.settlement.resolve(g.asset, g.expiry);
      if (s.status === "lost") {
        r.settleLost.push(`${g.asset}@${g.expiry}`);
        d.log.error(
          "settlement price lost: the oracle ring wrapped past T (program: SettlementPriceLost); markets stay unsettled",
          { asset: g.asset, expiry: g.expiry, oldestPush: s.oldestPublishTime, markets: g.marketIds.length },
        );
        return;
      }
      if (now - g.expiry > SETTLE_AT_RISK_SEC) r.settleAtRisk.push(`${g.asset}@${g.expiry}`);
      if (s.status === "wait") return;
      const sig = await d.engine.settleOutcomes(g.marketIds, s.price);
      r.settledGroups++;
      if (s.price.late) r.late++;
      const log = s.price.late ? d.log.warn : d.log.info;
      log("settled", {
        asset: g.asset,
        expiry: g.expiry,
        markets: g.marketIds.length,
        price: s.price.price,
        publishTime: s.price.publishTime,
        delay: s.price.publishTime - g.expiry,
        late: s.price.late,
        sig,
      });
    });
  }

  for (const m of markets) {
    if (m.kind !== "perp" || !fundingDue(m.lastFundingTs, now)) continue;
    await step(`funding ${m.id}`, async () => {
      const sig = await d.engine.crankFunding(m.id);
      r.funded++;
      d.log.info("funding cranked", { market: m.id, sig });
    });
  }

  await step("liquidations+rolls", async () => {
    if (!haveAll || accounts === null) return;
    const byId = new Map(markets.map((m) => [m.id, m]));
    const cands = scanLiquidations(
      accts().filter((a) => a.perp || (a.extraPerps?.length ?? 0) > 0),
      { now, spot: spot as Record<Asset, number>, sigma: sigma as Record<Asset, number>, markets: byId },
    );
    for (const c of cands.slice(0, d.maxLiquidationsPerTick ?? 5)) {
      // The liquidation watcher (liquidationWatch.ts) normally gets there first; skip what it has in flight.
      if (d.liquidating?.has(c.address)) continue;
      await step(`liquidate ${c.address}`, async () => {
        const sig = await d.engine.liquidate(c.address);
        r.liquidated++;
        d.log.warn("liquidation sent", {
          account: c.address,
          asset: c.asset,
          equity: c.equity,
          maintenance: c.maintenance,
          health: c.healthRatio,
          sig,
        });
      });
    }
    // Retries: a RollSkipped is retried until T − 5 min, each attempt logged. Skips that won't
    // change by themselves soon (premium above the cap, not enough free collateral) back off to one
    // attempt every ROLL_BACKOFF_SEC, and go back to every tick in the last 30 min before T − 5 min.
    // "Not fillable" is retried every tick (liquidity can appear). Each keeper backs off on its own,
    // so a hot-hot standby is unaffected.
    const stats = d.rollStats;
    const notRolled: Array<{ account: string; from: string; reason: string }> = [];
    const rolls =
      d.autoRoll === false || d.permissionlessOnly ? [] : planRolls(accts(), markets, now, undefined, notRolled);
    for (const x of notRolled) {
      const k = `${x.account}:${x.from}`;
      if (stats?.legs.has(k)) continue;
      const from = byId.get(x.from) as OutcomeMarket | undefined;
      stats?.legs.set(k, { expiry: from?.expiry ?? now, attempts: 0, rolled: false, done: true });
      d.log.info("auto-renew not applied", { ...x }); // once per leg
    }
    for (const a of rolls) {
      const k = `${a.account}:${a.from}`;
      const from = byId.get(a.from) as OutcomeMarket | undefined;
      const leg = stats?.legs.get(k) ?? { expiry: from?.expiry ?? now, attempts: 0, rolled: false, done: false };
      stats?.legs.set(k, leg);
      if (leg.nextAttemptAt !== undefined && now < leg.nextAttemptAt && leg.expiry - now > ROLL_EVERY_TICK_BEFORE_SEC)
        continue;
      // never roll a leg that can't be closed: the program would buy the new leg and close
      // none. Needs resting liquidity for the whole leg at the keeper's close limit (>= 90% of model).
      const s0 = from ? spot[from.asset] : undefined;
      const sg = from ? (from.sigma ?? sigma[from.asset]) : undefined;
      if (from && s0 !== undefined && sg !== undefined) {
        const limit = rollCloseTicks(a.yesHeld, {
          spot: s0,
          strike: from.strike,
          sigma: sg,
          tauSeconds: from.expiry - now,
          side: from.side,
        });
        const book = await d.engine.getBook(a.from).catch(() => null);
        if (!book || !closeLiquidity(book, a.yesHeld, limit, a.contracts)) {
          if (now - (leg.noBidLoggedAt ?? 0) >= 300) {
            leg.noBidLoggedAt = now;
            d.log.warn("roll held: the old leg cannot be closed at the close limit (no resting liquidity)", {
              ...a,
              limitCents: limit,
              bids: book?.bids.slice(0, 3),
              asks: book?.asks.slice(0, 3),
            });
          }
          continue;
        }
      }
      leg.attempts++;
      await step(`roll ${a.account}`, async () => {
        const res = await d.engine.rollProtection(a.account, a.from, a.to);
        if (stats) stats.attempts++;
        const info = { ...a, attempt: leg.attempts, sig: res.sig };
        if (res.rolled) {
          r.rolled++;
          leg.rolled = leg.done = true;
          if (stats) stats.rolled++;
          d.log.info("protection rolled", { ...info, premium: res.premium });
        } else {
          leg.last = { reason: res.reason, estPremium: res.estPremium, maxPremium: res.maxPremium };
          if (stats) stats.skips[String(res.reason ?? "?")] = (stats.skips[String(res.reason ?? "?")] ?? 0) + 1;
          const deterministic = res.reason === 1 || res.reason === 3;
          const backoff = deterministic && leg.expiry - now > ROLL_EVERY_TICK_BEFORE_SEC;
          leg.nextAttemptAt = backoff ? now + (d.rollBackoffSec ?? ROLL_BACKOFF_SEC) : undefined;
          d.log.warn(
            backoff ? "roll skipped (next attempt in 5 min)" : "roll skipped (retrying next tick until T − 5 min)",
            {
              ...info,
              reason: res.reason,
              reasonText: ROLL_SKIP_REASON[res.reason ?? 0] ?? "unknown",
              estPremium: res.estPremium,
              maxPremium: res.maxPremium,
            },
          );
        }
      });
    }
  });

  // Program v0.5: cancel expired orders every pruneEverySec (frees reservations; lets close_market
  // work on books holding only dead quotes). Permissionless; a no-op before v0.5.
  if (d.engine.pruneExpired && d.prune && now - d.prune.lastAt >= d.prune.everySec) {
    d.prune.lastAt = now;
    await step("prune expired orders", async () => {
      const pruned = await d.engine.pruneExpired!();
      if (pruned.length) d.log.info("expired orders pruned", { markets: pruned.length });
    });
  }

  await step("unwind liquidator inventory", async () => {
    const sigs = await d.engine.unwindLiquidatorInventory();
    r.unwound = sigs.length;
    if (sigs.length) d.log.info("liquidator inventory unwound", { sigs });
  });

  // Legs whose retries ran out (T − 5 min passed, never rolled): the protection lapses.
  for (const [k, leg] of d.rollStats?.legs ?? []) {
    if (leg.done || now < leg.expiry - 300) continue;
    leg.done = true;
    d.rollStats!.lapsed++;
    d.log.warn("roll lapsed: protection did not renew", {
      leg: k,
      attempts: leg.attempts,
      ...leg.last,
      reasonText: ROLL_SKIP_REASON[leg.last?.reason ?? 0] ?? "unknown",
    });
  }
  for (const [k, leg] of d.rollStats?.legs ?? []) if (now - leg.expiry > 86_400) d.rollStats!.legs.delete(k);

  // Claim every holder of a settled market, then close it for rent.
  for (const m of markets) {
    if (m.kind !== "outcome" || !m.settled || (m.holders ?? 0) === 0) continue;
    await step(`claim ${m.id}`, async () => {
      r.claimed += await d.engine.claimAll(m.id);
    });
  }
  for (const m of d.permissionlessOnly ? [] : closable(markets)) {
    await step(`close ${m.id}`, async () => {
      await d.engine.closeMarket(m.id);
      r.closed++;
    });
  }
  // Superseded protect rungs (re-centred ladder): close once nobody has a position and both books
  // are empty (the MM pulls its quotes first). The program refuses inside T − 5 min.
  // Roll targets of open auto-roll legs are pinned (program M2 needs the same strike); without
  // the accounts this tick nothing is closed early.
  const pinned = accounts === null ? null : pinnedRollTargets(accts(), markets);
  for (const m of d.closeSuperseded === false || d.permissionlessOnly || pinned === null ? [] : markets) {
    if (m.kind !== "outcome" || m.settled) continue;
    const s = spot[m.asset];
    if (s === undefined || !superseded(m, s, d.ladder) || pinned?.has(m.id) !== false) continue;
    // holders drops to 0 once the MM's cancel_all frees its (flat) leg slot.
    if (
      (m.bookOrders ?? 1) > 0 ||
      (m.openPairs ?? 1) > 0 ||
      (m.escrow ?? 1) > 0 ||
      (m.holders ?? 1) > 0 ||
      m.expiry - now <= 360
    )
      continue;
    await step(`close superseded ${m.id}`, async () => {
      await d.engine.closeMarket(m.id);
      r.closed++;
      d.log.info("superseded rung closed", {
        market: m.id,
        asset: m.asset,
        side: m.side,
        strike: m.strike,
        expiry: m.expiry,
        spot: s,
      });
    });
  }
  return r;
}
