// The chart's history: candles of one asset in one of the chart's candle sizes, all from CoinGecko.
//   GET /api/prices/history?asset=SOL&tf=15m            the newest 300 or so candles, reaching the present
//   GET /api/prices/history?asset=SOL&tf=15m&before=MS  the page before that time (the reader went back in the chart)
// The sources are in lib/server/candles.ts, asked in tiers: CoinGecko's OHLC (its aggregated price: hourly, 4-hour and
// daily candles), then CoinGecko's on-chain DEX candles (the trades of one Solana pool per asset: every size, and the
// only one with 1-, 5- and 15-minute candles), then CoinGecko's market chart (prices that candles are drawn from).
// A tier that has nothing for a size passes at once; one that takes over 1.2 s without an answer has the next tier
// asked as well (each has four and a half seconds), and the first good answer wins. A good answer is kept for its
// timeframe's life (lib/server/geckoBudget historyLife: 5 minutes for 1-minute candles up to 30 for hourly and
// longer; six hours for an older page, which no longer changes; five minutes if that came back empty), here, in Next's
// shared Data Cache for every CoinGecko answer behind it, and at the CDN for the answer itself: the Demo key's budget
// (a few hundred calls a day for the whole web) is spent on new candles, not on visitors. The live candle is
// drawn from the oracle's price, so a history a few candles behind does not show. A failed or empty answer for the
// newest page is never kept.
// A source that failed is set aside for 45 s: as a whole if it could not be reached at all, for the one page asked if
// its answer was merely unfit. But a size is never left with nobody to ask: when every other source has failed or does
// not have that size, the set-aside ones are asked after all. Every failure is logged with what the upstream said
// (never the key: lib/server/coingecko.ts). The answer names its source, says whether it is candles or prices, and
// repeats what was asked (asset, size, before), so the page can tell it is the answer to its own question.
// Live candles come from elsewhere (the price route, or on devnet the on-chain oracle): see lib/prices/store.ts.

import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_TF, bucket, isTf, minutesOf, type Candle, type Tf } from "@/lib/prices/timeframes";
import {
  SET_ASIDE_MS,
  askOrder,
  candleSources,
  firstAnswer,
  usable,
  type HistoryAsset,
  type Kind,
  type Source,
} from "@/lib/server/candles";
import { geckoGet, paid } from "@/lib/server/coingecko";
import { historyLife } from "@/lib/server/geckoBudget";

type Body = {
  at: number;
  asset: HistoryAsset;
  tf: Tf;
  before: number | null;
  source: string;
  kind: Kind | null;
  minutes: number;
  candles: Candle[];
  /** false: nothing older than this page */ more: boolean;
};

const cache = new Map<string, Body>();
const pending = new Map<string, Promise<Body | null>>();
const skipUntil = new Map<string, number>();

/** CoinGecko's OHLC, then its on-chain DEX candles, then its market chart's prices: every answer behind them kept in
 *  the shared cache for `life` seconds */
const tiersFor = (life: number) => {
  const s = candleSources((api, path) => geckoGet(api, path, { revalidate: life }), paid());
  return [[s.ohlc], [s.dex], [s.chart]];
};
const skipKey = (s: Source, asset: HistoryAsset, tf: Tf, before: number | null) =>
  `${s.name}:${asset}:${tf}:${before === null ? "new" : "old"}`;
/** is this source set aside right now: as a whole (it could not be reached), or for this page (its answer was unfit) */
const setAside = (s: Source, asset: HistoryAsset, tf: Tf, before: number | null, now: number) =>
  now < Math.max(skipUntil.get(s.name) ?? 0, skipUntil.get(skipKey(s, asset, tf, before)) ?? 0);

/** one source: its candles if they are usable, else a failure that is logged and sets the source aside for a while */
async function one(s: Source, asset: HistoryAsset, tf: Tf, before: number | null): Promise<Body> {
  const raw = await s.read(asset, tf, before).catch((e: unknown) => e);
  // (a source that simply has no such page is not a failure, and is not remembered)
  if (raw === null) throw new Error("not offered");
  try {
    if (!Array.isArray(raw)) throw raw;
    const now = Date.now();
    const candles = usable(raw, tf, before, now);
    return {
      at: now,
      asset,
      tf,
      before,
      source: s.label?.(asset) ?? s.name,
      kind: s.kind,
      minutes: minutesOf(tf),
      candles,
      more: candles.length > 0,
    };
  } catch (e) {
    // (not reached, or refused: the source as a whole. An answer that was read but is unfit: this page only.)
    skipUntil.set(Array.isArray(raw) ? skipKey(s, asset, tf, before) : s.name, Date.now() + SET_ASIDE_MS);
    console.warn(
      `[prices/history] ${asset} ${tf}${before === null ? "" : " before " + new Date(before).toISOString()} from ${s.name} failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    throw e;
  }
}

/** how long a group of sources may go without an answer before the next group is asked as well */
const HEDGE_MS = 1200;

function load(asset: HistoryAsset, tf: Tf, before: number | null): Promise<Body | null> {
  const now = Date.now();
  // (the sources set aside are asked last, not never: see askOrder)
  const groups = askOrder(tiersFor(historyLife(tf, before !== null)), (s) => setAside(s, asset, tf, before, now));
  return firstAnswer(groups, (s) => one(s, asset, tf, before), HEDGE_MS);
}

/** a good answer may be kept by the CDN as long as here (it is the same for every visitor); none is never kept */
const json = (body: Body, life: number) =>
  NextResponse.json(body, {
    headers: {
      "Cache-Control":
        body.candles.length && life > 0 ? `public, s-maxage=${life}, stale-while-revalidate=${life}` : "no-store",
    },
  });

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const asset: HistoryAsset = q.get("asset") === "BTC" ? "BTC" : "SOL";
  const asked = q.get("tf");
  // (no size named: five minutes, as before the chart had sizes)
  const tf: Tf = isTf(asked) ? asked : asked === null ? "5m" : DEFAULT_TF;
  const minutes = minutesOf(tf);
  const b = Number(q.get("before"));
  // (an older page is asked for by the time of the chart's first candle: on the candle clock, so everyone shares it)
  const before = q.has("before") && Number.isFinite(b) && b > 0 ? bucket(b, minutes) : null;
  const key = `${asset}:${tf}:${before ?? "new"}`;
  const hit = cache.get(key);
  // (an older page that came back empty is kept five minutes: it may be the start of the history, or a bad moment)
  const life = before !== null && hit && !hit.candles.length ? 300 : historyLife(tf, before !== null);
  if (hit && Date.now() - hit.at < life * 1000)
    return json(hit, Math.max(0, Math.round(life - (Date.now() - hit.at) / 1000)));
  let p = pending.get(key);
  if (!p) {
    p = load(asset, tf, before).finally(() => pending.delete(key));
    pending.set(key, p);
  }
  const body = await p;
  if (body) {
    cache.delete(key);
    cache.set(key, body);
    // (the oldest answers go once there are many: older pages are kept for hours)
    while (cache.size > 400) cache.delete(cache.keys().next().value as string);
  }
  // An older answer is better than none, while it is not too old to join the present (ten minutes for the newest
  // page). With none at all the answer says so, and is not kept: the page shows that, and asks again.
  const old = hit && (before !== null || Date.now() - hit.at < 600_000) ? hit : null;
  return json(
    body ??
      old ?? {
        at: Date.now(),
        asset,
        tf,
        before,
        source: "none",
        kind: null,
        minutes,
        candles: [],
        more: before !== null,
      },
    body ? life : 0,
  );
}
