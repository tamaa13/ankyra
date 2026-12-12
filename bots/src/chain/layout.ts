/**
 * Program layout per program/INTERFACE.md v0.1: PDAs, enum codes, units, and
 * the UserAccount decoder. Offsets come from the vendored IDL (src/chain/zc.ts); the tests pin
 * them to the values INTERFACE.md publishes for getProgramAccounts memcmp filters.
 */
import { PublicKey } from "@solana/web3.js";
import type { Asset, ExpirySeries, OutcomeSide } from "@ankyra/shared";
import { accountSize, decodeAccount, fieldOffset, sizeOfType } from "./zc.ts";

export const PROGRAM_ID = new PublicKey(
  process.env.ANKYRA_PROGRAM_ID ?? "3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF",
);

// ---------- enum codes ----------
export function assetId(asset: Asset): number {
  return asset === "SOL" ? 0 : 1;
}
export function assetFromId(id: number): Asset {
  if (id === 0) return "SOL";
  if (id === 1) return "BTC";
  throw new RangeError(`bad asset id ${id}`);
}
export const SIDE_CODE = { perp: 0, above: 1, below: 2 } as const;
export function sideFromCode(c: number): OutcomeSide | "perp" {
  if (c === 0) return "perp";
  if (c === 1) return "above";
  if (c === 2) return "below";
  throw new RangeError(`bad side code ${c}`);
}
export const SERIES_CODE: Readonly<Record<ExpirySeries | "perp", number>> = {
  perp: 0,
  "predict-hourly": 1,
  "protect-daily": 2,
  "protect-weekly": 3,
  "demo-10m": 4,
};
export function seriesFromCode(c: number): ExpirySeries {
  const hit = (Object.entries(SERIES_CODE) as Array<[ExpirySeries | "perp", number]>).find(
    ([k, v]) => v === c && k !== "perp",
  );
  if (!hit) throw new RangeError(`bad series code ${c}`);
  return hit[0] as ExpirySeries;
}

// ---------- units ----------
export const E6 = 1_000_000;
export interface MarketUnits {
  tickE6: bigint;
  lotsPerUnit: bigint;
}
export const PERP_UNITS: Readonly<Record<Asset, MarketUnits>> = {
  SOL: { tickE6: 1_000n, lotsPerUnit: 1_000n },
  BTC: { tickE6: 100_000n, lotsPerUnit: 10_000n },
};
export const OUTCOME_UNITS: MarketUnits = { tickE6: 10_000n, lotsPerUnit: 1n };

/** USD → micro-USD, rounded to nearest (prices / strikes are exact decimals in practice). */
export function toE6(usd: number): bigint {
  return BigInt(Math.round(usd * E6));
}
export function fromE6(v: bigint | number): number {
  return Number(v) / E6;
}
/** Price → ticks. Bids round down, asks round up, so a quote never improves by rounding. */
export function priceToTicks(price: number, u: MarketUnits, side: "bid" | "ask"): bigint {
  const e6 = price * E6;
  const t = e6 / Number(u.tickE6);
  return BigInt(side === "bid" ? Math.floor(t + 1e-9) : Math.ceil(t - 1e-9));
}
export function ticksToPrice(ticks: bigint, u: MarketUnits): number {
  return fromE6(ticks * u.tickE6);
}
/** Size (base units or contracts) → lots, rounded down. */
export function sizeToLots(size: number, u: MarketUnits): bigint {
  return BigInt(Math.floor(size * Number(u.lotsPerUnit) + 1e-9));
}
export function lotsToSize(lots: bigint, u: MarketUnits): number {
  return Number(lots) / Number(u.lotsPerUnit);
}

// ---------- PDAs ----------
const enc = (s: string) => Buffer.from(s, "utf8");
function u16le(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u64le(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
function i64le(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(n);
  return b;
}
const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];

export const configPda = () => pda([enc("config")]);
/** The push oracle for an asset (INTERFACE.md section 0): seeds ["oracle", asset u8]. */
export const oraclePda = (asset: Asset) => pda([enc("oracle"), Buffer.of(assetId(asset))]);
export const usdcMintPda = () => pda([enc("usdc_mint")]);
export const vaultPda = () => pda([enc("vault")]);
export const insurancePda = () => pda([enc("insurance")]);
export function userPda(owner: PublicKey, subId: number): PublicKey {
  return pda([enc("user"), owner.toBuffer(), u16le(subId)]);
}
export function marketPda(asset: Asset, side: OutcomeSide | "perp", strikeE6: bigint, expiryTs: bigint): PublicKey {
  return pda([
    enc("market"),
    Buffer.from([assetId(asset)]),
    Buffer.from([SIDE_CODE[side]]),
    u64le(strikeE6),
    i64le(expiryTs),
  ]);
}
export function perpMarketPda(asset: Asset): PublicKey {
  return marketPda(asset, "perp", 0n, 0n);
}

// ---------- UserAccount (offsets from the IDL; INTERFACE v0.1: 1_024 bytes) ----------
export const USER_ACCOUNT_SIZE = accountSize("UserAccount");
export const USER_OFFSETS = {
  owner: fieldOffset("UserAccount", "owner"),
  subId: fieldOffset("UserAccount", "sub_id"),
  hasPerp: fieldOffset("UserAccount", "has_perp"),
  legCount: fieldOffset("UserAccount", "leg_count"),
  collateral: fieldOffset("UserAccount", "collateral_e6"),
  locked: fieldOffset("UserAccount", "locked_e6"),
  perps: fieldOffset("UserAccount", "perps"),
  legs: fieldOffset("UserAccount", "legs"),
} as const;
export const LEG_SIZE = sizeOfType("OutcomePosition");

export interface PerpPositionRaw {
  assetId: number;
  baseLots: bigint;
  quoteE6: bigint;
  fundingSnapshot: bigint;
  openBidLots: bigint;
  openAskLots: bigint;
  realizedPnlE6: bigint;
  /** Socialized-loss index snapshots for this asset (program v0.3; 1e-12 USDC per lot; 0 before). */
  lossSnapLong: bigint;
  lossSnapShort: bigint;
}
export interface OutcomePositionRaw {
  market: PublicKey;
  qty: bigint;
  /** Per-leg auto-roll cap (INTERFACE v0.2 §5.1); 0 = off. */
  rollMaxPremiumE6: bigint;
  costE6: bigint;
  strikeE6: bigint;
  expiryTs: bigint;
  openBidLots: bigint;
  openAskLots: bigint;
  assetId: number;
  side: number;
}
export interface UserAccountRaw {
  owner: PublicKey;
  subId: number;
  hasPerp: boolean;
  legCount: number;
  collateralE6: bigint;
  lockedE6: bigint;
  totalDepositedE6: bigint;
  totalWithdrawnE6: bigint;
  perps: PerpPositionRaw[];
  legs: OutcomePositionRaw[];
}

type Rec = Record<string, unknown>;

export function decodeUserAccount(d: Buffer): UserAccountRaw {
  const u = decodeAccount<Rec>("UserAccount", d);
  const snapL = (u.loss_snap_long as bigint[] | undefined) ?? [];
  const snapS = (u.loss_snap_short as bigint[] | undefined) ?? [];
  const perps = (u.perps as Rec[]).map((p, i) => ({
    assetId: i,
    baseLots: p.base_lots as bigint,
    quoteE6: p.quote_e6 as bigint,
    fundingSnapshot: p.funding_snapshot as bigint,
    openBidLots: p.open_bid_lots as bigint,
    openAskLots: p.open_ask_lots as bigint,
    realizedPnlE6: p.realized_pnl_e6 as bigint,
    lossSnapLong: BigInt(snapL[i] ?? 0n),
    lossSnapShort: BigInt(snapS[i] ?? 0n),
  }));
  const legs = (u.legs as Rec[])
    .filter((l) => !(l.market as PublicKey).equals(PublicKey.default)) // unused slots are zeroed
    .map((l) => ({
      market: l.market as PublicKey,
      qty: l.qty as bigint,
      rollMaxPremiumE6: l.roll_max_premium_e6 as bigint,
      costE6: l.cost_e6 as bigint,
      strikeE6: l.strike_e6 as bigint,
      expiryTs: l.expiry_ts as bigint,
      openBidLots: l.open_bid_lots as bigint,
      openAskLots: l.open_ask_lots as bigint,
      assetId: l.asset as number,
      side: l.side as number,
    }));
  return {
    owner: u.owner as PublicKey,
    subId: u.sub_id as number,
    hasPerp: (u.has_perp as number) === 1,
    legCount: u.leg_count as number,
    collateralE6: u.collateral_e6 as bigint,
    lockedE6: u.locked_e6 as bigint,
    totalDepositedE6: u.total_deposited_e6 as bigint,
    totalWithdrawnE6: u.total_withdrawn_e6 as bigint,
    perps,
    legs,
  };
}

/** Entry price of a perp position: entry = −quote / base, in USD per whole unit. */
export function perpEntry(p: PerpPositionRaw, u: MarketUnits): number {
  if (p.baseLots === 0n) return 0;
  return -Number(p.quoteE6) / E6 / lotsToSize(p.baseLots, u);
}
