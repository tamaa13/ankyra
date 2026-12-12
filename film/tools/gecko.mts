// The oracle scene's figures (film/player/gecko.json): the program's SOL PriceOracle account read once from devnet, with
// the web app's own reader (web/src/lib/chain/read.ts): CoinGecko's price as last pushed, CoinGecko's time for it, and
// the pushes the account keeps. Read-only. Run from web/ (for its import paths):
//   cd web && npx tsx ../film/tools/gecko.mts [rpc url]
// The RPC defaults to the public devnet endpoint, which refuses after a few calls a minute: one call is made.
import { writeFileSync } from "node:fs";
import { PROGRAM_ID, oraclePda } from "../../web/src/lib/chain/program.ts";
import { readOracle } from "../../web/src/lib/chain/read.ts";

const RPC = process.argv[2] || "https://api.devnet.solana.com";
const oracle = oraclePda(0);
const r = await fetch(RPC, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [oracle.toBase58(), { encoding: "base64", commitment: "confirmed" }] }),
});
const j = (await r.json()) as { result?: { context: { slot: number }; value: { data: [string, string]; owner: string } | null }; error?: { message: string } };
if (j.error || !j.result?.value) throw new Error(`the oracle could not be read: ${j.error?.message ?? "no account"}`);
if (j.result.value.owner !== PROGRAM_ID.toBase58()) throw new Error("the account is not the program's");
const o = readOracle(new Uint8Array(Buffer.from(j.result.value.data[0], "base64")));
if (!o || o.asset !== 0) throw new Error("not the SOL PriceOracle");
const out = {
  note: "Read from Solana devnet by film/tools/gecko.mts: the program's SOL PriceOracle account (CoinGecko's price, pushed on-chain by the team's pusher). Figures as they were at read_at.",
  read_at: new Date().toISOString(),
  slot: j.result.context.slot,
  cluster: "devnet",
  program: PROGRAM_ID.toBase58(),
  oracle: oracle.toBase58(),
  asset: "SOL",
  price: o.price,
  publish_time: o.publishTime,
  pushes: o.ring,
};
writeFileSync(new URL("../player/gecko.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
const gaps = o.ring.slice(1).map(([t], k) => t - o.ring[k][0]);
console.log(`gecko.json: SOL $${o.price} at ${new Date(o.publishTime * 1000).toISOString()}, ${o.ring.length} pushes kept, gaps ${Math.min(...gaps)}–${Math.max(...gaps)} s (mean ${Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)} s)`);
