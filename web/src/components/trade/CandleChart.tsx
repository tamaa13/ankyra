"use client";
// The price chart and what sits round it: the candle sizes, the switch that brings both liquidation levels into the
// scale, the row that reads out a candle, the line saying where the candles come from, and the same figures as a
// table. The drawing itself is ./chartCanvas.ts (a canvas, drawn once a frame while something changes); the candles
// come from the price store, one series per asset and size, read when first shown.
//
// One component, set up by its props (the app's simple view is the same chart with less on it):
//   fixed        one candle size and no selector; without it the reader chooses, and the choice is remembered
//   crosshair    the line that follows the pointer, the readout row and the axis tags (on by default)
//   levelsMode   "toggle": a switch widens the scale to both liquidation levels; "always": it always holds both
//   explore      going back through the history and zooming (on by default)
// Whatever the set-up, the plot is never silently empty. While a size's candles are being read it says "Loading 1h
// candles" (over the previous candles, dimmed, when there were some); when no source has them it says so, reads them
// again by itself (after 2 s, 5 s, 15 s, then every 30 s: lib/prices/store.ts) and has a Retry button.
// No colour is named here: every tone is a token, and the canvas reads the same tokens. Direction alone is coloured
// (the candles, their two samples under the chart, and a candle's change in the readout: --up and --down, always with
// a second sign: hollow or filled, + or −). Everything else is ink.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { dirTone } from "@/components/ui";
import { CoinGeckoCredit } from "@/components/ui/CoinGeckoCredit";
import { CandleLoader, ChartSkeleton } from "@/components/ui/Loading";
import { CLIENT_MODE } from "@/lib/client/mode";
import { cx } from "@/lib/cx";
import type { Asset } from "@/lib/engine/params";
import { pctSigned, price as fmtPrice } from "@/lib/format";
import { chartLegend } from "@/lib/prices/legend";
import { localOffset, stamp } from "@/lib/prices/scale";
import { loadOlder, retrySeries, usePrices, useSeries, type Candle } from "@/lib/prices/store";
import { DEFAULT_TF, TIMEFRAMES, isTf, minutesOf, wordOf, type Tf } from "@/lib/prices/timeframes";
import { createChart, type ChartHandle, type Level } from "./chartCanvas";

export type { Level };

const TF_KEY = "ankyra-chart-tf";
const LEVELS_KEY = "ankyra-chart-levels";
const isFlag = (v: unknown): v is "1" | "0" => v === "1" || v === "0";

/** a choice kept in this browser. null until it has been read (the server and the first paint do not know it). */
function useKept<T extends string>(key: string, ok: (v: unknown) => v is T, fallback: T): [T | null, (v: T) => void] {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch {}
    setValue(ok(stored) ? stored : fallback);
  }, [key, ok, fallback]);
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, next);
      } catch {}
    },
    [key],
  );
  return [value, set];
}

type Cell = "t" | "o" | "h" | "l" | "c" | "p";

export function CandleChart({
  asset,
  levels = [],
  band = null,
  fixed,
  crosshair = true,
  levelsMode = "toggle",
  explore = true,
}: {
  asset: Asset;
  /** the liquidation prices of the order on the ticket */
  levels?: Level[];
  /** the two prices the hatched band runs between */
  band?: [number, number] | null;
  /** one candle size, with no selector */
  fixed?: Tf;
  crosshair?: boolean;
  levelsMode?: "toggle" | "always";
  explore?: boolean;
}) {
  const prices = usePrices();
  /** whether this market has had candles on the plot since it was shown (see `ghost` below) */
  const had = useRef<{ asset: Asset; any: boolean }>({ asset, any: false });
  const [chosen, choose] = useKept<Tf>(TF_KEY, isTf, DEFAULT_TF);
  const [kept, keep] = useKept<"1" | "0">(LEVELS_KEY, isFlag, "0");
  const tf = fixed ?? chosen;
  const fit = levelsMode === "always" || kept === "1";
  const series = useSeries(asset, tf);
  const minutes = tf ? minutesOf(tf) : 15;

  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<ChartHandle | null>(null);
  const cells = useRef<Partial<Record<Cell, HTMLSpanElement | null>>>({});
  const spoken = useRef<HTMLSpanElement>(null);
  /** what the canvas's callbacks need to know about this render */
  const cur = useRef<{ asset: Asset; tf: Tf | null; minutes: number }>({ asset, tf, minutes });
  const [flags, setFlags] = useState({ latest: true, start: false, axis: 56 });
  const [table, setTable] = useState(false);
  const tableId = useId();

  useEffect(() => {
    cur.current = { asset, tf, minutes };
  });

  useEffect(() => {
    if (!box.current || !canvas.current) return;
    const put = (k: Cell, text: string) => {
      const node = cells.current[k];
      if (node && node.textContent !== text) node.textContent = text;
    };
    const h = createChart(box.current, canvas.current, {
      needMore() {
        const c = cur.current;
        if (c.tf) void loadOlder(c.asset, c.tf);
      },
      // (written straight into the row: a candle read out on every pointer move is not a reason to render the page)
      read(c: Candle | null, how) {
        const { asset: a, minutes: m } = cur.current;
        if (!c) {
          (["t", "o", "h", "l", "c", "p"] as Cell[]).forEach((k) => put(k, ""));
          return;
        }
        const when = stamp(c[0], m, localOffset);
        const change = c[1] ? pctSigned((c[4] - c[1]) / c[1]) : "";
        put("t", when);
        put("o", fmtPrice(a, c[1]));
        put("h", fmtPrice(a, c[2]));
        put("l", fmtPrice(a, c[3]));
        put("c", fmtPrice(a, c[4]));
        put("p", change);
        // (the change wears its direction's colour as well as its sign: the app's one rule for that, dirTone)
        const node = cells.current.p;
        const tone = `tabular ${dirTone(c[4] - c[1])}`;
        if (node && node.className !== tone) node.className = tone;
        if (how === "key" && spoken.current)
          spoken.current.textContent = `${when}. Open ${fmtPrice(a, c[1])}, high ${fmtPrice(a, c[2])}, low ${fmtPrice(a, c[3])}, close ${fmtPrice(a, c[4])}, ${change}.`;
      },
      state(s) {
        setFlags((f) => (f.latest === s.latest && f.start === s.start && f.axis === s.axis ? f : s));
      },
    });
    handle.current = h;
    return () => {
      handle.current = null;
      h.dispose();
    };
  }, []);

  // every render hands the canvas what there is; it draws only if something is different
  useEffect(() => {
    handle.current?.update({
      asset,
      candles: series.candles,
      minutes,
      levels,
      band,
      fit,
      live: true,
      crosshair,
      explore,
      series: `${asset}:${tf ?? ""}`,
      exhausted: series.exhausted,
    });
  });

  const empty = series.candles.length === 0;
  // (while another size of the same market is being read, the canvas keeps the candles it had, dimmed: the plot is
  //  then not blank, and what is on its way is shown small in the corner, not as a second set of candles over them)
  if (had.current.asset !== asset) had.current = { asset, any: false };
  if (!empty) had.current.any = true;
  const ghost = empty && had.current.any;
  const edge =
    flags.start && !empty
      ? series.loadingMore
        ? "Reading earlier candles"
        : series.exhausted
          ? "The chart's history starts here."
          : ""
      : "";
  const rows = table ? (handle.current?.visible() ?? []) : [];

  return (
    // (a container: what is under the plot is laid out by the chart's own width)
    <div className="@container">
      {(!fixed || levelsMode === "toggle") && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          {!fixed ? (
            <div role="radiogroup" aria-label="Candle size" className="-ml-2 flex">
              {TIMEFRAMES.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="radio"
                  aria-checked={tf === t.key}
                  aria-label={`${t.word} candles`}
                  onClick={() => choose(t.key)}
                  className={cx(
                    "h-8 min-w-[38px] px-2 font-mono text-[12px] transition-colors duration-200 ease-out",
                    tf === t.key ? "bg-fg text-bg" : "text-fg-2 hover:text-fg",
                  )}
                >
                  {t.key}
                </button>
              ))}
            </div>
          ) : (
            <span />
          )}
          {levelsMode === "toggle" && (
            <button
              type="button"
              role="switch"
              aria-checked={fit}
              disabled={!levels.length}
              onClick={() => keep(fit ? "0" : "1")}
              title={
                levels.length
                  ? "Widen the chart's scale so both liquidation prices of this order are on it."
                  : "Enter a size on the order form to see where it would be liquidated."
              }
              className="group inline-flex h-8 items-center gap-2 font-mono text-[12px] text-fg-2 transition-colors duration-200 ease-out hover:text-fg disabled:text-fg-3"
            >
              <span
                aria-hidden
                className={cx(
                  "inline-block size-[11px] border transition-colors duration-200 ease-out",
                  fit ? "border-fg bg-fg" : "border-rule-strong group-hover:border-fg",
                )}
              />
              Show liquidation levels
            </button>
          )}
        </div>
      )}

      <div
        ref={box}
        className="relative h-[290px] w-full outline-offset-4 sm:h-[380px]"
        tabIndex={0}
        role="group"
        aria-label={`${asset} price chart${crosshair ? ". Left and right arrows read a candle" : ""}${explore ? "; plus and minus zoom; Home and End go to the oldest and the newest" : ""}.`}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          if (handle.current?.key(e.key)) e.preventDefault();
        }}
      >
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${asset} price in ${tf ? wordOf(tf) : ""} candles${levels.length ? ", with the order's liquidation prices" : ""}`}
          className={cx(
            "absolute inset-0 size-full touch-pan-y select-none",
            crosshair ? "cursor-crosshair" : explore ? "cursor-grab" : "",
          )}
        />
        {crosshair && (
          <div
            aria-hidden
            className={cx(
              "pointer-events-none absolute left-0 top-0 flex flex-wrap items-baseline gap-x-3 font-mono text-[11px] leading-[17px] text-fg-3",
              empty && "invisible",
            )}
            style={{ right: flags.axis }}
          >
            <span ref={(n) => void (cells.current.t = n)} className="text-fg-2" />
            {(["o", "h", "l", "c"] as const).map((k) => (
              <span key={k}>
                {k.toUpperCase()} <span ref={(n) => void (cells.current[k] = n)} className="tabular text-fg" />
              </span>
            ))}
            <span ref={(n) => void (cells.current.p = n)} />
          </div>
        )}
        {/* what the plot is waiting for, or could not get: said in the plot itself, never a blank one */}
        {(series.status !== "ok" || !tf) && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute left-0 top-[34%] flex flex-col items-center gap-2.5 px-4 text-center"
            style={{ right: flags.axis }}
          >
            {series.status === "none" && tf ? (
              <>
                <p className="bg-bg px-2 py-0.5 font-mono text-[12px] leading-snug text-fg">
                  No {tf} candles from the price sources right now.
                </p>
                <p className="bg-bg px-2 font-mono text-[11px] leading-snug text-fg-2">Trying again by itself.</p>
                <button
                  type="button"
                  onClick={() => retrySeries(asset, tf)}
                  className="pointer-events-auto inline-flex h-8 items-center border border-rule-strong bg-raised px-3 font-mono text-[12px] text-fg transition-colors duration-200 ease-out hover:border-fg"
                >
                  Retry
                </button>
              </>
            ) : (
              // (on its way: shown by the candles drawn below, said here for a screen reader only)
              <span className="sr-only">Loading {tf ? `${tf} ` : ""}candles</span>
            )}
          </div>
        )}
        {/* candles on their way are drawn, not announced in words (components/ui/Loading.tsx): a plot's worth of them
            building themselves where there are none yet; three small ones in the corner while the candles of the size
            shown before stay, dimmed, under the ones being read */}
        {(series.status === "loading" || !tf) &&
          (empty && !ghost ? (
            <div
              aria-hidden
              className="pointer-events-none absolute bottom-[34px] left-0 top-3"
              style={{ right: flags.axis }}
            >
              <ChartSkeleton label={null} />
            </div>
          ) : (
            <span aria-hidden className="pointer-events-none absolute left-0 top-2 bg-bg px-2 py-1 text-fg-2">
              <CandleLoader label={null} />
            </span>
          ))}
        {empty && (
          <div
            aria-hidden
            className="pointer-events-none absolute bottom-[26px] left-0 border-b border-rule"
            style={{ right: flags.axis }}
          />
        )}
        {edge &&
          (series.loadingMore ? (
            // (earlier candles being read: the small candles at the edge they will come in from)
            <span className="pointer-events-none absolute left-0 top-[46%] bg-bg px-1.5 py-1 text-fg-2">
              <CandleLoader label={edge} />
            </span>
          ) : (
            <p className="pointer-events-none absolute left-0 top-[46%] max-w-[18ch] font-mono text-[11px] leading-snug text-fg-3">
              {edge}
            </p>
          ))}
        {explore && !flags.latest && !empty && (
          <button
            type="button"
            onClick={() => handle.current?.reset()}
            className="absolute bottom-[34px] inline-flex h-7 items-center gap-1.5 border border-rule-strong bg-raised px-2.5 font-mono text-[11px] text-fg transition-colors duration-200 ease-out hover:border-fg"
            style={{ right: flags.axis + 8 }}
          >
            Latest
            <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden>
              <path d="M1 4.5h6.5M4.5 1.5l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        )}
        <span ref={spoken} aria-live="polite" className="sr-only" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[13px] text-fg-2">
        <span className="inline-flex items-center gap-2">
          <svg width="9" height="12" aria-hidden>
            <rect x="0.75" y="0.75" width="7.5" height="10.5" fill="none" stroke="var(--up)" strokeWidth="1.5" />
          </svg>
          Up (hollow)
        </span>
        <span className="inline-flex items-center gap-2">
          <svg width="9" height="12" aria-hidden>
            <rect width="9" height="12" fill="var(--down)" />
          </svg>
          Down (filled)
        </span>
        {/* the same figures as a table: the chart's alternative for anyone who cannot use the picture */}
        <button
          type="button"
          aria-expanded={table}
          aria-controls={tableId}
          onClick={() => setTable((v) => !v)}
          className="ulink ml-auto font-mono text-[11px] text-fg-2 hover:text-fg"
        >
          {table ? "Hide the table" : "Show as a table"}
        </button>
      </div>
      {/* The line saying where the candles come from has its room before its words are known, and keeps it when they
          change: as many lines as its longest wording takes at the width the chart has (it is told by the chart's own
          width, not the screen's: the same chart sits in a wide column, a narrow one, and a phone). */}
      <p className="mt-1.5 min-h-[4lh] font-mono text-[11px] leading-relaxed text-fg-3 @min-[420px]:min-h-[3lh] @min-[640px]:min-h-[2lh]">
        {tf ? chartLegend(tf, series, prices.live ?? (CLIENT_MODE === "devnet" ? "chain" : null)) : ""}
      </p>
      <p className="font-mono text-[11px] leading-relaxed text-fg-3">
        <CoinGeckoCredit />
      </p>
      <div id={tableId} hidden={!table} className="mt-3 max-h-64 overflow-auto">
        {table && (
          <table className="w-full max-w-[560px] border-collapse text-left">
            <caption className="sr-only">{asset} price, the candles in view, newest first</caption>
            <thead>
              <tr className="border-b border-rule">
                {["Time", "Open", "High", "Low", "Close"].map((h) => (
                  <th key={h} scope="col" className="label py-1.5 pr-4 font-normal text-fg-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((c) => (
                <tr key={c[0]} className="border-b border-rule">
                  <td className="tabular whitespace-nowrap py-1.5 pr-4 font-mono text-[12px] text-fg-2">
                    {stamp(c[0], minutes, localOffset)}
                  </td>
                  {[c[1], c[2], c[3], c[4]].map((v, i) => (
                    <td key={i} className="tabular py-1.5 pr-4 text-[13px] text-fg">
                      {fmtPrice(asset, v)}
                    </td>
                  ))}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr className="border-b border-rule">
                  <td colSpan={5} className="py-1.5 font-mono text-[12px] text-fg-3">
                    No candles to list yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
