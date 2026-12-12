// The program's PriceOracle account as the app reads it (program/INTERFACE.md §0), from bytes laid out as the program
// lays them out, and the settlement price picked the way programs/ankyra/src/state/price_oracle.rs picks it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, oraclePda } from "./program";
import { ORACLE_RING, ORACLE_SIZE, readOracle, settlementOf } from "./read";

/** an account as the program writes it: `pushes` oldest first, at most the last 32 kept, head on the latest */
function account(
  asset: number,
  pushes: [number, number][],
  discriminator = [57, 140, 120, 176, 191, 65, 52, 89],
): Uint8Array {
  const b = new Uint8Array(ORACLE_SIZE);
  const v = new DataView(b.buffer);
  b.set(discriminator, 0);
  b.set(new Uint8Array(32).fill(7), 8);
  const [lastT, lastP] = pushes[pushes.length - 1];
  v.setBigUint64(40, BigInt(Math.round(lastP * 1e6)), true);
  v.setBigInt64(48, BigInt(lastT), true);
  v.setBigUint64(56, 123456789n, true);
  pushes.forEach(([t, p], k) => {
    const i = k % ORACLE_RING;
    v.setBigInt64(64 + 8 * i, BigInt(t), true);
    v.setBigUint64(320 + 8 * i, BigInt(Math.round(p * 1e6)), true);
  });
  v.setUint32(576, (pushes.length - 1) % ORACLE_RING, true);
  v.setUint32(580, Math.min(pushes.length, ORACLE_RING), true);
  b[584] = asset;
  return b;
}
const minutes = (n: number, from = 1797000000): [number, number][] =>
  Array.from({ length: n }, (_, k) => [from + 60 * k, 56 + k / 100]);

test("the price, CoinGecko's time for it, and the ring oldest first", () => {
  const o = readOracle(account(0, minutes(5)))!;
  assert.equal(o.price, 56.04);
  assert.equal(o.publishTime, 1797000240);
  assert.equal(o.slot, 123456789);
  assert.equal(o.asset, 0);
  assert.deepEqual(
    o.ring.map(([t]) => t),
    [1797000000, 1797000060, 1797000120, 1797000180, 1797000240],
  );
  // a ring that has wrapped: the last 32, oldest first, whatever slot the head is in
  const w = readOracle(account(1, minutes(40)))!;
  assert.equal(w.ring.length, 32);
  assert.equal(w.ring[0][0], 1797000000 + 60 * 8);
  assert.equal(w.ring[31][0], 1797000000 + 60 * 39);
  assert.equal(w.price, w.ring[31][1]);
});

test("anything that is not a PriceOracle is not read as one", () => {
  assert.equal(readOracle(account(0, minutes(3), [1, 2, 3, 4, 5, 6, 7, 8])), null);
  assert.equal(readOracle(account(0, minutes(3)).subarray(0, 300)), null);
  // (a Pyth price account, the size of the one this replaced, is refused too)
  assert.equal(readOracle(new Uint8Array(134)), null);
});

test("the settlement price: the first push at or after the expiry, as the program picks it", () => {
  const o = readOracle(account(0, minutes(10)))!;
  // no push at or after the expiry yet
  assert.equal(settlementOf(o, 1797000000 + 60 * 10), null);
  // the first at or after, not the latest
  assert.deepEqual(settlementOf(o, 1797000000 + 60 * 3 + 5), { price: 56.04, publishTime: 1797000240 });
  // a ring that has not wrapped holds every push ever made: its oldest still counts
  assert.deepEqual(settlementOf(o, 1796990000), { price: 56, publishTime: 1797000000 });
  // once wrapped past the expiry, the first push after it may be gone: the program refuses, and so does this
  const w = readOracle(account(0, minutes(40)))!;
  assert.equal(settlementOf(w, 1797000000), "lost");
  assert.deepEqual(settlementOf(w, 1797000000 + 60 * 9), { price: w.ring[1][1], publishTime: w.ring[1][0] });
});

test('each asset\'s oracle sits at its PDA, seeds "oracle" and the asset', () => {
  for (const a of [0, 1])
    assert.equal(
      oraclePda(a).toBase58(),
      PublicKey.findProgramAddressSync(
        [new TextEncoder().encode("oracle"), Uint8Array.of(a)],
        PROGRAM_ID,
      )[0].toBase58(),
    );
  assert.notEqual(oraclePda(0).toBase58(), oraclePda(1).toBase58());
});
