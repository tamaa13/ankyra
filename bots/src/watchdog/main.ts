/**
 * Watchdog service, supervised like the others (scripts/svc.sh). Every 30 s it
 * reads bots/logs/<svc>.state.json for keeper, mm, vol and health and checks the rules in
 * check.ts. Each incident is announced once: `HH:MM ALERT <svc> <what> <since>` appended to the
 * alert inbox (ALERT_INBOX) and a macOS notification (osascript, if
 * present); `RECOVERED` when it clears. Open incidents survive a watchdog restart
 * (bots/logs/watchdog.incidents.json), so a restart neither repeats nor loses them; one the restarted rules
 * no longer check is closed as `RETIRED`, never as recovered.
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../lib/log.ts";
import { svcStarted, svcState } from "../lib/svcState.ts";
import {
  evaluate,
  onChainFresh,
  STALE_SEC,
  transitions,
  recordRpc,
  rollingRpcPerDay,
  stillWatched,
  watchedServices,
} from "./check.ts";
import type { Condition, NoAskState, SvcStatus, RpcHistory } from "./check.ts";
import { booksWithoutAsk, trackEmpty } from "./books.ts";
import { PublicKey } from "@solana/web3.js";
import { Connection } from "@solana/web3.js";
import type { Asset } from "@ankyra/shared";
import { anchorEngine } from "../chain/anchor.ts";
import { connectGuarded, keyPath, loadKeypair } from "../lib/cluster.ts";
import { readOracle } from "../lib/oracle.ts";

const log = logger("watchdog");
svcStarted();
const dir = process.env.SVC_STATE_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..", "logs");
// ALERT_INBOX (PM_INBOX is still read as an older name for it)
const ALERT_INBOX =
  process.env.ALERT_INBOX ?? process.env.PM_INBOX ?? fileURLToPath(new URL("../../logs/alerts.lines", import.meta.url));
const SERVICES = watchedServices(process.env.WATCH_SERVICES);
const EVERY_MS = Number(process.env.WATCHDOG_EVERY_MS ?? 30_000);
const incidentsFile = join(dir, "watchdog.incidents.json");

const rpcHistory: RpcHistory = new Map();
const open = new Map<string, Condition>(
  existsSync(incidentsFile) ? (JSON.parse(readFileSync(incidentsFile, "utf8")) as Array<[string, Condition]>) : [],
);
const downSince: Record<string, number> = {};
let expiredSince: number | undefined;

// On-chain book liveness (read-only; books.ts). Every BOOKS_EVERY_MS: markets, live asks, spot.
const BOOKS_EVERY_MS = Number(process.env.WATCHDOG_BOOKS_EVERY_MS ?? 60_000);
const noAsk: { protection?: NoAskState; hourly?: NoAskState } = {};
const emptySince: { protection: Map<string, number>; hourly: Map<string, number> } = {
  protection: new Map(),
  hourly: new Map(),
};
let lastBooks = 0;
let mmLastTxOnChain: number | undefined;
/**
 * HEARTBEAT_ADDRESSES="name=address@signer,…" (private config): an address whose latest transaction SIGNED (fee payer)
 * by `signer` proves a primary alive, e.g. the primary MM's perp sub-account and the MM key. Transactions others pay
 * for (a keeper's prune of that account's expired orders) do not count.
 */
const HEARTBEATS = (process.env.HEARTBEAT_ADDRESSES ?? "")
  .split(",")
  .map((x) => /^([^=]+)=([^@]+)@(.+)$/.exec(x.trim()))
  .filter((m): m is RegExpExecArray => m !== null)
  .map((m) => ({ name: m[1]!, address: new PublicKey(m[2]!), signer: m[3]! }));
const heartbeatConn = new Connection(process.env.HEARTBEAT_RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const heartbeats: Record<string, number> = {};
const payerOf = new Map<string, string | null>(); // signature → fee payer (transactions never change)
const oracleAgeSec: Record<string, number> = {};
let onChainReadAt: number | undefined;
let maxOracleAgeSec: number | undefined;
/** Every check (not on the slower books cadence): the primaries' on-chain heartbeats and the oracle age. */
async function checkPrimary(): Promise<void> {
  for (const h of HEARTBEATS) {
    const sigs = await heartbeatConn.getSignaturesForAddress(h.address, { limit: 5 }, "confirmed");
    let found = false;
    for (const s of sigs) {
      if (!payerOf.has(s.signature)) {
        const tx = await heartbeatConn.getTransaction(s.signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        payerOf.set(s.signature, tx?.transaction.message.staticAccountKeys[0]?.toBase58() ?? null);
      }
      if (payerOf.get(s.signature) === h.signer && s.blockTime) {
        heartbeats[h.name] = s.blockTime;
        found = true;
        break;
      }
    }
    // none of the latest five is the signer's: its last transaction is older than all of them
    const oldest = Math.min(...sigs.map((s) => s.blockTime ?? Infinity));
    if (!found && Number.isFinite(oldest)) heartbeats[h.name] = Math.min(heartbeats[h.name] ?? Infinity, oldest);
  }
  if (payerOf.size > 500) payerOf.clear();
  if (!engine || !readConn) {
    const { conn, cluster } = await connectGuarded();
    readConn = conn;
    engine = anchorEngine({ conn, cluster, keeper: loadKeypair(keyPath("keeper")) }); // reads only
  }
  const now = Math.floor(Date.now() / 1000);
  for (const a of ["SOL", "BTC"] as const) oracleAgeSec[a] = now - (await readOracle(readConn, a)).publishTime;
  maxOracleAgeSec ??= await engine.oracleMaxAgeSec?.("SOL");
  onChainReadAt = now;
}
let mmPubkey: PublicKey | null = null;
// Host sleep: the watchdog's own loop stalls while the machine sleeps (dark wakes run it for a few
// seconds). Open 'host asleep' at the first tick after a gap > 3 min; close it after 2 normal ticks.
let lastLoopAt = 0;
let hostAsleepSince: number | undefined;
let normalTicks = 0;
let engine: ReturnType<typeof anchorEngine> | null = null;
let readConn: Connection | null = null;
async function checkBooks(): Promise<void> {
  if (process.env.WATCHDOG_BOOKS === "0" || Date.now() - lastBooks < BOOKS_EVERY_MS) return;
  lastBooks = Date.now();
  if (!engine || !readConn) {
    const { conn, cluster } = await connectGuarded();
    readConn = conn;
    engine = anchorEngine({ conn, cluster, keeper: loadKeypair(keyPath("keeper")) }); // reads only
  }
  const e = engine;
  const conn = readConn;
  const now = Math.floor(Date.now() / 1000);
  const markets = (await e.listMarkets()).filter((m) => m.kind === "outcome" && !m.settled && m.expiry > now);
  await e.prefetch?.(markets.map((m) => m.id));
  const spot: Partial<Record<Asset, number>> = {};
  for (const a of ["SOL", "BTC"] as const)
    spot[a] = (await readOracle(conn, a, new PublicKey(await e.oracleAccount(a)))).price;
  const live = new Map<string, number>();
  for (const m of markets) live.set(m.id, (await e.getBook(m.id)).asks.length); // getBook skips expired orders
  // On-chain MM liveness: block time of the MM key's latest transaction.
  try {
    mmPubkey ??= loadKeypair(keyPath("mm")).publicKey;
    const sig = await conn.getSignaturesForAddress(mmPubkey, { limit: 1 }, "confirmed");
    if (sig[0]?.blockTime) mmLastTxOnChain = sig[0].blockTime;
  } catch {
    /* fall back to the MM's state file */
  }
  const sigma: Partial<Record<Asset, number>> = {};
  for (const a of ["SOL", "BTC"] as const) sigma[a] = await e.getSigma(a).catch(() => undefined);
  const r = booksWithoutAsk(markets, live, spot, now, sigma);
  for (const what of ["protection", "hourly"] as const) {
    const t = trackEmpty(emptySince[what], r[what], now, STALE_SEC);
    emptySince[what] = t.since;
    if (t.persistent.length) noAsk[what] = { since: t.earliest!, books: t.persistent };
    else delete noAsk[what];
  }
  svcState({
    booksCheckedAt: now,
    protectionNoAsk: r.protection.length,
    hourlyNoAsk: r.hourly.length,
    noAskPossible: r.noAskPossible ?? 0,
  });
}

function alive(pid: unknown): boolean {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const hhmm = (t: number) =>
  new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16) + "Z";

function announce(kind: "ALERT" | "RECOVERED" | "RETIRED", c: Condition, now: number): void {
  const line =
    kind === "ALERT"
      ? `${hhmm(now)} longtail ALERT ${c.svc} ${c.what} ${iso(c.since)}${c.detail ? ` (${c.detail})` : ""}`
      : kind === "RECOVERED"
        ? `${hhmm(now)} longtail RECOVERED ${c.svc} ${c.what} (was since ${iso(c.since)})`
        : `${hhmm(now)} longtail RETIRED ${c.svc} ${c.what} (open since ${iso(c.since)}; no longer checked here, not recovered)`;
  (kind === "ALERT" ? log.error : log.info)(kind.toLowerCase(), {
    svc: c.svc,
    what: c.what,
    since: c.since,
    detail: c.detail,
  });
  if (existsSync(dirname(ALERT_INBOX))) appendFileSync(ALERT_INBOX, `${line}\n`);
  if (process.env.WATCHDOG_NOTIFY !== "0" && existsSync("/usr/bin/osascript")) {
    const msg = line.replace(/["\\]/g, "");
    execFile("/usr/bin/osascript", ["-e", `display notification "${msg}" with title "Long Tail bots"`], () => {});
  }
}

function tick(): void {
  const now = Math.floor(Date.now() / 1000);
  const st: Record<string, SvcStatus> = {};
  for (const svc of SERVICES) {
    const f = join(dir, `${svc}.state.json`);
    let state: Record<string, number | string | undefined> = {};
    try {
      state = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
    } catch {
      /* being rewritten */
    }
    const up = alive(state.pid);
    if (up) delete downSince[svc];
    else downSince[svc] ??= now;
    st[svc] = { alive: up, state };
  }
  const eb = Number(st.mm?.state.expiredBooks ?? 0);
  if (eb > 0) expiredSince ??= now;
  else expiredSince = undefined;
  recordRpc(rpcHistory, st, now);
  const rpcPerDay = rollingRpcPerDay(rpcHistory);
  const cur = evaluate(st, now, {
    rpcBudgetPerDay: Number(process.env.ANKYRA_RPC_BUDGET_PER_DAY ?? 150_000),
    ...(rpcPerDay !== undefined ? { rpcPerDay } : {}),
    downSince,
    lowSol: Number(process.env.KEEPER_LOW_SOL ?? 0.3),
    ...(expiredSince !== undefined ? { expiredSince } : {}),
    noAsk,
    ...(mmLastTxOnChain !== undefined ? { mmLastTxOnChain } : {}),
    heartbeats,
    oracleAgeSec,
    ...(onChainReadAt !== undefined ? { onChainReadAt } : {}),
    ...(maxOracleAgeSec !== undefined ? { maxOracleAgeSec } : {}),
    ...(hostAsleepSince !== undefined ? { hostAsleepSince } : {}),
  });
  const fresh = onChainFresh(now, onChainReadAt);
  const { alerts, recovered } = transitions(open, cur, (c) => !fresh && (c.svc === "heartbeat" || c.svc === "oracle"));
  for (const c of alerts) announce("ALERT", c, now);
  for (const c of recovered) announce("RECOVERED", c, now);
  if (alerts.length || recovered.length) writeFileSync(incidentsFile, JSON.stringify([...open.entries()]));
  svcState({ lastCheckAt: now, openIncidents: open.size });
}

let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));
// Incidents restored from before this start that the current rules no longer check: close them as retired.
const retired = [...open.values()].filter(
  (c) =>
    !stillWatched(c, {
      services: SERVICES,
      heartbeats: HEARTBEATS.map((h) => h.name),
      books: process.env.WATCHDOG_BOOKS !== "0",
    }),
);
for (const c of retired) {
  open.delete(c.key);
  announce("RETIRED", c, Math.floor(Date.now() / 1000));
}
if (retired.length) writeFileSync(incidentsFile, JSON.stringify([...open.entries()]));
log.info("watchdog up", {
  services: SERVICES,
  everySec: EVERY_MS / 1000,
  inbox: existsSync(dirname(ALERT_INBOX)) ? "yes" : "missing (log only)",
  openIncidents: open.size,
});
while (!stop) {
  try {
    const t = Math.floor(Date.now() / 1000);
    if (lastLoopAt && t - lastLoopAt > 180) {
      hostAsleepSince ??= lastLoopAt;
      normalTicks = 0;
      log.warn("host was asleep (loop stalled)", {
        from: new Date(lastLoopAt * 1000).toISOString(),
        gapSec: t - lastLoopAt,
      });
    } else if (hostAsleepSince !== undefined && ++normalTicks >= 2) {
      log.info("host awake again", {
        asleepSince: new Date(hostAsleepSince * 1000).toISOString(),
        minutes: Math.round((t - hostAsleepSince) / 60),
      });
      hostAsleepSince = undefined;
    }
    lastLoopAt = t;
    await checkPrimary().catch((e) =>
      log.warn("primary heartbeat read failed (will retry)", {
        err: e instanceof Error ? e.message.slice(0, 160) : String(e),
      }),
    );
    await checkBooks().catch((e) =>
      log.warn("book liveness read failed (will retry)", {
        err: e instanceof Error ? e.message.slice(0, 160) : String(e),
      }),
    );
    tick();
  } catch (e) {
    log.error("watchdog tick failed", { err: e instanceof Error ? e.message : String(e) });
  }
  await new Promise((r) => setTimeout(r, EVERY_MS));
}
log.info("watchdog stopped");
