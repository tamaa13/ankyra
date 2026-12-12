/**
 * Keeper service: lists outcome markets on schedule, settles them from the push oracle,
 * cranks hourly funding, liquidates, auto-rolls opted-in protection, and
 * closes settled markets to reclaim rent.
 *
 *   pnpm keeper            (ENGINE=anchor, needs the deployed program)
 *   pnpm keeper --dry-run  (SimEngine, real devnet prices)
 * Env: SOLANA_RPC_URL, KEEPER_TICK_MS (5000), DEMO_MODE=1 (10-minute expiries),
 *      AUTO_ROLL=0 to disable auto-roll (on by default; program v0.2)
 */
import { fileURLToPath } from "node:url";
import type { Asset } from "@ankyra/shared";
import { appendFileSync, existsSync } from "node:fs";
import { makeEngine } from "../chain/index.ts";
import { connectGuarded } from "../lib/cluster.ts";
import { errMsg, logger } from "../lib/log.ts";
import { svcStarted, svcState } from "../lib/svcState.ts";
import { oracleSource } from "../price/sources.ts";
import { PublicKey } from "@solana/web3.js";
import { DEFAULT_SERIES } from "./plan.ts";
import { oracleSettlement } from "./settlement.ts";
import { keeperTick, newRollStats } from "./tick.ts";
import { newSettleWatchState, nextExpiryAfter, settlePass } from "./settleWatch.ts";
import { liquidationPass } from "./liquidationWatch.ts";
import type { Market } from "../chain/engine.ts";
import { guardSleep } from "../lib/sleepGuard.ts";

const log = logger("keeper");
svcStarted();
// Hot-hot: two keepers may run at once. A standby waits 15–30 s before acting, so the
// primary usually wins; duplicates fail cleanly (preflight) and back off (src/lib/txErrors.ts).
const argRole = process.argv.includes("--role") ? process.argv[process.argv.indexOf("--role") + 1] : undefined;
const ROLE = (argRole ?? process.env.KEEPER_ROLE ?? "primary") === "standby" ? "standby" : "primary";
const jitterMs = () => (ROLE === "standby" ? 15_000 + Math.random() * 15_000 : 0);
const backoff = new Map<string, number>();
const prune = { everySec: Number(process.env.PRUNE_EVERY_SEC ?? 300), lastAt: 0 };
const ASSETS: Asset[] = ["SOL", "BTC"];
const TICK_MS = Number(process.env.KEEPER_TICK_MS ?? 5000);
const demo = process.env.DEMO_MODE === "1";
// Re-centring is on by default; PROTECT_RECENTER=0 turns it off.
const recenterOff = process.env.PROTECT_RECENTER === "0";
const series = DEFAULT_SERIES.map((s) => {
  if (s.series === "demo-10m") return { ...s, enabled: demo };
  if (recenterOff && s.ladder.kind === "pct")
    return { ...s, ladder: { kind: "pct" as const, offsets: s.ladder.offsets } };
  return s;
});

const { conn, cluster, sendConn } = await connectGuarded();
const engine = await makeEngine("keeper", conn, cluster, log, sendConn);
// Read the price account the program itself reads (Config.assets[a].oracle).
const oracleOf = async (a: Asset) => new PublicKey(await engine.oracleAccount(a));
// the push oracle changes about once a minute: a 10 s cache keeps reads low on the public RPC
const prices = oracleSource(conn, Number(process.env.ANKYRA_PRICE_TTL_MS ?? 10_000), oracleOf);
const settlement = oracleSettlement(conn, undefined, oracleOf);
log.info("keeper up", {
  role: ROLE,
  permissionlessOnly: process.env.KEEPER_PERMISSIONLESS === "1",
  sendRpc: sendConn ? "separate (redacted)" : "same",
  cluster,
  engine: engine.cluster,
  demo,
  tickMs: TICK_MS,
  series: series.filter((s) => s.enabled).map((s) => s.series),
});

// A long-running bot must survive transient RPC errors (e.g. a 429 inside web3.js confirmation).
process.on("unhandledRejection", (e) => log.error("unhandled rejection (continuing)", { err: errMsg(e) }));
guardSleep(log); // after a host sleep: exit, the supervisor restarts with fresh connections
const rollStats = newRollStats(Math.floor(Date.now() / 1000));
let lastRollStatsLog = Date.now();
// Keeper SOL alert: below 0.3 SOL, log an error and append one line to the alert inbox (hourly at most).
const LOW_SOL = Number(process.env.KEEPER_LOW_SOL ?? 0.3);
// ALERT_INBOX (PM_INBOX is still read as an older name for it)
const ALERT_INBOX =
  process.env.ALERT_INBOX ?? process.env.PM_INBOX ?? fileURLToPath(new URL("../../logs/alerts.lines", import.meta.url));
let lastBalanceCheck = 0;
let lastAlert = 0;
async function checkBalance(): Promise<void> {
  if (!engine.keeperBalance || Date.now() - lastBalanceCheck < 5 * 60_000) return;
  lastBalanceCheck = Date.now();
  const sol = await engine.keeperBalance();
  svcState({ keeperSol: sol, keeperSolAt: Math.floor(Date.now() / 1000) });
  if (!(sol < LOW_SOL)) return;
  log.error("keeper SOL low: rent float and fees at risk", { sol, threshold: LOW_SOL });
  if (Date.now() - lastAlert > 3600_000 && existsSync(ALERT_INBOX)) {
    lastAlert = Date.now();
    const hhmm = new Date().toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Jakarta",
    });
    appendFileSync(
      ALERT_INBOX,
      `${hhmm} ALERT keeper SOL low (${sol.toFixed(3)} < ${LOW_SOL}); top up the keeper key before listings fail\n`,
    );
  }
}
let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));

// Fast settlement (program v0.3 H2): a separate loop polls the configured price account every
// second from each expiry and settles on the first update with publish_time >= T. The tick
// settles only what this loop missed (older than SETTLE_FALLBACK_SEC). SETTLE_WATCH=0 turns it off.
const watch = process.env.SETTLE_WATCH !== "0";
const SETTLE_FALLBACK_SEC = Number(process.env.SETTLE_FALLBACK_SEC ?? 180);
const SETTLE_POLL_MS = Number(process.env.SETTLE_POLL_MS ?? 2000);
/** Market list refresh in the settle watcher (it always refreshes in the 20 s before an expiry). */
const SETTLE_LIST_REFRESH_MS = Number(process.env.SETTLE_LIST_REFRESH_MS ?? 15_000);
const settleState = newSettleWatchState();
async function settleLoop(): Promise<void> {
  let markets: Market[] = [];
  let at = 0;
  while (!stop) {
    const nowMs = Date.now();
    // Poll every 2 s while a group is due (was 1 s; ~0.5 s slower settles on average)
    let wait = SETTLE_POLL_MS;
    try {
      if (nowMs - at > SETTLE_LIST_REFRESH_MS) {
        markets = await engine.listMarkets();
        at = nowMs;
      }
      await settlePass(
        { engine, settlement, log, ...(ROLE === "standby" ? { standbyDelaySec: 15 + Math.random() * 15 } : {}) },
        settleState,
        markets,
        nowMs,
      );
      const now = nowMs / 1000;
      const dueSoon = markets.some(
        (m) =>
          m.kind === "outcome" &&
          !m.settled &&
          m.expiry <= now &&
          now - m.expiry < 600 &&
          !settleState.done.has(`${m.asset}:${m.expiry}`),
      );
      if (!dueSoon) {
        const next = nextExpiryAfter(markets, now);
        // sleep to the next expiry (refreshing the list at most every 15 s), then poll every SETTLE_POLL_MS
        wait = next === null ? 15_000 : Math.max(250, Math.min(15_000, (next - now) * 1000));
        if (next !== null && next - now < 20) at = 0; // fresh list right before T
      }
    } catch (e) {
      log.warn("settlement watcher error (continuing)", { err: errMsg(e) });
      wait = 2000;
    }
    await new Promise((res) => setTimeout(res, wait));
  }
}
if (watch) void settleLoop();

// Liquidation watcher: every 15 s, priority sends, independent of the (possibly long) tick.
const liquidating = new Set<string>();
const LIQ_WATCH_MS = Number(process.env.LIQ_WATCH_MS ?? 15_000);
async function liquidationLoop(): Promise<void> {
  while (!stop) {
    if (ROLE === "standby") await new Promise((res) => setTimeout(res, jitterMs()));
    try {
      await liquidationPass(
        { engine, prices, log, assets: ASSETS, inflight: liquidating },
        Math.floor(Date.now() / 1000),
      );
    } catch (e) {
      log.warn("liquidation watcher error (continuing)", { err: errMsg(e) });
    }
    await new Promise((res) => setTimeout(res, LIQ_WATCH_MS));
  }
}
if (process.env.LIQ_WATCH !== "0") void liquidationLoop();

while (!stop) {
  if (ROLE === "standby") await new Promise((res) => setTimeout(res, jitterMs()));
  const started = Date.now();
  try {
    await checkBalance().catch((e) => log.warn("balance check failed", { err: errMsg(e) }));
    const r = await keeperTick(
      {
        engine,
        prices,
        settlement,
        log,
        assets: ASSETS,
        series,
        autoRoll: process.env.AUTO_ROLL !== "0",
        closeSuperseded: !recenterOff,
        rollStats,
        backoff,
        prune,
        liquidating,
        permissionlessOnly: process.env.KEEPER_PERMISSIONLESS === "1",
        ...(watch ? { settleGraceSec: SETTLE_FALLBACK_SEC, settling: settleState.inflight } : {}),
      },
      Math.floor(started / 1000),
    );
    svcState({
      lastTickAt: Math.floor(Date.now() / 1000),
      lastTickMs: Date.now() - started,
      lastTickErrors: r.errors.length,
      settleAtRisk: r.settleAtRisk.join(" "),
      settleLost: r.settleLost.join(" "),
    });
    if (Date.now() - lastRollStatsLog > 3600_000) {
      lastRollStatsLog = Date.now();
      const legs = [...rollStats.legs.values()];
      log.info("roll stats", {
        since: rollStats.since,
        attempts: rollStats.attempts,
        rolled: rollStats.rolled,
        lapsed: rollStats.lapsed,
        skips: rollStats.skips,
        openLegs: legs.filter((l) => !l.done).length,
      });
    }
    if (r.listed || r.settledGroups || r.funded || r.liquidated || r.rolled || r.claimed || r.closed || r.unwound)
      log.info("tick", { ...r, ms: Date.now() - started });
  } catch (e) {
    log.error("tick crashed", { err: errMsg(e) });
  }
  await new Promise((res) => setTimeout(res, Math.max(0, TICK_MS - (Date.now() - started))));
}
log.info("keeper stopped");
