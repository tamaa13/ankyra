/**
 * Public 1-minute / 1-hour OHLC from Coinbase Exchange (USD) and Binance spot (USDT),
 * used for the 10 Oct 2025 fixtures (landing-page numbers) and as the vol updater's fallback when
 * CoinGecko is unreachable.
 *
 *   Coinbase: GET https://api.exchange.coinbase.com/products/{SOL-USD}/candles?granularity=60&start=ISO&end=ISO
 *             rows [time, low, high, open, close, volume], newest first, ≤ 300 per call, start/end inclusive
 *   Binance:  GET https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1m&startTime=ms&endTime=ms&limit=1000
 *             rows [openTimeMs, "o", "h", "l", "c", ...], oldest first (public market-data mirror of api.binance.com)
 */
import type { Asset } from "@ankyra/shared";

export interface Candle {
  /** Bar open time, unix seconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export type CandleSource = "coinbase" | "binance";

export interface CandleSeries {
  source: CandleSource;
  /** Exchange market, e.g. SOL-USD or SOLUSDT. */
  market: string;
  quote: "USD" | "USDT";
  resolutionSeconds: number;
  urls: string[];
  candles: Candle[];
}

const UA = { "User-Agent": "ankyra-bots" };
const COINBASE = process.env.COINBASE_URL ?? "https://api.exchange.coinbase.com";
const BINANCE = process.env.BINANCE_URL ?? "https://data-api.binance.vision";

export const MARKETS: Readonly<Record<CandleSource, Readonly<Record<Asset, string>>>> = {
  coinbase: { SOL: "SOL-USD", BTC: "BTC-USD" },
  binance: { SOL: "SOLUSDT", BTC: "BTCUSDT" },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string, attempts = 4): Promise<unknown> {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: UA });
    if (r.ok) return r.json();
    if (i + 1 >= attempts || (r.status !== 429 && r.status < 500))
      throw new Error(`${url}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    await sleep(500 * 2 ** i);
  }
}

function dedupeSort(c: Candle[]): Candle[] {
  const m = new Map<number, Candle>();
  for (const x of c) m.set(x.t, x);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

/** Bars with open time in [from, to). */
export async function fetchCoinbase(
  asset: Asset,
  resolutionSeconds: 60 | 3600,
  from: number,
  to: number,
): Promise<CandleSeries> {
  const market = MARKETS.coinbase[asset];
  const urls: string[] = [];
  const out: Candle[] = [];
  const span = 300 * resolutionSeconds;
  for (let a = from; a < to; a += span) {
    const b = Math.min(a + span, to) - resolutionSeconds; // inclusive end
    const url = `${COINBASE}/products/${market}/candles?granularity=${resolutionSeconds}&start=${new Date(a * 1000).toISOString()}&end=${new Date(b * 1000).toISOString()}`;
    urls.push(url);
    const rows = (await getJson(url)) as number[][];
    for (const r of rows) out.push({ t: r[0]!, l: r[1]!, h: r[2]!, o: r[3]!, c: r[4]! });
    await sleep(150);
  }
  return {
    source: "coinbase",
    market,
    quote: "USD",
    resolutionSeconds,
    urls,
    candles: dedupeSort(out).filter((x) => x.t >= from && x.t < to),
  };
}

/** Bars with open time in [from, to). */
export async function fetchBinance(
  asset: Asset,
  resolutionSeconds: 60 | 3600,
  from: number,
  to: number,
): Promise<CandleSeries> {
  const market = MARKETS.binance[asset];
  const interval = resolutionSeconds === 60 ? "1m" : "1h";
  const urls: string[] = [];
  const out: Candle[] = [];
  const span = 1000 * resolutionSeconds;
  for (let a = from; a < to; a += span) {
    const b = Math.min(a + span, to) - 1;
    const url = `${BINANCE}/api/v3/klines?symbol=${market}&interval=${interval}&startTime=${a * 1000}&endTime=${b * 1000}&limit=1000`;
    urls.push(url);
    const rows = (await getJson(url)) as Array<[number, string, string, string, string]>;
    for (const r of rows)
      out.push({ t: r[0] / 1000, o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) });
    await sleep(150);
  }
  return {
    source: "binance",
    market,
    quote: "USDT",
    resolutionSeconds,
    urls,
    candles: dedupeSort(out).filter((x) => x.t >= from && x.t < to),
  };
}

export function fetchCandles(
  source: CandleSource,
  asset: Asset,
  resolutionSeconds: 60 | 3600,
  from: number,
  to: number,
): Promise<CandleSeries> {
  return source === "coinbase"
    ? fetchCoinbase(asset, resolutionSeconds, from, to)
    : fetchBinance(asset, resolutionSeconds, from, to);
}

/** Count of missing bars between first and last. */
export function missingBars(c: readonly Candle[], step: number): number {
  let g = 0;
  for (let i = 1; i < c.length; i++) g += Math.max(0, Math.round((c[i]!.t - c[i - 1]!.t) / step) - 1);
  return g;
}

/** Largest peak-to-trough fall, peak taken before the trough. */
export function maxDrawdown(c: readonly Candle[]): { pct: number; peak: Candle; trough: Candle } {
  let peak = c[0]!;
  let best = { pct: 0, peak, trough: peak };
  for (const x of c) {
    if (x.h > peak.h) peak = x;
    const dd = x.l / peak.h - 1;
    if (dd < best.pct) best = { pct: dd, peak, trough: x };
  }
  return best;
}
