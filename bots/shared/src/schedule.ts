/**
 * Outcome-market expiry series, DESIGN.md §12:
 *   Predict: hourly.  Protect: daily + weekly.  Devnet demo: every 10 minutes.
 *
 * All times are unix seconds, UTC.
 *   predict-hourly  every :00
 *   protect-daily   08:00 UTC (15:00 WIB), the usual crypto-options daily cut
 *   protect-weekly  Friday 08:00 UTC
 *   demo-10m        every :00, :10, :20, ...
 */

export type ExpirySeries = "predict-hourly" | "protect-daily" | "protect-weekly" | "demo-10m";

export const EXPIRY_SERIES: readonly ExpirySeries[] = ["predict-hourly", "protect-daily", "protect-weekly", "demo-10m"];

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const DAILY_CUT = 8 * HOUR;
/** 1970-01-02 was a Friday; Friday 08:00 UTC is DAY + DAILY_CUT mod WEEK. */
const WEEKLY_OFFSET = DAY + DAILY_CUT;

function period(series: ExpirySeries): { len: number; offset: number } {
  switch (series) {
    case "predict-hourly":
      return { len: HOUR, offset: 0 };
    case "protect-daily":
      return { len: DAY, offset: DAILY_CUT };
    case "protect-weekly":
      return { len: WEEK, offset: WEEKLY_OFFSET };
    case "demo-10m":
      return { len: 10 * MIN, offset: 0 };
  }
}

export function seriesPeriodSeconds(series: ExpirySeries): number {
  return period(series).len;
}

/** The next `count` expiries strictly after `nowSec`. */
export function nextExpiries(series: ExpirySeries, nowSec: number, count = 1): number[] {
  const { len, offset } = period(series);
  const first = Math.floor((nowSec - offset) / len) * len + offset + len;
  return Array.from({ length: count }, (_, i) => first + i * len);
}

/** Is `ts` an expiry of this series? */
export function isExpiryOf(series: ExpirySeries, ts: number): boolean {
  const { len, offset } = period(series);
  return Number.isInteger(ts) && (((ts - offset) % len) + len) % len === 0;
}
