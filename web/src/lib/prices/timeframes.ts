// The chart's candle sizes, and the arithmetic that keeps a series of candles: grouping finer candles into coarser
// ones, rolling a live price into the candle it falls in, laying a page of history under (or over) what is already
// there. Pure functions: the store (./store.ts) and the history route (app/api/prices/history) both use them.

/** [time ms (start of the candle), open, high, low, close] */
export type Candle = [number, number, number, number, number];

export type Tf = "1m" | "5m" | "15m" | "1h" | "4h" | "1D";
export const TIMEFRAMES: readonly { key: Tf; minutes: number; word: string }[] = [
  { key: "1m", minutes: 1, word: "1-minute" },
  { key: "5m", minutes: 5, word: "5-minute" },
  { key: "15m", minutes: 15, word: "15-minute" },
  { key: "1h", minutes: 60, word: "1-hour" },
  { key: "4h", minutes: 240, word: "4-hour" },
  { key: "1D", minutes: 1440, word: "daily" },
];
export const DEFAULT_TF: Tf = "15m";
export const isTf = (v: unknown): v is Tf => TIMEFRAMES.some((t) => t.key === v);
export const minutesOf = (tf: Tf): number => TIMEFRAMES.find((t) => t.key === tf)!.minutes;
export const wordOf = (tf: Tf): string => TIMEFRAMES.find((t) => t.key === tf)!.word;

const MINUTE = 60_000;
/** the start of the candle a time falls in. Candles sit on the UTC clock, as the exchanges' do: a 4-hour candle
 *  starts at 00, 04, 08… UTC and a daily one at 00:00 UTC. */
export const bucket = (ms: number, minutes: number): number => Math.floor(ms / (minutes * MINUTE)) * minutes * MINUTE;

/** candles grouped into `minutes`-long ones, on the clock. The input is finer candles, oldest first. */
export function aggregate(candles: readonly Candle[], minutes: number): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) {
    const t = bucket(c[0], minutes);
    const last = out[out.length - 1];
    if (last && last[0] === t) {
      last[2] = Math.max(last[2], c[2]);
      last[3] = Math.min(last[3], c[3]);
      last[4] = c[4];
    } else out.push([t, c[1], c[2], c[3], c[4]]);
  }
  return out;
}

/**
 * A live price rolled into the candle it falls in. A price older than the newest candle changes nothing. A new candle
 * opens where the one before it closed. The series keeps at most `max` candles (the oldest go).
 */
export function fold(candles: readonly Candle[], minutes: number, at: number, p: number, max = Infinity): Candle[] {
  const t = bucket(at, minutes);
  const last = candles[candles.length - 1];
  if (last && last[0] === t)
    return [...candles.slice(0, -1), [t, last[1], Math.max(last[2], p), Math.min(last[3], p), p]];
  if (last && last[0] > t) return candles as Candle[];
  const open = last ? last[4] : p;
  const next: Candle[] = [...candles, [t, open, Math.max(open, p), Math.min(open, p), p]];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** would a price at `at` leave a hole in the series: one or more candles with no price between the newest and it? */
export function leavesGap(candles: readonly Candle[], minutes: number, at: number): boolean {
  const last = candles[candles.length - 1];
  return !!last && bucket(at, minutes) - last[0] > minutes * MINUTE;
}

/**
 * A page of history laid into a series. `page` is the newest history a source has (it reaches the present).
 *  - candles older than the page stay, if they join it without a hole; otherwise they go (the series stays in one
 *    piece, and what is older is asked for again when the reader goes back there)
 *  - inside the page, the page's candles are used
 *  - the candle still forming keeps the series' own close (the live price), with the page's open and the wider of the
 *    two highs and lows
 *  - candles newer than the page (built from live prices since) stay
 */
export function splice(series: readonly Candle[], page: readonly Candle[], minutes: number): Candle[] {
  if (!page.length) return series as Candle[];
  if (!series.length) return page as Candle[];
  const step = minutes * MINUTE;
  const from = page[0][0];
  const to = page[page.length - 1][0];
  let older = series.filter((c) => c[0] < from);
  if (older.length && from - older[older.length - 1][0] > step) older = [];
  const newer = series.filter((c) => c[0] > to);
  const inside = page.map((c) => [...c] as Candle);
  // the forming candle: the series' newest one, when the page has it too
  const live = series[series.length - 1];
  const same = inside.find((c) => c[0] === live[0]);
  if (same) {
    same[2] = Math.max(same[2], live[2]);
    same[3] = Math.min(same[3], live[3]);
    same[4] = live[4];
  }
  // (the first candle built from live prices alone opened at its own first price: it opens where the page closed)
  if (newer.length && newer[0][0] - to <= step) {
    const open = inside[inside.length - 1][4];
    const n0 = newer[0];
    newer[0] = [n0[0], open, Math.max(n0[2], open), Math.min(n0[3], open), n0[4]];
  }
  return [...older, ...inside, ...newer];
}

/** an older page put in front of a series: only what is older than the series' first candle is taken */
export function prepend(series: readonly Candle[], page: readonly Candle[]): Candle[] {
  if (!series.length) return page as Candle[];
  const first = series[0][0];
  const older = page.filter((c) => c[0] < first);
  return older.length ? [...older, ...series] : (series as Candle[]);
}

/** the last 24 hours of a series of `minutes`-long candles, or null if it does not reach back a day yet */
export function dayOf(
  candles: readonly Candle[],
  minutes: number,
  now: number,
): { open: number; high: number; low: number } | null {
  const DAY = 24 * 3600_000;
  const step = minutes * MINUTE;
  if (!candles.length || candles[0][0] > now - DAY + 2 * step) return null;
  let open = 0;
  let high = -Infinity;
  let low = Infinity;
  let any = false;
  for (const c of candles) {
    if (c[0] + step <= now - DAY) continue;
    if (!any) open = c[1];
    any = true;
    if (c[2] > high) high = c[2];
    if (c[3] < low) low = c[3];
  }
  return any ? { open, high, low } : null;
}
