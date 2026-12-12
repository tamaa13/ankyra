import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  OUTCOME_UNITS,
  PERP_UNITS,
  PROGRAM_ID,
  USER_ACCOUNT_SIZE,
  USER_OFFSETS,
  assetFromId,
  assetId,
  decodeUserAccount,
  marketPda,
  perpEntry,
  priceToTicks,
  sizeToLots,
  ticksToPrice,
  toE6,
  userPda,
} from "../src/chain/layout.ts";
import { discriminator } from "../src/chain/zc.ts";

test("asset ids and round trips", () => {
  assert.equal(assetId("SOL"), 0);
  assert.equal(assetId("BTC"), 1);
  for (const i of [0, 1]) assert.equal(assetId(assetFromId(i)), i);
  assert.throws(() => assetFromId(2));
});

test("ticks and lots: bids round down, asks up; exact for on-tick prices", () => {
  assert.equal(priceToTicks(72.311, PERP_UNITS.SOL, "bid"), 72311n);
  assert.equal(priceToTicks(72.3115, PERP_UNITS.SOL, "bid"), 72311n);
  assert.equal(priceToTicks(72.3115, PERP_UNITS.SOL, "ask"), 72312n);
  assert.equal(priceToTicks(59750.1, PERP_UNITS.BTC, "ask"), 597501n);
  assert.equal(ticksToPrice(597501n, PERP_UNITS.BTC), 59750.1);
  assert.equal(priceToTicks(0.37, OUTCOME_UNITS, "bid"), 37n);
  assert.equal(sizeToLots(5, PERP_UNITS.SOL), 5000n);
  assert.equal(sizeToLots(0.0123, PERP_UNITS.BTC), 123n);
  assert.equal(sizeToLots(50, OUTCOME_UNITS), 50n);
  assert.equal(toE6(72.31), 72_310_000n);
});

test("PDAs are deterministic and distinct per seed", () => {
  const owner = Keypair.generate().publicKey;
  assert.ok(userPda(owner, 0).equals(userPda(owner, 0)));
  assert.ok(!userPda(owner, 0).equals(userPda(owner, 1)));
  const T = BigInt(Date.UTC(2026, 11, 3, 8) / 1000);
  const a = marketPda("SOL", "below", toE6(69), T);
  assert.ok(!a.equals(marketPda("BTC", "below", toE6(69), T)));
  assert.ok(!a.equals(marketPda("SOL", "above", toE6(69), T)));
  assert.ok(PublicKey.isOnCurve(a.toBytes()) === false);
  assert.equal(PROGRAM_ID.toBase58(), "3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF");
});

test("UserAccount decoder reads the INTERFACE v0.1 layout", () => {
  const d = Buffer.alloc(USER_ACCOUNT_SIZE);
  discriminator("UserAccount").copy(d, 0);
  const owner = Keypair.generate().publicKey;
  const mkt = Keypair.generate().publicKey;
  owner.toBuffer().copy(d, USER_OFFSETS.owner);
  d.writeUInt16LE(7, USER_OFFSETS.subId);
  d.writeUInt8(1, USER_OFFSETS.hasPerp);
  d.writeUInt8(1, USER_OFFSETS.legCount);
  d.writeBigInt64LE(1_000_000_000n, USER_OFFSETS.collateral);
  d.writeBigUInt64LE(25_000_000n, USER_OFFSETS.locked);
  // SOL perp: long 5 SOL (5000 lots) at 72.31 → quote = −361.55 USDC
  d.writeBigInt64LE(5000n, USER_OFFSETS.perps);
  d.writeBigInt64LE(-361_550_000n, USER_OFFSETS.perps + 8);
  // leg 0: 120 YES below 69
  mkt.toBuffer().copy(d, USER_OFFSETS.legs);
  d.writeBigInt64LE(120n, USER_OFFSETS.legs + 32);
  d.writeBigUInt64LE(300_000n, USER_OFFSETS.legs + 40); // per-leg roll cap (v0.2)
  d.writeBigUInt64LE(69_000_000n, USER_OFFSETS.legs + 56);
  d.writeUInt8(0, USER_OFFSETS.legs + 88);
  d.writeUInt8(2, USER_OFFSETS.legs + 89);
  const u = decodeUserAccount(d);
  assert.ok(u.owner.equals(owner));
  assert.equal(u.subId, 7);
  assert.equal(u.hasPerp, true);
  assert.equal(u.collateralE6, 1_000_000_000n);
  assert.equal(u.lockedE6, 25_000_000n);
  assert.equal(u.perps[0]!.baseLots, 5000n);
  assert.ok(Math.abs(perpEntry(u.perps[0]!, PERP_UNITS.SOL) - 72.31) < 1e-9);
  assert.equal(u.legs.length, 1, "zeroed slots skipped");
  assert.ok(u.legs[0]!.market.equals(mkt));
  assert.equal(u.legs[0]!.qty, 120n);
  assert.equal(u.legs[0]!.rollMaxPremiumE6, 300_000n);
  assert.equal(u.legs[0]!.side, 2);
});
