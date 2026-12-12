/**
 * Settlement prices for outcome markets, from the program's push oracle (INTERFACE.md section 0).
 *
 * The PriceOracle keeps a ring of the last 32 pushes (about 32 minutes at one CoinGecko update a minute).
 * settle_outcome uses the FIRST push with publish_time >= T from that ring, however late the call comes, so
 * the keeper resolves exactly that push (firstAtOrAfter, same rule as the program):
 *   no push >= T yet          -> wait
 *   publish_time <= T + window -> normal settlement
 *   publish_time >  T + window -> settle anyway; the program flags it late (+ event)
 *   ring wrapped past T        -> lost: the program refuses (SettlementPriceLost); alert, nothing to send
 * So the settle crank must run within ~30 min of T; the watcher settles within seconds of the first push >= T,
 * and the tick raises 'settlement at risk' for a group still unsettled SETTLE_AT_RISK_SEC after T.
 * There are no admin-entered prices.
 */
import type { Connection } from "@solana/web3.js";
import type { Asset } from "@ankyra/shared";
import { firstAtOrAfter, readOracle } from "../lib/oracle.ts";
import type { OracleAccount } from "../lib/oracle.ts";
import { pdaResolver } from "../price/sources.ts";
import type { OracleResolver } from "../price/sources.ts";
import type { SettlementPrice } from "../chain/engine.ts";

export const DEFAULT_SETTLEMENT_WINDOW = 120;
export const FEED_STALE_ALERT_SECONDS = 30 * 60;
/** Unsettled this long after T: alert (the ring holds ~32 min of pushes; after that the price is lost). */
export const SETTLE_AT_RISK_SEC = 15 * 60;

export type SettlementStatus =
  | { status: "ready"; price: SettlementPrice }
  | { status: "wait"; publishTime: number }
  | { status: "lost"; oldestPublishTime: number };

/** Pure decision on one observed publish_time. */
export function classify(publishTime: number, expiry: number, window: number): "wait" | "ready" | "late" {
  if (publishTime < expiry) return "wait";
  return publishTime <= expiry + window ? "ready" : "late";
}

/** Feed has not published for longer than the alert threshold (wall clock). */
export function feedStale(publishTime: number, now: number, threshold = FEED_STALE_ALERT_SECONDS): boolean {
  return now - publishTime > threshold;
}

export interface SettlementProvider {
  resolve(asset: Asset, expiry: number): Promise<SettlementStatus>;
}

/** Pure: the settlement status for `expiry` from a decoded oracle account. */
export function settlementFrom(
  o: Pick<OracleAccount, "ring" | "wrapped" | "publishTime">,
  asset: Asset,
  expiry: number,
  priceAccount: string,
  window = DEFAULT_SETTLEMENT_WINDOW,
): SettlementStatus {
  const first = firstAtOrAfter(o, expiry);
  if (first === null) return { status: "wait", publishTime: o.publishTime };
  if (first === "lost") return { status: "lost", oldestPublishTime: o.ring[0]?.publishTime ?? 0 };
  return {
    status: "ready",
    price: {
      asset,
      expiry,
      priceAccount,
      price: Number(first.priceE6) / 1e6,
      publishTime: first.publishTime,
      late: classify(first.publishTime, expiry, window) === "late",
    },
  };
}

export function oracleSettlement(
  conn: Connection,
  window = DEFAULT_SETTLEMENT_WINDOW,
  resolveOracle: OracleResolver = pdaResolver,
): SettlementProvider {
  return {
    async resolve(asset, expiry) {
      const addr = await resolveOracle(asset);
      return settlementFrom(await readOracle(conn, asset, addr), asset, expiry, addr.toBase58(), window);
    },
  };
}
