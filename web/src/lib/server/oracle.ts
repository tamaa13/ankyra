// The program's price oracles (one PriceOracle account per asset, at its PDA: CoinGecko's price, written on-chain by
// the oracle authority, program/INTERFACE.md §0), read through the server's RPC: the price contracts settle on, and
// CoinGecko's time for it. Used by the price route when CoinGecko does not answer, and by the landing's "the price you
// settle on".
import "server-only";
import { oraclePda } from "@/lib/chain/program";
import { readOracle } from "@/lib/chain/read";
import { connection } from "./solana";

/** a price and the unix second CoinGecko last updated it */
export type OraclePrice = { price: number; publishTime: number };

/** SOL and BTC from the program's oracles. Throws when one cannot be read or its price is more than ten minutes old. */
export async function oraclePrices(): Promise<{ SOL: OraclePrice; BTC: OraclePrice }> {
  const infos = await connection().getMultipleAccountsInfo([oraclePda(0), oraclePda(1)]);
  const read = (i: number): OraclePrice => {
    const o = infos[i] ? readOracle(infos[i]!.data) : null;
    if (!o || o.asset !== i || Date.now() / 1000 - o.publishTime > 600) throw new Error("oracle price missing or old");
    return { price: o.price, publishTime: o.publishTime };
  };
  return { SOL: read(0), BTC: read(1) };
}
