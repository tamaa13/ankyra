/**
 * Where the pusher's prices come from: the hackathon's CoinGecko Analyst key (Pro API: last_updated_at
 * moves about every 25 s) with an automatic fallback to the public, keyless API, which moves about every 60–90 s.
 *   - Key refused (HTTP 401/403/429), CoinGecko Pro down, or the key past COINGECKO_API_KEY_EXPIRES: that round and
 *     the next FALLBACK_MS (10 min) use the public API, then the key is tried again.
 *   - One alert per incident: an error log line and `cgFallbackSince` in the pusher's state (the watchdog raises
 *     `pusher coingecko-fallback`); cleared, with one warn line, when the key works again.
 */
import type { Asset } from "@ankyra/shared";
import type { Logger } from "../lib/log.ts";
import { errMsg } from "../lib/log.ts";
import { CgHttpError, publicCgConfig, simplePrices } from "../lib/coingecko.ts";
import type { CgConfig, CgDeps, CgPrice } from "../lib/coingecko.ts";

export const FALLBACK_MS = 10 * 60_000;

export interface QuoteSourceDeps {
  /** The keyed config (cgConfig()); its plan is 'public' when there is no key or it expired. */
  keyed: CgConfig;
  log: Logger;
  nowMs?: () => number;
  /** Passed to simplePrices (tests: fetch and sleep). */
  cg?: Pick<CgDeps, "fetch" | "sleep" | "onRetry">;
  /** Called when the fallback starts (since > 0) or ends (since = 0). */
  onFallback?: (since: number, detail: string) => void;
  fallbackMs?: number;
}

export interface Quotes {
  quotes: Partial<Record<Asset, CgPrice>>;
  via: "key" | "public";
}

export function quoteSource(d: QuoteSourceDeps): {
  get(assets: readonly Asset[]): Promise<Quotes>;
  onFallback(): boolean;
} {
  const now = d.nowMs ?? Date.now;
  const pub = publicCgConfig();
  const hasKey = d.keyed.plan !== "public";
  let fallbackUntil = 0;
  let fallbackSince = 0;
  const startFallback = (detail: string) => {
    fallbackUntil = now() + (d.fallbackMs ?? FALLBACK_MS);
    if (fallbackSince) return; // one alert per incident
    fallbackSince = now();
    d.log.error("CoinGecko key not usable: pushing from the public API", {
      detail,
      retryKeyInSec: Math.round((d.fallbackMs ?? FALLBACK_MS) / 1000),
    });
    d.onFallback?.(Math.floor(fallbackSince / 1000), detail);
  };
  if (d.keyed.expired) startFallback(`key expired at ${new Date(d.keyed.expiresAt ?? 0).toISOString()}`);
  return {
    onFallback: () => fallbackSince > 0,
    async get(assets) {
      if (hasKey && now() >= fallbackUntil) {
        try {
          // one retry on the key: a lasting 429 means its quota or rate is used up, and the public API is the way on
          const quotes = await simplePrices(assets, { ...d.cg, config: d.keyed, maxRetries: 1 });
          if (fallbackSince) {
            d.log.warn("CoinGecko key works again: back on it", {
              fallbackSec: Math.round((now() - fallbackSince) / 1000),
            });
            fallbackSince = 0;
            d.onFallback?.(0, "");
          }
          return { quotes, via: "key" };
        } catch (e) {
          startFallback(e instanceof CgHttpError ? `HTTP ${e.status}` : errMsg(e));
        }
      }
      return { quotes: await simplePrices(assets, { ...d.cg, config: pub }), via: "public" };
    },
  };
}
