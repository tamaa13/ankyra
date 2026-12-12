import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { discriminator, fieldOffset, accountSize } from "../src/chain/zc.ts";
import { decodeOracle, firstAtOrAfter, ORACLE_RING } from "../src/lib/oracle.ts";
import { settlementFrom } from "../src/keeper/settlement.ts";

/** A PriceOracle account as the program writes it (PriceOracle::record), for `pushes` = [publish_time, price_e6]. */
function oracleData(pushes: Array<[number, bigint]>, asset = 0): Buffer {
  const b = Buffer.alloc(accountSize("PriceOracle"));
  discriminator("PriceOracle").copy(b, 0);
  let head = 0;
  let count = 0;
  for (const [t, px] of pushes) {
    const next = count === 0 ? 0 : (head + 1) % ORACLE_RING;
    b.writeBigInt64LE(BigInt(t), fieldOffset("PriceOracle", "ring_publish") + 8 * next);
    b.writeBigUInt64LE(px, fieldOffset("PriceOracle", "ring_price") + 8 * next);
    head = next;
    count = Math.min(count + 1, ORACLE_RING);
    b.writeBigUInt64LE(px, fieldOffset("PriceOracle", "price_e6"));
    b.writeBigInt64LE(BigInt(t), fieldOffset("PriceOracle", "publish_time"));
  }
  Keypair.generate().publicKey.toBuffer().copy(b, fieldOffset("PriceOracle", "authority"));
  b.writeUInt32LE(head, fieldOffset("PriceOracle", "head"));
  b.writeUInt32LE(count, fieldOffset("PriceOracle", "count"));
  b.writeUInt8(asset, fieldOffset("PriceOracle", "asset"));
  return b;
}
const T = 1_765_465_200;
const minute = (n: number, from = T - 600): Array<[number, bigint]> =>
  Array.from({ length: n }, (_, i) => [from + 60 * i, BigInt(187_000_000 + i)]);

test("oracle: decodes the latest price and the ring oldest first, before and after it wraps", () => {
  const o = decodeOracle(oracleData(minute(5)));
  assert.equal(o.price, 187.000004);
  assert.equal(o.publishTime, T - 600 + 240);
  assert.deepEqual(
    o.ring.map((e) => e.publishTime),
    [0, 1, 2, 3, 4].map((i) => T - 600 + 60 * i),
  );
  assert.equal(o.wrapped, false);
  const w = decodeOracle(oracleData(minute(40)));
  assert.equal(w.ring.length, ORACLE_RING);
  assert.equal(w.wrapped, true);
  assert.equal(w.ring[0]!.publishTime, T - 600 + 60 * 8); // pushes 0..7 overwritten
  assert.equal(w.ring.at(-1)!.publishTime, T - 600 + 60 * 39);
});

test("settlement: the first push with publish_time ≥ T from the ring (the program's rule), however late the keeper reads", () => {
  // pushes every minute from T-600; T itself is a push time -> that push, not the latest one
  const o = decodeOracle(oracleData(minute(25)));
  const s = settlementFrom(o, "SOL", T, "oracle-pda");
  assert.equal(s.status, "ready");
  if (s.status === "ready") assert.deepEqual([s.price.publishTime, s.price.price, s.price.late], [T, 187.00001, false]);
  // T between pushes: the next one
  const s2 = settlementFrom(o, "SOL", T + 1, "oracle-pda");
  if (s2.status === "ready") assert.equal(s2.price.publishTime, T + 60);
  // no push at or after T yet: wait
  assert.equal(settlementFrom(decodeOracle(oracleData(minute(10))), "SOL", T, "oracle-pda").status, "wait");
});

test("settlement: a first push more than 120 s after T is settled late; a ring wrapped past T is lost (SettlementPriceLost)", () => {
  const gap: Array<[number, bigint]> = [
    [T - 60, 187_000_000n],
    [T + 200, 188_000_000n],
  ];
  const s = settlementFrom(decodeOracle(oracleData(gap)), "SOL", T, "oracle-pda");
  assert.equal(s.status, "ready");
  if (s.status === "ready") assert.equal(s.price.late, true);
  // 40 pushes from T-60: the ring keeps the last 32, the oldest kept is after T -> lost
  const late = decodeOracle(oracleData(minute(40, T - 60)));
  assert.equal(firstAtOrAfter(late, T), "lost");
  assert.equal(settlementFrom(late, "SOL", T, "oracle-pda").status, "lost");
  // still provable while the ring holds a push from before T
  const ok = decodeOracle(oracleData(minute(32, T - 60)));
  assert.notEqual(firstAtOrAfter(ok, T), "lost");
  // a ring that never wrapped holds every push: the first is provable even with nothing before T
  const fresh = decodeOracle(oracleData(minute(3, T + 10)));
  assert.equal((firstAtOrAfter(fresh, T) as { publishTime: number }).publishTime, T + 10);
});
