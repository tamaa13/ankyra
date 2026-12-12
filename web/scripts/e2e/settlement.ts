// The price an outcome market settles on, as the program takes it: the first oracle push at or after its time
// (lib/chain/read settlementOf), read from the asset's PriceOracle account. For the E2E's payout check, so the
// expected payout does not come from the page it checks.
//   cd web && FILM_RPC=<rpc> npx tsx scripts/e2e/settlement.ts <SOL|BTC> <expiry, unix s>
import { Connection } from "@solana/web3.js";
import { oraclePda } from "../../src/lib/chain/program";
import { readOracle, settlementOf } from "../../src/lib/chain/read";

const asset = process.argv[2];
const expiry = Number(process.argv[3]);
const conn = new Connection(process.env.FILM_RPC || "https://api.devnet.solana.com", "confirmed");
const info = await conn.getAccountInfo(oraclePda(asset === "BTC" ? 1 : 0));
const o = info ? readOracle(info.data) : null;
console.log(JSON.stringify({ asset, expiry, settlement: o ? settlementOf(o, expiry) : null }));
