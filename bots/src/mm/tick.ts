/**
 * One market-maker pass. Requotes a market only when its quote set changed and its
 * minimum requote interval has passed (saves devnet fees and RPC quota); pulls outcome
 * quotes before expiry; pulls everything for an asset whose price is stale.
 */
import type { LadderProfile } from "@ankyra/shared";
import type { Asset } from "@ankyra/shared";
import { SECONDS_PER_YEAR, isProtectSeries, superseded, yesFairValue } from "@ankyra/shared";
import { openRollLegs, pinnedRollTargets, rollWindow } from "../keeper/risk.ts";
import type { AccountSnapshot, Engine, Market, OutcomeMarket, QuoteOrder } from "../chain/engine.ts";
import type { PriceSource, Quote } from "../price/sources.ts";
import type { Logger } from "../lib/log.ts";
import { errMsg } from "../lib/log.ts";
import {
  buyBackQuote,
  DEFAULT_OUTCOME_QUOTES,
  DEFAULT_PERP_QUOTES,
  outcomeQuotes,
  perpQuotes,
  rollCloseQuotes,
  sameQuotes,
  withBuyBack,
  withRollClose,
} from "./quotes.ts";
import type { OutcomeQuoteConfig, PerpQuoteConfig } from "./quotes.ts";

export interface MmDeps {
  /** Protect ladder whose rungs count as active (default: the running ladder, LADDER). */
  ladder?: LadderProfile;
  engine: Engine;
  prices: PriceSource;
  log: Logger;
  assets: readonly Asset[];
  /** "Now" for outcome τ (unix seconds). */
  clock: () => number | null;
  perpCfg?: Partial<Record<Asset, PerpQuoteConfig>>;
  outcomeCfg?: OutcomeQuoteConfig;
  /**
   * Max price age (wall seconds) before an asset's quotes are pulled. Defaults match the
   * program's max_oracle_age_sec (INTERFACE §4: SOL 90, BTC 120): past that the program
   * rejects margin checks anyway.
   */
  maxPriceAge?: Partial<Record<Asset, number>>;
  minRequoteSec?: { perp: number; outcome: number };
  /** Re-place perp quotes at least this often even when unchanged (failover heartbeat; primary only). */
  heartbeatSec?: number;
  /** Program v0.5: quotes expire this long after placement and are re-placed shortly before. */
  quoteTtlSec?: { perp: number; outcome: number; near?: number };
  /** Non-urgent requotes per tick (urgent: perps and outcomes in their last 15 min). */
  maxRequotesPerTick?: number;
  /** Refreshes of expiring/unplaced quotes allowed per tick when many are due (default 30). */
  catchUpPerTick?: number;
  /** Stale price: hold resting quotes this long before pulling them (default STALE_HOLD_SEC). */
  staleHoldSec?: number;
  /** Markets requoted in parallel (default 4). */
  concurrency?: number;
  /** Near-expiry price changes sent per tick, worst-priced first (default 10); refreshes and fills always go. */
  maxNearChangesPerTick?: number;
}

export interface MmState {
  /** expiresAt (v0.5): when these quotes stop filling on-chain. */
  placed: Map<string, { orders: QuoteOrder[]; at: number; expiresAt?: number; spot?: number }>;
  /** Last price read successfully per asset (a failed read falls back to it while within max age). */
  lastQuote?: Map<Asset, Quote>;
  /** Since when each asset's price has been older than the program's max age. */
  staleSince?: Map<Asset, number>;
  /** How long the last tick took (s): quotes are refreshed early enough to survive the next one. */
  lastTickSec?: number;
  /** Last inventory read per market (perp size, or YES − NO): used when a read fails. */
  inventory?: Map<string, number>;
}

export function newMmState(): MmState {
  return { placed: new Map(), lastQuote: new Map(), staleSince: new Map(), inventory: new Map() };
}

/**
 * Stale price policy (after short staleness episodes of the price feed):
 *   fresh   price age ≤ the program's max_oracle_age_sec (SOL 90 s, BTC 120 s, read from Config):
 *           quote normally
 *   hold    older than that for ≤ STALE_HOLD_SEC: place nothing new (the program would refuse it
 *           anyway) but leave resting quotes alone; they expire on their own (v0.5). Books in their
 *           last 15 min are still pulled at once (near expiry a stale price is too far off)
 *   pull    older than that for > STALE_HOLD_SEC: pull the asset's quotes
 * A failed price READ (e.g. an RPC 429) is not staleness: the last good price is used while it is
 * within the max age. Without this, one failed read would pull every BTC book.
 */
export const STALE_HOLD_SEC = 300;
/** Quotes that would live less than this after sending are pulled instead (the tx lands later). */
export const MIN_QUOTE_LIFE_SEC = 10;
export type PriceMode = "fresh" | "hold" | "pull";

export interface MmReport {
  requoted: number;
  pulled: number;
  skipped: number;
  /** Non-urgent requotes left for a later tick (per-tick budget). */
  deferred?: number;
  /** Active books whose quotes have expired on-chain without a refresh (should stay 0). */
  expiredBooks?: number;
  /** Refreshes sent after the previous quotes had already expired (the book was empty meanwhile). */
  lapsed?: number;
  /** Seconds those books had no quotes, summed. */
  lapsedSec?: number;
  /** Near-expiry books priced with a fresh price read at send time (F10). */
  repricedAtSend?: number;
  /** Near-expiry books re-priced mid-tick because spot moved > 2 sigma of their remaining time (F10). */
  fastRepriced?: number;
  /** Near-expiry books pulled because no fresh price was available at send time (F10). */
  fastPulled?: number;
  errors: string[];
}

export async function mmTick(d: MmDeps, s: MmState, wallNow: number, markets: readonly Market[]): Promise<MmReport> {
  // per-market state only for markets still listed: closed markets would otherwise stay in it for good
  const listed = new Set(markets.map((m) => m.id));
  for (const id of s.placed.keys()) if (!listed.has(id)) s.placed.delete(id);
  if (s.inventory) for (const id of s.inventory.keys()) if (!listed.has(id)) s.inventory.delete(id);
  const r: MmReport = { requoted: 0, pulled: 0, skipped: 0, errors: [] };
  const minReq = d.minRequoteSec ?? { perp: 3, outcome: 10 };
  const maxAge = { SOL: 90, BTC: 120, ...(d.maxPriceAge ?? {}) } as Record<Asset, number>;
  const now = d.clock();
  if (now === null) return r;

  const quotes = new Map<Asset, Quote | null>();
  const mode = new Map<Asset, PriceMode>();
  s.lastQuote ??= new Map();
  s.staleSince ??= new Map();
  for (const a of d.assets) {
    let q: Quote | undefined;
    try {
      q = await d.prices.get(a);
      s.lastQuote.set(a, q);
    } catch (e) {
      q = s.lastQuote.get(a); // a failed read is not staleness
      r.errors.push(`price ${a}: ${errMsg(e)}${q ? " (using the last good price)" : ""}`);
    }
    const age = q ? wallNow - q.publishTime : Number.POSITIVE_INFINITY;
    if (q && age <= maxAge[a]) {
      quotes.set(a, q);
      mode.set(a, "fresh");
      s.staleSince.delete(a);
      continue;
    }
    quotes.set(a, null);
    const since = s.staleSince.get(a) ?? wallNow;
    s.staleSince.set(a, since);
    const m: PriceMode = wallNow - since > (d.staleHoldSec ?? STALE_HOLD_SEC) ? "pull" : "hold";
    mode.set(a, m);
    d.log.warn(m === "pull" ? "stale price: pulling quotes" : "stale price: holding quotes (no new placements)", {
      asset: a,
      age: Number.isFinite(age) ? age : null,
      staleFor: wallNow - since,
    });
  }
  const sigma = new Map<Asset, number>();
  for (const a of d.assets) {
    try {
      sigma.set(a, await d.engine.getSigma(a));
    } catch (e) {
      r.errors.push(`sigma ${a}: ${errMsg(e)}`);
    }
  }

  // Accounts (cached scan), read at most once per tick and only when needed: roll targets stay
  // quoted, and expiring markets with opted-in legs get roll-close quotes.
  let acctsP: Promise<AccountSnapshot[] | null> | undefined;
  const accounts = () => (acctsP ??= d.engine.listAccounts({ all: true }).catch(() => null));
  let pinnedP: Promise<Set<string> | null> | undefined;
  const pinned = () => (pinnedP ??= accounts().then((a) => (a ? pinnedRollTargets(a, markets) : null)));
  let rollLegsP: Promise<ReturnType<typeof openRollLegs>> | undefined;
  const rollLegs = () => (rollLegsP ??= accounts().then((a) => (a ? openRollLegs(a, markets) : [])));
  // Two phases: first decide what every book needs, then send in priority
  // order under a per-tick budget, so no book can starve:
  //   0 urgent       perps and outcome books in their last 15 min: always sent
  //   1 refresh      quotes expiring soon (v0.5) or never placed: oldest first
  //   2 change       the price moved: oldest first
  // Before this, books were sent in expiry order, so the near-money hourly books (which change on
  // almost every oracle update) used the whole budget and the daily/weekly protection books'
  // quotes expired unrefreshed (no protection on offer from ~18:11Z until the 18:20Z mitigation).
  interface NearBook {
    asset: Asset;
    expiry: number;
    sigma: number;
    strike: number;
    side: OutcomeMarket["side"];
    /** The book's quotes for a given price (same inventory, roll legs and buy-back as decided). */
    priceWant: (spot: number, conf: number, at: number) => QuoteOrder[];
    ttlSec?: number;
    expiresCap?: number;
  }
  const nearBooks = new Map<string, NearBook>();
  // Fresh price for near-expiry sends (F10): re-read at most every 2 s; null when it can't be read
  // or is older than the program's max age (the book is then pulled until it can be re-priced).
  const freshAt = new Map<Asset, { at: number; q: Quote | null }>();
  const freshQuote = async (a: Asset): Promise<Quote | null> => {
    const t = d.clock() ?? wallNow;
    const c = freshAt.get(a);
    if (c && t - c.at < 4) return c.q;
    let q: Quote | null = null;
    try {
      const x = await d.prices.get(a);
      q = t - x.publishTime <= maxAge[a] ? x : null;
    } catch {
      q = null;
    }
    freshAt.set(a, { at: t, q });
    return q;
  };
  // F10 fast-market rule: a near-expiry book priced at spot0 is stale once spot moved > 2 sigma of its
  // remaining time, or once its resting quotes are on the wrong side of the model at the fresh price
  // (ask under model / bid over model by more than a cent: anyone could take value from it).
  const movedTooFar = (spot: number, spot0: number, nb: NearBook, at: number, orders?: readonly QuoteOrder[]) => {
    if (Math.abs(Math.log(spot / spot0)) > 2 * nb.sigma * Math.sqrt(Math.max(nb.expiry - at, 1) / SECONDS_PER_YEAR))
      return true;
    if (!orders?.length) return false;
    const fair = yesFairValue({
      spot,
      strike: nb.strike,
      sigma: nb.sigma,
      tauSeconds: Math.max(nb.expiry - at, 1),
      side: nb.side,
    });
    const ask = orders.filter((o) => o.side === "ask").reduce((m, o) => Math.min(m, o.price), 2);
    const bid = orders.filter((o) => o.side === "bid").reduce((m, o) => Math.max(m, o.price), -1);
    return ask < fair - 0.01 || bid > fair + 0.01;
  };
  interface Action {
    id: string;
    want: QuoteOrder[];
    cls: 0 | 1 | 2;
    age: number;
    perp: boolean;
    /** An empty book that should be quoted (new, or active again after a pull): sent first. */
    fill?: true;
    /** Live quotes about to expire: re-placed to keep the book from going empty. */
    refresh?: true;
    /** Seconds until the resting quotes expire (refreshes only). */
    lifeLeft?: number;
    /** Near-expiry book (last 15 min): re-priced at send with a fresh price (F10). */
    near?: NearBook;
    /** |model now - mid of the resting quotes| (near-expiry books are sent biggest first). */
    mis?: number;
    /** Spot the quotes were priced at (phase 1). */
    spot?: number;
    ttlSec?: number;
    expiresCap?: number;
  }
  const actions: Action[] = [];
  const apply = async (
    id: string,
    want: QuoteOrder[],
    minGap: number,
    heartbeatSec?: number,
    ttlSec?: number,
    o: {
      urgent?: boolean;
      expiresCap?: number;
      perp?: boolean;
      near?: NearBook;
      mis?: number;
      force?: boolean;
      crossed?: boolean;
    } = {},
  ) => {
    const prev = s.placed.get(id);
    // Heartbeat (MM failover): perps are re-placed at least every heartbeatSec even when unchanged,
    // so a standby MM can see the primary is alive from its changing order ids.
    // Expiry (program v0.5): quotes carry expires_at = now + ttl and are re-placed before it.
    const age = prev ? wallNow - prev.at : Number.POSITIVE_INFINITY;
    // Refresh lead: at least 60 s (ttl/3 for short lives), more when ticks run
    // long, so a refresh decided now is sent before the quotes lapse and the NEXT tick is not too
    // late either. With a fixed 60 s, ticks of 60-145 s (RPC 429 retries) let six BTC protection
    // books go without a live ask for ~10 min.
    const refreshAt =
      ttlSec !== undefined
        ? ttlSec - Math.min(ttlSec / 2, Math.max(Math.min(60, ttlSec / 3), 2 * (s.lastTickSec ?? 0) + 30))
        : undefined;
    const refreshDue = prev !== undefined && want.length > 0 && refreshAt !== undefined && age >= refreshAt;
    const beat =
      prev !== undefined && want.length > 0 && ((heartbeatSec !== undefined && age >= heartbeatSec) || refreshDue);
    if (prev && sameQuotes(prev.orders, want) && !beat && !o.force) {
      r.skipped++;
      return;
    }
    if (want.length === 0 && (!prev || prev.orders.length === 0)) return;
    if (want.length > 0 && prev && age < minGap && !beat && !o.force) {
      r.skipped++;
      return;
    }
    // An empty book that should be quoted is a fill, not a "change" (rungs active
    // again after a pull, and new rungs, waited behind older deferred changes for 4+ minutes).
    // Resting quotes on the wrong side of the model (a fair move; quote life 1200 s) are
    // sent like an empty book, ahead of ordinary changes, so a longer life never lets them drift.
    const fill = want.length > 0 && (!prev || prev.orders.length === 0 || o.crossed === true);
    const refresh = refreshDue && !fill;
    const cls = o.urgent ? 0 : refresh || fill ? 1 : 2;
    const lifeLeft = refresh && prev?.expiresAt !== undefined ? prev.expiresAt - wallNow : undefined;
    const spot0 = o.near ? quotes.get(o.near.asset)?.price : undefined;
    actions.push({
      id,
      want,
      cls,
      age,
      perp: o.perp === true,
      ...(fill ? { fill: true } : {}),
      ...(refresh ? { refresh: true } : {}),
      ...(lifeLeft !== undefined ? { lifeLeft } : {}),
      ...(ttlSec !== undefined ? { ttlSec } : {}),
      ...(o.expiresCap !== undefined ? { expiresCap: o.expiresCap } : {}),
      ...(o.near ? { near: o.near } : {}),
      ...(o.mis !== undefined ? { mis: o.mis } : {}),
      ...(spot0 !== undefined ? { spot: spot0 } : {}),
    });
  };
  const budget = d.maxRequotesPerTick ?? Number.POSITIVE_INFINITY;
  const exec = async (a: Action) => {
    try {
      if (a.want.length === 0) {
        await d.engine.cancelAll(a.id);
        s.placed.set(a.id, { orders: [], at: wallNow });
        r.pulled++;
        return;
      }
      // From the moment of sending, not the tick start: a tick can take ~55 s at the paced send
      // rate, and a life counted from its start let near-expiry quotes lapse just before the next
      // tick re-placed them (seen 18:53Z, 7 min before an hourly expiry).
      const sendNow = d.clock() ?? wallNow;
      let priced: number | undefined;
      if (a.near) {
        // price a near-expiry book with the price at send time, not the tick's start.
        const f = await freshQuote(a.near.asset);
        if (!f) {
          r.fastPulled = (r.fastPulled ?? 0) + 1;
          d.log.warn("near-expiry book pulled: no fresh price to re-price it", { market: a.id });
          await d.engine.cancelAll(a.id);
          s.placed.set(a.id, { orders: [], at: wallNow });
          r.pulled++;
          return;
        }
        a.want = a.near.priceWant(f.price, f.conf, sendNow);
        priced = f.price;
        r.repricedAtSend = (r.repricedAtSend ?? 0) + 1;
        if (a.want.length === 0) {
          const p0 = s.placed.get(a.id);
          if (p0?.orders.length) {
            await d.engine.cancelAll(a.id);
            r.pulled++;
          }
          s.placed.set(a.id, { orders: [], at: wallNow });
          return;
        }
      }
      const expiresAt =
        a.ttlSec !== undefined
          ? Math.floor(Math.min(sendNow + a.ttlSec, a.expiresCap ?? Number.POSITIVE_INFINITY))
          : undefined;
      if (expiresAt !== undefined && expiresAt - sendNow < MIN_QUOTE_LIFE_SEC) {
        // Decided before T − stopBeforeExpiry, sent (nearly) after it in a long tick: the tx lands
        // seconds later and the program refuses an expiry in the past (OrderExpired, 6035, seen
        // 04:49Z on 3 Dec); the book is due to be empty anyway.
        await d.engine.cancelAll(a.id);
        s.placed.set(a.id, { orders: [], at: wallNow });
        r.pulled++;
        return;
      }
      const prev = s.placed.get(a.id);
      if (prev?.orders.length && prev.expiresAt !== undefined && sendNow > prev.expiresAt) {
        r.lapsed = (r.lapsed ?? 0) + 1;
        r.lapsedSec = (r.lapsedSec ?? 0) + (sendNow - prev.expiresAt);
        d.log.warn("quotes lapsed before their refresh", { market: a.id, emptyForSec: sendNow - prev.expiresAt });
      }
      await d.engine.replaceQuotes(a.id, a.want, expiresAt !== undefined ? { expiresAt } : undefined);
      s.placed.set(a.id, {
        orders: a.want,
        at: wallNow,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        ...(priced !== undefined ? { spot: priced } : a.spot !== undefined ? { spot: a.spot } : {}),
      });
      r.requoted++;
    } catch (e) {
      r.errors.push(`${a.id}: ${errMsg(e)}`);
    }
  };

  try {
    await d.engine.prefetch?.(markets.map((m) => m.id));
  } catch (e) {
    // The batched read failed (public RPC throttling): end the tick here rather than fall back to one
    // read per book, which multiplied the throttling (112 single reads were once refused in a tick).
    r.errors.push(`prefetch: ${errMsg(e)} (tick skipped)`);
    s.lastTickSec = 0;
    return r;
  }
  // A failed inventory read (an RPC 429) must not skip the book: that skipped its refresh too and
  // let protection books go without quotes. The last inventory
  // read is used instead; it changes only on fills, and the program checks margin on every order.
  s.inventory ??= new Map();
  const inventoryOf = async (id: string, read: () => Promise<number>): Promise<number> => {
    try {
      const v = await read();
      s.inventory!.set(id, v);
      return v;
    } catch (e) {
      const last = s.inventory!.get(id);
      if (last === undefined) throw e;
      r.errors.push(`${id}: inventory read failed, using the last one: ${errMsg(e)}`);
      return last;
    }
  };
  const one = async (m: Market): Promise<void> => {
    if (!d.assets.includes(m.asset)) return;
    const q = quotes.get(m.asset) ?? null;
    try {
      if (m.kind === "perp") {
        const inv = await inventoryOf(m.id, async () => {
          const own = await d.engine.ownAccount(m.id);
          return own.perp?.marketId === m.id ? own.perp.size : 0;
        });
        const cfg = d.perpCfg?.[m.asset] ?? DEFAULT_PERP_QUOTES[m.asset];
        if (!q && mode.get(m.asset) === "hold") return; // resting quotes stay; they expire on their own
        await apply(
          m.id,
          q ? perpQuotes(q.price, q.conf, inv, cfg) : [],
          minReq.perp,
          d.heartbeatSec,
          d.quoteTtlSec?.perp,
          { urgent: true, perp: true },
        );
        return;
      }
      const om = m as OutcomeMarket;
      if (om.settled) return;
      // Re-centred ladder: stop quoting rungs with no open position that left the active set, so the keeper can close them.
      // Roll targets of open auto-roll legs stay quoted (the roll buys there); if the accounts
      // can't be read this tick, nothing is pulled.
      if (q && superseded(om, q.price, d.ladder) && (await pinned())?.has(om.id) === false) {
        if (!s.placed.has(om.id)) {
          // Unknown after an MM restart: look at the book, so quotes from a previous run still get pulled.
          const b = await d.engine.getBook(om.id);
          if (b.bids.length + b.asks.length > 0) {
            await d.engine.cancelAll(om.id);
            r.pulled++;
          }
          s.placed.set(om.id, { orders: [], at: wallNow });
          return;
        }
        await apply(om.id, [], 0);
        return;
      }
      const sg = om.sigma ?? sigma.get(om.asset);
      // Stale price: hold resting quotes (they expire on their own), except near expiry.
      if (!q && mode.get(om.asset) === "hold" && om.expiry - now >= 900) return;
      if (!q || sg === undefined) {
        await apply(om.id, [], 0, undefined, undefined, { urgent: om.expiry - now < 900 });
        return;
      }
      const inventory = await inventoryOf(om.id, async () => {
        const own = await d.engine.ownAccount(om.id);
        const pos = own.outcomes.find((p) => p.marketId === om.id);
        return pos ? pos.yes - pos.no : 0;
      });
      const cfg = d.outcomeCfg ?? DEFAULT_OUTCOME_QUOTES;
      // Roll-close quotes on an expiring market with opted-in legs, from 2 min before the
      // program's roll window until the quotes stop before expiry.
      const [wStart] = rollWindow(om);
      let rollYes = 0;
      let rollNo = 0;
      if (now >= wStart - 120 && om.expiry - now > cfg.stopBeforeExpiry) {
        const legs = (await rollLegs()).filter((l) => l.market.id === om.id);
        rollYes = legs.filter((l) => l.yesHeld).reduce((x, l) => x + l.contracts, 0);
        rollNo = legs.filter((l) => !l.yesHeld).reduce((x, l) => x + l.contracts, 0);
      }
      const priceWant = (spot: number, conf: number, at: number): QuoteOrder[] => {
        const fvAt = { spot, strike: om.strike, sigma: sg, tauSeconds: om.expiry - at, side: om.side };
        const { orders } = outcomeQuotes({ ...fvAt, conf, inventory }, cfg);
        let w = orders;
        if ((rollYes || rollNo) && om.expiry - at > cfg.stopBeforeExpiry)
          w = withRollClose(orders, rollCloseQuotes(fvAt, rollYes, rollNo));
        // Buy back protection the MM is short at >= 90% of model, while quoting.
        if (inventory < 0 && orders.length > 0) w = withBuyBack(w, buyBackQuote(fvAt, -inventory));
        return w;
      };
      const want = priceWant(q.price, q.conf, now);
      // Near expiry: short-lived quotes (150 s, ~2.5 MM ticks) that never outlive T − stopBeforeExpiry, so the last
      // minutes are covered on-chain even if the next requote is late (program v0.5 expiry).
      const tau = om.expiry - now;
      // The near-expiry treatment (150 s life, priced at send, must-send refreshes) is for hourly and
      // 10-minute books only (~40 Protect rungs reach their last 15 min together
      // before the daily expiry; with them it overloaded the MM: 140-200 s ticks, 12 lapses a tick).
      // Protect rungs keep their normal life, capped at T - stopBeforeExpiry, and the wrong-side check.
      const nearSeries = !isProtectSeries(om.series);
      const ttl = d.quoteTtlSec
        ? nearSeries && tau < cfg.maxHalfSpread.nearSec
          ? Math.min(d.quoteTtlSec.near ?? 150, d.quoteTtlSec.outcome)
          : d.quoteTtlSec.outcome
        : undefined;
      // Hourly books are high-delta for their whole hour (asks 10-30c under model in a
      // rally while the book was still 'far' from expiry): treated like near-expiry books all hour.
      if ((nearSeries && tau < 900) || om.series === "predict-hourly") {
        const nb: NearBook = {
          asset: om.asset,
          expiry: om.expiry,
          sigma: sg,
          strike: om.strike,
          side: om.side,
          priceWant,
          ...(ttl !== undefined ? { ttlSec: ttl } : {}),
          expiresCap: om.expiry - cfg.stopBeforeExpiry,
        };
        nearBooks.set(om.id, nb);
        const prev = s.placed.get(om.id);
        const fair = yesFairValue({ spot: q.price, strike: om.strike, sigma: sg, tauSeconds: tau, side: om.side });
        const bb = prev?.orders.filter((x) => x.side === "bid").reduce((m, x) => Math.max(m, x.price), 0) ?? 0;
        const ba = prev?.orders.filter((x) => x.side === "ask").reduce((m, x) => Math.min(m, x.price), 1) ?? 1;
        const mis = prev?.orders.length ? Math.abs(fair - (bb + ba) / 2) : 1;
        const force = !!prev?.orders.length && prev.spot !== undefined && movedTooFar(q.price, prev.spot, nb, now);
        await apply(om.id, want, minReq.outcome, undefined, ttl, {
          urgent: true,
          expiresCap: om.expiry - cfg.stopBeforeExpiry,
          near: nb,
          mis: force ? 2 + mis : mis,
          force,
        });
      } else {
        const prev = s.placed.get(om.id);
        let crossed = false;
        if (prev?.orders.length) {
          const fair = yesFairValue({ spot: q.price, strike: om.strike, sigma: sg, tauSeconds: tau, side: om.side });
          const ask = prev.orders.filter((x) => x.side === "ask").reduce((m, x) => Math.min(m, x.price), 2);
          const bid = prev.orders.filter((x) => x.side === "bid").reduce((m, x) => Math.max(m, x.price), -1);
          crossed = ask < fair - 0.01 || bid > fair + 0.01;
        }
        await apply(om.id, want, minReq.outcome, undefined, ttl, {
          urgent: false,
          expiresCap: om.expiry - cfg.stopBeforeExpiry,
          crossed,
        });
      }
    } catch (e) {
      r.errors.push(`${m.id}: ${errMsg(e)}`);
    }
  };
  // Phase 1: decide (reads only), perps first, then outcomes nearest expiry first.
  const order = [...markets].sort((a, b) => (a.kind === "perp" ? -1 : b.kind === "perp" ? 1 : a.expiry - b.expiry));
  const conc = Math.max(1, d.concurrency ?? 4);
  for (let i = 0; i < order.length; i += conc) await Promise.all(order.slice(i, i + conc).map(one));
  // Phase 2: send, in this order (empty books and keep-alive
  // refreshes ahead of price changes; the 10-minute series keeps 6 books in their last 15 min):
  //   perps                                              always
  //   fills: empty books that should be quoted           with the next two, up to max(budget, catch-up)
  //   refreshes of live quotes, soonest to lapse first
  //   near-expiry books (last 15 min)                    always
  //   changes (the price moved), oldest first            the remaining allowance
  const expiryOf = new Map(markets.map((m) => [m.id, m.kind === "outcome" ? m.expiry : 0]));
  actions.sort((x, y) => x.cls - y.cls || y.age - x.age || (expiryOf.get(x.id) ?? 0) - (expiryOf.get(y.id) ?? 0));
  const perps = actions.filter((a) => a.perp);
  // near-expiry books right after the perps, biggest mispricing first, each priced at send.
  // Bounded: before the daily 08:00Z expiry ~33 books are near-expiry at once and
  // ticks ran 115-122 s. At most maxNearChangesPerTick price changes per tick, worst-priced first;
  // refreshes (else they lapse) and empty books always go; the rest wait a tick, and the
  // between-sends model-cross check still re-prices any that become wrong.
  const nearAll = actions.filter((a) => !a.perp && a.cls === 0).sort((x, y) => (y.mis ?? 0) - (x.mis ?? 0));
  const nearMust = nearAll.filter((a) => a.refresh || a.fill || !a.near);
  const nearChanges = nearAll.filter((a) => !(a.refresh || a.fill || !a.near));
  const nearCap = d.maxNearChangesPerTick ?? 10;
  // Ties (new books: nothing resting, same mispricing) go to the later expiry first, so at the hour the
  // new hourly set gets its first quotes before the new 10-minute set (Predict is the first thing a visitor trades).
  const near = [...nearMust, ...nearChanges.slice(0, nearCap)].sort(
    (x, y) => (y.mis ?? 0) - (x.mis ?? 0) || (y.near?.expiry ?? 0) - (x.near?.expiry ?? 0),
  );
  if (nearChanges.length > nearCap) r.deferred = (r.deferred ?? 0) + nearChanges.length - nearCap;
  const fills = actions.filter((a) => !a.perp && a.fill && a.cls !== 0);
  const keepAlive = actions
    .filter((a) => !a.perp && a.refresh && a.cls !== 0)
    .sort((x, y) => (x.lifeLeft ?? 0) - (y.lifeLeft ?? 0));
  const rest = [...fills, ...keepAlive, ...actions.filter((a) => !a.perp && !a.fill && !a.refresh && a.cls !== 0)];
  // Catch-up: after a long gap (host asleep, MM restart) many books need a refresh at once. Let up
  // to CATCH_UP fills and refreshes through per tick so protection books come back in a tick or two.
  const refreshes = fills.length + keepAlive.length;
  const allowed = Math.max(budget, Math.min(d.catchUpPerTick ?? 30, refreshes));
  const sent = rest.slice(0, allowed);
  const queue = [
    ...perps,
    ...near,
    ...sent.filter((a) => a.fill),
    ...sent.filter((a) => a.refresh),
    ...sent.filter((a) => !a.fill && !a.refresh),
  ];
  if (rest.length > allowed) r.deferred = (r.deferred ?? 0) + rest.length - allowed;
  // F10 fast-market rule: between sends, a resting near-expiry book whose spot moved more than
  // 2 sigma of its remaining time since it was priced goes to the front and is re-priced.
  const pending = new Set(queue.map((a) => a.id)); // still waiting to be sent
  const fastDone = new Set<string>(); // re-priced by this rule at most once per tick
  const fastCheck = async () => {
    for (const [id, nb] of nearBooks) {
      if (pending.has(id) || fastDone.has(id)) continue;
      const p = s.placed.get(id);
      if (!p?.orders.length || p.spot === undefined) continue;
      const f = await freshQuote(nb.asset);
      const at = d.clock() ?? wallNow;
      if (!f || !movedTooFar(f.price, p.spot, nb, at, p.orders)) continue;
      pending.add(id);
      fastDone.add(id);
      r.fastRepriced = (r.fastRepriced ?? 0) + 1;
      queue.unshift({
        id,
        want: p.orders,
        cls: 0,
        age: at - p.at,
        perp: false,
        near: nb,
        ...(nb.ttlSec !== undefined ? { ttlSec: nb.ttlSec } : {}),
        ...(nb.expiresCap !== undefined ? { expiresCap: nb.expiresCap } : {}),
      });
    }
  };
  while (queue.length) {
    const batch = queue.splice(0, conc);
    for (const a of batch) pending.delete(a.id);
    await Promise.all(batch.map(exec));
    if (nearBooks.size) await fastCheck();
  }
  // Health signal for the watchdog: active books whose quotes lapsed on-chain (the 18:11Z incident).
  // Books inside their last 2 min are expected to be empty and don't count.
  const stopSec = (d.outcomeCfg ?? DEFAULT_OUTCOME_QUOTES).stopBeforeExpiry;
  // Counted at the END of the tick (it used the tick start, so books that lapsed during a long tick
  // never showed: 0 throughout the 04:46-04:56Z incident).
  const endNow = d.clock() ?? wallNow;
  let expiredBooks = 0;
  for (const m of markets) {
    const p = s.placed.get(m.id);
    if (!p?.orders.length || p.expiresAt === undefined || p.expiresAt > endNow) continue;
    if (m.kind === "outcome" && (m.settled || m.expiry - endNow <= stopSec)) continue;
    expiredBooks++;
  }
  r.expiredBooks = expiredBooks;
  s.lastTickSec = Math.max(0, endNow - now);
  return r;
}
