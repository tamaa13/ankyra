// @ankyra/program: IDL, types, PDAs and units for the Ankyra program.
// Source of truth: program/INTERFACE.md and the IDL in ./idl (synced by scripts/sync-idl.sh).
import { PublicKey } from "@solana/web3.js";
import idlJson from "./idl/ankyra.json" with { type: "json" };
import type { Ankyra } from "./idl/ankyra";

export type { Ankyra };
export const IDL = idlJson as unknown as Ankyra;

export const PROGRAM_ID = new PublicKey("3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF");

// ---- assets / sides / series / order enums (u8 on-chain) ----
export const Asset = { SOL: 0, BTC: 1 } as const;
export const Side = { PERP: 0, ABOVE: 1, BELOW: 2 } as const;
export const Series = { PERP: 0, HOURLY: 1, DAILY: 2, WEEKLY: 3, DEMO10M: 4 } as const;
export const Status = { ACTIVE: 0, PAUSED: 1, SETTLED: 2 } as const;
export const Outcome = { UNSET: 0, YES: 1, NO: 2 } as const;
export const OrderSide = { BID: 0, ASK: 1 } as const;
export const OrderType = { LIMIT: 0, IOC: 1, POST_ONLY: 2 } as const;

// ---- units ----
export const USDC_DECIMALS = 6;
/** 1 outcome contract pays 1 USDC at settlement. */
export const CONTRACT_E6 = 1_000_000n;
/** Outcome price tick: 0.01 USDC; prices 1..=99 ticks (YES terms). */
export const OUTCOME_TICK_E6 = 10_000n;
export const OUTCOME_MAX_TICKS = 99n;
/** Perp markets: tick (micro-USD) and lots per whole unit. tick_e6 / lots_per_unit = micro-USDC per lot per tick. */
export const PERP_PARAMS = {
  [Asset.SOL]: { tickE6: 1_000n, lotsPerUnit: 1_000n }, // $0.001, 0.001 SOL
  [Asset.BTC]: { tickE6: 100_000n, lotsPerUnit: 10_000n }, // $0.10, 0.0001 BTC
} as const;

export const SOL_USD_FEED_ID = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
export const BTC_USD_FEED_ID = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";

// ---- PDAs ----
const enc = (s: string) => new TextEncoder().encode(s);
const u16le = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
const u64le = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
const i64le = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, n, true); return b; };
const pda = (seeds: Uint8Array[], programId = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, programId)[0];

export const configPda = (programId = PROGRAM_ID) => pda([enc("config")], programId);
/** an asset's push oracle (CoinGecko prices written by the oracle authority): ["oracle", asset u8] */
export const oraclePda = (asset: number, programId = PROGRAM_ID) => pda([enc("oracle"), Uint8Array.of(asset)], programId);
export const usdcMintPda = (programId = PROGRAM_ID) => pda([enc("usdc_mint")], programId);
export const vaultPda = (programId = PROGRAM_ID) => pda([enc("vault")], programId);
export const insurancePda = (programId = PROGRAM_ID) => pda([enc("insurance")], programId);
/** UserAccount (sub-account). Normal users: subId 0. */
export const userPda = (owner: PublicKey, subId = 0, programId = PROGRAM_ID) =>
  pda([enc("user"), owner.toBytes(), u16le(subId)], programId);
/** Market. Perp: side 0, strikeE6 0, expiryTs 0. */
export const marketPda = (asset: number, side: number, strikeE6: bigint, expiryTs: bigint, programId = PROGRAM_ID) =>
  pda([enc("market"), Uint8Array.of(asset), Uint8Array.of(side), u64le(strikeE6), i64le(expiryTs)], programId);
export const perpMarketPda = (asset: number, programId = PROGRAM_ID) => marketPda(asset, Side.PERP, 0n, 0n, programId);

// ---- UserAccount layout offsets (incl. 8-byte discriminator), for getProgramAccounts memcmp ----
export const USER_ACCOUNT_SIZE = 1024;
/** perps: [PerpPosition; 2] (48 bytes each, by asset id); legs: [OutcomePosition; 8] (96 bytes each). */
export const USER_OFFSETS = { owner: 8, subId: 40, hasPerp: 42, collateralE6: 48, lockedE6: 56, perps: 96, legs: 192 } as const;
export const MARKET_SIZE = 8 + 216 + 64 * 2 * 64;

// ---- outcome semantics (matches @ankyra/shared) ----
/** "above K": YES iff S_T > K; "below K": YES iff S_T < K; at S_T == K both YES pay 0. */
export function yesWins(side: number, settleE6: bigint, strikeE6: bigint): boolean {
  if (side === Side.ABOVE) return settleE6 > strikeE6;
  if (side === Side.BELOW) return settleE6 < strikeE6;
  throw new Error("not an outcome side");
}
