/**
 * Liquidation watcher: settlement already has its own loop; liquidation ran only
 * inside the keeper tick, so a long tick (88 s at 04:02Z: five closes through the 0.2 tx/s send
 * pacing) delayed the next liquidation scan by that much. This loop scans every LIQ_WATCH_MS
 * (15 s) with the same pre-filter (risk.ts scanLiquidations) and sends with priority (skips the
 * pacing queue). The tick keeps scanning as a fallback and skips accounts in flight here.
 */
import type { Asset } from "@ankyra/shared";
import type { Engine } from "../chain/engine.ts";
import type { PriceSource } from "../price/sources.ts";
import type { Logger } from "../lib/log.ts";
import { errMsg } from "../lib/log.ts";
import { alreadyDone } from "../lib/txErrors.ts";
import { scanLiquidations } from "./risk.ts";

export interface LiquidationWatchDeps {
  engine: Engine;
  prices: PriceSource;
  log: Logger;
  assets: readonly Asset[];
  /** Shared with the tick: accounts being liquidated right now. */
  inflight: Set<string>;
  maxPerPass?: number;
}

/** One pass: returns the number of liquidations sent. */
export async function liquidationPass(d: LiquidationWatchDeps, now: number): Promise<number> {
  const spot = {} as Record<Asset, number>;
  const sigma = {} as Record<Asset, number>;
  for (const a of d.assets) {
    const q = await d.prices.get(a);
    spot[a] = q.price;
    sigma[a] = await d.engine.getSigma(a);
  }
  const markets = await d.engine.listMarkets();
  const accounts = (await d.engine.listAccounts()).filter((a) => a.perp || (a.extraPerps?.length ?? 0) > 0);
  const cands = scanLiquidations(accounts, { now, spot, sigma, markets: new Map(markets.map((m) => [m.id, m])) });
  let sent = 0;
  for (const c of cands.slice(0, d.maxPerPass ?? 5)) {
    if (d.inflight.has(c.address)) continue;
    d.inflight.add(c.address);
    try {
      const sig = await d.engine.liquidate(c.address, { priority: true });
      sent++;
      d.log.warn("liquidation sent", {
        account: c.address,
        asset: c.asset,
        equity: c.equity,
        maintenance: c.maintenance,
        health: c.healthRatio,
        sig,
        via: "watcher",
      });
    } catch (e) {
      const done = alreadyDone(e);
      if (done) d.log.info("already done (another keeper?)", { step: `liquidate ${c.address}`, reason: done });
      else d.log.warn("liquidation (watcher) failed; the tick retries", { account: c.address, err: errMsg(e) });
    } finally {
      d.inflight.delete(c.address);
    }
  }
  return sent;
}
