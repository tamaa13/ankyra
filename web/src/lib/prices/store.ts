"use client";
// Prices for the whole app: one poll loop, shared.
//   the live price   on devnet the chain's oracle (feed(), called by the devnet client on every read); in the mock
//                    build the price route (CoinGecko, or the on-chain oracle when CoinGecko cannot be reached)
//   candles          one series per asset and candle size (./timeframes.ts), read when a page first shows that
//                    size: the newest page of history from the history route (CoinGecko's candles, from the first
//                    of its sources that has that size, and which one answered), older pages when the reader goes back in the chart, and every
//                    live price rolled into the newest candle of every series that is loaded
//   the 24 hours     computed from the five-minute series, which is always loaded; absent until it covers a day
// A series that would get a hole (a candle went by with no price: the tab slept, or the network did) has its newest
// page read again, so no candle is made up.
// A history that cannot be read (no source answered, or the request failed or took over twelve seconds) is said to be
// so (`status: "none"`) and read again by itself: after 2 s, 5 s, 15 s, then every 30 s; the chart says it and has a
// button that reads it at once. An answer is taken only if it is the answer to what was asked (the route repeats the
// asset, the size and the page), and an older page only if the series still begins where it did when it was asked for.

import { useEffect, useSyncExternalStore } from "react";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { dayOf, fold, leavesGap, minutesOf, prepend, splice, type Candle, type Tf } from "./timeframes";

export type { Candle, Tf };
/** (the price route's own 24-hour figures are not shown: the page computes them from the candles) */
export type Tick = { price: number; open24h: number | null; high24h: number | null; low24h: number | null };
/** the last 24 hours: where the price was a day ago, and the highest and lowest since */
export type Day = { open: number; high: number; low: number };
export type Prices = {
  /** "live": from the price route · "none": nothing read yet */
  mode: "live" | "none";
  at: number;
  SOL: Tick | null;
  BTC: Tick | null;
  /** where the live price that builds the newest candle comes from: the chain's oracle (devnet), or what the price
   *  route answered with (CoinGecko, or the on-chain oracle when CoinGecko cannot be reached). null until one is read. */
  live: "chain" | "coingecko" | "oracle" | null;
  /** null until the five-minute candles cover a day */
  day: Record<Asset, Day | null>;
  /** which history source the five-minute candles behind `day` came from */
  daySource: Record<Asset, string | null>;
  stale: boolean;
};

/** one asset's candles in one size */
export type Series = {
  /** oldest first */
  candles: Candle[];
  minutes: number;
  /** the history: still being read, here, or not available from any source (the series then holds live prices only) */
  status: "loading" | "ok" | "none";
  /** who answered with the history, and whether it sent candles or prices that candles were drawn from */
  source: string | null;
  kind: "candles" | "prices" | null;
  /** an older page is on its way */
  loadingMore: boolean;
  /** there is nothing older to read (or the series holds as much as it keeps) */
  exhausted: boolean;
  /** reads of the newest page in a row that brought nothing (it is read again by itself, later each time) */
  failures: number;
};
/** what the history route answers: the candles, who sent them, and what was asked (so the answer can be matched to its question) */
export type HistoryBody = {
  asset?: string;
  tf?: string;
  before?: number | null;
  minutes?: number;
  source: string;
  kind: "candles" | "prices" | null;
  candles: Candle[];
  more: boolean;
};
export type Ask = { asset: Asset; tf: Tf; before: number | null };

/** candles kept per series: ten pages. Going back further than that stops there. */
export const KEEP = 3000;

const blank = (tf: Tf): Series => ({
  candles: [],
  minutes: minutesOf(tf),
  status: "loading",
  source: null,
  kind: null,
  loadingMore: false,
  exhausted: false,
  failures: 0,
});

/** is this the answer to what was asked? Anything the answer says about its question must agree with the question. */
export function answers(body: unknown, ask: Ask): body is HistoryBody {
  const b = body as HistoryBody | null;
  if (!b || typeof b !== "object" || !Array.isArray(b.candles)) return false;
  if (b.asset !== undefined && b.asset !== ask.asset) return false;
  if (b.tf !== undefined && b.tf !== ask.tf) return false;
  if (b.minutes !== undefined && b.minutes !== minutesOf(ask.tf)) return false;
  if (b.before !== undefined && (b.before ?? null) !== ask.before) return false;
  return true;
}

/** how long to wait before reading a history again, after `failures` reads in a row brought nothing: 2 s, 5 s, 15 s, then every 30 s */
export function retryDelay(failures: number): number {
  return [2000, 5000, 15_000][Math.max(1, failures) - 1] ?? 30_000;
}

// ── a series, step by step (pure: tested in store.test.ts) ──────────────────────────────────────────────────────────
/** a live price rolled into the series; `gap` says a candle went by with no price, so the history should be read again */
export function withPrice(s: Series, at: number, p: number): { series: Series; gap: boolean } {
  const gap = leavesGap(s.candles, s.minutes, at);
  const candles = fold(s.candles, s.minutes, at, p);
  return { series: candles === s.candles ? s : { ...s, candles }, gap };
}

/** the newest page of history, read for the first time or again after a hole. A read that brought nothing (null, or
 *  no candles) leaves what is there and is counted; a series that has no history yet then says so. */
export function withNewest(s: Series, body: HistoryBody | null): Series {
  if (!body?.candles.length) return { ...s, status: s.status === "ok" ? "ok" : "none", failures: s.failures + 1 };
  const candles = splice(s.candles, body.candles, s.minutes);
  // (if what the series held from further back no longer joins the page, it is gone, and can be read again)
  const kept = s.candles.length > 0 && candles.length > 0 && s.candles[0][0] === candles[0][0];
  return {
    ...s,
    candles,
    status: "ok",
    source: body.source,
    kind: body.kind,
    exhausted: kept ? s.exhausted : false,
    failures: 0,
  };
}

/**
 * An older page put in front. `before`: the time it was asked to end before, which was the series' first candle then.
 * If the series no longer begins there (it was read again meanwhile), the page is not its page any more and is
 * dropped. An empty page means the history starts here; a failed read (null) changes nothing.
 */
export function withOlder(s: Series, body: HistoryBody | null, before?: number): Series {
  if (!body || (before !== undefined && s.candles[0]?.[0] !== before)) return { ...s, loadingMore: false };
  const candles = prepend(s.candles, body.candles);
  const added = candles.length - s.candles.length;
  return { ...s, candles, loadingMore: false, exhausted: !body.more || added === 0 || candles.length >= KEEP };
}

// ── the store ───────────────────────────────────────────────────────────────────────────────────────────────────────
const EMPTY: Prices = {
  mode: "none",
  at: 0,
  SOL: null,
  BTC: null,
  live: null,
  day: { SOL: null, BTC: null },
  daySource: { SOL: null, BTC: null },
  stale: false,
};
let state: Prices = EMPTY;
const series = new Map<string, Series>();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
const TFS: readonly Tf[] = ["1m", "5m", "15m", "1h", "4h", "1D"];
/** the series the 24-hour figures are computed from */
const DAY_TF: Tf = "5m";
const keyOf = (asset: Asset, tf: Tf) => `${asset}:${tf}`;

const emit = () => subs.forEach((f) => f());

function put(asset: Asset, tf: Tf, s: Series) {
  series.set(keyOf(asset, tf), s);
  if (tf === DAY_TF)
    state = {
      ...state,
      day: { ...state.day, [asset]: dayOf(s.candles, s.minutes, Date.now()) },
      daySource: { ...state.daySource, [asset]: s.status === "ok" ? s.source : null },
    };
}

/** one page from the history route, or null: the request failed, took over twelve seconds, was not the answer to what was asked, or no source had it */
async function page(asset: Asset, tf: Tf, before: number | null): Promise<HistoryBody | null> {
  try {
    const signal =
      typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(12_000) : undefined;
    const r = await fetch(`/api/prices/history?asset=${asset}&tf=${tf}${before === null ? "" : `&before=${before}`}`, {
      signal,
    });
    if (!r.ok) return null;
    const j: unknown = await r.json();
    // ("none": no source answered. For an older page that is a failed read, not the end of the history.)
    return answers(j, { asset, tf, before }) && j.source !== "none" ? j : null;
  } catch {
    return null;
  }
}

const reading = new Set<string>();
const again = new Map<string, ReturnType<typeof setTimeout>>();
/** read the newest page of a series: when it is first wanted, when it could not be read before, or after a hole */
async function seed(asset: Asset, tf: Tf) {
  const key = keyOf(asset, tf);
  if (reading.has(key)) return;
  reading.add(key);
  clearTimeout(again.get(key));
  const body = await page(asset, tf, null);
  reading.delete(key);
  const next = withNewest(series.get(key) ?? blank(tf), body);
  put(asset, tf, next);
  // (no history: it is read again by itself, a little later each time)
  if (next.status === "none")
    again.set(
      key,
      setTimeout(() => void seed(asset, tf), retryDelay(next.failures)),
    );
  emit();
}

/** read a series' history now (the chart's Retry): it shows as loading until the answer comes */
export function retrySeries(asset: Asset, tf: Tf) {
  const key = keyOf(asset, tf);
  const s = series.get(key);
  if (!s || s.status === "ok") return;
  put(asset, tf, { ...s, status: "loading" });
  emit();
  void seed(asset, tf);
}

/** start keeping a series (once): a page asks for the size it shows */
function ensureSeries(asset: Asset, tf: Tf) {
  const key = keyOf(asset, tf);
  if (series.has(key)) return;
  series.set(key, blank(tf));
  void seed(asset, tf);
}

const olderAfter = new Map<string, number>();
/** read the page before the series' first candle (the reader went back to where the chart ends) */
export async function loadOlder(asset: Asset, tf: Tf) {
  const key = keyOf(asset, tf);
  const s = series.get(key);
  if (
    !s ||
    s.loadingMore ||
    s.exhausted ||
    !s.candles.length ||
    s.status !== "ok" ||
    Date.now() < (olderAfter.get(key) ?? 0)
  )
    return;
  put(asset, tf, { ...s, loadingMore: true });
  emit();
  const before = s.candles[0][0];
  const body = await page(asset, tf, before);
  // (a read that failed is tried again, but not at once)
  if (!body) olderAfter.set(key, Date.now() + 10_000);
  const now = series.get(key);
  if (now) put(asset, tf, withOlder(now, body, before));
  emit();
}

const repairAfter = new Map<string, number>();
/** a live price into every series of the asset that is loaded */
function roll(asset: Asset, price: number, at: number) {
  for (const tf of TFS) {
    const key = keyOf(asset, tf);
    const s = series.get(key);
    if (!s) continue;
    const next = withPrice(s, at, price);
    if (next.series !== s) put(asset, tf, next.series);
    if (next.gap && at >= (repairAfter.get(key) ?? 0)) {
      repairAfter.set(key, at + 30_000);
      void seed(asset, tf);
    }
  }
}

/** set once feed() has been called: the candles then follow the chain's oracle, not the price route */
let fed = false;

/**
 * A price read from the chain's oracle (the devnet client calls this on every read). The chart then builds from the
 * same price the program uses, and keeps drawing when the outside price sources cannot be reached.
 */
export function feed(asset: Asset, price: number, at: number = Date.now()) {
  if (!(price > 0)) return;
  fed = true;
  if (state.live !== "chain") state = { ...state, live: "chain" };
  roll(asset, price, at);
  emit();
}

async function poll() {
  try {
    const r = await fetch("/api/prices", { cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    const j = (await r.json()) as { at: number; source?: "coingecko" | "oracle"; SOL: Tick; BTC: Tick };
    const at = Date.now();
    state = { ...state, mode: "live", at, SOL: j.SOL, BTC: j.BTC, stale: false };
    // (when the chain's oracle feeds the candles, this route's price is not rolled in as well)
    if (!fed) {
      state = { ...state, live: j.source ?? null };
      roll("SOL", j.SOL.price, at);
      roll("BTC", j.BTC.price, at);
    }
  } catch {
    state = { ...state, stale: true };
  }
  emit();
}

function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) {
    void poll();
    for (const a of ASSETS) ensureSeries(a, DAY_TF);
    timer = setInterval(poll, 2000);
  }
  return () => {
    subs.delete(f);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export const usePrices = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
export const getPrices = () => state;
export const subscribePrices = subscribe;

const WAITING: Record<Tf, Series> = {
  "1m": blank("1m"),
  "5m": blank("5m"),
  "15m": blank("15m"),
  "1h": blank("1h"),
  "4h": blank("4h"),
  "1D": blank("1D"),
};
/** one asset's candles in one size, read when first asked for and kept live from then on. `tf` null: not yet known. */
export function useSeries(asset: Asset, tf: Tf | null): Series {
  useEffect(() => {
    if (!tf || series.has(keyOf(asset, tf))) return;
    // (a moment's wait before a size is read for the first time: a reader stepping quickly through the sizes asks
    //  for the one they stop on, not for every one they passed)
    const t = setTimeout(() => ensureSeries(asset, tf), 150);
    return () => clearTimeout(t);
  }, [asset, tf]);
  const snap = () => (tf ? (series.get(keyOf(asset, tf)) ?? WAITING[tf]) : WAITING["15m"]);
  return useSyncExternalStore(subscribe, snap, () => (tf ? WAITING[tf] : WAITING["15m"]));
}
