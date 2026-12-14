import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackProblems } from "../src/lib/fallbackCheck.ts";

const ok = {
  services: ["pusher", "keeper", "mm", "vol", "watchdog"].map((name) => ({ name, running: true })),
  oracleAgeSec: { SOL: 30, BTC: 45 },
  maxOracleAgeSec: 300,
  sigmaAgeSec: { SOL: 600, BTC: 900 },
  maxSigmaAgeSec: 6 * 3600,
};

test("a complete, fresh deployment passes", () => {
  assert.deepEqual(fallbackProblems(ok), []);
});

test("fails on a missing service (the fallback without vol), a stale oracle, or a stale or unset σ", () => {
  const p = fallbackProblems({
    ...ok,
    services: ok.services.map((s) => (s.name === "vol" ? { ...s, running: false } : s)),
    oracleAgeSec: { SOL: 301, BTC: 45 },
    sigmaAgeSec: { SOL: 6 * 3600 + 1, BTC: null },
  });
  assert.deepEqual(p, [
    "vol is not running",
    "SOL oracle is 301 s old (max 300 s)",
    "SOL σ is 21601 s old (max 21600 s)",
    "BTC σ is never set (max 21600 s)",
  ]);
});
