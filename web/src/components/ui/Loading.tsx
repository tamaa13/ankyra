// What the app shows while something is on its way. Never a sentence on the screen and never a spinner: the thing
// that is coming is drawn in its place, at its final size, in the motif of the landing's opening, small machined
// candles whose pins extend and whose bodies grow, one after another.
//   CandleLoader     three small candles in a line of text: a button that is sending, a wallet being waited for
//   ChartSkeleton    a plot's worth of candles building themselves, where a chart's candles will be
//   Skel             a bar where a figure or a word will be
//   SkelRows         rows of bars where a table's or a book's rows will be, each row as tall as the real one
// Each says what it stands for to a screen reader (a status that is not seen), and nothing here has a hue or a glow.
// With reduced motion nothing moves: the candles and the bars are simply there. The rules that move them are in
// globals.css (cl, skel). Nothing changes size when the real thing replaces these: that is the caller's part, and
// the reason every one of them takes its size from the caller.

import type { CSSProperties, ReactNode } from "react";
import { cx } from "@/lib/cx";

/** said to a screen reader, not shown */
export function SrStatus({ children }: { children: ReactNode }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {children}
    </span>
  );
}

const delay = (ms: number): CSSProperties => ({ ["--cl-d" as string]: `${ms}ms` });

// (three candles on a 20 x 14 field: where each one's pin runs, and its body)
const SMALL = [
  { x: 3, pin: [3, 13], body: [6, 5] },
  { x: 10, pin: [1, 11], body: [3, 6] },
  { x: 17, pin: [2, 13], body: [5, 7] },
] as const;

/**
 * Three candles, drawn one after another, for a line of text. `label`: what is being waited for, said to a screen
 * reader (null when the words beside it already say it). It takes the colour of the text it sits in.
 */
export function CandleLoader({
  label = "Loading",
  size = 14,
  className,
}: {
  label?: string | null;
  size?: number;
  className?: string;
}) {
  return (
    <span className={cx("inline-flex shrink-0 items-center align-[-0.14em]", className)}>
      <svg
        aria-hidden
        viewBox="0 0 20 14"
        width={(size * 20) / 14}
        height={size}
        fill="currentColor"
        stroke="currentColor"
        className="cl-run"
      >
        {SMALL.map((c, i) => (
          <g key={c.x}>
            <line
              className="cl"
              style={delay(i * 150)}
              x1={c.x}
              x2={c.x}
              y1={c.pin[0]}
              y2={c.pin[1]}
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
            <rect
              className="cl"
              style={delay(i * 150 + 70)}
              x={c.x - 2}
              y={c.body[0]}
              width="4"
              height={c.body[1]}
              stroke="none"
            />
          </g>
        ))}
      </svg>
      {label && <SrStatus>{label}</SrStatus>}
    </span>
  );
}

// A plot's worth of candles: the same walk every time (no data, and it says so by being grey and by building itself).
const PLOT = (() => {
  let s = 20251010;
  const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const out: { o: number; c: number; h: number; l: number }[] = [];
  let p = 52;
  for (let i = 0; i < 40; i += 1) {
    const o = p;
    p = Math.min(84, Math.max(18, p + (r() - 0.5) * 15));
    const c = Math.abs(p - o) < 1.6 ? o + 1.6 : p;
    out.push({ o, c, h: Math.max(o, c) + 1.5 + r() * 7, l: Math.min(o, c) - 1.5 - r() * 7 });
  }
  // (spread over the field's height, with a margin above and below)
  const lo = Math.min(...out.map((k) => k.l));
  const hi = Math.max(...out.map((k) => k.h));
  const y = (v: number) => 10 + ((v - lo) / (hi - lo)) * 80;
  return out.map((k) => ({ o: y(k.o), c: y(k.c), h: y(k.h), l: y(k.l) }));
})();

/**
 * Where a chart's candles will be: forty candles that build themselves from left to right, hold, and begin again.
 * It fills the box it is put in (give that box the plot's size and `position: relative`). An up candle is hollow and
 * a down candle filled, as on the charts; both are ink, faint.
 */
export function ChartSkeleton({
  label = "Loading the chart",
  className,
}: {
  label?: string | null;
  className?: string;
}) {
  return (
    <div className={cx("pointer-events-none absolute inset-0 text-fg-3", className)}>
      <svg
        aria-hidden
        viewBox="0 0 400 100"
        preserveAspectRatio="none"
        className="cl-run cl-slow size-full opacity-60"
        fill="currentColor"
        stroke="currentColor"
      >
        {PLOT.map((k, i) => {
          const x = i * 10 + 5;
          const top = Math.min(k.o, k.c);
          const up = k.c < k.o; // (the field's y runs downward: a close above the open is an up candle)
          return (
            <g key={i}>
              <line
                className="cl"
                style={delay(i * 26)}
                x1={x}
                x2={x}
                y1={k.l}
                y2={k.h}
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              <rect
                className="cl"
                style={delay(i * 26 + 80)}
                x={x - 3}
                y={top}
                width="6"
                height={Math.abs(k.c - k.o)}
                fill={up ? "var(--bg)" : "currentColor"}
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
      </svg>
      {label && <SrStatus>{label}</SrStatus>}
    </div>
  );
}

/**
 * A bar where a figure or a word will be. `w`: its width, in the unit that suits what it stands for ("6ch" for a
 * price). It sits on the text's baseline and is lower than a line of text, so the line it is in is as tall with the
 * bar as with the figure. `wave`: its place in a run of bars, so a column of them ripples instead of blinking.
 */
export function Skel({
  w,
  h = "0.72em",
  wave = 0,
  className,
}: {
  w: string;
  h?: string;
  wave?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cx("skel", className)}
      style={{ width: w, height: h, animationDelay: `${wave * 90}ms` }}
    />
  );
}

/**
 * Rows of bars where rows of figures will be. `cols`: the width of the bar in each column, in order; `row`: the
 * class that gives a row its height and its columns (the same class the real rows have, so the block is as tall
 * before the data as after). `label`: what is coming, for a screen reader.
 */
export function SkelRows({
  rows,
  cols,
  row,
  label = "Loading",
  className,
}: {
  rows: number;
  cols: string[];
  row: string;
  label?: string | null;
  className?: string;
}) {
  return (
    <div className={className}>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} aria-hidden className={row}>
          {cols.map((w, c) => (
            // (a plain span: the bar sits on a line of text, so the row is as tall as a row of figures)
            <span key={c}>
              {/* (not quite the same in every row, as figures are not) */}
              <Skel w={`calc(${w} * ${0.78 + ((r * 7 + c * 3) % 5) * 0.055})`} wave={r} />
            </span>
          ))}
        </div>
      ))}
      {label && <SrStatus>{label}</SrStatus>}
    </div>
  );
}
