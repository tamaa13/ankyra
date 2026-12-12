// What the chart and the 24-hour figures say about where their numbers come from. One place, so the words always
// name the candle size on screen and the source that actually answered.

import { wordOf, type Tf } from "./timeframes";

/** where the live price that builds the newest candle comes from (lib/prices/store.ts, Prices.live) */
export type LiveSource = "chain" | "coingecko" | "oracle" | null;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The line under the chart: the candles' size and source, then where the newest candle's price comes from.
 *   "15-minute candles from Orca's SOL/USDC pool on Solana (CoinGecko on-chain data) · live candle from the on-chain
 *    oracle the program reads (CoinGecko's price), on devnet"
 */
export function chartLegend(
  tf: Tf,
  series: { status: "loading" | "ok" | "none"; source: string | null; kind: "candles" | "prices" | null },
  live: LiveSource,
): string {
  const word = wordOf(tf);
  // (a daily candle is a UTC day: that is how every source cuts them)
  const size = tf === "1D" ? "Daily candles (UTC days)" : `${cap(word)} candles`;
  const history =
    series.status === "loading"
      ? size // (on their way: the plot shows it, with candles building themselves; no sentence says it)
      : series.status === "none" || !series.source
        ? "Price history is unavailable right now: the chart starts from when this page was opened"
        : series.kind === "prices"
          ? `${size} drawn from ${series.source}'s prices (prices, not trades: no true highs and lows)`
          : `${size} from ${series.source}`;
  const tail =
    live === "chain"
      ? "live candle from the on-chain oracle the program reads (CoinGecko's price), on devnet"
      : live === "coingecko"
        ? "live candle from CoinGecko's price"
        : live === "oracle"
          ? "live candle from the on-chain oracle on devnet (CoinGecko did not answer)"
          : "";
  return tail ? `${history} · ${tail}` : history;
}

/** what the 24-hour change, high and low are made of (they are not on the chain: it holds only the price now) */
export function dayNote(source: string | null, live: LiveSource): string {
  const from = source ? `five-minute candles from ${source}` : "five-minute candles";
  const now =
    live === "chain"
      ? "the oracle price the program reads"
      : live === "oracle"
        ? "the on-chain oracle's price"
        : live === "coingecko"
          ? "CoinGecko's price"
          : "the live price";
  return `Worked out here from the last 24 hours of ${from} and ${now}. Not a figure the program keeps.`;
}
