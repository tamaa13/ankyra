import { cx } from "@/lib/cx";
import { COINGECKO_URL, CREDIT } from "@/lib/prices/gecko";

/**
 * "Price data by CoinGecko", linked to CoinGecko: its terms ask it of everyone who shows its data, and every price in
 * this app is CoinGecko's (the oracle's included). Shown under the chart, under the landing's live price, in the site's
 * footer and at the foot of every app page. Inherits its size and colour; underlined like the app's other quiet links.
 */
export function CoinGeckoCredit({ className }: { className?: string }) {
  return (
    <a
      href={COINGECKO_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={cx("underline decoration-from-font underline-offset-[3px] transition-colors hover:text-fg", className)}
    >
      {CREDIT}
    </a>
  );
}
