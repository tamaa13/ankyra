/**
 * The program's push oracle (INTERFACE.md section 0): one PriceOracle PDA per
 * asset, seeds ["oracle", asset u8], owned by the program and written only by Config.oracle_authority (src/pusher,
 * from CoinGecko). It holds the latest price and a ring of the last 32 pushes, which settlement reads.
 * CoinGecko publishes no confidence interval: conf is 0.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { Asset } from "@ankyra/shared";
import { PROGRAM_ID, assetId, oraclePda } from "../chain/layout.ts";
import { decodeAccount } from "../chain/zc.ts";

export const ORACLE_RING = 32;

export interface RingEntry {
  publishTime: number;
  priceE6: bigint;
}
export interface OracleAccount {
  asset: number;
  authority: string;
  priceE6: bigint;
  /** USD. */
  price: number;
  conf: 0;
  /** CoinGecko's last_updated_at for the latest price. */
  publishTime: number;
  slot: bigint;
  /** Pushes kept, oldest first. */
  ring: RingEntry[];
  /** The ring has been filled once: older pushes are gone. */
  wrapped: boolean;
}

interface Raw {
  authority: PublicKey;
  price_e6: bigint;
  publish_time: bigint;
  slot: bigint;
  ring_publish: bigint[];
  ring_price: bigint[];
  head: number;
  count: number;
  asset: number;
}

export function decodeOracle(data: Buffer): OracleAccount {
  const r = decodeAccount<Raw>("PriceOracle", data);
  const n = Math.min(r.count, ORACLE_RING);
  const start = n < ORACLE_RING ? 0 : (r.head + 1) % ORACLE_RING;
  const ring: RingEntry[] = [];
  for (let i = 0; i < n; i++) {
    const k = (start + i) % ORACLE_RING;
    ring.push({ publishTime: Number(r.ring_publish[k]), priceE6: r.ring_price[k]! });
  }
  return {
    asset: r.asset,
    authority: r.authority.toBase58(),
    priceE6: r.price_e6,
    price: Number(r.price_e6) / 1e6,
    conf: 0,
    publishTime: Number(r.publish_time),
    slot: r.slot,
    ring,
    wrapped: n === ORACLE_RING,
  };
}

/**
 * The push settlement uses (program PriceOracle::first_at_or_after): the first with publish_time >= t, if the ring
 * can prove it is the first. 'lost' once the ring has wrapped past t (the program refuses: SettlementPriceLost);
 * null while no push at or after t exists yet.
 */
export function firstAtOrAfter(o: Pick<OracleAccount, "ring" | "wrapped">, t: number): RingEntry | "lost" | null {
  const i = o.ring.findIndex((e) => e.publishTime >= t);
  if (i < 0) return null;
  if (i === 0 && o.wrapped) return "lost";
  return o.ring[i]!;
}

/** Read and check the oracle account for `asset` (the program's PDA unless Config points elsewhere). */
export async function readOracle(
  conn: Connection,
  asset: Asset,
  addr: PublicKey = oraclePda(asset),
): Promise<OracleAccount> {
  const info = await conn.getAccountInfo(addr, "confirmed");
  if (!info) throw new Error(`price oracle ${asset} ${addr.toBase58()} not found on this cluster`);
  if (!info.owner.equals(PROGRAM_ID))
    throw new Error(`${addr.toBase58()} owner is ${info.owner.toBase58()}, not the program`);
  const o = decodeOracle(info.data);
  if (o.asset !== assetId(asset))
    throw new Error(`${addr.toBase58()} is the oracle for asset ${o.asset}, not ${asset}`);
  return o;
}
