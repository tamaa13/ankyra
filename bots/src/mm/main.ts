/**
 * Market-maker service: quotes SOL-PERP and BTC-PERP around the oracle price with inventory
 * limits, and every live outcome book around the lognormal fair value ± a spread.
 *
 *   pnpm mm            (ENGINE=anchor, needs the deployed program + funded MM sub-accounts)
 *   pnpm mm --dry-run  (SimEngine, real devnet prices)
 * Env: SOLANA_RPC_URL, MM_TICK_MS (3000),
 *      MM_SCOPE=all (default) | perps | <comma-separated market ids>  (limit which books are quoted),
 *      MM_MIN_REQUOTE_PERP_SEC (3), MM_MIN_REQUOTE_OUTCOME_SEC (10)
 */
import { svcStarted, svcState } from "../lib/svcState.ts";
import { HEARTBEAT_SEC, newStandbyState, standbyStep } from "./standby.ts";
import type { Asset } from "@ankyra/shared";
import type { Market } from "../chain/engine.ts";
import { makeEngine } from "../chain/index.ts";
import { lastListingBoundary } from "../chain/anchor.ts";
import { connectGuarded, keyPath, loadKeypair } from "../lib/cluster.ts";
import { errMsg, logger } from "../lib/log.ts";
import { oracleSource } from "../price/sources.ts";
import { PublicKey } from "@solana/web3.js";
import { mmTick, newMmState } from "./tick.ts";
import { guardSleep } from "../lib/sleepGuard.ts";

const log = logger("mm");
svcStarted();
const ASSETS: Asset[] = ["SOL", "BTC"];
const TICK_MS = Number(process.env.MM_TICK_MS ?? 3000);
const MARKETS_REFRESH_MS = 30_000;
/** Minimum seconds between requotes of one book (perps / outcomes). Raise on rate-limited RPCs. */
const MIN_REQUOTE = {
  perp: Number(process.env.MM_MIN_REQUOTE_PERP_SEC ?? 3),
  outcome: Number(process.env.MM_MIN_REQUOTE_OUTCOME_SEC ?? 10),
};

const argRole = process.argv.includes("--role") ? process.argv[process.argv.indexOf("--role") + 1] : undefined;
const ROLE = (argRole ?? process.env.MM_ROLE ?? "primary") === "standby" ? "standby" : "primary";
if (ROLE === "standby") process.env.MM_ROLE = "standby"; // makeEngine reads it (own sub-accounts)
const { conn, cluster, sendConn } = await connectGuarded(undefined, { failFastReads: true }); // no 429 backoff in MM ticks
const engine = await makeEngine("mm", conn, cluster, log, sendConn);
// Read the price account the program itself reads (Config.assets[a].oracle).
const oracleOf = async (a: Asset) => new PublicKey(await engine.oracleAccount(a));
// the push oracle changes about once a minute: a 10 s cache keeps reads low on the public RPC
const prices = oracleSource(conn, Number(process.env.ANKYRA_PRICE_TTL_MS ?? 10_000), oracleOf);
const state = newMmState();
// A standby defaults to perps only: its own outcome sub-accounts would cost ~0.008 SOL rent each.
const scope = (process.env.MM_SCOPE ?? (ROLE === "standby" ? "perps" : "all")).trim();
const inScope = (m: Market) =>
  scope === "all" ||
  (scope === "perps"
    ? m.kind === "perp"
    : scope
        .split(",")
        .map((x) => x.trim())
        .includes(m.id));
log.info("mm up", {
  role: ROLE,
  quoteTtlSec: {
    perp: Number(process.env.MM_QUOTE_TTL_PERP_SEC ?? 180),
    outcome: Number(process.env.MM_QUOTE_TTL_OUTCOME_SEC ?? 1200),
  },
  sendRpc: sendConn ? "separate (redacted)" : "same",
  cluster,
  engine: engine.cluster,
  tickMs: TICK_MS,
  scope,
});

// A long-running bot must survive transient RPC errors (e.g. a 429 inside web3.js confirmation).
process.on("unhandledRejection", (e) => log.error("unhandled rejection (continuing)", { err: errMsg(e) }));
guardSleep(log); // after a host sleep: exit, the supervisor restarts with fresh connections
let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));
let markets: Market[] = [];
let marketsAt = 0;
let lastSolCheck = 0;
// The program's oracle max age per asset (Config), refreshed with the market list: the MM never
// places quotes on a price the program would refuse (e.g. SOL 90 s, BTC 120 s).
const maxPriceAge: Partial<Record<Asset, number>> = {};
// Failover: MM_ROLE=standby quotes from its OWN sub-accounts only while the primary's
// heartbeat (its perp order ids, re-placed at least every HEARTBEAT_SEC) has been silent for
// STALE_SEC, and steps down (cancels its quotes) when the primary is back.
const standby = ROLE === "standby" ? newStandbyState(Math.floor(Date.now() / 1000)) : null;
// Order expiry: a dead MM's quotes stop filling on their own. Perps 180 s (re-placed every 60 s
// anyway), outcome books 1200 s: refreshing every book every few minutes would exceed the MM's
// send budget.
const QUOTE_TTL = {
  perp: Number(process.env.MM_QUOTE_TTL_PERP_SEC ?? 180),
  outcome: Number(process.env.MM_QUOTE_TTL_OUTCOME_SEC ?? 1200),
  near: Number(process.env.MM_QUOTE_TTL_NEAR_SEC ?? 150),
};
async function stepDown(): Promise<void> {
  for (const id of [...state.placed.keys()]) {
    if (!state.placed.get(id)?.orders.length) continue;
    await engine.cancelAll(id).catch((e) => log.warn("standby: cancel failed", { market: id, err: errMsg(e) }));
  }
  state.placed.clear();
}
while (!stop) {
  const started = Date.now();
  try {
    // Also right after a listing boundary (new hourly books once waited up to 30 s more for this refresh).
    if (started - marketsAt > MARKETS_REFRESH_MS || lastListingBoundary(started) > marketsAt) {
      markets = (await engine.listMarkets()).filter(inScope);
      marketsAt = started;
      for (const a of ASSETS) {
        const v = await engine.oracleMaxAgeSec?.(a).catch(() => undefined);
        if (v && v > 0) maxPriceAge[a] = v;
      }
    }
    const wall = Math.floor(started / 1000);
    if (standby) {
      const hb = await engine.primaryHeartbeat!();
      const ev = standbyStep(standby, hb.orderIds, wall);
      if (ev === "take-over")
        log.warn("standby: primary MM silent, taking over", { silentSec: wall - standby.lastChange });
      if (ev === "step-down") {
        log.warn("standby: primary MM is back, stepping down");
        await stepDown();
      }
      svcState({ standbyActive: standby.active, primaryLastBeat: standby.lastChange });
      if (!standby.active) {
        await new Promise((res) => setTimeout(res, Math.max(0, TICK_MS - (Date.now() - started))));
        continue;
      }
    }
    const r = await mmTick(
      {
        engine,
        prices,
        log,
        assets: ASSETS,
        clock: () => Math.floor(Date.now() / 1000),
        minRequoteSec: MIN_REQUOTE,
        maxPriceAge,
        ...(standby ? {} : { heartbeatSec: HEARTBEAT_SEC }),
        quoteTtlSec: QUOTE_TTL,
        maxRequotesPerTick: Number(process.env.MM_MAX_REQUOTES_PER_TICK ?? 10),
        maxNearChangesPerTick: Number(process.env.MM_MAX_NEAR_CHANGES_PER_TICK ?? 10),
      },
      state,
      wall,
      markets,
    );
    svcState({ expiredBooks: r.expiredBooks ?? 0, lastTickAt: Math.floor(Date.now() / 1000) });
    // MM key SOL (fees, sub-account rent), every 5 min, for the watchdog's 'mm low-sol' alert.
    if (Date.now() - lastSolCheck > 5 * 60_000) {
      lastSolCheck = Date.now();
      const mmKey = loadKeypair(keyPath("mm")).publicKey;
      await conn
        .getBalance(mmKey)
        .then((l) => svcState({ mmSol: l / 1e9, mmSolAt: Math.floor(Date.now() / 1000) }))
        .catch(() => undefined);
    }
    if (r.requoted || r.pulled || r.errors.length) log.info("tick", { ...r, ms: Date.now() - started });
  } catch (e) {
    log.error("tick crashed", { err: errMsg(e) });
  }
  await new Promise((res) => setTimeout(res, Math.max(0, TICK_MS - (Date.now() - started))));
}
for (const id of state.placed.keys()) {
  try {
    await engine.cancelAll(id);
  } catch (e) {
    log.warn("cancel on shutdown failed", { market: id, err: errMsg(e) });
  }
}
log.info("mm stopped, quotes cancelled");
