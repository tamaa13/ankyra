/**
 * Vol updater: posts σ per asset from 30-day realized vol of hourly closes
 * (CoinGecko, else Coinbase, else Binance; see src/vol/estimate.ts).
 * Posts on start, on a ≥2% change, or when the on-chain σ is older than 50 min (the program
 * blocks protected users' new risk once σ is > 6 h old); clamps to [0.2, 3.0].
 *
 *   pnpm vol            hourly loop
 *   pnpm vol --once     one pass (cron / manual)
 *   add --dry-run       SimEngine
 */
import { svcStarted, svcState } from "../lib/svcState.ts";
import type { Asset } from "@ankyra/shared";
import { makeEngine } from "../chain/index.ts";
import { connectGuarded } from "../lib/cluster.ts";
import { errMsg, logger } from "../lib/log.ts";
import { estimateSigma, shouldPost } from "./estimate.ts";
import { guardSleep } from "../lib/sleepGuard.ts";

const log = logger("vol");
svcStarted();
const ASSETS: Asset[] = ["SOL", "BTC"];
const PERIOD_MS = Number(process.env.VOL_PERIOD_MS ?? 3_600_000);
const once = process.argv.includes("--once");

const { conn, cluster, sendConn } = await connectGuarded();
const engine = await makeEngine("vol", conn, cluster, log, sendConn);
log.info("vol up", { sendRpc: sendConn ? "separate (redacted)" : "same", cluster, engine: engine.cluster, once });

async function pass(): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  for (const a of ASSETS) {
    try {
      const est = await estimateSigma(a, now);
      if (est.fellBackFrom)
        log.warn("σ source fell back (disclosed in the README)", {
          asset: a,
          used: est.source,
          failed: est.fellBackFrom.map((x) => x.slice(0, 200)),
        });
      // Staleness comes from the on-chain sigma_updated_ts, so a restart can't skip a refresh.
      const state = await engine.getSigmaState(a).catch(() => null);
      const current = state?.sigma ?? null;
      if (state?.updatedTs) svcState({ [`sigmaUpdatedTs_${a}`]: state.updatedTs, lastRunAt: now });
      if (!shouldPost(current, est.sigma, state?.updatedTs ?? null, now)) {
        log.info("σ unchanged", {
          asset: a,
          current,
          estimate: est.sigma,
          source: est.source,
          updatedAgo: state?.updatedTs ? now - state.updatedTs : null,
        });
        continue;
      }
      const sig = await engine.setSigma(a, est.sigma);
      svcState({ [`sigmaUpdatedTs_${a}`]: Math.floor(Date.now() / 1000) });
      log.info("σ posted", {
        asset: a,
        from: current,
        to: est.sigma,
        raw: est.raw,
        source: est.source,
        bars: est.bars,
        window: [est.from, est.to],
        firstUrl: est.urls[0],
        sig,
      });
    } catch (e) {
      log.error("σ update failed", { asset: a, err: errMsg(e) });
    }
  }
}

// A long-running bot must survive transient RPC errors (e.g. a 429 inside web3.js confirmation).
process.on("unhandledRejection", (e) => log.error("unhandled rejection (continuing)", { err: errMsg(e) }));
guardSleep(log); // after a host sleep: exit, the supervisor restarts with fresh connections
let stop = false;
process.on("SIGINT", () => (stop = true));
process.on("SIGTERM", () => (stop = true));
await pass();
while (!once && !stop) {
  const until = Date.now() + PERIOD_MS;
  while (!stop && Date.now() < until) await new Promise((r) => setTimeout(r, 1000));
  if (!stop) await pass();
}
log.info("vol stopped");
