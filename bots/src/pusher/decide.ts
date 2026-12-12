/**
 * The pusher's decision for one asset (pure). Rules (INTERFACE.md section 0):
 *   - push CoinGecko's price and last_updated_at as they are, at most once per new last_updated_at;
 *   - a timestamp not after the on-chain one: skip (never re-push); one beyond now + skew: wait;
 *   - a move above max_jump_bps from the on-chain price: never split it into smaller pushes. Halt this asset
 *     (log + alert) and stop pushing it until the admin raises the cap; the next push is the full catch-up.
 * The cap check is the program's own: |new − last| × 10 000 ≤ last × max_jump_bps (integers, micro-USD).
 */
import type { CgPrice } from "../lib/coingecko.ts";

export const DEFAULT_MAX_JUMP_BPS = 1000;
export const DEFAULT_FUTURE_SKEW_SEC = 5;

export interface OnChainPrice {
  priceE6: bigint;
  publishTime: number;
}
/** Raw Config values (0 means the program default). */
export interface OracleParams {
  maxJumpBps: number;
  maxFutureSkewSec: number;
}
export interface Halt {
  since: number;
  /** The cap in force when the asset halted; pushing resumes once Config's cap is above it. */
  capBps: number;
  jumpBps: number;
  fromPriceE6: bigint;
  toPriceE6: bigint;
  publishTime: number;
}
export type Decision =
  | { kind: "push"; priceE6: bigint; publishTime: number; jumpBps: number }
  | { kind: "skip"; reason: "not-newer" | "future" | "bad-price" | "halted" }
  | { kind: "halt"; halt: Halt };

export const effectiveCap = (p: OracleParams): number => (p.maxJumpBps > 0 ? p.maxJumpBps : DEFAULT_MAX_JUMP_BPS);
export const effectiveSkew = (p: OracleParams): number =>
  p.maxFutureSkewSec > 0 ? p.maxFutureSkewSec : DEFAULT_FUTURE_SKEW_SEC;

/** USD to micro-USD. */
export function toE6(usd: number): bigint {
  return Number.isFinite(usd) && usd > 0 ? BigInt(Math.round(usd * 1e6)) : 0n;
}

const absDiff = (a: bigint, b: bigint): bigint => (a > b ? a - b : b - a);

/** The program's check: |to − from| × 10 000 ≤ from × capBps. */
export function withinCap(fromE6: bigint, toE6_: bigint, capBps: number): boolean {
  return absDiff(fromE6, toE6_) * 10_000n <= fromE6 * BigInt(capBps);
}

/** The move in basis points, rounded up (for logs and alerts). */
export function jumpBps(fromE6: bigint, toE6_: bigint): number {
  if (fromE6 <= 0n) return Number.POSITIVE_INFINITY;
  return Number((absDiff(fromE6, toE6_) * 10_000n + fromE6 - 1n) / fromE6);
}

export function decide(q: CgPrice, chain: OnChainPrice, p: OracleParams, nowSec: number, halt?: Halt): Decision {
  const priceE6 = toE6(q.price);
  if (priceE6 <= 0n) return { kind: "skip", reason: "bad-price" };
  if (q.lastUpdatedAt <= chain.publishTime) return { kind: "skip", reason: "not-newer" };
  if (q.lastUpdatedAt > nowSec + effectiveSkew(p)) return { kind: "skip", reason: "future" };
  const cap = effectiveCap(p);
  if (halt && cap <= halt.capBps) return { kind: "skip", reason: "halted" };
  const jump = jumpBps(chain.priceE6, priceE6);
  if (!withinCap(chain.priceE6, priceE6, cap)) {
    return {
      kind: "halt",
      halt: {
        since: nowSec,
        capBps: cap,
        jumpBps: jump,
        fromPriceE6: chain.priceE6,
        toPriceE6: priceE6,
        publishTime: q.lastUpdatedAt,
      },
    };
  }
  return { kind: "push", priceE6, publishTime: q.lastUpdatedAt, jumpBps: jump };
}
