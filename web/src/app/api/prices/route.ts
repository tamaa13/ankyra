// Live SOL and BTC prices for the page. The price is the program's own oracle (CoinGecko's simple price as the team's
// pusher last wrote it on-chain, read through the server's RPC): the price contracts settle on. Its 24-hour change
// comes from CoinGecko's simple price, asked at most every 15 minutes and shared by every server instance through
// Next's Data Cache: the Demo key's 10,000 calls a month (a few hundred a day for the whole web) cannot carry a
// read every few seconds, which a two-second poll from every page would cost. When the oracle cannot be read, CoinGecko's
// own price, at most once a minute, and the answer says which source it came from. CoinGecko's figures are judged by
// their own time, not the cache's: older than twice their cache life, they are asked for again past the cache, and
// never served as current. When CoinGecko's daily budget is spent (lib/server/geckoBudget), or its figures stay old,
// the 24-hour figure is left out: the price itself never depends on it.

import { NextResponse } from "next/server";
import { openFresh, openOf, type GeckoAsset, type SimplePrice } from "@/lib/prices/gecko";
import { simplePrice } from "@/lib/server/coingecko";
import { memo } from "@/lib/server/memo";
import { oraclePrices } from "@/lib/server/oracle";

export const runtime = "nodejs";

type Tick = {
  price: number;
  open24h: number | null;
  high24h: number | null;
  low24h: number | null;
  /** unix s the price is from */ updated: number;
};
type Body = { at: number; source: "coingecko" | "oracle"; SOL: Tick; BTC: Tick };

/** the 24-hour opens: asked for every 15 minutes, here and in the shared cache */
const OPENS_S = 15 * 60;
/** CoinGecko's own price when the oracle cannot be read: kept a minute */
const FALLBACK_S = 60;

/** CoinGecko's last good answer for the opens, and when it was asked for (ms) */
let opens: { at: number; j: Record<GeckoAsset, SimplePrice> | null } = { at: 0, j: null };

/** each asset's price 24 hours ago, from CoinGecko's price and its 24-hour change; null when it cannot be had, or
 *  when the last good answer is older than twice its life (a refresh that keeps failing must not leave it on) */
async function opens24h(): Promise<Record<GeckoAsset, number | null>> {
  const now = Date.now();
  if (now - opens.at >= OPENS_S * 1000) {
    try {
      opens = { at: now, j: await simplePrice(OPENS_S) };
    } catch (e) {
      console.warn(`[prices] no 24-hour figures from CoinGecko for now: ${e instanceof Error ? e.message : String(e)}`);
      // (asked again in a minute, not on every read)
      opens = { at: now - OPENS_S * 1000 + 60_000, j: opens.j };
    }
  }
  const { j } = opens;
  return { SOL: j && openFresh(j.SOL, now, 2 * OPENS_S), BTC: j && openFresh(j.BTC, now, 2 * OPENS_S) };
}

async function read(): Promise<Body> {
  const o24 = await opens24h();
  try {
    const o = await oraclePrices();
    const tick = (a: GeckoAsset, x: { price: number; publishTime: number }): Tick => ({
      price: x.price,
      open24h: o24[a],
      high24h: null,
      low24h: null,
      updated: x.publishTime,
    });
    return { at: Date.now(), source: "oracle", SOL: tick("SOL", o.SOL), BTC: tick("BTC", o.BTC) };
  } catch (e) {
    console.warn(
      `[prices] the oracle could not be read, CoinGecko's price: ${e instanceof Error ? e.message : String(e)}`,
    );
    const j = await simplePrice(FALLBACK_S);
    const tick = (a: GeckoAsset): Tick => ({
      price: j[a].price,
      open24h: openOf(j[a]),
      high24h: null,
      low24h: null,
      updated: j[a].updated,
    });
    return { at: Date.now(), source: "coingecko", SOL: tick("SOL"), BTC: tick("BTC") };
  }
}

// (the oracle through the RPC every 10 s at most per instance, whatever the number of pages polling)
const prices = memo(read, () => 10_000);

export async function GET() {
  const { last } = await prices();
  if (!last) return NextResponse.json({ error: "price source unavailable" }, { status: 502 });
  return NextResponse.json(last.value, { headers: { "Cache-Control": "no-store" } });
}
