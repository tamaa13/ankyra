/**
 * Fast settlement: settle each (asset, expiry) group right after the asset's push oracle holds its
 * FIRST push with publish_time ≥ T (the program reads that push from its 32-push ring, so the price
 * is the same however late the call lands, as long as it lands before the ring wraps, ~30 min).
 *
 * Runs beside the tick loop: from T it polls the price account every `pollMs`, sends with
 * priority (skips the send pacing queue) and logs the lag. The tick still settles anything
 * older than its fallback grace (missed by the watcher, e.g. after a restart).
 */
import type { Engine, Market } from "../chain/engine.ts";
import type { Logger } from "../lib/log.ts";
import { errMsg } from "../lib/log.ts";
import { dueForSettlement } from "./plan.ts";
import { alreadyDone } from "../lib/txErrors.ts";
import type { SettlementProvider } from "./settlement.ts";

export interface SettleWatchState {
  /** Groups being settled right now (shared with the tick, which skips them). */
  inflight: Set<string>;
  /** Groups already settled by the watcher (the cached market list may lag behind). */
  done: Map<string, number>;
  /** Standby: when each group was first seen ready (it waits standbyDelaySec after that). */
  readySince: Map<string, number>;
}
export function newSettleWatchState(): SettleWatchState {
  return { inflight: new Set(), done: new Map(), readySince: new Map() };
}
export const groupKey = (asset: string, expiry: number): string => `${asset}:${expiry}`;

export interface SettleWatchDeps {
  engine: Engine;
  settlement: SettlementProvider;
  log: Logger;
  /** Only groups whose expiry is at most this old are handled here (older: the tick's fallback). */
  maxAgeSec?: number;
  /** Standby keeper (--role standby): wait this long after the update is seen, so the primary settles first. */
  standbyDelaySec?: number;
}

/**
 * One pass over the due groups. `nowMs` is wall-clock ms (lag is measured in seconds with ms
 * precision). Returns the number of groups settled.
 */
export async function settlePass(
  d: SettleWatchDeps,
  s: SettleWatchState,
  markets: readonly Market[],
  nowMs: number,
): Promise<number> {
  const now = nowMs / 1000;
  let n = 0;
  for (const k of [...s.done.keys()]) if (now - s.done.get(k)! > 3600) s.done.delete(k);
  for (const k of [...s.readySince.keys()]) if (now - s.readySince.get(k)! > 3600) s.readySince.delete(k);
  for (const g of dueForSettlement(markets, Math.floor(now), 0)) {
    const k = groupKey(g.asset, g.expiry);
    if (s.inflight.has(k) || s.done.has(k) || now - g.expiry > (d.maxAgeSec ?? 600)) continue;
    s.inflight.add(k);
    try {
      const r = await d.settlement.resolve(g.asset, g.expiry);
      if (r.status !== "ready") continue; // 'lost' is alerted by the tick
      const seenAt = Date.now() / 1000;
      if (d.standbyDelaySec) {
        const since = s.readySince.get(k) ?? now;
        s.readySince.set(k, since);
        if (now - since < d.standbyDelaySec) continue;
      }
      // Hot-hot: another keeper may have settled it already (the cached list lags): check on chain.
      const already = d.engine.settlementOf ? await d.engine.settlementOf(g.marketIds[0]!).catch(() => null) : null;
      if (already) {
        s.done.set(k, g.expiry);
        d.log.info("already settled (another keeper?)", {
          asset: g.asset,
          expiry: g.expiry,
          publishTime: already.publishTime,
        });
        continue;
      }
      let sig: string;
      try {
        sig = await d.engine.settleOutcomes(g.marketIds, r.price, { priority: true });
      } catch (e) {
        if (alreadyDone(e)) {
          s.done.set(k, g.expiry);
          d.log.info("already settled (another keeper?)", { asset: g.asset, expiry: g.expiry, reason: alreadyDone(e) });
          continue;
        }
        throw e;
      }
      const landedAt = Date.now() / 1000;
      s.done.set(k, g.expiry);
      n++;
      const used = d.engine.settlementOf ? await d.engine.settlementOf(g.marketIds[0]!).catch(() => null) : null;
      const p = r.price;
      (p.late ? d.log.warn : d.log.info)("settled", {
        asset: g.asset,
        expiry: g.expiry,
        markets: g.marketIds.length,
        price: p.price,
        publishTime: p.publishTime,
        delay: p.publishTime - g.expiry,
        seenLagSec: round1(seenAt - p.publishTime),
        landedLagSec: round1(landedAt - p.publishTime),
        programPublishTime: used?.publishTime ?? null,
        sameUpdate: used ? used.publishTime === p.publishTime : null,
        late: p.late,
        priceAccount: p.priceAccount,
        via: "watcher",
        sig,
      });
    } catch (e) {
      d.log.warn("settlement (watcher) failed; the tick retries", { asset: g.asset, expiry: g.expiry, err: errMsg(e) });
    } finally {
      s.inflight.delete(k);
    }
  }
  return n;
}

/** Earliest expiry of an unsettled outcome market after `now` (s), or null. */
export function nextExpiryAfter(markets: readonly Market[], now: number): number | null {
  let best: number | null = null;
  for (const m of markets)
    if (m.kind === "outcome" && !m.settled && m.expiry > now && (best === null || m.expiry < best)) best = m.expiry;
  return best;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
