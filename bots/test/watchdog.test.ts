import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, onChainFresh, stillWatched, transitions, watchedServices } from "../src/watchdog/check.ts";
import type { Condition } from "../src/watchdog/check.ts";

const now = 1_800_000_000;
const up = (state: Record<string, number>) => ({ alive: true, state });

test("watchdog: down only after 5 min, stale keeper/mm/health/vol, low SOL", () => {
  const s = {
    keeper: up({ startedAt: now - 3600, lastTickAt: now - 301, keeperSol: 0.25, keeperSolAt: now - 60 }),
    mm: up({ startedAt: now - 3600, lastTxAt: now - 20 }),
    vol: up({ startedAt: now - 3600, sigmaUpdatedTs_SOL: now - 5 * 3600 - 1, sigmaUpdatedTs_BTC: now - 600 }),
    health: { alive: false, state: {} },
  };
  const c1 = evaluate(s, now, { downSince: { health: now - 120 } });
  assert.deepEqual(c1.map((c) => c.key).sort(), ["keeper low-sol", "keeper stale", "vol stale"]);
  const c2 = evaluate(s, now, { downSince: { health: now - 301 } });
  assert.ok(c2.some((c) => c.key === "health down" && c.since === now - 301));
  assert.equal(evaluate({ mm: up({ startedAt: now - 100 }) }, now).length, 0, "fresh start, no tx yet: not stale");
});

test("watchdog: ALERT once per incident, RECOVERED once when it clears", () => {
  const open = new Map<string, Condition>();
  const c = { key: "mm stale", svc: "mm", what: "stale", since: now - 400 };
  assert.equal(transitions(open, [c]).alerts.length, 1);
  assert.equal(transitions(open, [c]).alerts.length, 0, "not repeated");
  const r = transitions(open, []);
  assert.equal(r.recovered.length, 1);
  assert.equal(transitions(open, []).recovered.length, 0);
});

test('watchdog: MM books whose quotes lapsed for > 5 min raise "mm books-expired" (the 18:11Z incident)', () => {
  const s = { mm: up({ startedAt: now - 3600, lastTxAt: now - 5, expiredBooks: 8 }) };
  assert.equal(evaluate(s, now, { expiredSince: now - 200 }).length, 0, "not yet 5 min");
  const c = evaluate(s, now, { expiredSince: now - 301 });
  assert.equal(c[0]?.key, "mm books-expired");
});

test("replay of an incident: protection rungs with only expired asks raise ONE alert after 5 min, RECOVERED when asks return", async () => {
  const { booksWithoutAsk } = await import("../src/watchdog/books.ts");
  const { pctLadder, PROTECT_OFFSETS } = await import("@ankyra/shared");
  const t0 = Date.UTC(2026, 11, 2, 18, 11) / 1000;
  const spot = { SOL: 72.1, BTC: 59600 };
  const T = Date.UTC(2026, 11, 3, 8) / 1000;
  // the active SOL "below" rungs (current ladder targets), plus one hourly rung
  const rungs = pctLadder(spot.SOL, PROTECT_OFFSETS.SOL).filter((x) => x.side === "below");
  const markets = [
    ...rungs.map((x, i) => ({
      kind: "outcome" as const,
      id: `p${i}`,
      asset: "SOL" as const,
      side: x.side,
      strike: x.strike,
      expiry: T,
      series: "protect-daily" as const,
      settled: false,
    })),
    {
      kind: "outcome" as const,
      id: "h",
      asset: "SOL" as const,
      side: "above" as const,
      strike: 72,
      expiry: t0 + 49 * 60,
      series: "predict-hourly" as const,
      settled: false,
    },
  ];
  const open = new Map<string, Condition>();
  const noAsk: { protection?: { since: number; books: string[] } } = {};
  const lines: string[] = [];
  // the reported state: every protection rung 0 live asks (only expired ones), the hourly book fine
  for (let t = t0; t <= t0 + 11 * 60; t += 60) {
    const live = new Map(markets.map((m) => [m.id, m.series === "predict-hourly" ? 6 : 0]));
    const r = booksWithoutAsk(markets, live, spot, t);
    if (r.protection.length) noAsk.protection = { since: noAsk.protection?.since ?? t, books: r.protection };
    else delete noAsk.protection;
    const { alerts, recovered } = transitions(open, evaluate({}, t, { noAsk }));
    for (const a of alerts) lines.push(`+${(t - t0) / 60}m ALERT ${a.svc} ${a.what}`);
    for (const a of recovered) lines.push(`+${(t - t0) / 60}m RECOVERED ${a.svc} ${a.what}`);
  }
  // asks back (the 18:20Z fix)
  const back = booksWithoutAsk(markets, new Map(markets.map((m) => [m.id, 3])), spot, t0 + 12 * 60);
  if (!back.protection.length) delete noAsk.protection;
  for (const a of transitions(open, evaluate({}, t0 + 12 * 60, { noAsk })).recovered)
    lines.push(`+12m RECOVERED ${a.svc} ${a.what}`);
  assert.deepEqual(lines, ["+6m ALERT books protection-no-ask", "+12m RECOVERED books protection-no-ask"]);
  // rungs outside the ladder (superseded, pulled on purpose) and the last 15 min do not count
  assert.deepEqual(booksWithoutAsk([{ ...markets[0]!, strike: 50 }], new Map([["p0", 0]]), spot, t0).protection, []);
  assert.deepEqual(booksWithoutAsk([markets[0]!], new Map([["p0", 0]]), spot, T - 600).protection, []);
});

test("watchdog: MM liveness from chain wins over its state file; host asleep is one incident", () => {
  const s = { mm: up({ startedAt: now - 3600, lastTxAt: now - 10 }) };
  assert.equal(
    evaluate(s, now, { mmLastTxOnChain: now - 400 })[0]?.key,
    "mm stale",
    "state file says fresh, chain says 400 s",
  );
  assert.equal(
    evaluate({ mm: up({ startedAt: now - 3600, lastTxAt: now - 900 }) }, now, { mmLastTxOnChain: now - 5 }).length,
    0,
    "chain says fresh",
  );
  const open = new Map<string, Condition>();
  assert.equal(transitions(open, evaluate({}, now, { hostAsleepSince: now - 2820 })).alerts[0]?.key, "host asleep");
  assert.equal(
    transitions(open, evaluate({}, now + 30, { hostAsleepSince: now - 2820 })).alerts.length,
    0,
    "dark wakes do not repeat it",
  );
  assert.equal(transitions(open, evaluate({}, now + 90, {})).recovered[0]?.key, "host asleep");
});

test("watchdog: a book where the quote rule allows no ask (fair >= 99c) is not an alert; one where it allows one still is", async () => {
  const { booksWithoutAsk } = await import("../src/watchdog/books.ts");
  const { outcomeQuotes, DEFAULT_OUTCOME_QUOTES } = await import("../src/mm/quotes.ts");
  const t0 = Date.UTC(2026, 11, 3, 6, 35) / 1000;
  const T = Date.UTC(2026, 11, 3, 7) / 1000;
  const hourly = (id: string, strike: number) => ({
    id,
    kind: "outcome" as const,
    asset: "SOL" as const,
    side: "above" as const,
    strike,
    expiry: T,
    series: "predict-hourly" as const,
    settled: false,
  });
  const sure = hourly("sure", 67.25); // SOL 69.5, 25 min left: fair ~ 1
  const near = hourly("near", 69.5);
  // the MM's own rule agrees: no ask on the near-certain one
  const q = (k: number) =>
    outcomeQuotes(
      { spot: 69.5, conf: 0.02, strike: k, side: "above", sigma: 0.7366, tauSeconds: T - t0, inventory: 0 },
      DEFAULT_OUTCOME_QUOTES,
    ).orders;
  assert.equal(q(67.25).filter((o) => o.side === "ask").length, 0);
  assert.ok(q(69.5).some((o) => o.side === "ask"));
  const r = booksWithoutAsk(
    [sure, near] as never,
    new Map([
      ["sure", 0],
      ["near", 0],
    ]),
    { SOL: 69.5 },
    t0,
    { SOL: 0.7366 },
  );
  assert.equal(r.hourly.length, 1);
  assert.match(r.hourly[0]!, /SOL above 69.5/);
  assert.equal(r.noAskPossible, 1);
  // without a sigma the watchdog does not guess: both count
  assert.equal(
    booksWithoutAsk(
      [sure, near] as never,
      new Map([
        ["sure", 0],
        ["near", 0],
      ]),
      { SOL: 69.5 },
      t0,
    ).hourly.length,
    2,
  );
});

test("watchdog: brief gaps on different books in a fast market are not an incident; one book empty for > 5 min is", async () => {
  const { trackEmpty } = await import("../src/watchdog/books.ts");
  let since = new Map<string, number>();
  const t0 = 1_796_281_440;
  // every 30 s a different book is empty for one check (pull then re-quote), for 10 minutes
  for (let i = 0; i <= 20; i++) {
    const r = trackEmpty(since, [`book${i}`], t0 + 30 * i, 300);
    since = r.since;
    assert.deepEqual(r.persistent, [], `no incident at +${30 * i} s`);
  }
  // one book stays empty: an incident after 5 min, dated from when it went empty
  since = new Map();
  let last: ReturnType<typeof trackEmpty> | undefined;
  for (let i = 0; i <= 12; i++) {
    last = trackEmpty(since, ["stuck", ...(i % 2 ? ["flap"] : [])], t0 + 30 * i, 300);
    since = last.since;
  }
  assert.deepEqual(last!.persistent, ["stuck"]);
  assert.equal(last!.earliest, t0);
});

test("watchdog: mm low-sol below 0.1 SOL", async () => {
  const { evaluate } = await import("../src/watchdog/check.ts");
  const now = 1_796_330_000;
  const mm = (sol: number) =>
    ({
      mm: {
        alive: true,
        state: { mmSol: sol, mmSolAt: now - 60, lastTickAt: now - 10, lastTxAt: now - 5 },
        logAgeSec: 5,
      },
    }) as never;
  assert.ok(evaluate(mm(0.0003), now).some((c) => c.key === "mm low-sol"));
  assert.ok(!evaluate(mm(0.5), now).some((c) => c.key === "mm low-sol"));
});

test("watchdog: a primary's on-chain heartbeat silent > 5 min, or an oracle past the program's max age, alerts", async () => {
  const { evaluate } = await import("../src/watchdog/check.ts");
  const now = 10_000;
  const quiet = evaluate({}, now, {
    heartbeats: { "mm-primary": now - 60 },
    oracleAgeSec: { SOL: 40, BTC: 45 },
    maxOracleAgeSec: 300,
    onChainReadAt: now,
  });
  assert.deepEqual(quiet, []);
  const out = evaluate({}, now, {
    heartbeats: { "mm-primary": now - 301 },
    oracleAgeSec: { SOL: 301, BTC: 45 },
    maxOracleAgeSec: 300,
    onChainReadAt: now,
  });
  assert.deepEqual(
    out.map((c) => c.key),
    ["heartbeat mm-primary", "oracle SOL"],
  );
  assert.match(out[0]!.detail ?? "", /no transaction for 301 s/);
});

test("watchdog: WATCH_SERVICES defaults to the local set; empty watches no local service (on-chain only)", () => {
  assert.deepEqual(watchedServices(undefined), ["pusher", "keeper", "mm", "vol"]);
  assert.deepEqual(watchedServices(""), []);
  assert.deepEqual(watchedServices(" pusher, mm ,"), ["pusher", "mm"]);
});

test("watchdog: after a rule change, a restored incident the new rules no longer check is retired, not recovered", () => {
  const c = (key: string, svc: string) => ({ key, svc, what: key.split(" ")[1]!, since: 0 });
  const onChainOnly = { services: [], heartbeats: ["mm-any"], books: false };
  assert.equal(stillWatched(c("heartbeat mm-primary", "heartbeat"), onChainOnly), false); // its address was dropped
  assert.equal(stillWatched(c("heartbeat mm-any", "heartbeat"), onChainOnly), true);
  assert.equal(stillWatched(c("pusher down", "pusher"), onChainOnly), false);
  assert.equal(stillWatched(c("books protection-no-ask", "books"), onChainOnly), false);
  assert.equal(stillWatched(c("rpc over-budget", "rpc"), onChainOnly), false);
  assert.equal(stillWatched(c("oracle SOL", "oracle"), onChainOnly), true);
  const full = { services: ["pusher", "keeper", "mm", "vol"], heartbeats: [], books: true };
  assert.equal(stillWatched(c("pusher down", "pusher"), full), true);
  assert.equal(stillWatched(c("books protection-no-ask", "books"), full), true);
  assert.equal(stillWatched(c("rpc over-budget", "rpc"), full), true);
});

test("watchdog: heartbeats and oracle ages are judged only on a fresh read, never on one from before a pause", async () => {
  const { evaluate } = await import("../src/watchdog/check.ts");
  const now = 10_000;
  const seen = { heartbeats: { "mm-any": now - 3570 }, oracleAgeSec: { SOL: 400 }, maxOracleAgeSec: 300 };
  // the host slept for an hour: the last read is from before it, so it says nothing about now
  assert.deepEqual(evaluate({}, now, { ...seen, onChainReadAt: now - 3560 }), []);
  // a read from this check: really silent, really stale
  assert.deepEqual(
    evaluate({}, now, { ...seen, onChainReadAt: now - 5 }).map((c) => c.key),
    ["heartbeat mm-any", "oracle SOL"],
  );
});

test("watchdog: an open on-chain incident the check could not judge (no fresh read) stays open, not recovered", () => {
  const silent = { key: "heartbeat mm-any", svc: "heartbeat", what: "mm-any-silent", since: 0 };
  const open = new Map([[silent.key, silent]]);
  const unjudged = (c: { svc: string }) => c.svc === "heartbeat";
  assert.deepEqual(transitions(open, [], unjudged), { alerts: [], recovered: [] });
  assert.equal(open.size, 1);
  assert.deepEqual(transitions(open, []).recovered, [silent]); // judged and gone: recovered
});

test("watchdog: on-chain rules are fresh only on a read from the last 90 s; never read is not fresh", () => {
  assert.equal(onChainFresh(10_000, 9_910), true);
  assert.equal(onChainFresh(10_000, 9_909), false);
  assert.equal(onChainFresh(10_000, undefined), false);
});
