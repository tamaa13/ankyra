import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cgConfig } from "../src/lib/coingecko.ts";
import { quoteSource } from "../src/pusher/source.ts";

/** The Analyst key (Pro API) with an automatic public fallback on 401/403/429 or expiry, one alert. */
const KEY = "CG-test-analyst-key-0000";
const keyFile = () => {
  const f = join(mkdtempSync(join(tmpdir(), "cg-")), "coingecko-analyst-key");
  writeFileSync(f, `${KEY}\n`);
  return f;
};
const body = {
  solana: { usd: 57.1, last_updated_at: 1797040000 },
  bitcoin: { usd: 46900, last_updated_at: 1797040000 },
};

test("key file: Pro plan by default (x-cg-pro-api-key on pro-api.coingecko.com), demo when asked, public after its expiry", () => {
  const f = keyFile();
  const pro = cgConfig({ COINGECKO_API_KEY_FILE: f });
  assert.equal(pro.plan, "pro");
  assert.equal(pro.base, "https://pro-api.coingecko.com/api/v3");
  assert.equal(pro.headers["x-cg-pro-api-key"], KEY);
  assert.equal(cgConfig({ COINGECKO_API_KEY_FILE: f, COINGECKO_API_PLAN: "demo" }).headers["x-cg-demo-api-key"], KEY);
  const exp = { COINGECKO_API_KEY_FILE: f, COINGECKO_API_KEY_EXPIRES: "2026-12-31T23:59:59Z" };
  assert.equal(cgConfig(exp, Date.parse("2026-12-31T12:00:00Z")).plan, "pro");
  const after = cgConfig(exp, Date.parse("2027-01-01T00:00:01Z"));
  assert.deepEqual([after.plan, after.expired, after.headers["x-cg-pro-api-key"]], ["public", true, undefined]);
  assert.equal(cgConfig({ COINGECKO_API_KEY_FILE: join(tmpdir(), "no-such-cg-key") }).plan, "public");
});

function harness(proStatus: () => number) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    const host = new URL(url).host;
    calls.push(host);
    const status = host.startsWith("pro-api") ? proStatus() : 200;
    return new Response(status === 200 ? JSON.stringify(body) : "", { status });
  }) as unknown as typeof fetch;
  const lines: Array<[string, string]> = [];
  const log = {
    debug() {},
    info() {},
    warn: (m: string) => void lines.push(["warn", m]),
    error: (m: string) => void lines.push(["error", m]),
  };
  const states: Array<[number, string]> = [];
  let t = Date.parse("2026-12-12T06:00:00Z");
  return { calls, lines, states, f, log, now: () => t, advance: (ms: number) => (t += ms) };
}

test("fallback: the key refused (401) -> public API with ONE alert, the key retried after 10 min, and recovery cleared once", async () => {
  let status = 401;
  const h = harness(() => status);
  const src = quoteSource({
    keyed: cgConfig({ COINGECKO_API_KEY_FILE: keyFile() }),
    log: h.log,
    nowMs: h.now,
    cg: { fetch: h.f, sleep: async () => {} },
    onFallback: (s, d) => void h.states.push([s, d]),
  });
  const a = await src.get(["SOL", "BTC"]);
  assert.equal(a.via, "public");
  assert.equal(a.quotes.SOL?.price, 57.1);
  assert.deepEqual(h.calls, ["pro-api.coingecko.com", "api.coingecko.com"]);
  assert.equal(h.lines.filter((l) => l[0] === "error").length, 1);
  assert.ok(h.states[0]![0] > 0 && /HTTP 401/.test(h.states[0]![1]));
  h.advance(60_000);
  assert.equal((await src.get(["SOL"])).via, "public");
  assert.deepEqual(h.calls.slice(2), ["api.coingecko.com"], "inside the 10 min the key is not tried");
  assert.equal(h.lines.filter((l) => l[0] === "error").length, 1, "still one alert");
  h.advance(10 * 60_000);
  status = 200;
  assert.equal((await src.get(["SOL"])).via, "key");
  assert.deepEqual(h.states.at(-1), [0, ""]);
  assert.equal(h.lines.filter((l) => l[0] === "warn").length, 1);
  assert.equal(src.onFallback(), false);
});

test("fallback: a lasting 429 on the key (one retry) and 403 also switch to the public API; expiry switches before any call", async () => {
  for (const code of [429, 403]) {
    const h = harness(() => code);
    const src = quoteSource({
      keyed: cgConfig({ COINGECKO_API_KEY_FILE: keyFile() }),
      log: h.log,
      nowMs: h.now,
      cg: { fetch: h.f, sleep: async () => {} },
    });
    assert.equal((await src.get(["SOL"])).via, "public");
    assert.equal(h.calls.filter((c) => c.startsWith("pro-api")).length, code === 429 ? 2 : 1);
  }
  const h = harness(() => 200);
  const states: number[] = [];
  const expired = cgConfig(
    { COINGECKO_API_KEY_FILE: keyFile(), COINGECKO_API_KEY_EXPIRES: "2026-12-31T23:59:59Z" },
    Date.parse("2027-01-02T00:00:00Z"),
  );
  const src = quoteSource({
    keyed: expired,
    log: h.log,
    nowMs: h.now,
    cg: { fetch: h.f },
    onFallback: (s) => void states.push(s),
  });
  assert.equal(states.length, 1, "alerted once at start");
  assert.equal((await src.get(["SOL"])).via, "public");
  assert.deepEqual(h.calls, ["api.coingecko.com"]);
});
