/**
 * CoinGecko -> the program's push oracle (INTERFACE.md section 0). Signs push_price as Config.oracle_authority
 * (key: ~/.config/ankyra/bots/pusher.json, or PUSHER_KEYPAIR).
 *
 * Every ANKYRA_PUSH_INTERVAL_SEC (10 with the Analyst key; 60 on the public API): one /simple/price call for SOL and
 * BTC (src/pusher/source.ts: the key, with a public fallback when it is refused; 429 backoff), one getMultipleAccountsInfo for Config and both oracles, then per asset decide() (decide.ts) and at
 * most one push_price with CoinGecko's price and last_updated_at. A jump above Config.max_jump_bps halts that asset
 * (error log + svcState for the watchdog's alert) until the admin raises the cap; it is never split.
 *
 *   pnpm pusher            push on devnet
 *   pnpm pusher --dry-run  read and decide, never send
 */
import type { Asset } from "@ankyra/shared";
import type { PublicKey } from "@solana/web3.js";
import { makeEngine } from "../chain/index.ts";
import { configPda, oraclePda } from "../chain/layout.ts";
import { decodeAccount } from "../chain/zc.ts";
import { connectGuarded, keyPath, loadKeypair } from "../lib/cluster.ts";
import { cgConfig } from "../lib/coingecko.ts";
import { quoteSource } from "./source.ts";
import { errMsg, logger } from "../lib/log.ts";
import { decodeOracle } from "../lib/oracle.ts";
import { guardSleep } from "../lib/sleepGuard.ts";
import { svcStarted, svcState } from "../lib/svcState.ts";
import { decide, effectiveCap } from "./decide.ts";
import type { Halt } from "./decide.ts";

const log = logger("pusher");
svcStarted();
const ASSETS: Asset[] = ["SOL", "BTC"];
const INTERVAL_MS = Number(process.env.ANKYRA_PUSH_INTERVAL_SEC ?? 60) * 1000;
const DRY = process.argv.includes("--dry-run");
const RETRY_MS = Number(process.env.ANKYRA_PUSH_RETRY_SEC ?? 10) * 1000;
/** On the public API (no key, or the key's fallback) at most one round a minute: its last_updated_at moves every 60–90 s. */
const PUBLIC_INTERVAL_MS = Math.max(INTERVAL_MS, Number(process.env.ANKYRA_PUSH_PUBLIC_INTERVAL_SEC ?? 60) * 1000);

const { conn, cluster, sendConn } = await connectGuarded();
const engine = DRY ? null : await makeEngine("pusher", conn, cluster, log, sendConn);
const me = loadKeypair(keyPath("pusher")).publicKey.toBase58();
const cg = cgConfig();
const source = quoteSource({
  keyed: cg,
  log,
  cg: { onRetry: (i) => log.warn("CoinGecko request retried after a backoff", i) },
  onFallback: (since, detail) => svcState({ cgFallbackSince: since, cgFallbackDetail: detail }),
});
svcState({ cgFallbackSince: 0, cgFallbackDetail: "" });
log.info("pusher up", {
  authority: me,
  cluster,
  coingecko: cg.expired ? "key expired: public" : cg.plan,
  keyExpires: cg.expiresAt ? new Date(cg.expiresAt).toISOString() : null,
  intervalSec: INTERVAL_MS / 1000,
  publicIntervalSec: PUBLIC_INTERVAL_MS / 1000,
  dryRun: DRY,
  sendRpc: sendConn ? "separate (redacted)" : "same",
});
guardSleep(log);

const halts: Partial<Record<Asset, Halt>> = {};
let notAuthorityLogged = false;
let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));

/** One round; false when it should be retried soon (RPC or CoinGecko refused, or a push failed). */
async function once(): Promise<boolean> {
  let ok = true;
  const now = () => Math.floor(Date.now() / 1000);
  svcState({ lastLoopAt: now() });
  const { quotes, via } = await source.get(ASSETS);
  svcState({ cgVia: via });
  const [cfgInfo, ...oracleInfos] = await conn.getMultipleAccountsInfo(
    [configPda(), ...ASSETS.map((a) => oraclePda(a))],
    "confirmed",
  );
  if (!cfgInfo) throw new Error("Config not initialised on this cluster");
  const cfg = decodeAccount<{ oracle_authority: PublicKey; max_jump_bps: number; max_future_skew_sec: number }>(
    "Config",
    cfgInfo.data,
  );
  const params = { maxJumpBps: Number(cfg.max_jump_bps), maxFutureSkewSec: Number(cfg.max_future_skew_sec) };
  if (cfg.oracle_authority.toBase58() !== me) {
    if (!notAuthorityLogged)
      log.error("this key is not Config.oracle_authority: not pushing", {
        me,
        authority: cfg.oracle_authority.toBase58(),
      });
    notAuthorityLogged = true;
    return true;
  }
  notAuthorityLogged = false;
  for (const [i, a] of ASSETS.entries()) {
    const q = quotes[a];
    const info = oracleInfos[i];
    if (!q) {
      log.warn("CoinGecko returned no usable price", { asset: a });
      continue;
    }
    if (!info) {
      log.warn("oracle not initialised (init_oracle)", { asset: a, oracle: oraclePda(a).toBase58() });
      continue;
    }
    const o = decodeOracle(info.data);
    svcState({ [`publishTime_${a}`]: o.publishTime, [`onChainAgeSec_${a}`]: now() - o.publishTime });
    const d = decide(q, { priceE6: o.priceE6, publishTime: o.publishTime }, params, now(), halts[a]);
    if (d.kind === "skip") {
      if (d.reason === "future" || d.reason === "bad-price")
        log.warn(`skip: ${d.reason}`, { asset: a, price: q.price, lastUpdatedAt: q.lastUpdatedAt, now: now() });
      continue;
    }
    if (d.kind === "halt") {
      halts[a] = d.halt;
      log.error(
        "price move above the jump cap: not pushing this asset until the admin raises max_jump_bps (never split)",
        {
          asset: a,
          jumpBps: d.halt.jumpBps,
          capBps: d.halt.capBps,
          onChain: Number(d.halt.fromPriceE6) / 1e6,
          coingecko: Number(d.halt.toPriceE6) / 1e6,
          lastUpdatedAt: d.halt.publishTime,
        },
      );
      svcState({
        [`haltedSince_${a}`]: d.halt.since,
        [`haltedDetail_${a}`]: `${(d.halt.jumpBps / 100).toFixed(2)}% move (on-chain ${Number(d.halt.fromPriceE6) / 1e6} -> CoinGecko ${Number(d.halt.toPriceE6) / 1e6}) above the ${d.halt.capBps} bps cap`,
      });
      continue;
    }
    if (DRY) {
      log.info("would push (dry run)", {
        asset: a,
        price: Number(d.priceE6) / 1e6,
        publishTime: d.publishTime,
        jumpBps: d.jumpBps,
      });
      continue;
    }
    try {
      const sig = await engine!.pushPrice!(a, d.priceE6, d.publishTime);
      const resumed = halts[a];
      if (resumed) {
        delete halts[a];
        log.warn("resumed after the cap was raised", {
          asset: a,
          capBps: effectiveCap(params),
          haltedSince: resumed.since,
        });
      }
      // sent, not awaited: the next round reads the oracle and re-sends if this one was dropped
      log.info("pushed", {
        asset: a,
        price: Number(d.priceE6) / 1e6,
        publishTime: d.publishTime,
        ageSec: now() - d.publishTime,
        jumpBps: d.jumpBps,
        sig,
        confirmed: false,
      });
      svcState({
        [`lastPushAt_${a}`]: now(),
        [`publishTime_${a}`]: d.publishTime,
        [`haltedSince_${a}`]: 0,
        [`haltedDetail_${a}`]: "",
      });
    } catch (e) {
      ok = false;
      log.warn("push failed; retrying in 10 s", { asset: a, publishTime: d.publishTime, err: errMsg(e) });
    }
  }
  return ok;
}

while (!stop) {
  const started = Date.now();
  let ok = false;
  try {
    ok = await once();
  } catch (e) {
    log.warn("round failed; retrying in 10 s", { err: errMsg(e) });
  }
  // a refused round is retried after RETRY_MS (public RPC 429s), not a whole interval later: the oracle must stay fresh
  const every = cg.plan === "public" || source.onFallback() ? PUBLIC_INTERVAL_MS : INTERVAL_MS;
  const wait = ok ? Math.max(1000, every - (Date.now() - started)) : RETRY_MS;
  for (let t = 0; t < wait && !stop; t += 500) await new Promise((r) => setTimeout(r, Math.min(500, wait - t)));
}
log.info("pusher stopped");
