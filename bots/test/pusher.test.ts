import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, toE6, withinCap, jumpBps } from "../src/pusher/decide.ts";
import { backoffMs, cgConfig, cgGet, simplePrices, CgRateLimited } from "../src/lib/coingecko.ts";

/** Pusher unit tests: same timestamp skipped, jump guard, 429. */
const P = { maxJumpBps: 1000, maxFutureSkewSec: 5 };
const NOW = 1_765_465_260;
const chain = { priceE6: toE6(200), publishTime: NOW - 60 };

test("pusher: a last_updated_at not after the on-chain publish_time is skipped (never re-pushed)", () => {
  assert.deepEqual(decide({ price: 201, lastUpdatedAt: chain.publishTime }, chain, P, NOW), {
    kind: "skip",
    reason: "not-newer",
  });
  assert.deepEqual(decide({ price: 201, lastUpdatedAt: chain.publishTime - 30 }, chain, P, NOW), {
    kind: "skip",
    reason: "not-newer",
  });
  const d = decide({ price: 201, lastUpdatedAt: chain.publishTime + 1 }, chain, P, NOW);
  assert.equal(d.kind, "push");
  if (d.kind === "push") assert.deepEqual([d.priceE6, d.publishTime], [201_000_000n, chain.publishTime + 1]);
});

test("pusher: CoinGecko price and timestamp are pushed as they are; future timestamps wait; bad prices skip", () => {
  const d = decide(
    { price: 187.123456789, lastUpdatedAt: NOW - 3 },
    { priceE6: toE6(187), publishTime: NOW - 70 },
    P,
    NOW,
  );
  assert.equal(d.kind, "push");
  if (d.kind === "push") assert.deepEqual([d.priceE6, d.publishTime], [187_123_457n, NOW - 3]);
  assert.equal(decide({ price: 201, lastUpdatedAt: NOW + 5 }, chain, P, NOW).kind, "push", "now + skew is allowed");
  assert.deepEqual(decide({ price: 201, lastUpdatedAt: NOW + 6 }, chain, P, NOW), { kind: "skip", reason: "future" });
  assert.deepEqual(decide({ price: 0, lastUpdatedAt: NOW }, chain, P, NOW), { kind: "skip", reason: "bad-price" });
  assert.deepEqual(decide({ price: Number.NaN, lastUpdatedAt: NOW }, chain, P, NOW), {
    kind: "skip",
    reason: "bad-price",
  });
});

test("pusher: the jump guard is the program's integer check (|Δ|·10 000 ≤ last·cap), up and down, exactly at the cap", () => {
  assert.equal(withinCap(200_000_000n, 220_000_000n, 1000), true); // +10.000%
  assert.equal(withinCap(200_000_000n, 220_000_001n, 1000), false); // +10.0000005%
  assert.equal(withinCap(200_000_000n, 180_000_000n, 1000), true);
  assert.equal(withinCap(200_000_000n, 179_999_999n, 1000), false);
  assert.equal(jumpBps(200_000_000n, 230_000_000n), 1500);
  assert.equal(decide({ price: 220, lastUpdatedAt: NOW }, chain, P, NOW).kind, "push");
  assert.equal(
    decide({ price: 200, lastUpdatedAt: NOW }, chain, { maxJumpBps: 0, maxFutureSkewSec: 0 }, NOW).kind,
    "push",
    "0 means the program defaults",
  );
});

test("pusher: a jump above the cap halts the asset (no split pushes) until the admin raises the cap; then one full catch-up push", () => {
  const big = { price: 230, lastUpdatedAt: NOW }; // +15%
  const d = decide(big, chain, P, NOW);
  assert.equal(d.kind, "halt");
  if (d.kind !== "halt") return;
  assert.deepEqual(
    [d.halt.capBps, d.halt.jumpBps, d.halt.fromPriceE6, d.halt.toPriceE6],
    [1000, 1500, 200_000_000n, 230_000_000n],
  );
  // halted: nothing is pushed, not even a price that would fit under the cap (that would be a split move)
  assert.deepEqual(decide({ price: 215, lastUpdatedAt: NOW + 60 }, chain, P, NOW + 60, d.halt), {
    kind: "skip",
    reason: "halted",
  });
  assert.deepEqual(decide(big, chain, P, NOW + 60, d.halt), { kind: "skip", reason: "halted" });
  // the admin raises the cap to 20%: the next push is CoinGecko's full price
  const after = decide(
    { price: 231, lastUpdatedAt: NOW + 120 },
    chain,
    { maxJumpBps: 2000, maxFutureSkewSec: 5 },
    NOW + 120,
    d.halt,
  );
  assert.equal(after.kind, "push");
  if (after.kind === "push") assert.equal(after.priceE6, 231_000_000n);
  // raised, but not enough for the move: halts again at the new cap
  const again = decide(
    { price: 260, lastUpdatedAt: NOW + 120 },
    chain,
    { maxJumpBps: 2000, maxFutureSkewSec: 5 },
    NOW + 120,
    d.halt,
  );
  assert.equal(again.kind, "halt");
  if (again.kind === "halt") assert.equal(again.halt.capBps, 2000);
});

// ---- CoinGecko client: 429 backoff, key headers ----

function fakeFetch(responses: Array<{ status: number; body?: unknown; retryAfter?: string }>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const f = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const r = responses.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), {
      status: r.status,
      headers: r.retryAfter ? { "retry-after": r.retryAfter } : {},
    });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const body = {
  solana: { usd: 187.42, last_updated_at: NOW - 10 },
  bitcoin: { usd: 92011.5, last_updated_at: NOW - 20 },
};

test("CoinGecko 429: retried with backoff (Retry-After when sent, else exponential), then succeeds", async () => {
  const { f, calls } = fakeFetch([{ status: 429, retryAfter: "7" }, { status: 429 }, { status: 200, body }]);
  const slept: number[] = [];
  const retries: number[] = [];
  const r = await simplePrices(["SOL", "BTC"], {
    fetch: f,
    sleep: async (ms) => void slept.push(ms),
    config: cgConfig({}),
    onRetry: (i) => retries.push(i.status),
  });
  assert.deepEqual(r, {
    SOL: { price: 187.42, lastUpdatedAt: NOW - 10 },
    BTC: { price: 92011.5, lastUpdatedAt: NOW - 20 },
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(slept, [7000, 4000]); // Retry-After 7 s; then 2 s · 2^1
  assert.deepEqual(retries, [429, 429]);
  assert.match(
    calls[0]!.url,
    /\/simple\/price\?ids=solana%2Cbitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full$/,
  );
});

test("CoinGecko 429 that never clears: gives up after maxRetries with CgRateLimited (the round is skipped, not hammered)", async () => {
  const { f, calls } = fakeFetch(Array.from({ length: 10 }, () => ({ status: 429 })));
  const slept: number[] = [];
  await assert.rejects(
    cgGet(
      "/simple/price",
      {},
      { fetch: f, sleep: async (ms) => void slept.push(ms), config: cgConfig({}), maxRetries: 3 },
    ),
    CgRateLimited,
  );
  assert.equal(calls.length, 4);
  assert.deepEqual(slept, [2000, 4000, 8000]);
  assert.equal(backoffMs(10, null), 60_000, "capped");
  assert.equal(backoffMs(0, "Thu, 11 Dec 2026 15:00:30 GMT", 2000, 60_000, Date.parse("2026-12-11T15:00:00Z")), 30_000);
});

test("CoinGecko: other HTTP errors are not retried; malformed rows are left out", async () => {
  const { f, calls } = fakeFetch([{ status: 401 }]);
  await assert.rejects(
    cgGet("/simple/price", {}, { fetch: f, sleep: async () => {}, config: cgConfig({}) }),
    /HTTP 401/,
  );
  assert.equal(calls.length, 1);
  const bad = fakeFetch([
    { status: 200, body: { solana: { usd: -1, last_updated_at: NOW }, bitcoin: { usd: 92000 } } },
  ]);
  assert.deepEqual(await simplePrices(["SOL", "BTC"], { fetch: bad.f, config: cgConfig({}) }), {});
});

test("CoinGecko key: none -> public endpoint, no key header; demo and pro headers and hosts", async () => {
  const pub = cgConfig({});
  assert.equal(pub.plan, "public");
  assert.equal(pub.base, "https://api.coingecko.com/api/v3");
  assert.deepEqual(Object.keys(pub.headers), ["accept"]);
  const demo = cgConfig({ COINGECKO_API_KEY: "CG-test-demo" });
  assert.equal(demo.headers["x-cg-demo-api-key"], "CG-test-demo");
  assert.equal(demo.base, "https://api.coingecko.com/api/v3");
  const pro = cgConfig({ COINGECKO_API_KEY: "CG-test-pro", COINGECKO_API_PLAN: "pro" });
  assert.equal(pro.headers["x-cg-pro-api-key"], "CG-test-pro");
  assert.equal(pro.headers["x-cg-demo-api-key"], undefined);
  assert.equal(pro.base, "https://pro-api.coingecko.com/api/v3");
  const { f, calls } = fakeFetch([{ status: 200, body }]);
  await simplePrices(["SOL"], { fetch: f, config: demo });
  assert.equal(calls[0]!.headers["x-cg-demo-api-key"], "CG-test-demo");
  assert.ok(!calls[0]!.url.includes("CG-test-demo"), "the key never goes in the URL");
});
