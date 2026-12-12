// CoinGecko over the network, from the server only: the key never reaches a browser, a URL or a log line.
//   COINGECKO_API_KEY set (the team's Analyst key: a server-only variable, never NEXT_PUBLIC_): the paid API,
//     https://pro-api.coingecko.com/api/v3, the key in the x-cg-pro-api-key header. Its on-chain DEX data is under
//     /onchain on the same host. The paid plan has the parameters the hourly and daily candles use (interval, /range).
//   COINGECKO_API_PLAN=demo, for a free Demo key instead: the public host with x-cg-demo-api-key, and none of the
//     paid-only parameters.
//   no key: the public API, which allows a few calls a minute shared by everyone on the same network (enough to work
//     on the app, not to host it), and for the on-chain data GeckoTerminal's public API (CoinGecko's on-chain data).
import "server-only";
import { SIMPLE_PATH, freshSimple, type GeckoAsset, type SimplePrice } from "@/lib/prices/gecko";
import type { Api } from "./candles";
import { createBudget, dailyCalls } from "./geckoBudget";

export type Plan = "pro" | "demo" | "public";

/** which CoinGecko API this server uses, from its environment */
function plan(env: NodeJS.ProcessEnv = process.env): Plan {
  if (!env.COINGECKO_API_KEY?.trim()) return "public";
  return env.COINGECKO_API_PLAN?.trim().toLowerCase() === "demo" ? "demo" : "pro";
}

const HOST: Record<Plan, string> = {
  pro: "https://pro-api.coingecko.com/api/v3",
  demo: "https://api.coingecko.com/api/v3",
  public: "https://api.coingecko.com/api/v3",
};

/** the key's daily budget, per server instance (./geckoBudget.ts) */
const budget = createBudget(dailyCalls(process.env));

/** a keyed call refused by the budget guard: the caller uses its fallback */
class BudgetSpent extends Error {
  constructor() {
    super("CoinGecko's daily budget is spent here for now");
    this.name = "BudgetSpent";
  }
}

export type GeckoOptions = {
  timeoutMs?: number;
  /** seconds the answer may be served from Next's shared Data Cache (every server instance) before CoinGecko is asked
   *  again. Without it the call is not cached: only for what must be fresh, and the budget still counts it */
  revalidate?: number;
};

/**
 * One CoinGecko answer as JSON. `api` "coingecko" is the coin API (`/simple/price`, `/coins/…`); "onchain" is the
 * on-chain DEX API (`/networks/…`). Throws with the HTTP status (never the key) when the answer is not a 2xx.
 * With a key, the call is counted against the day's budget (./geckoBudget.ts): when the budget holds, an on-chain call
 * goes to GeckoTerminal's public API instead (CoinGecko's own on-chain data, free, no key), and a coin-API call throws
 * BudgetSpent so its caller falls back (the on-chain oracle for prices). A 429 from CoinGecko trips the guard.
 */
export async function geckoGet(api: Api, path: string, o: GeckoOptions | number = {}): Promise<unknown> {
  const { timeoutMs = 4500, revalidate } = typeof o === "number" ? { timeoutMs: o } : o;
  const p = plan();
  const key = process.env.COINGECKO_API_KEY?.trim();
  const now = Date.now();
  const keyed = p !== "public" && budget.allows(now);
  if (p !== "public" && !keyed && api === "coingecko") throw new BudgetSpent();
  const base = api === "onchain" ? (keyed ? `${HOST[p]}/onchain` : "https://api.geckoterminal.com/api/v2") : HOST[p];
  const headers: Record<string, string> = { accept: "application/json", "User-Agent": "generic-client" };
  if (keyed && key && p === "pro") headers["x-cg-pro-api-key"] = key;
  if (keyed && key && p === "demo") headers["x-cg-demo-api-key"] = key;
  if (keyed) budget.spend(now);
  const init: RequestInit & { next?: { revalidate: number } } = revalidate
    ? { headers, cache: "force-cache", next: { revalidate }, signal: AbortSignal.timeout(timeoutMs) }
    : { headers, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) };
  const r = await fetch(base + path, init);
  if (r.status === 429 && keyed) {
    budget.trip(Date.now());
    console.warn(`[coingecko] 429: keyed calls paused for 15 minutes (${JSON.stringify(budget.state(Date.now()))})`);
  }
  if (!r.ok) throw new Error(`CoinGecko ${api === "onchain" ? "on-chain " : ""}HTTP ${r.status}`);
  return r.json();
}

/** both assets' simple price, kept `lifeS` seconds in the shared cache and never older than twice that
 *  (lib/prices/gecko freshSimple) */
export const simplePrice = (lifeS: number, timeoutMs = 4000): Promise<Record<GeckoAsset, SimplePrice>> =>
  freshSimple(
    (pastCache) => geckoGet("coingecko", SIMPLE_PATH, pastCache ? { timeoutMs } : { timeoutMs, revalidate: lifeS }),
    Date.now(),
    lifeS,
  );

/** whether the paid plan's parameters can be asked for (`interval=hourly|daily`, `/ohlc/range`) */
export const paid = () => plan() === "pro";
