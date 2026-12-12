// The price contracts settle on: SOL and BTC from the program's oracle accounts (CoinGecko's price as last pushed
// on-chain), with CoinGecko's time for each. When those cannot be read (the program not deployed yet, or the RPC
// down), the same CoinGecko price straight from CoinGecko, and the answer says so: `source` is "chain" or
// "coingecko". One read every 5 s at most, shared by every visitor. Read-only and keyless for the caller.

import { NextResponse } from "next/server";
import { readSimple } from "@/lib/prices/gecko";
import { geckoGet } from "@/lib/server/coingecko";
import { memo } from "@/lib/server/memo";
import { oraclePrices, type OraclePrice } from "@/lib/server/oracle";

export const runtime = "nodejs";

type Body = { at: number; source: "chain" | "coingecko"; SOL: OraclePrice; BTC: OraclePrice };
/** the chain is not asked again before this time (ms): after a failed read, CoinGecko for a minute */
let chainAfter = 0;

async function read(): Promise<Body> {
  if (Date.now() >= chainAfter) {
    try {
      return { at: Date.now(), source: "chain", ...(await oraclePrices()) };
    } catch (e) {
      console.warn(
        `[oracle] the oracle accounts could not be read, CoinGecko for a minute: ${e instanceof Error ? e.message : String(e)}`,
      );
      chainAfter = Date.now() + 60_000;
    }
  }
  // (CoinGecko's own price, the same shared answer the price route falls back to: kept a minute, every instance, and
  //  counted against the key's daily budget, which may refuse it: lib/server/geckoBudget)
  const j = readSimple(
    await geckoGet(
      "coingecko",
      "/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true&precision=full",
      { timeoutMs: 4000, revalidate: 60 },
    ),
  );
  return {
    at: Date.now(),
    source: "coingecko",
    SOL: { price: j.SOL.price, publishTime: j.SOL.updated },
    BTC: { price: j.BTC.price, publishTime: j.BTC.updated },
  };
}

// (the chain every 5 s at most per instance; CoinGecko's price, when the chain cannot be read, once a minute)
const prices = memo(read, (b) => (b.source === "coingecko" ? 60_000 : 5000));

export async function GET() {
  const { last, error } = await prices();
  if (error)
    console.warn(
      `[oracle] no price from the chain or CoinGecko: ${error instanceof Error ? error.message : String(error)}`,
    );
  // (a plain answer, not an error: the page says the price cannot be read right now)
  if (!last || (error && Date.now() - last.at > 120_000))
    return NextResponse.json(
      { at: Date.now(), source: null, SOL: null, BTC: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  return NextResponse.json(last.value, { headers: { "Cache-Control": "no-store" } });
}
