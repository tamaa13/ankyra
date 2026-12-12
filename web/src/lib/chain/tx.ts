// Building the user's transactions for the program (INTERFACE.md §5). Pure: instructions in, a Transaction out. The
// fee payer is always the relay, so the owner needs no SOL; the owner signs, the relay co-signs and sends
// (lib/server/relay.ts lists exactly what it will co-sign).

import { BN, type Program } from "@anchor-lang/core";
import {
  ComputeBudgetProgram,
  SystemProgram,
  Transaction,
  type AccountMeta,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ATA_PROGRAM,
  ORDER_SIDE,
  ORDER_TYPE,
  OUTCOME_MAX_TICKS,
  OUTCOME_TICK,
  TOKEN_PROGRAM,
  USDC,
  configPda,
  usdcAccountOf,
  usdcMintPda,
  userPda,
  vaultPda,
  type ProgramIdl,
} from "./program";
import type { Asset } from "@/lib/engine/params";
import type { AssetRisk, ChainMarket, ChainOrder } from "./read";

export type Ctx = { program: Program<ProgramIdl>; owner: PublicKey; relay: PublicKey };

const e6 = (usdc: number) => new BN(Math.round(usdc * USDC));
const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const clientOrderId = () => new BN(Math.floor(Math.random() * 2 ** 31));

export type OrderArgs = {
  side: number;
  priceTicks: BN;
  qtyLots: BN;
  orderType: number;
  clientOrderId: BN;
  reduceOnly: boolean;
};

/** the makers whose resting orders an immediate order of `lots` at `limitTicks` will cross: their margin accounts must be passed, writable */
export function makersFor(
  levels: readonly ChainOrder[],
  lots: number,
  crosses: (ticks: number) => boolean,
): PublicKey[] {
  const out = new Map<string, PublicKey>();
  let left = lots;
  for (const o of levels) {
    if (left <= 0 || !crosses(o.ticks)) break;
    out.set(o.maker.toBase58(), o.maker);
    left -= o.lots;
  }
  return [...out.values()];
}

/** an immediate-or-cancel perp order: buy (or sell) `size` of the asset, no worse than `limit` */
export function perpOrder(
  m: ChainMarket,
  buy: boolean,
  size: number,
  limit: number,
  reduceOnly = false,
): { args: OrderArgs; makers: PublicKey[] } {
  const lots = Math.round(size * m.lotsPerUnit);
  // (a buy's limit rounds up to the tick, a sell's down, so the level the ticket priced is always inside it)
  const ticks = buy ? Math.ceil(limit / m.tick - 1e-9) : Math.floor(limit / m.tick + 1e-9);
  return {
    args: {
      side: buy ? ORDER_SIDE.bid : ORDER_SIDE.ask,
      priceTicks: new BN(ticks),
      qtyLots: new BN(lots),
      orderType: ORDER_TYPE.ioc,
      clientOrderId: clientOrderId(),
      reduceOnly,
    },
    makers: makersFor(buy ? m.asks : m.bids, lots, (t) => (buy ? t <= ticks : t >= ticks)),
  };
}

/** an immediate-or-cancel outcome order: buy `contracts` of YES, or of NO, no worse than `limit` per contract (in that side's terms) */
export function outcomeOrder(
  m: ChainMarket,
  pick: "yes" | "no",
  contracts: number,
  limit: number,
): { args: OrderArgs; makers: PublicKey[] } {
  const lots = Math.round(contracts);
  // buying NO at q is an ask on YES at 1 − q (the book is in YES terms)
  const yesLimit = pick === "yes" ? limit : 1 - limit;
  const raw = pick === "yes" ? Math.ceil(yesLimit / OUTCOME_TICK - 1e-9) : Math.floor(yesLimit / OUTCOME_TICK + 1e-9);
  const ticks = Math.min(OUTCOME_MAX_TICKS, Math.max(1, raw));
  return {
    args: {
      side: pick === "yes" ? ORDER_SIDE.bid : ORDER_SIDE.ask,
      priceTicks: new BN(ticks),
      qtyLots: new BN(lots),
      orderType: ORDER_TYPE.ioc,
      clientOrderId: clientOrderId(),
      reduceOnly: false,
    },
    makers: makersFor(pick === "yes" ? m.asks : m.bids, lots, (t) => (pick === "yes" ? t <= ticks : t >= ticks)),
  };
}

/**
 * The accounts a margin check reads (INTERFACE.md §5, remaining_accounts): the Market of every leg, the perp Market
 * of every asset with a position, the oracle of every asset the account is exposed to; then the makers to cross.
 * Order is free and duplicates are fine, so this simply passes everything relevant.
 */
export function marginAccounts(
  markets: readonly PublicKey[],
  oracles: readonly PublicKey[],
  makers: readonly PublicKey[] = [],
): AccountMeta[] {
  const seen = new Set<string>();
  const out: AccountMeta[] = [];
  const push = (k: PublicKey, writable: boolean) => {
    const id = k.toBase58();
    if (seen.has(id)) return;
    seen.add(id);
    out.push(writable ? rw(k) : ro(k));
  };
  // (makers first: a maker account must be writable, and the first mention of a key sets its flag here)
  for (const k of makers) push(k, true);
  for (const k of markets) push(k, false);
  for (const k of oracles) push(k, false);
  return out;
}

/** what an account holds, as its margin check sees it: the assets with a perp, and each leg's market and asset */
export type Held = { perps: readonly Asset[]; legMarkets: readonly PublicKey[]; legAssets: readonly Asset[] };

/** the margin accounts of an account holding `held`, with the markets, assets and makers an order adds */
export function marginFor(
  risk: Record<Asset, AssetRisk>,
  held: Held,
  markets: readonly PublicKey[],
  assets: readonly Asset[],
  makers: readonly PublicKey[],
): AccountMeta[] {
  const exposed = new Set<Asset>([...assets, ...held.perps, ...held.legAssets]);
  return marginAccounts(
    [...markets, ...held.perps.map((a) => risk[a].perpMarket), ...held.legMarkets],
    [...exposed].map((a) => risk[a].oracle),
    makers,
  );
}

export const initUser = (c: Ctx) =>
  c.program.methods
    .initUser(0)
    .accountsPartial({ owner: c.owner, payer: c.relay, user: userPda(c.owner), systemProgram: SystemProgram.programId })
    .instruction();

export const faucet = (c: Ctx, usdc: number) =>
  c.program.methods
    .faucet(e6(usdc))
    .accountsPartial({
      owner: c.owner,
      payer: c.relay,
      config: configPda(),
      usdcMint: usdcMintPda(),
      ownerUsdc: usdcAccountOf(c.owner),
      tokenProgram: TOKEN_PROGRAM,
      associatedTokenProgram: ATA_PROGRAM,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

export const deposit = (c: Ctx, usdc: number) =>
  c.program.methods
    .deposit(e6(usdc))
    .accountsPartial({
      owner: c.owner,
      config: configPda(),
      user: userPda(c.owner),
      ownerUsdc: usdcAccountOf(c.owner),
      vault: vaultPda(),
      tokenProgram: TOKEN_PROGRAM,
    })
    .instruction();

export const withdraw = (c: Ctx, usdc: number, margin: AccountMeta[]) =>
  c.program.methods
    .withdraw(e6(usdc))
    .accountsPartial({
      owner: c.owner,
      config: configPda(),
      user: userPda(c.owner),
      ownerUsdc: usdcAccountOf(c.owner),
      vault: vaultPda(),
      tokenProgram: TOKEN_PROGRAM,
    })
    .remainingAccounts(margin)
    .instruction();

export const placeOrder = (c: Ctx, market: PublicKey, args: OrderArgs, margin: AccountMeta[]) =>
  c.program.methods
    .placeOrder(args)
    .accountsPartial({ owner: c.owner, config: configPda(), user: userPda(c.owner), market })
    .remainingAccounts(margin)
    .instruction();

/** the perp and its protection, atomically, with one margin check: the product's one signature */
export const placeProtected = (
  c: Ctx,
  perpMarket: PublicKey,
  outcomeMarket: PublicKey,
  perp: OrderArgs,
  outcome: OrderArgs,
  margin: AccountMeta[],
) =>
  c.program.methods
    .placeProtected(perp, outcome)
    .accountsPartial({ owner: c.owner, config: configPda(), user: userPda(c.owner), perpMarket, outcomeMarket })
    .remainingAccounts(margin)
    .instruction();

/** place_protected with an expiry (program e481ec5): both orders refused if the transaction lands at or after
 *  `expiresAt` (unix s), and, as place_protected, the protection fill-or-kill (ProtectionNotFilled) */
export const placeProtectedWithExpiry = (
  c: Ctx,
  perpMarket: PublicKey,
  outcomeMarket: PublicKey,
  perp: OrderArgs,
  outcome: OrderArgs,
  expiresAt: number,
  margin: AccountMeta[],
) =>
  c.program.methods
    .placeProtectedWithExpiry(perp, outcome, new BN(expiresAt))
    .accountsPartial({ owner: c.owner, config: configPda(), user: userPda(c.owner), perpMarket, outcomeMarket })
    .remainingAccounts(margin)
    .instruction();

/** auto-renew is per leg (INTERFACE §5.1): `market` is the outcome market of the position to renew, which must be held */
export const setAutoRoll = (c: Ctx, market: PublicKey, maxPremiumUsdc: number) =>
  c.program.methods
    .setAutoRoll(e6(maxPremiumUsdc))
    .accountsPartial({ owner: c.owner, user: userPda(c.owner), market })
    .instruction();

/** one transaction, the relay as fee payer, with room for a margin check and matching */
export function assemble(
  instructions: TransactionInstruction[],
  relay: PublicKey,
  blockhash: string,
  computeUnits = 600_000,
): Transaction {
  const tx = new Transaction({ feePayer: relay, recentBlockhash: blockhash });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }), ...instructions);
  return tx;
}
