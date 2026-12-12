/**
 * On-chain book liveness (added after every protection rung once showed no live ask
 * for ~11 min and no alert fired). Independent of the MM's own view: it reads the
 * books and counts LIVE asks (expired orders excluded, program v0.5).
 *
 *   protection  every active protection rung (in the current ladder, isActiveRung) with more than
 *               15 min to expiry must have a live ask (users buy protection there)
 *   hourly      every Predict hourly rung with more than 3 min to expiry must have a live ask
 *               (the MM pulls its quotes at T − 2 min by design)
 * Books where the quote rule allows no ask are skipped (otherwise a false alert): the MM
 * never asks through fair and the program caps prices at 99¢, so a near-certain YES (fair ≥ 99¢,
 * e.g. "SOL above 67.25" with SOL at 69.5 and 25 min left) has no possible ask.
 */
import { isActiveRung, isProtectSeries, yesFairValue } from "@ankyra/shared";
import { DEFAULT_OUTCOME_QUOTES } from "../mm/quotes.ts";
import type { Asset } from "@ankyra/shared";
import type { Market, OutcomeMarket } from "../chain/engine.ts";

export interface NoAsk {
  protection: string[];
  hourly: string[];
  /** Books without an ask where the rule allows none (fair ≥ 99¢): not counted. */
  noAskPossible?: number;
}

/** No ask is possible under the MM's rule: fair value at or above the 99¢ price cap. */
export function askImpossible(om: OutcomeMarket, spot: number, sigma: number | undefined, now: number): boolean {
  const sg = om.sigma ?? sigma;
  if (sg === undefined) return false;
  return (
    yesFairValue({ spot, strike: om.strike, sigma: sg, tauSeconds: om.expiry - now, side: om.side }) >=
    DEFAULT_OUTCOME_QUOTES.maxPrice
  );
}

export function booksWithoutAsk(
  markets: readonly Market[],
  liveAsks: ReadonlyMap<string, number>,
  spot: Readonly<Partial<Record<Asset, number>>>,
  now: number,
  sigma: Readonly<Partial<Record<Asset, number>>> = {},
): NoAsk {
  const out: NoAsk = { protection: [], hourly: [] };
  for (const m of markets) {
    if (m.kind !== "outcome" || m.settled) continue;
    const om = m as OutcomeMarket;
    const tau = om.expiry - now;
    const asks = liveAsks.get(om.id);
    if (asks === undefined) continue; // not read this round
    const label = `${om.asset} ${om.side} ${om.strike} @${new Date(om.expiry * 1000).toISOString().slice(5, 16)}Z`;
    const s0 = spot[om.asset];
    if (asks === 0 && s0 !== undefined && askImpossible(om, s0, sigma[om.asset], now)) {
      out.noAskPossible = (out.noAskPossible ?? 0) + 1;
      continue;
    }
    if (isProtectSeries(om.series)) {
      const s = spot[om.asset];
      if (tau > 900 && s !== undefined && isActiveRung(om, s) && asks === 0) out.protection.push(label);
    } else if (om.series === "predict-hourly") {
      if (tau > 180 && asks === 0) out.hourly.push(label);
    }
  }
  return out;
}

/**
 * Per-book duration: in a fast market, re-centring makes a stream of
 * brief gaps on DIFFERENT books (a pulled rung re-quoted a tick later, a new rung awaiting its first
 * quote). Timing the whole set kept one incident open although no book stayed empty for long. A
 * book now counts only once it has had no live ask continuously for longer than `staleSec`.
 */
export function trackEmpty(
  prev: ReadonlyMap<string, number>,
  emptyNow: readonly string[],
  now: number,
  staleSec: number,
): { since: Map<string, number>; persistent: string[]; earliest?: number } {
  const since = new Map<string, number>();
  for (const b of emptyNow) since.set(b, prev.get(b) ?? now);
  const persistent = emptyNow.filter((b) => now - since.get(b)! > staleSec);
  const earliest = persistent.length ? Math.min(...persistent.map((b) => since.get(b)!)) : undefined;
  return { since, persistent, ...(earliest !== undefined ? { earliest } : {}) };
}
