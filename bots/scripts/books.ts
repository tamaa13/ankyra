/**
 * Read-only book audit: perp depth per side (USD notional, worst level vs oracle) and, for each
 * outcome book, the model value next to the best bid/ask and depth. Works on any cluster.
 *   SOLANA_RPC_URL=https://api.devnet.solana.com node scripts/books.ts [maxOutcomeRows]
 */
import { PublicKey } from "@solana/web3.js";
import { yesFairValue } from "@ankyra/shared";
import type { Asset } from "@ankyra/shared";
import { anchorEngine } from "../src/chain/anchor.ts";
import { connectGuarded, keyPath, loadKeypair } from "../src/lib/cluster.ts";
import { readOracle } from "../src/lib/oracle.ts";

const max = Number(process.argv[2] ?? 12);
const { conn, cluster } = await connectGuarded();
const engine = anchorEngine({ conn, cluster, keeper: loadKeypair(keyPath("keeper")) });
const markets = await engine.listMarkets();
await engine.prefetch?.(markets.map((m) => m.id));
const now = Math.floor(Date.now() / 1000);
const spot = {} as Record<Asset, number>;
const sigma = {} as Record<Asset, number>;
for (const a of ["SOL", "BTC"] as const) {
  spot[a] = (await readOracle(conn, a, new PublicKey(await engine.oracleAccount(a)))).price;
  sigma[a] = await engine.getSigma(a);
}
console.log(
  `${cluster} @ ${new Date().toISOString()}  SOL ${spot.SOL} (σ ${sigma.SOL})  BTC ${spot.BTC} (σ ${sigma.BTC})`,
);
for (const m of markets.filter((x) => x.kind === "perp")) {
  const b = await engine.getBook(m.id);
  for (const [side, lv] of [
    ["bids", b.bids],
    ["asks", b.asks],
  ] as const) {
    const usd = lv.reduce((s, l) => s + l.price * l.size, 0);
    const worst = lv.length ? Math.max(...lv.map((l) => Math.abs(l.price / spot[m.asset] - 1) * 1e4)) : 0;
    console.log(
      `  ${m.asset}-PERP ${side}: ${lv.length} levels, $${usd.toFixed(0)} notional, worst level ${worst.toFixed(1)} bps from oracle`,
    );
  }
}
console.log("  outcome | model | best bid | best ask | ask−model | contracts per side");
const outs = markets
  .filter((x) => x.kind === "outcome" && !x.settled && x.expiry > now)
  .sort((a, b) => (a.kind === "outcome" && b.kind === "outcome" ? a.expiry - b.expiry || a.strike - b.strike : 0))
  .slice(0, max);
// Predict quote quality: per hourly rung the spread (YES ask − YES bid) and the
// ask sum (YES ask + NO ask, where NO ask = 1 − YES bid; = 1 + spread). Targets: near the money
// spread ≤ 10¢ and ask sum ≤ ~$1.08; spread ≤ 15¢ in the last minutes; both sides quoted.
const hourly: Array<{ label: string; tau: number; v: number; bid?: number; ask?: number }> = [];
for (const m of outs) {
  if (m.kind !== "outcome") continue;
  const b = await engine.getBook(m.id);
  const v = yesFairValue({
    spot: spot[m.asset],
    strike: m.strike,
    sigma: m.sigma ?? sigma[m.asset],
    tauSeconds: m.expiry - now,
    side: m.side,
  });
  const bid = b.bids[0]?.price;
  const ask = b.asks[0]?.price;
  if (m.series === "predict-hourly")
    hourly.push({
      label: `${m.asset} ${m.side} ${m.strike} @${new Date(m.expiry * 1000).toISOString().slice(11, 16)}Z`,
      tau: m.expiry - now,
      v,
      ...(bid !== undefined ? { bid } : {}),
      ...(ask !== undefined ? { ask } : {}),
    });
  const depth = `${b.bids.reduce((s, l) => s + l.size, 0)}/${b.asks.reduce((s, l) => s + l.size, 0)}`;
  console.log(
    `  ${m.asset} ${m.side} ${m.strike} @${new Date(m.expiry * 1000).toISOString().slice(5, 16)}Z | ${v.toFixed(4)} | ${bid ?? "—"} | ${ask ?? "—"} | ${ask === undefined ? "—" : (ask - v).toFixed(4)} | ${depth}`,
  );
}

if (hourly.length) {
  console.log("  predict hourly rungs | τ | model | bid | ask | spread | ask sum (YES ask + NO ask)");
  for (const h of hourly) {
    const sp = h.bid !== undefined && h.ask !== undefined ? h.ask - h.bid : null;
    console.log(
      `    ${h.label} | ${Math.round(h.tau / 60)}m | ${h.v.toFixed(3)} | ${h.bid ?? "—"} | ${h.ask ?? "—"} | ${sp === null ? "one side" : sp.toFixed(2)} | ${sp === null ? "—" : (1 + sp).toFixed(2)}`,
    );
  }
  const both = hourly.filter((h) => h.bid !== undefined && h.ask !== undefined);
  const spreads = both.map((h) => h.ask! - h.bid!);
  const atm = [...hourly].sort((a, b) => Math.abs(a.v - 0.5) - Math.abs(b.v - 0.5))[0]!;
  console.log(
    `  AUDIT predict-hourly: ${hourly.length} rungs, ${both.length} with both sides, max spread ${spreads.length ? Math.max(...spreads).toFixed(2) : "—"}, max ask sum ${spreads.length ? (1 + Math.max(...spreads)).toFixed(2) : "—"}, nearest-ATM rung ${atm.label} spread ${atm.bid !== undefined && atm.ask !== undefined ? (atm.ask - atm.bid).toFixed(2) : "one side"}`,
  );
}
