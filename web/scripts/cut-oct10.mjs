// Cuts the 10 Oct 2025 tape the landing shows as evidence from the bots' fixture (Coinbase 1-minute candles,
// cross-checked there against Binance): 19:40 -> 23:40 UTC, SOL and BTC. Run: node scripts/cut-oct10.mjs [path-to-fixture]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const src = process.argv[2] ?? path.join(import.meta.dirname, "../../bots/fixtures/replay-2025-10-10.coinbase.json");
const d = JSON.parse(readFileSync(src, "utf8"));
const FROM = Date.UTC(2025, 9, 10, 19, 40) / 1000;
const TO = Date.UTC(2025, 9, 10, 23, 40) / 1000;
const col = Object.fromEntries(d.columns.map((k, i) => [k, i]));
const cut = (a) =>
  d.assets[a].candles
    .filter((r) => r[col.t] >= FROM && r[col.t] <= TO)
    .map((r) => [r[col.t], r[col.open], r[col.high], r[col.low], r[col.close]]);
const out = {
  source: `${d.provider} (${d.source}), 1-minute candles, fetched ${d.fetchedAt}`,
  note: "Cut from the bots' fixture bots/fixtures/replay-2025-10-10.coinbase.json by web/scripts/cut-oct10.mjs",
  columns: ["t", "open", "high", "low", "close"],
  // the volatility the engine would have valued outcome contracts with that evening: 30-day realized, up to the event
  sigma: {
    window: d.assets.SOL.realizedVol30d.preEvent.window,
    method: d.assets.SOL.realizedVol30d.preEvent.method,
    SOL: d.assets.SOL.realizedVol30d.preEvent.sigma,
    BTC: d.assets.BTC.realizedVol30d.preEvent.sigma,
  },
  SOL: cut("SOL"),
  BTC: cut("BTC"),
};
writeFileSync(new URL("../src/content/oct10-2025.json", import.meta.url), JSON.stringify(out));
console.log(out.source, out.SOL.length, out.BTC.length);
