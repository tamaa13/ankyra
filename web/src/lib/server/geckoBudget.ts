// The CoinGecko key's daily budget: a Demo key has 10,000 calls a month (reset on the 1st), a few hundred a day for
// the whole web. The server's reads go through Next's shared Data Cache (lib/server/coingecko:
// one upstream call per URL per its cache life, for every instance together), so most calls never reach CoinGecko;
// this guard is the safety net under that. Each server instance asks with the key at most `daily` times a UTC day
// (a call the shared cache answers is counted too: this side cannot tell it apart, so the count is an upper bound),
// and not at all for `tripMs` after CoinGecko refuses with 429 (its rate or credit limit). While the guard holds, the
// callers use their fallbacks, labelled: the on-chain oracle for prices, CoinGecko's free on-chain API (GeckoTerminal)
// for candles. Pure, so it can be tested; the clock is passed in.

export type Budget = {
  /** may a keyed call go out now */
  allows(now: number): boolean;
  /** a keyed call went out */
  spend(now: number): void;
  /** CoinGecko refused (429): nothing keyed for a while */
  trip(now: number): void;
  /** for logs: what is used today, and until when it is tripped */
  state(now: number): { day: string; used: number; daily: number; trippedUntil: number };
};

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

export function createBudget(daily: number, tripMs = 15 * 60_000): Budget {
  let day = "";
  let used = 0;
  let trippedUntil = 0;
  const roll = (now: number) => {
    const d = dayOf(now);
    if (d !== day) {
      day = d;
      used = 0;
    }
  };
  return {
    allows(now) {
      roll(now);
      return now >= trippedUntil && used < daily;
    },
    spend(now) {
      roll(now);
      used += 1;
    },
    trip(now) {
      trippedUntil = Math.max(trippedUntil, now + tripMs);
    },
    state(now) {
      roll(now);
      return { day, used, daily, trippedUntil };
    },
  };
}

/** the daily budget per server instance: COINGECKO_DAILY_CALLS, or 300 */
export function dailyCalls(env: Record<string, string | undefined>): number {
  const n = Number(env.COINGECKO_DAILY_CALLS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300;
}

/** how long a candle history answer may be served from the shared cache, by timeframe: a few candles at most behind
 *  the live one (which the page draws from the oracle's price), and much longer for an older page, which does not
 *  change (seconds) */
export function historyLife(tf: string, older: boolean): number {
  if (older) return 6 * 3600;
  return tf === "1m" ? 300 : tf === "5m" ? 600 : tf === "15m" ? 900 : 1800;
}
