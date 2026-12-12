import { ASSET_INFO, type Asset } from "@/lib/engine/params";

const nf = (min: number, max = min) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: min, maximumFractionDigits: max });

/** an asset's price, at its market's precision: 72.38 · 59,783 */
export const price = (asset: Asset, v: number) => nf(ASSET_INFO[asset].priceDecimals).format(v);
/** dollars: $1,000 · $9.17 (cents only below $1,000 or when they are not zero) */
export const usd = (v: number, cents: boolean | "auto" = "auto") => {
  const c = cents === "auto" ? Math.abs(v) < 1000 && Math.round(v * 100) % 100 !== 0 : cents;
  return (v < 0 ? "−$" : "$") + nf(c ? 2 : 0).format(Math.abs(v));
};
/** a signed dollar change: +$12.40 · −$3.10 */
export const usdSigned = (v: number) => (v >= 0 ? "+" : "−") + "$" + nf(2).format(Math.abs(v));
/** a share as a percentage: 0.0526 → 5.3% */
export const pct = (v: number, digits = 1) => nf(digits).format(v * 100) + "%";
export const pctSigned = (v: number, digits = 2) => (v >= 0 ? "+" : "−") + nf(digits).format(Math.abs(v) * 100) + "%";
export const size = (asset: Asset, v: number) => nf(0, ASSET_INFO[asset].sizeDecimals).format(v);
export const lev = (v: number) => nf(0, 1).format(Math.floor(v * 10 + 1e-6) / 10) + "x";

/** a clock time in the reader's zone: 10:02 */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** time left, in the two largest units: 23h 14m · 4m 09s · 6d 3h */
export function left(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, "0");
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${p(m)}m`;
  return `${m}m ${p(s % 60)}s`;
}
/** when something ends (an expiry), for a reader, in their own time zone: the time if that is today, else the date and
 *  time, "11 Dec 15:00". Never a weekday alone: "Fri 15:00" written on a Friday for the next Friday reads as today.
 *  The ticket, Pro, Markets, Portfolio and History all name an expiry this way. */
export function when(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date(now).toDateString()) return time;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}
/** when something happened: the time today, the weekday and time in the last six days, the date and time before that
 *  (\`when\` is for times to come: past ones are all within its week) */
export function whenPast(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date(now).toDateString()) return time;
  if (now - ms < 6 * 86_400_000) return `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}
/** a contract price: $0.05, or to a tenth of a cent when it is an average ($0.048) */
export const cents = (v: number) =>
  "$" + (Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? v.toFixed(2) : v.toFixed(3));
export const shortAddr = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
/** "07:14": a time of day in UTC, without the zone */
export const utcHm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** a time in UTC, and said so, for pages everyone reads alike (the landing): "07:14 UTC"; on another day than `now`,
 *  "25 Dec 08:00 UTC" */
export function utcClock(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const hm = utcHm(ms);
  return d.toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10)
    ? `${hm} UTC`
    : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hm} UTC`;
}
/** what an amount or price field keeps of what is typed or pasted: digits and the first decimal point. A minus sign,
 *  letters, an exponent, a comma or a second point are dropped, as a number field does, so the field never shows
 *  what is not a number */
export function decimalInput(raw: string): string {
  const s = raw.replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
}
