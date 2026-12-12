// MOCK SOURCE (disclosed in the README): σ per asset, estimated the way the bots' vol service estimates the value it
// posts on-chain (bots/src/vol/estimate.ts): 30 days of hourly closes, realized volatility by the shared engine,
// clamped to [0.2, 3.0]. Used by the mock build only; on devnet σ is read from the program's Config.
// The hourly prices are CoinGecko's market chart over 30 days (it gives one price an hour for a span that long). If it
// does not answer, the route says so with a plain answer (not an error) and the page keeps its stated fallback values.

import { NextResponse } from "next/server";
import { realizedVol, type Asset } from "@ankyra/shared";
import { GECKO_ID } from "@/lib/prices/gecko";
import { geckoGet } from "@/lib/server/coingecko";
import { memo } from "@/lib/server/memo";

const HOUR = 3600;
const DAYS = 30;

type Estimate = { sigma: number; bars: number; to: number };
type Body = { at: number; source: string; SOL: Estimate; BTC: Estimate };

/** one close per hour of the last 30 days (the last price CoinGecko has in each hour), oldest first */
async function closes(asset: Asset, from: number, to: number): Promise<number[]> {
  // (30 days of prices for a 30-day volatility: kept six hours in the shared cache, every instance)
  const j = (await geckoGet(
    "coingecko",
    `/coins/${GECKO_ID[asset]}/market_chart?vs_currency=usd&days=${DAYS}&precision=full`,
    { revalidate: 6 * 3600 },
  )) as { prices?: [number, number][] };
  const byHour = new Map<number, number>();
  for (const [ms, p] of j.prices ?? []) {
    const t = Math.floor(ms / 1000 / HOUR) * HOUR;
    if (t >= from && t < to && p > 0) byHour.set(t, p);
  }
  // (as the vol service: at least 90% of the bars, or the estimate is not used)
  if (byHour.size < 0.9 * DAYS * 24) throw new Error(`only ${byHour.size} hourly prices`);
  return [...byHour.entries()].sort((x, y) => x[0] - y[0]).map(([, c]) => c);
}

async function estimate(asset: Asset, to: number): Promise<Estimate> {
  try {
    const c = await closes(asset, to - DAYS * 24 * HOUR, to);
    return { sigma: Math.min(3, Math.max(0.2, realizedVol(c, HOUR))), bars: c.length, to };
  } catch (e) {
    console.warn(`[sigma] ${asset} from CoinGecko failed: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}

async function read(): Promise<Body> {
  const to = Math.floor(Date.now() / 1000 / HOUR) * HOUR;
  const [SOL, BTC] = await Promise.all([estimate("SOL", to), estimate("BTC", to)]);
  return { at: Date.now(), source: "CoinGecko hourly prices, 30 days", SOL, BTC };
}

const estimates = memo(read, () => 6 * 3600_000);

export async function GET() {
  const { last } = await estimates();
  // no source answered: say so plainly (the page keeps its fallback values, which the README states)
  if (!last) return NextResponse.json({ at: Date.now(), source: "none" }, { headers: { "Cache-Control": "no-store" } });
  // (the same for every visitor: the CDN may keep it an hour, so most reads never reach this function)
  return NextResponse.json(last.value, {
    headers: { "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=3600" },
  });
}
