// When the market list is read again outside its usual pace, so that Markets does not say "The next hourly set is
// being listed." for minutes after the keeper has listed it. The list is the dear read (one scan of the
// program's markets), so it comes every five minutes; the keeper lists the next hour's set, and any daily or weekly
// one, just after the hour (at about 52 s past, bots/src/keeper). So the list is also read 45 s and 90 s past each
// hour, which shows a new set within a minute and a half of the hour for two scans an hour, and when the window comes
// back into focus with a list over a minute old.

const HOUR_MS = 3_600_000;
/** past the hour, when the list is read again */
const LISTING_SCANS_MS = [45_000, 90_000] as const;
/** a window back in focus reads the list again if it is older than this */
const FOCUS_SCAN_AFTER_MS = 60_000;

/** milliseconds from `now` to the next of those reads */
export function untilListingScan(now: number): number {
  const start = Math.floor(now / HOUR_MS) * HOUR_MS;
  for (const hour of [start, start + HOUR_MS])
    for (const at of LISTING_SCANS_MS) if (hour + at > now) return hour + at - now;
  return HOUR_MS;
}

/** whether a window that has just come back into focus should read the list again */
export const scanOnFocus = (lastScan: number, now: number) => now - lastScan > FOCUS_SCAN_AFTER_MS;
