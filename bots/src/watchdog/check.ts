/**
 * Watchdog rules: pure, so they are unit-tested. Input: each service's state file
 * (src/lib/svcState.ts) and whether its process is alive. Output: the conditions that are bad now.
 *
 *   <svc> down          process not running (or no state file) for > 5 min
 *   keeper stale        no keeper tick for > 5 min
 *   mm stale            no MM transaction on chain for > 5 min (block time of its latest signature)
 *   host asleep         the watchdog's own loop stalled > 3 min (the machine slept; nothing ran)
 *   vol stale           on-chain σ older than 5 h (programs refuse risk-adding orders at 6 h)
 *   health stale        no health row for > 5 min
 *   keeper low-sol      keeper SOL below the alert threshold
 *   mm books-expired    active books whose quotes lapsed on-chain, for > 5 min
 *   pusher halted-<A>   a CoinGecko move above Config.max_jump_bps: the pusher stopped pushing <A> (raise the cap)
 *   pusher coingecko-fallback  the CoinGecko key was refused or expired: pushes come from the public API
 *   pusher oracle-stale on-chain price of an asset older than 5 min (the program refuses it after max_oracle_age_sec)
 *   keeper settlement-at-risk / settlement-lost
 *                       a group unsettled 15 min after T / the oracle ring wrapped past T (SettlementPriceLost)
 *   heartbeat <name>-silent  a configured address (HEARTBEAT_ADDRESSES) had no transaction for > 5 min
 *   oracle <A>-stale    the on-chain price is older than the program's max age (whoever pushes it)
 *   rpc over-budget     the services' requests/day, averaged over the last hour, exceed the budget (150k)
 *   books protection-no-ask / hourly-no-ask
 *                       read on-chain: an active protection rung (> 15 min to T) or an hourly rung
 *                       (> 3 min to T) without a live ask for > 5 min
 */
export interface SvcStatus {
  alive: boolean;
  state: Record<string, number | string | undefined>;
}

export interface Condition {
  key: string; // "<svc> <what>", stable per incident
  svc: string;
  what: string;
  /** Unix seconds the condition started (best estimate). */
  since: number;
  detail?: string;
}

/** WATCH_SERVICES: the local services to watch, comma-separated; empty means none (an on-chain-only watch). */
export function watchedServices(raw: string | undefined): string[] {
  return (raw ?? "pusher,keeper,mm,vol")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
export const STALE_SEC = 300;
/** On-chain reads older than this (s, three 30 s checks) give no verdict. */
const ONCHAIN_FRESH_SEC = 90;
/** Can the on-chain rules be judged now? Only on a recent read; never read yet is not fresh. */
export function onChainFresh(now: number, readAt: number | undefined): boolean {
  return readAt !== undefined && now - readAt <= ONCHAIN_FRESH_SEC;
}
/** Push oracle older than this: alert (CoinGecko updates about once a minute; the program refuses it after max_oracle_age_sec). */
export const PUSH_STALE_SEC = 300;
export const SIGMA_STALE_ALERT_SEC = 5 * 3600;

export interface NoAskState {
  since: number;
  books: string[];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function evaluate(
  s: Record<string, SvcStatus>,
  now: number,
  opts: {
    downSince?: Record<string, number>;
    lowSol?: number;
    expiredSince?: number;
    noAsk?: { protection?: NoAskState; hourly?: NoAskState };
    /** On-chain fact: block time of the MM key's latest transaction (preferred over its state file). */
    mmLastTxOnChain?: number;
    /** The watchdog's own loop stalled for > 3 min: the host was asleep (nothing ran) since then. */
    hostAsleepSince?: number;
    mmLowSol?: number;
    /** Requests/day the services may make together (150k on the shared Helius account). */
    rpcBudgetPerDay?: number;
    /** Requests/day over the last hour (rollingRpcPerDay); no budget verdict without it. */
    rpcPerDay?: number;
    /** On-chain heartbeats: name → block time of the address's latest transaction (e.g. the primary MM's perp sub-account). */
    heartbeats?: Record<string, number>;
    heartbeatMaxSec?: number;
    /** On-chain oracle age per asset (s), against the program's max age. */
    oracleAgeSec?: Record<string, number>;
    maxOracleAgeSec?: number;
    /** When the heartbeats and oracle ages were last read (s): judged only on a fresh read (onChainFresh), since
     *  after a pause (a sleeping host) "now - last seen" would include the pause itself. */
    onChainReadAt?: number;
  } = {},
): Condition[] {
  const out: Condition[] = [];
  if (opts.hostAsleepSince !== undefined) {
    out.push({
      key: "host asleep",
      svc: "host",
      what: "asleep",
      since: opts.hostAsleepSince,
      detail: "the machine slept: no service ran (no quotes, settlements, liquidations, rolls)",
    });
  }
  // On-chain book liveness (books.ts): any active protection rung / hourly rung with no live ask
  // for more than 5 min. Independent of whether the MM process looks healthy.
  for (const [what, st] of Object.entries(opts.noAsk ?? {}) as Array<[string, NoAskState | undefined]>) {
    if (st && st.books.length && now - st.since > STALE_SEC) {
      out.push({
        key: `books ${what}-no-ask`,
        svc: "books",
        what: `${what}-no-ask`,
        since: st.since,
        detail: `${st.books.length} without a live ask where the quote rule has one (fair < 99¢), e.g. ${st.books.slice(0, 3).join("; ")}`,
      });
    }
  }
  for (const [svc, st] of Object.entries(s)) {
    if (!st.alive) {
      const since = opts.downSince?.[svc] ?? now;
      if (now - since > STALE_SEC) out.push({ key: `${svc} down`, svc, what: "down", since });
      continue;
    }
    const field: Record<string, [string, string]> = {
      keeper: ["lastTickAt", "no tick"],
      mm: ["lastTxAt", "no quote tx"],
      pusher: ["lastLoopAt", "no CoinGecko round"],
    };
    const f = field[svc];
    if (f) {
      // The MM's liveness is judged from chain (its latest signed tx), not from what it reports.
      const t = (svc === "mm" ? opts.mmLastTxOnChain : undefined) ?? num(st.state[f[0]]) ?? num(st.state.startedAt);
      if (t !== undefined && now - t > STALE_SEC)
        out.push({ key: `${svc} stale`, svc, what: "stale", since: t, detail: f[1] });
    }
    if (svc === "vol") {
      const minAge = Math.min(
        ...["SOL", "BTC"]
          .map((a) => num(st.state[`sigmaUpdatedTs_${a}`]))
          .filter((x): x is number => x !== undefined)
          .map((t) => t),
      );
      if (Number.isFinite(minAge) && now - minAge > SIGMA_STALE_ALERT_SEC)
        out.push({ key: "vol stale", svc, what: "stale", since: minAge, detail: "σ older than 5 h on-chain" });
    }
    if (svc === "mm" && opts.expiredSince !== undefined && now - opts.expiredSince > STALE_SEC) {
      out.push({
        key: "mm books-expired",
        svc,
        what: "books-expired",
        since: opts.expiredSince,
        detail: `${num(st.state.expiredBooks) ?? "?"} books' quotes lapsed without a refresh`,
      });
    }
    if (svc === "keeper") {
      const sol = num(st.state.keeperSol);
      if (sol !== undefined && sol < (opts.lowSol ?? 0.3))
        out.push({
          key: "keeper low-sol",
          svc,
          what: "low-sol",
          since: num(st.state.keeperSolAt) ?? now,
          detail: `${sol.toFixed(3)} SOL`,
        });
    }
    if (svc === "pusher") {
      for (const a of ["SOL", "BTC"]) {
        const h = num(st.state[`haltedSince_${a}`]);
        if (h !== undefined && h > 0)
          out.push({
            key: `pusher halted-${a}`,
            svc,
            what: `halted-${a}`,
            since: h,
            detail: `${String(st.state[`haltedDetail_${a}`] ?? "")}; not split: the admin raises max_jump_bps for the catch-up push`,
          });
        if (a === "SOL") {
          const fb = num(st.state.cgFallbackSince);
          if (fb !== undefined && fb > 0)
            out.push({
              key: "pusher coingecko-fallback",
              svc,
              what: "coingecko-fallback",
              since: fb,
              detail: `CoinGecko key not usable (${String(st.state.cgFallbackDetail ?? "")}): pushing from the public API, about every 60-90 s`,
            });
        }
        const pt = num(st.state[`publishTime_${a}`]);
        if (pt !== undefined && now - pt > PUSH_STALE_SEC)
          out.push({
            key: `pusher oracle-stale-${a}`,
            svc,
            what: `oracle-stale-${a}`,
            since: pt,
            detail: `${a} on-chain price ${now - pt} s old`,
          });
      }
    }
    if (svc === "keeper") {
      const risk = String(st.state.settleAtRisk ?? "");
      if (risk)
        out.push({
          key: "keeper settlement-at-risk",
          svc,
          what: "settlement-at-risk",
          since: now,
          detail: `unsettled 15 min after T: ${risk} (the oracle ring keeps ~30 min of pushes)`,
        });
      const lost = String(st.state.settleLost ?? "");
      if (lost)
        out.push({
          key: "keeper settlement-lost",
          svc,
          what: "settlement-lost",
          since: now,
          detail: `ring wrapped past T: ${lost}`,
        });
    }
    // An MM key without SOL fails every quote silently: alert before it runs dry.
    if (svc === "mm") {
      const sol = num(st.state.mmSol);
      if (sol !== undefined && sol < (opts.mmLowSol ?? 0.1))
        out.push({
          key: "mm low-sol",
          svc,
          what: "low-sol",
          since: num(st.state.mmSolAt) ?? now,
          detail: `${sol.toFixed(3)} SOL: fees and sub-account rent at risk, top up the MM key`,
        });
    }
  }
  // the primary's own on-chain signs of life: with a standby on another machine, the service can look alive while its
  // primary is gone; these catch that within a check
  const fresh = onChainFresh(now, opts.onChainReadAt);
  const hbMax = opts.heartbeatMaxSec ?? STALE_SEC;
  for (const [name, at] of Object.entries(fresh ? (opts.heartbeats ?? {}) : {}))
    if (now - at > hbMax)
      out.push({
        key: `heartbeat ${name}`,
        svc: "heartbeat",
        what: `${name}-silent`,
        since: at,
        detail: `no transaction for ${now - at} s (max ${hbMax} s)`,
      });
  const oMax = opts.maxOracleAgeSec ?? 300;
  for (const [a, age] of Object.entries(fresh ? (opts.oracleAgeSec ?? {}) : {}))
    if (age > oMax)
      out.push({
        key: `oracle ${a}`,
        svc: "oracle",
        what: `${a}-stale`,
        since: now - age,
        detail: `${a} on-chain price ${age} s old (the program refuses it after ${oMax} s)`,
      });
  const budget = opts.rpcBudgetPerDay ?? 150_000;
  const total = opts.rpcPerDay;
  if (total !== undefined && total > budget)
    out.push({
      key: "rpc over-budget",
      svc: "rpc",
      what: "over-budget",
      since: now,
      detail: `${total} requests/day over the last hour across services (budget ${budget})`,
    });
  return out;
}

export type RpcHistory = Map<string, Array<{ at: number; perDay: number }>>;
const RPC_HOUR_REPORTS = 6; // services report every 10 min

/** Keep each service's reports (rpcAt, rpcPerDay) from the last hour. */
export function recordRpc(hist: RpcHistory, s: Record<string, SvcStatus>, now: number): void {
  for (const [svc, st] of Object.entries(s)) {
    const at = num(st.state.rpcAt);
    const perDay = num(st.state.rpcPerDay);
    if (at === undefined || perDay === undefined) continue;
    const h = hist.get(svc) ?? [];
    if (h.at(-1)?.at !== at) h.push({ at, perDay });
    while (h.length > RPC_HOUR_REPORTS || (h[0] && now - h[0].at > 3900)) h.shift();
    hist.set(svc, h);
  }
}

/**
 * Requests/day over the last hour: the sum of each service's average over its last six 10-minute reports. A service
 * without a full hour (just started: its first reports carry the start-up burst) is left out until it has one.
 */
export function rollingRpcPerDay(hist: RpcHistory): number | undefined {
  const full = [...hist.values()].filter((h) => h.length >= RPC_HOUR_REPORTS);
  if (!full.length) return undefined;
  return Math.round(full.reduce((a, h) => a + h.reduce((x, r) => x + r.perDay, 0) / h.length, 0));
}

/** Incident bookkeeping: which conditions to announce now (ALERT once, RECOVERED once). */
/**
 * Can this configuration still evaluate an incident restored from before a restart? One it cannot was retired by a
 * rule change: it did not clear, it stopped being checked, so it must never be announced as recovered.
 */
export function stillWatched(
  c: Condition,
  cfg: { services: readonly string[]; heartbeats: readonly string[]; books: boolean },
): boolean {
  switch (c.svc) {
    case "heartbeat":
      return cfg.heartbeats.includes(c.key.slice("heartbeat ".length));
    case "books":
      return cfg.books;
    case "rpc":
      return cfg.services.length > 0;
    case "host":
    case "oracle":
      return true;
    default:
      return cfg.services.includes(c.svc);
  }
}

/** `unjudged`: open incidents this check could not evaluate (no fresh read); they stay open, never "recovered". */
export function transitions(
  open: Map<string, Condition>,
  current: Condition[],
  unjudged: (c: Condition) => boolean = () => false,
): { alerts: Condition[]; recovered: Condition[] } {
  const now = new Map(current.map((c) => [c.key, c]));
  const alerts = current.filter((c) => !open.has(c.key));
  const recovered = [...open.values()].filter((c) => !now.has(c.key) && !unjudged(c));
  for (const c of alerts) open.set(c.key, c);
  for (const c of recovered) open.delete(c.key);
  return { alerts, recovered };
}
