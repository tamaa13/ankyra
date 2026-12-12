import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rpcUrl } from "../src/lib/cluster.ts";
import { redact } from "../src/lib/log.ts";
import { evaluate, recordRpc, rollingRpcPerDay } from "../src/watchdog/check.ts";
import type { RpcHistory } from "../src/watchdog/check.ts";

/** The Ankyra-only RPC from ~/.config/ankyra/rpc-url, never logged; <= 150k requests/day in all. */
test("rpc: the URL file wins over SOLANA_RPC_URL and is registered as a secret; ANKYRA_PUBLIC_RPC=1 forces the public RPC", () => {
  const f = join(mkdtempSync(join(tmpdir(), "rpc-")), "rpc-url");
  const url = "https://devnet.example-rpc.test/?api-key=0123456789abcdef";
  writeFileSync(f, `${url}\n`);
  const env = { ...process.env };
  try {
    process.env.ANKYRA_RPC_URL_FILE = f;
    process.env.SOLANA_RPC_URL = "https://api.devnet.solana.com";
    delete process.env.ANKYRA_PUBLIC_RPC;
    assert.equal(rpcUrl(), url);
    assert.equal(redact(`connect ${url} failed`), "connect <redacted> failed");
    process.env.ANKYRA_PUBLIC_RPC = "1";
    assert.equal(rpcUrl(), "https://api.devnet.solana.com");
    process.env.ANKYRA_RPC_URL_FILE = join(tmpdir(), "no-such-rpc-url-file");
    delete process.env.ANKYRA_PUBLIC_RPC;
    assert.equal(rpcUrl(), "https://api.devnet.solana.com");
  } finally {
    process.env = env;
  }
});

test("watchdog: the RPC budget is judged on each service's last hour of reports, not on one 10-minute sample", () => {
  const hist: RpcHistory = new Map();
  const report = (at: number, perDay: Record<string, number>) =>
    recordRpc(
      hist,
      Object.fromEntries(
        Object.entries(perDay).map(([svc, v]) => [svc, { alive: true, state: { rpcAt: at, rpcPerDay: v } }]),
      ),
      at,
    );
  const over = (now: number) =>
    evaluate({}, now, { ...(rollingRpcPerDay(hist) !== undefined ? { rpcPerDay: rollingRpcPerDay(hist)! } : {}) }).some(
      (c) => c.key === "rpc over-budget",
    );
  // a restart: the first 10-minute report carries the start-up burst; no verdict before a full hour
  report(0, { keeper: 60_000, mm: 95_000 });
  assert.equal(rollingRpcPerDay(hist), undefined);
  assert.equal(over(0), false);
  // a full hour where only that first report was high: the hour averages under the budget
  for (let k = 1; k < 6; k++) report(600 * k, { keeper: 36_000, mm: 54_000 });
  assert.equal(rollingRpcPerDay(hist), Math.round((60_000 + 5 * 36_000) / 6 + (95_000 + 5 * 54_000) / 6));
  assert.equal(over(3000), false);
  // a whole hour really over the budget does alert
  for (let k = 6; k < 12; k++) report(600 * k, { keeper: 60_000, mm: 96_000 });
  assert.equal(rollingRpcPerDay(hist), 156_000);
  assert.equal(over(6600), true);
  assert.match(
    evaluate({}, 6600, { rpcPerDay: 156_000 }).find((c) => c.key === "rpc over-budget")?.detail ?? "",
    /156000 requests\/day over the last hour .*budget 150000/,
  );
  assert.equal(evaluate({}, 6600, { rpcPerDay: 156_000, rpcBudgetPerDay: 200_000 }).length, 0);
});
