// The venue as the chain holds it now, built on the server the way the browser builds it (lib/client/chain.ts
// chainVenue): the program's config (each asset's risk parameters, σ and fees), every market's book (its live
// orders only: an expired quote is not a quote) and the oracle's price, read through the server's RPC.
import "server-only";
import { MARKET_SIZE, PROGRAM_ID, configPda } from "@/lib/chain/program";
import {
  assetRisk,
  bookOf,
  chainMarket,
  fees,
  liveMarket,
  perpStats,
  programFor,
  type ChainMarket,
} from "@/lib/chain/read";
import type { Venue } from "@/lib/client/types";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { EMPTY_BOOK, type OutcomeMarket } from "@/lib/venue/sim";
import { oraclePrices } from "./oracle";
import { connection } from "./solana";

export async function liveVenue(nowSec = Math.floor(Date.now() / 1000)): Promise<Venue> {
  const conn = connection();
  const program = programFor(conn);
  const [cfg, all, o] = await Promise.all([
    program.account.config.fetch(configPda()),
    conn.getProgramAccounts(PROGRAM_ID, { filters: [{ dataSize: MARKET_SIZE }] }),
    oraclePrices(),
  ]);
  const risk = { SOL: assetRisk(cfg, 0), BTC: assetRisk(cfg, 1) };
  const byId = new Map<string, ChainMarket>();
  for (const { pubkey, account } of all) {
    try {
      byId.set(pubkey.toBase58(), chainMarket(pubkey, program.coder.accounts.decode("market", account.data)));
    } catch {
      // (not a market this build can read: left out)
    }
  }
  const markets = { SOL: [], BTC: [] } as Record<Asset, OutcomeMarket[]>;
  for (const m of byId.values())
    if (m.outcome && m.status === "active" && m.outcome.expiry > nowSec) markets[m.asset].push(m.outcome);
  for (const a of ASSETS) markets[a].sort((x, y) => x.expiry - y.expiry || x.strike - y.strike);
  const perp = (a: Asset) => byId.get(risk[a].perpMarket.toBase58());
  return {
    source: "devnet",
    now: nowSec,
    price: { SOL: o.SOL.price, BTC: o.BTC.price },
    sigma: { SOL: risk.SOL.sigma, BTC: risk.BTC.sigma },
    params: { SOL: risk.SOL.params, BTC: risk.BTC.params },
    fees: fees(cfg),
    markets,
    book: (m) => {
      const cm = byId.get(m.id);
      return cm ? bookOf(liveMarket(cm, nowSec)) : EMPTY_BOOK;
    },
    perpBook: (a) => {
      const cm = perp(a);
      return cm ? bookOf(liveMarket(cm, nowSec)) : EMPTY_BOOK;
    },
    perpStats: (a) => {
      const cm = perp(a);
      return cm ? perpStats(cm, risk[a].fundingCap) : null;
    },
  };
}
