/**
 * 10 Oct 2025 fixtures (Day-1 spike b; now used for landing-page numbers): 1-minute SOL and BTC
 * for the 10–11 Oct 2025 liquidation event, from two
 * independent public sources (Coinbase USD, Binance USDT), cross-checked, plus 30-day
 * realized volatility.
 *
 * Writes:
 *   bots/fixtures/replay-2025-10-10.coinbase.json
 *   bots/fixtures/replay-2025-10-10.binance.json
 *   bots/fixtures/replay-2025-10-10.diff.md          (cross-check report)
 *
 * Run: pnpm fixture:oct10
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { realizedVol } from "@ankyra/shared";
import type { Asset } from "@ankyra/shared";
import { fetchCandles, maxDrawdown, missingBars } from "../src/lib/candles.ts";
import type { Candle, CandleSeries, CandleSource } from "../src/lib/candles.ts";

const ASSETS: Asset[] = ["SOL", "BTC"];
const DAY = 86_400;
const FROM = Date.UTC(2025, 9, 10) / 1000;
const TO = Date.UTC(2025, 9, 12) / 1000;
const NOW_H = Math.floor(Date.now() / 1000 / 3600) * 3600;
const VOL_WINDOWS = [
  { key: "preEvent", label: "30d before the event (2025-09-10 → 2025-10-10 00:00 UTC)", to: FROM },
  { key: "trailing", label: "30d to fetch time", to: NOW_H },
] as const;

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, "..", "fixtures");
const iso = (t: number) => new Date(t * 1000).toISOString();

interface VolEntry {
  window: string;
  from: string;
  to: string;
  bars: number;
  sigma: number;
  method: string;
  sourceUrls: string[];
}

async function vol(source: CandleSource, asset: Asset): Promise<Record<string, VolEntry>> {
  const out: Record<string, VolEntry> = {};
  for (const w of VOL_WINDOWS) {
    const s = await fetchCandles(source, asset, 3600, w.to - 30 * DAY, w.to);
    out[w.key] = {
      window: w.label,
      from: iso(w.to - 30 * DAY),
      to: iso(w.to),
      bars: s.candles.length,
      sigma: realizedVol(
        s.candles.map((c) => c.c),
        3600,
      ),
      method: "1h closes, log returns, sample stdev, annualized ×√8760",
      sourceUrls: s.urls,
    };
  }
  return out;
}

function summary(c: Candle[]) {
  const dd = maxDrawdown(c);
  const lo = c.reduce((m, x) => (x.l < m.l ? x : m));
  return {
    firstOpen: c[0]!.o,
    lastClose: c.at(-1)!.c,
    low: { price: lo.l, at: iso(lo.t) },
    maxDrawdown: {
      pct: Number((dd.pct * 100).toFixed(2)),
      peak: { price: dd.peak.h, at: iso(dd.peak.t) },
      trough: { price: dd.trough.l, at: iso(dd.trough.t) },
    },
    realizedVolOverWindow1m: realizedVol(
      c.map((x) => x.c),
      60,
    ),
  };
}

function fixture(name: string, provider: string, perAsset: Record<string, unknown>) {
  return {
    description: `Real SOL and BTC prices for the 10 Oct 2025 liquidation event (${provider}). Historical reference data for the landing page (static numbers computed with @ankyra/shared); not live data.`,
    source: name,
    provider,
    fetchedAt: new Date().toISOString(),
    window: { from: FROM, to: TO, fromIso: iso(FROM), toIso: iso(TO) },
    resolutionSeconds: 60,
    columns: ["t", "open", "high", "low", "close"],
    assets: perAsset,
  };
}

function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb);
}

/** Crash window used to split the cross-check stats (10 Oct 2025 20:50–22:30 UTC). */
const CRASH = { from: Date.UTC(2025, 9, 10, 20, 50) / 1000, to: Date.UTC(2025, 9, 10, 22, 30) / 1000 };

type Pair = readonly [Candle, Candle];

function returnsCorr(pairs: readonly Pair[], lagBars = 0, bm?: Map<number, Candle>): { r: number; n: number } {
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = 1; i < pairs.length; i++) {
    const [x0, x1] = [pairs[i - 1]![0], pairs[i]![0]];
    if (x1.t - x0.t !== 60) continue;
    const y1 = lagBars === 0 ? pairs[i]![1] : bm?.get(x1.t + lagBars * 60);
    const y0 = lagBars === 0 ? pairs[i - 1]![1] : bm?.get(x0.t + lagBars * 60);
    if (!y0 || !y1) continue;
    ra.push(Math.log(x1.c / x0.c));
    rb.push(Math.log(y1.c / y0.c));
  }
  return { r: corr(ra, rb), n: ra.length };
}

function diffStats(label: string, pairs: readonly Pair[], a: string, b: string): string[] {
  const bps = pairs.map(([x, y]) => ((y.c - x.c) / x.c) * 1e4);
  const abs = bps.map(Math.abs);
  const worst = pairs[abs.indexOf(Math.max(...abs))]!;
  const mean = bps.reduce((s, x) => s + x, 0) / bps.length;
  const c = returnsCorr(pairs);
  return [
    `| ${label}: bars | ${pairs.length} |`,
    `| ${label}: mean close diff (${b} − ${a}) | ${mean.toFixed(2)} bps |`,
    `| ${label}: median / p99 / max abs close diff | ${quantile(abs, 0.5).toFixed(2)} / ${quantile(abs, 0.99).toFixed(2)} / ${Math.max(...abs).toFixed(2)} bps (max at ${iso(worst[0].t)}: ${worst[0].c} vs ${worst[1].c}) |`,
    `| ${label}: 1m log-return correlation | ${c.r.toFixed(4)} (${c.n} pairs) |`,
  ];
}

function compare(a: CandleSeries, b: CandleSeries): string[] {
  const bm = new Map(b.candles.map((c) => [c.t, c]));
  const pairs: Pair[] = a.candles.filter((c) => bm.has(c.t)).map((c) => [c, bm.get(c.t)!] as const);
  const inCrash = (p: Pair) => p[0].t >= CRASH.from && p[0].t < CRASH.to;
  // Alignment check: which lag (minutes) maximizes return correlation?
  let best = { lag: 0, r: -2 };
  for (let lag = -30; lag <= 30; lag++) {
    const { r } = returnsCorr(pairs, lag, bm);
    if (r > best.r) best = { lag, r };
  }
  const la = a.candles.reduce((m, x) => (x.l < m.l ? x : m));
  const lb = b.candles.reduce((m, x) => (x.l < m.l ? x : m));
  const crashA = a.candles.filter((x) => x.t >= CRASH.from && x.t < CRASH.to);
  const crashB = b.candles.filter((x) => x.t >= CRASH.from && x.t < CRASH.to);
  const lca = crashA.reduce((m, x) => (x.l < m.l ? x : m));
  const lcb = crashB.reduce((m, x) => (x.l < m.l ? x : m));
  return [
    `| aligned 1m bars | ${pairs.length} (${a.source} ${a.candles.length}, ${b.source} ${b.candles.length}) |`,
    `| time alignment | best return correlation at lag ${best.lag} min (r = ${best.r.toFixed(4)}), searched ±30 min |`,
    ...diffStats(
      "outside crash",
      pairs.filter((p) => !inCrash(p)),
      a.source,
      b.source,
    ),
    ...diffStats("crash 20:50–22:30Z", pairs.filter(inCrash), a.source, b.source),
    `| crash low | ${a.source} ${lca.l} @ ${iso(lca.t)}; ${b.source} ${lcb.l} @ ${iso(lcb.t)} |`,
    `| 48h window low | ${a.source} ${la.l} @ ${iso(la.t)}; ${b.source} ${lb.l} @ ${iso(lb.t)} |`,
  ];
}

function crashTable(a: CandleSeries, b: CandleSeries): string[] {
  const bm = new Map(b.candles.map((c) => [c.t, c]));
  const rows = [`| UTC | ${a.market} low / close | ${b.market} low / close | close diff |`, "|---|---|---|---|"];
  for (const x of a.candles) {
    if (x.t < CRASH.from || x.t >= CRASH.to || (x.t - CRASH.from) % 300 !== 0) continue;
    const y = bm.get(x.t);
    if (!y) continue;
    rows.push(
      `| ${iso(x.t).slice(11, 16)} | ${x.l} / ${x.c} | ${y.l} / ${y.c} | ${(((y.c - x.c) / x.c) * 100).toFixed(2)}% |`,
    );
  }
  return rows;
}

await mkdir(DIR, { recursive: true });
const series: Record<string, Record<string, CandleSeries>> = { coinbase: {}, binance: {} };
const vols: Record<string, Record<string, Record<string, VolEntry>>> = { coinbase: {}, binance: {} };

for (const source of ["coinbase", "binance"] as const) {
  const perAsset: Record<string, unknown> = {};
  for (const asset of ASSETS) {
    const s = await fetchCandles(source, asset, 60, FROM, TO);
    if (s.candles.length === 0) throw new Error(`${source} ${asset}: no data`);
    series[source]![asset] = s;
    const v = await vol(source, asset);
    vols[source]![asset] = v;
    perAsset[asset] = {
      market: s.market,
      quote: s.quote,
      sourceUrls: s.urls,
      bars: s.candles.length,
      missingBars: missingBars(s.candles, 60),
      summary: summary(s.candles),
      realizedVol30d: v,
      candles: s.candles.map((c) => [c.t, c.o, c.h, c.l, c.c]),
    };
    console.log(
      `${source} ${s.market}: ${s.candles.length} bars, missing ${missingBars(s.candles, 60)}, σ30d pre ${v.preEvent!.sigma.toFixed(3)} trailing ${v.trailing!.sigma.toFixed(3)}`,
    );
  }
  const provider =
    source === "coinbase"
      ? "Coinbase Exchange public candles (USD)"
      : "Binance spot public klines via data-api.binance.vision (USDT)";
  await writeFile(
    join(DIR, `replay-2025-10-10.${source}.json`),
    JSON.stringify(fixture(source, provider, perAsset)) + "\n",
  );
}

const md: string[] = [
  "# Replay fixture cross-check: 10–11 Oct 2025",
  "",
  `Generated ${new Date().toISOString()} by \`bots/scripts/fetch-replay-fixture.ts\`.`,
  "Window: 2025-10-10T00:00Z to 2025-10-12T00:00Z, 1-minute bars.",
  "",
  "- **Coinbase:** SOL-USD and BTC-USD, quoted in USD.",
  "- **Binance:** SOLUSDT and BTCUSDT, quoted in USDT. A USDT/USD basis shows up as a constant offset.",
  "",
  "**Reading this report:**",
  "- Outside the crash the two venues agree within a few bps, and the lag check finds the best fit at 0 minutes, so the series are aligned.",
  "- During 20:50–22:30Z they genuinely diverged, by up to ~10% for SOL: venues dislocated during the cascade.",
  "- That divergence is a property of the event, not a data error, and it is why the landing page quotes ONE venue (Coinbase, see bots/README.md) rather than a blend that never traded anywhere.",
  "",
];
for (const asset of ASSETS) {
  md.push(
    `## ${asset}`,
    "",
    "| metric | value |",
    "|---|---|",
    ...compare(series.coinbase![asset]!, series.binance![asset]!),
    "",
  );
  md.push("Crash window, every 5th minute:", "", ...crashTable(series.coinbase![asset]!, series.binance![asset]!), "");
  md.push("| 30-day realized vol (1h closes) | Coinbase | Binance |", "|---|---|---|");
  for (const w of VOL_WINDOWS) {
    md.push(
      `| ${w.label} | ${(vols.coinbase![asset]![w.key]!.sigma * 100).toFixed(1)}% | ${(vols.binance![asset]![w.key]!.sigma * 100).toFixed(1)}% |`,
    );
  }
  md.push("");
}
md.push("Source URLs for every request are stored inside each fixture JSON (`sourceUrls`).", "");
await writeFile(join(DIR, "replay-2025-10-10.diff.md"), md.join("\n"));
console.log(`wrote fixtures to ${DIR}`);
