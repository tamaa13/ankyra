// The chart's geometry as plain functions: the window onto a series (which candles are in view), moving and zooming
// it, the price scale with or without the liquidation levels, round ticks for it, and the time labels under it.
// No DOM here: the canvas (components/trade/chartCanvas.ts) asks, and the tests do.

import { MONTHS } from "@/lib/format";
import type { Candle } from "./timeframes";

// ── the window ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** `right`: the index (in candles, fractional) at the plot's right edge; `count`: candles across the plot */
export type View = { right: number; count: number };
export type Limits = { minCount: number; maxCount: number };
/** empty slots kept to the right of the newest candle when the chart is at rest (room for the price's dot) */
export const GAP = 2.5;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** the newest `count` candles */
export const restView = (n: number, count: number): View => ({ right: n + GAP, count });

/**
 * A window that stays on the series. The newest candle can be pulled in to 40% of the plot from the right, the
 * oldest to a fifth from the left; a series shorter than the window rests at the right and does not move.
 */
export function clampView(v: View, n: number, lim: Limits): View {
  // (a window that is not numbers at all, from wherever it came, becomes the usual one at the newest candles)
  const count = clamp(Number.isFinite(v.count) ? v.count : 120, lim.minCount, lim.maxCount);
  const rest = n + GAP;
  const min = count * 0.8;
  if (rest <= min || !Number.isFinite(v.right)) return { count, right: rest };
  return { count, right: clamp(v.right, min, n + count * 0.4) };
}

/** moved by `candles` back in time (negative: forward) */
export const panView = (v: View, candles: number, n: number, lim: Limits): View =>
  clampView({ count: v.count, right: v.right - candles }, n, lim);

/**
 * Zoomed by `factor` (above 1: more candles) about `anchor`, a place across the plot from 0 (left) to 1 (right): the
 * candle under it stays under it.
 */
export function zoomView(v: View, factor: number, anchor: number, n: number, lim: Limits): View {
  const count = clamp(v.count * factor, lim.minCount, lim.maxCount);
  const under = v.right - (1 - anchor) * v.count;
  return clampView({ count, right: under + (1 - anchor) * count }, n, lim);
}

/** the first and last candle in view (inclusive), or null when the window holds none */
export function inView(v: View, n: number): [number, number] | null {
  const i0 = Math.max(0, Math.floor(v.right - v.count));
  const i1 = Math.min(n - 1, Math.ceil(v.right) - 1);
  return i1 >= i0 ? [i0, i1] : null;
}

/** is the newest candle in view? (then the window follows it as new candles come) */
export const followsLatest = (v: View, n: number): boolean => v.right > n - 0.5;

/**
 * How many candles were put in front of a series: the index, in the series as it is now, of the candle that used to
 * be its first. null when that candle is gone (the series was replaced: the window starts over).
 */
export function prepended(oldFirst: number | null, candles: readonly Candle[]): number | null {
  if (oldFirst === null || !candles.length) return null;
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid][0];
    if (t === oldFirst) return mid;
    if (t < oldFirst) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

// ── the price scale ─────────────────────────────────────────────────────────────────────────────────────────────────
export type PriceScale = {
  lo: number;
  hi: number;
  /** per level, in the order given: is it inside the scale? */ inScale: boolean[];
};

/**
 * The scale for the candles in view, whose lowest low and highest high are given. The candles keep it to themselves,
 * with a little air above and below, unless
 *   - `include` is set: every level is then inside it (the reader asked to see the liquidation levels), or
 *   - a level lies within half the candles' own range of them: showing it costs the candles little.
 * A level left outside is not drawn in scale; the chart marks it at the edge it lies beyond.
 * A flat series still gets a scale: at least a quarter of a percent of the price.
 */
export function priceScale(
  low: number,
  high: number,
  ref: number,
  levels: readonly number[],
  include: boolean,
): PriceScale {
  let lo = low;
  let hi = high;
  const least = Math.abs(ref) * 0.0025;
  if (hi - lo < least) {
    const mid = (hi + lo) / 2;
    lo = mid - least / 2;
    hi = mid + least / 2;
  }
  const range = hi - lo;
  const inScale = levels.map((p) => include || Math.max(0, lo - p, p - hi) <= range * 0.5);
  levels.forEach((p, k) => {
    if (!inScale[k]) return;
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  });
  const air = (hi - lo) * 0.08;
  return { lo: lo - air, hi: hi + air, inScale };
}

/**
 * How far a level that lies beyond the plot is from the price now, to say beside its name at the plot's edge:
 * "16.3% below", or just "16.3%" where there is no room for the word (the arrow beside it already says which way).
 * The distance is a share of the price now, as the ticket's "room before liquidation" is.
 */
export function edgeNote(level: number, price: number): { long: string; short: string } | null {
  if (!(price > 0) || !Number.isFinite(level) || level === price) return null;
  const share = `${((Math.abs(level - price) / price) * 100).toFixed(1)}%`;
  return { long: `${share} ${level < price ? "below" : "above"}`, short: share };
}

/** how many decimals a step needs to be written exactly: 5 → 0, 0.5 → 1, 0.25 → 2 */
export function decimalsOf(step: number): number {
  for (let d = 0; d <= 8; d += 1) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-7) return d;
  return 8;
}

/**
 * Round prices for the scale's labels: four to six of them, evenly spaced, each a multiple of 1, 2, 2.5 or 5 times a
 * power of ten. (Those steps do not give four to six for every range: where none does, the nearest count is used,
 * three or seven, with the rounder step of the two.)
 */
export function niceTicks(lo: number, hi: number): { ticks: number[]; step: number; decimals: number } {
  const span = hi - lo;
  if (!(span > 0)) return { ticks: [], step: 0, decimals: 0 };
  const mag = 10 ** Math.floor(Math.log10(span / 5));
  let best: { step: number; n: number; off: number; decimals: number } | null = null;
  for (const m of [0.5, 1, 2, 2.5, 5, 10, 20]) {
    const step = m * mag;
    const n = Math.floor(hi / step + 1e-9) - Math.ceil(lo / step - 1e-9) + 1;
    const off = n < 4 ? 4 - n : n > 6 ? n - 6 : 0;
    const decimals = decimalsOf(step);
    // (nearest to four-to-six; then the step with fewer decimals; then the count nearest five)
    const better =
      !best ||
      off < best.off ||
      (off === best.off &&
        (decimals < best.decimals || (decimals === best.decimals && Math.abs(n - 5) < Math.abs(best.n - 5))));
    if (better) best = { step, n, off, decimals };
  }
  const step = best!.step;
  const decimals = best!.decimals;
  const ticks: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k += 1)
    ticks.push(Number((k * step).toFixed(decimals)));
  return { ticks, step, decimals };
}

/**
 * Where tags on the axis go so that none covers another: each as near as it can be to the place it wants, at least
 * `gap` from its neighbours, all inside `lo`..`hi`, in their order from top to bottom. The tag at index `keep` (the
 * newest price's) stays where it wants to be and the others make room round it, unless the pile then runs past an
 * edge of the plot: then all of them give way. Returns the places in the order the wants were given.
 */
export function stackTags(wants: readonly number[], gap: number, lo: number, hi: number, keep = -1): number[] {
  const order = wants.map((y, k) => ({ y: Math.min(hi, Math.max(lo, y)), k })).sort((a, b) => a.y - b.y || a.k - b.k);
  const n = order.length;
  const f = order.findIndex((o) => o.k === keep);
  if (f >= 0) {
    for (let i = f + 1; i < n; i += 1) order[i].y = Math.max(order[i].y, order[i - 1].y + gap);
    for (let i = f - 1; i >= 0; i -= 1) order[i].y = Math.min(order[i].y, order[i + 1].y - gap);
  }
  if (f < 0 || (n && (order[0].y < lo || order[n - 1].y > hi))) {
    // downwards from the top edge: nothing closer than `gap` to the one above
    for (let i = 0; i < n; i += 1) order[i].y = Math.max(order[i].y, i === 0 ? lo : order[i - 1].y + gap);
    // then up from the bottom edge, if the pile ran past it
    for (let i = n - 1; i >= 0; i -= 1) order[i].y = Math.min(order[i].y, i === n - 1 ? hi : order[i + 1].y - gap);
  }
  const out: number[] = [];
  for (const o of order) out[o.k] = o.y;
  return out;
}

// ── the time labels ─────────────────────────────────────────────────────────────────────────────────────────────────
export type TimeTick = { i: number; label: string; /** a new day (or month, or year) starts here */ major: boolean };

const MIN = 60_000;
const DAY_MIN = 1440;
/** the steps a label may sit on, in minutes; then months */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, DAY_MIN, 2 * DAY_MIN, 7 * DAY_MIN, 14 * DAY_MIN];

const p2 = (v: number) => String(v).padStart(2, "0");
/** "3 Dec" */
const dayLabel = (local: Date) => `${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]}`;
/** "14:30" */
const clockLabel = (local: Date) => `${p2(local.getUTCHours())}:${p2(local.getUTCMinutes())}`;

/**
 * A candle's time as the reader's clock shows it, as a Date whose UTC fields hold that clock. Daily candles are UTC
 * days (that is how the exchanges cut them), so they are never shifted: a day's candle carries its own date.
 */
/** the reader's clock: minutes it is behind UTC at a time */
export const localOffset = (ms: number) => new Date(ms).getTimezoneOffset();

function localOf(ms: number, minutes: number, offsetAt: (ms: number) => number): Date {
  return new Date(minutes >= DAY_MIN ? ms : ms - offsetAt(ms) * MIN);
}

/** a candle's time written out, as fits its size: "3 Dec 14:30" for anything under a day, "3 Dec 2026" for a day */
export function stamp(ms: number, minutes: number, offsetAt: (ms: number) => number): string {
  const d = localOf(ms, minutes, offsetAt);
  return minutes >= DAY_MIN ? `${dayLabel(d)} ${d.getUTCFullYear()}` : `${dayLabel(d)} ${clockLabel(d)}`;
}

/**
 * Labels for the time axis: on round times, far enough apart to read (`minPx`), fitted to the candle size. Minutes and
 * hours for the short candles, with the date where a day begins; dates for the long ones, months when zoomed far out.
 * `times` are the candles' start times; `from`..`to` the ones in view; `px` the width of one candle's slot.
 * `offsetAt`: minutes the reader's clock is behind UTC at a time (Date.prototype.getTimezoneOffset).
 */
export function timeTicks(
  times: (i: number) => number,
  from: number,
  to: number,
  minutes: number,
  px: number,
  offsetAt: (ms: number) => number,
  minPx = 92,
): TimeTick[] {
  if (to < from || !(px > 0)) return [];
  const need = (minPx / px) * minutes;
  const step = STEPS.find((s) => s >= need && s >= minutes && (s % minutes === 0 || s >= DAY_MIN));
  const out: TimeTick[] = [];
  const local = (i: number) => localOf(times(i), minutes, offsetAt);
  if (step !== undefined) {
    const key = (d: Date) => Math.floor(d.getTime() / (step * MIN));
    // (the candle before the first in view says whether the first one starts a step)
    let prev = from > 0 ? key(local(from - 1)) : null;
    for (let i = from; i <= to; i += 1) {
      const d = local(i);
      const k = key(d);
      if (prev !== null && k !== prev) {
        const midnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0;
        const major = step >= DAY_MIN ? d.getUTCDate() === 1 : midnight;
        out.push({ i, label: step >= DAY_MIN || midnight ? dayLabel(d) : clockLabel(d), major });
      }
      prev = k;
    }
    return out;
  }
  // zoomed far out: one label a month (every second or third month if they would touch), the year at its start
  const perMonth = (30 * DAY_MIN * px) / minutes;
  const every = Math.max(1, Math.ceil(minPx / perMonth));
  let prev = from > 0 ? local(from - 1) : null;
  for (let i = from; i <= to; i += 1) {
    const d = local(i);
    if (prev && (d.getUTCMonth() !== prev.getUTCMonth() || d.getUTCFullYear() !== prev.getUTCFullYear())) {
      const january = d.getUTCMonth() === 0;
      if (january || d.getUTCMonth() % every === 0)
        out.push({ i, label: january ? String(d.getUTCFullYear()) : MONTHS[d.getUTCMonth()], major: january });
    }
    prev = d;
  }
  return out;
}
