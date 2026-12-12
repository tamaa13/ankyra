import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rpcUrl } from "../src/lib/cluster.ts";
import { redact } from "../src/lib/log.ts";
import { evaluate } from "../src/watchdog/check.ts";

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

test("watchdog: rpc over-budget when the services measured requests/day add up to more than 150k", () => {
  const st = (rpcPerDay: number) => ({
    alive: true,
    state: { rpcPerDay, lastTickAt: 1000, lastTxAt: 1000, lastLoopAt: 1000 },
  });
  const now = 1000;
  const under = evaluate({ pusher: st(6000), keeper: st(40_000), mm: st(90_000) }, now);
  assert.ok(!under.some((c) => c.key === "rpc over-budget"));
  const over = evaluate({ pusher: st(6000), keeper: st(60_000), mm: st(90_000) }, now);
  assert.match(over.find((c) => c.key === "rpc over-budget")?.detail ?? "", /156000 requests\/day .*budget 150000/);
  assert.ok(
    !evaluate({ pusher: st(6000), keeper: st(60_000), mm: st(90_000) }, now, { rpcBudgetPerDay: 200_000 }).some(
      (c) => c.key === "rpc over-budget",
    ),
  );
});
