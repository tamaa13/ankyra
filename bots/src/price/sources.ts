/**
 * Spot for the bots: the program's own push oracle (src/lib/oracle.ts), i.e. the price the program uses for margin,
 * funding and settlement, written from CoinGecko by src/pusher.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { Asset } from "@ankyra/shared";
import { oraclePda } from "../chain/layout.ts";
import { readOracle } from "../lib/oracle.ts";

export interface Quote {
  price: number;
  conf: number;
  /** Unix seconds (CoinGecko's last_updated_at). */
  publishTime: number;
  source: "oracle";
}

export interface PriceSource {
  get(asset: Asset): Promise<Quote>;
}

/** Serve a cached value for `ttlMs` so several loops in one process share RPC calls. */
function cached(inner: (a: Asset) => Promise<Quote>, ttlMs: number): PriceSource {
  const cache = new Map<Asset, { at: number; q: Promise<Quote> }>();
  return {
    get(asset) {
      const c = cache.get(asset);
      if (c && Date.now() - c.at < ttlMs) return c.q;
      const q = inner(asset);
      cache.set(asset, { at: Date.now(), q });
      q.catch(() => cache.delete(asset));
      return q;
    },
  };
}

/** Where the program reads each asset's price (Config.assets[a].oracle); defaults to the oracle PDA. */
export type OracleResolver = (asset: Asset) => Promise<PublicKey>;
export const pdaResolver: OracleResolver = async (a) => oraclePda(a);

export function oracleSource(conn: Connection, ttlMs = 2000, resolve: OracleResolver = pdaResolver): PriceSource {
  return cached(async (a) => {
    const o = await readOracle(conn, a, await resolve(a));
    return { price: o.price, conf: 0, publishTime: o.publishTime, source: "oracle" };
  }, ttlMs);
}

/** Throws if the quote is older than maxAgeSec relative to `now` (wall clock). */
export function assertFresh(q: Quote, now: number, maxAgeSec: number): Quote {
  if (now - q.publishTime > maxAgeSec) throw new Error(`stale ${q.source} price: ${now - q.publishTime}s old`);
  return q;
}
