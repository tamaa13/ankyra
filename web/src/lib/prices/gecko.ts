// CoinGecko, the source of every market price this app shows (the on-chain oracle carries CoinGecko's price too: the
// team's pusher writes it there, program/INTERFACE.md §0). This file is the part with no network and no key, used by
// the server routes and the pages alike: the assets' CoinGecko ids, the Solana pools whose trades make the short
// candles, the attribution CoinGecko's terms ask for, and how its answers are read. The fetching, with the key, is
// lib/server/coingecko.ts.

export type GeckoAsset = "SOL" | "BTC";

/** CoinGecko's coin ids */
export const GECKO_ID: Record<GeckoAsset, string> = { SOL: "solana", BTC: "bitcoin" };

/**
 * The pool on Solana whose trades make the 1-, 5- and 15-minute candles (CoinGecko's on-chain DEX data: its
 * aggregated prices have nothing finer than five minutes). Pinned, not looked up: the token's pool list, sorted by
 * reserve, is topped by pools of look-alike tokens. Each is its pair's deepest pool by daily volume on GeckoTerminal
 * on 11 Dec 2026 (SOL/USDC about $14M deep and $54M a day; cbBTC/USDC about $2.8M and $9M). The base token is the asset
 * (cbBTC: Coinbase's wrapped bitcoin), priced in USD.
 */
export const DEX_POOL: Record<GeckoAsset, { address: string; pair: string; dex: string }> = {
  SOL: { address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", pair: "SOL/USDC", dex: "Orca" },
  BTC: { address: "HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM", pair: "cbBTC/USDC", dex: "Orca" },
};

/** the attribution CoinGecko asks of everyone who shows its data, and where it links */
export const CREDIT = "Price data by CoinGecko";
export const COINGECKO_URL = "https://www.coingecko.com/";

/** one asset in CoinGecko's simple price: the price, its change over 24 hours (%), and when CoinGecko last updated it (unix s) */
export type SimplePrice = { price: number; change24h: number | null; updated: number };

/**
 * `/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true` read
 * into both assets. Throws when either is missing or not a positive price: a half answer is no answer.
 */
export function readSimple(j: unknown): Record<GeckoAsset, SimplePrice> {
  const one = (a: GeckoAsset): SimplePrice => {
    const row = (
      j as Record<string, { usd?: unknown; usd_24h_change?: unknown; last_updated_at?: unknown } | undefined> | null
    )?.[GECKO_ID[a]];
    const price = Number(row?.usd);
    const updated = Number(row?.last_updated_at);
    if (!(price > 0) || !Number.isFinite(price)) throw new Error(`no ${a} price in CoinGecko's answer`);
    const change = Number(row?.usd_24h_change);
    return {
      price,
      change24h: row?.usd_24h_change == null || !Number.isFinite(change) ? null : change,
      updated: Number.isFinite(updated) && updated > 0 ? updated : 0,
    };
  };
  return { SOL: one("SOL"), BTC: one("BTC") };
}

/** where the price stood 24 hours ago, from the price now and its change since (%) */
export const openOf = (p: SimplePrice): number | null =>
  p.change24h === null || p.change24h <= -100 ? null : p.price / (1 + p.change24h / 100);

/** both assets' price, 24-hour change and time, as readSimple reads them */
export const SIMPLE_PATH =
  "/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true&precision=full";

/** whether CoinGecko's figures for `p` are at most `maxAgeS` old at `nowMs` (an unknown time is not) */
const recent = (p: SimplePrice, nowMs: number, maxAgeS: number) => p.updated > 0 && nowMs / 1000 - p.updated <= maxAgeS;

/**
 * CoinGecko's simple price, current. `ask(false)` reads it through the shared cache, which keeps an answer `lifeS`
 * seconds; `ask(true)` asks CoinGecko itself. Figures older than twice that life come from a cache entry that stopped
 * being refreshed, so CoinGecko is asked again past the cache, and figures still that old throw: an old answer is never
 * passed on as current.
 */
export async function freshSimple(
  ask: (pastCache: boolean) => Promise<unknown>,
  nowMs: number,
  lifeS: number,
): Promise<Record<GeckoAsset, SimplePrice>> {
  const ok = (j: Record<GeckoAsset, SimplePrice>) => recent(j.SOL, nowMs, 2 * lifeS) && recent(j.BTC, nowMs, 2 * lifeS);
  const cached = readSimple(await ask(false));
  if (ok(cached)) return cached;
  const direct = readSimple(await ask(true));
  if (ok(direct)) return direct;
  const age = Math.round(nowMs / 1000 - Math.min(direct.SOL.updated, direct.BTC.updated));
  throw new Error(`CoinGecko's figures are ${age} s old, past ${2 * lifeS} s`);
}

/** an asset's 24-hour open while its figures are at most `maxAgeS` old at `nowMs`, null after */
export const openFresh = (p: SimplePrice, nowMs: number, maxAgeS: number): number | null =>
  recent(p, nowMs, maxAgeS) ? openOf(p) : null;
