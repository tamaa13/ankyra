// Where the chart's history comes from, per candle size, and how each answer becomes candles. Every source is
// CoinGecko. The route (app/api/prices/history) asks them in tiers and caches; this file only knows the sources, so it
// can be tested with canned answers (candles.test.ts). The fetching, with the key, is lib/server/coingecko.ts.
//   1. CoinGecko OHLC          candles of CoinGecko's aggregated price. Its timestamps are each candle's close, moved
//                              here to its start. 4-hour candles from the 30-day OHLC as they come (any plan); on the
//                              paid plan also hourly and daily candles and older pages (interval=hourly|daily,
//                              /ohlc/range). Nothing shorter than an hour.
//   2. CoinGecko on-chain      candles of the trades in one Solana pool per asset (lib/prices/gecko.ts, DEX_POOL),
//                              from CoinGecko's on-chain DEX data: every size, older pages too. The 1-, 5- and 15-minute
//                              candles come from here: the aggregated price has nothing finer than five minutes.
//   3. CoinGecko market chart  prices, not candles (each candle is drawn from the prices that fall in it): about every
//                              five minutes for the last day, hourly for a month, daily for a year. Newest page only, no
//                              1m. Asked when neither of the others answers.

import { DEX_POOL, GECKO_ID, type GeckoAsset } from "@/lib/prices/gecko";
import { aggregate, minutesOf, bucket, type Candle, type Tf } from "@/lib/prices/timeframes";

export type HistoryAsset = GeckoAsset;
export type Kind = "candles" | "prices";
/** "coingecko": the coin API (`/coins/…`) · "onchain": the on-chain DEX API (`/networks/…`) */
export type Api = "coingecko" | "onchain";
export type Get = (api: Api, path: string) => Promise<unknown>;
export type Source = {
  /** one per source (a source that failed is set aside by this name) */
  name: string;
  kind: Kind;
  /** what the chart's legend calls it for one asset, when that is not the name */
  label?: (asset: HistoryAsset) => string;
  /** the page of candles ending now (`before` null) or just before a time; null when the source has no such thing */
  read(asset: HistoryAsset, tf: Tf, before: number | null): Promise<Candle[] | null>;
};

/** candles asked for per page */
export const WANT = 300;

/** candles from a line of prices: each candle holds the prices that fall in it, and opens where the one before closed */
export function fromLine(points: [number, number][], minutes: number): Candle[] {
  const by = new Map<number, Candle>();
  let prev: number | null = null;
  for (const [ms, p] of [...points].sort((a, b) => a[0] - b[0])) {
    if (!(p > 0)) continue;
    const t = bucket(ms, minutes);
    const c = by.get(t);
    if (c) {
      c[2] = Math.max(c[2], p);
      c[3] = Math.min(c[3], p);
      c[4] = p;
    } else {
      const open = prev ?? p;
      by.set(t, [t, open, Math.max(open, p), Math.min(open, p), p]);
    }
    prev = p;
  }
  return [...by.values()];
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const sec = (ms: number) => Math.floor(ms / 1000);
/** CoinGecko's OHLC rows, [close time ms, open, high, low, close], as candles from their start */
const ohlcRows = (rows: unknown, step: number): Candle[] =>
  (rows as number[][]).map((r) => [r[0] - step, r[1], r[2], r[3], r[4]] as Candle).sort((x, y) => x[0] - y[0]);
/** the on-chain OHLCV answer's rows, [start s, open, high, low, close, volume], newest first, as candles oldest first */
const dexRows = (j: unknown): Candle[] =>
  ((j as { data?: { attributes?: { ohlcv_list?: number[][] } } } | null)?.data?.attributes?.ohlcv_list ?? [])
    .map((r) => [r[0] * 1000, r[1], r[2], r[3], r[4]] as Candle)
    .sort((x, y) => x[0] - y[0]);

/** the on-chain OHLCV's timeframe and aggregate for each candle size */
const DEX_TF: Record<Tf, [string, number]> = {
  "1m": ["minute", 1],
  "5m": ["minute", 5],
  "15m": ["minute", 15],
  "1h": ["hour", 1],
  "4h": ["hour", 4],
  "1D": ["day", 1],
};
/** days of CoinGecko's market chart to ask for, per candle size (it chooses how often it has a price by the span asked) */
const CHART_DAYS: Partial<Record<Tf, number>> = { "5m": 1, "15m": 1, "1h": 30, "4h": 30, "1D": 365 };

/** the three sources; `paid`: the paid plan's parameters may be asked for (lib/server/coingecko.ts) */
export function candleSources(get: Get, paid: boolean): { ohlc: Source; dex: Source; chart: Source } {
  const ohlc: Source["read"] = async (asset, tf, before) => {
    const id = GECKO_ID[asset];
    // (the 30-day OHLC is in 4-hour candles on every plan)
    if (tf === "4h" && before === null)
      return ohlcRows(await get("coingecko", `/coins/${id}/ohlc?vs_currency=usd&days=30&precision=full`), 4 * HOUR);
    if (!paid) return null;
    if (tf === "1h" && before === null)
      return ohlcRows(
        await get("coingecko", `/coins/${id}/ohlc?vs_currency=usd&days=14&interval=hourly&precision=full`),
        HOUR,
      );
    if (tf === "1D")
      return ohlcRows(
        await get(
          "coingecko",
          before === null
            ? `/coins/${id}/ohlc?vs_currency=usd&days=180&interval=daily&precision=full`
            : `/coins/${id}/ohlc/range?vs_currency=usd&from=${sec(before - 180 * DAY)}&to=${sec(before - 1000)}&interval=daily`,
        ),
        DAY,
      );
    if (tf !== "1h" && tf !== "4h") return null;
    // an older page of hours, ending just before the time asked (at most 31 days in one answer); 4-hour candles are
    // grouped from them, and one cut short at the start is left out
    const span = tf === "1h" ? WANT * HOUR : 31 * DAY;
    const hours = ohlcRows(
      await get(
        "coingecko",
        `/coins/${id}/ohlc/range?vs_currency=usd&from=${sec(before! - span)}&to=${sec(before! - 1000)}&interval=hourly`,
      ),
      HOUR,
    );
    if (tf === "1h") return hours;
    const out = aggregate(hours, 240);
    if (out.length && hours[0][0] !== out[0][0]) out.shift();
    return out;
  };
  const dex: Source["read"] = async (asset, tf, before) => {
    const [unit, agg] = DEX_TF[tf];
    const page = `aggregate=${agg}&limit=${WANT}&currency=usd&token=base${before === null ? "" : `&before_timestamp=${sec(before)}`}`;
    return dexRows(await get("onchain", `/networks/solana/pools/${DEX_POOL[asset].address}/ohlcv/${unit}?${page}`));
  };
  const chart: Source["read"] = async (asset, tf, before) => {
    const days = CHART_DAYS[tf];
    if (!days || before !== null) return null;
    const j = (await get(
      "coingecko",
      `/coins/${GECKO_ID[asset]}/market_chart?vs_currency=usd&days=${days}&precision=full`,
    )) as { prices: [number, number][] };
    return fromLine(j.prices, minutesOf(tf));
  };
  return {
    ohlc: { name: "CoinGecko", kind: "candles", read: ohlc },
    dex: {
      name: "CoinGecko on-chain",
      kind: "candles",
      label: (a) => `${DEX_POOL[a].dex}'s ${DEX_POOL[a].pair} pool on Solana (CoinGecko on-chain data)`,
      read: dex,
    },
    chart: { name: "CoinGecko market chart", kind: "prices", label: () => "CoinGecko", read: chart },
  };
}

/**
 * A source's answer made fit to send: well-formed candles only, oldest first, none from the future, none at or past
 * `before`, at most a page. The newest page must have a good run of candles and reach the present, or it is refused
 * (the next source is asked). An older page may be empty: the asset's history starts there.
 */
export function usable(raw: readonly Candle[], tf: Tf, before: number | null, now: number): Candle[] {
  const step = minutesOf(tf) * 60_000;
  const candles = raw
    .filter(
      (c) =>
        c.length >= 5 &&
        c.every((v) => Number.isFinite(v)) &&
        c[4] > 0 &&
        c[0] <= now &&
        (before === null || c[0] < before),
    )
    .sort((x, y) => x[0] - y[0])
    .slice(-WANT);
  if (before === null && (candles.length < 60 || now - candles[candles.length - 1][0] > 2 * step + 20 * 60_000))
    throw new Error(`only ${candles.length} recent candles`);
  return candles;
}

/** how long a source that failed is set aside before it is asked again */
export const SET_ASIDE_MS = 45_000;

/**
 * Which sources to ask, in which order, given which of them are set aside after a failure. The tiers in order, each
 * without its set-aside sources; then, so that a size never goes dark because the one source that has it failed
 * once, the set-aside ones after all, tier by tier. Each inner list is asked together (the first good answer wins);
 * the next list only if every source of the one before failed.
 */
export function askOrder<S>(tiers: readonly (readonly S[])[], setAside: (s: S) => boolean): S[][] {
  const awake = tiers.map((t) => t.filter((s) => !setAside(s))).filter((t) => t.length > 0);
  const asleep = tiers.map((t) => t.filter((s) => setAside(s))).filter((t) => t.length > 0);
  return [...awake, ...asleep];
}

/**
 * The first good answer from groups of sources. A group is asked together. The next group is asked as soon as the
 * one before it has failed altogether, and also once it has gone `hedgeMs` without an answer: a source that hangs
 * must not hold the others back (an upstream that takes its full timeout would otherwise cost that long before
 * anyone else is even asked). Whoever answers first wins; null when every source of every group failed.
 */
export function firstAnswer<S, T>(
  groups: readonly (readonly S[])[],
  ask: (s: S) => Promise<T>,
  hedgeMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    let next = 0;
    let failed = 0;
    let done = false;
    const finish = (v: T | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const launch = () => {
      if (done || next >= groups.length) return;
      const group = groups[next];
      next += 1;
      const hedge = setTimeout(launch, hedgeMs);
      Promise.any(group.map(ask)).then(
        (v) => {
          clearTimeout(hedge);
          finish(v);
        },
        () => {
          clearTimeout(hedge);
          failed += 1;
          if (failed === groups.length) finish(null);
          else launch();
        },
      );
    };
    if (!groups.length) finish(null);
    else launch();
  });
}

/** what the route says of an answer, so the page can tell it is the one it asked for */
export type Asked = { asset: HistoryAsset; tf: Tf; before: number | null };
export const sameAsk = (a: Partial<Asked> | null | undefined, b: Asked): boolean =>
  !!a && a.asset === b.asset && a.tf === b.tf && (a.before ?? null) === b.before;
