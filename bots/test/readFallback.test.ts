import { test } from "node:test";
import assert from "node:assert/strict";
import { fallbackOn429 } from "../src/lib/cluster.ts";

test("a read refused with 429 by the public RPC is sent once to the send RPC; other answers pass through", async () => {
  const calls: string[] = [];
  const fake = (async (input: unknown) => {
    const u = String(input);
    calls.push(u);
    return new Response("{}", { status: u.includes("public") && calls.length === 1 ? 429 : 200 });
  }) as typeof fetch;
  let n = 0;
  const seen: Array<string | undefined> = [];
  const f = fallbackOn429("https://send.example/?key=x", (m) => (n++, seen.push(m)), fake);
  assert.equal(
    (
      await f("https://public.example", {
        method: "POST",
        body: '{"jsonrpc":"2.0","id":1,"method":"getProgramAccounts","params":[]}',
      })
    ).status,
    200,
  );
  assert.deepEqual(seen, ["getProgramAccounts"], "the method is passed on (credits: getProgramAccounts 10)");
  assert.deepEqual(calls, ["https://public.example", "https://send.example/?key=x"]);
  assert.equal(n, 1);
  assert.equal((await f("https://public.example", { method: "POST", body: "{}" })).status, 200);
  assert.equal(calls.length, 3, "no fallback without a 429");
  assert.equal(n, 1);
});

test("cut (a): program scans and history never fall back; critical (price feed / Config) reads do under a generous cap; others under a small cap", async () => {
  const { fallbackOn429, fallbackKind } = await import("../src/lib/cluster.ts");
  const policy = { critical: ["FEED1", "CONFIG1"], capPerMin: 2, criticalCapPerMin: 3 };
  const used = { normal: 0, critical: 0 };
  assert.equal(fallbackKind("getProgramAccounts", '{"params":["FEED1"]}', policy, used), null);
  assert.equal(fallbackKind("getSignaturesForAddress", "{}", policy, used), null);
  assert.equal(fallbackKind("getAccountInfo", '{"params":["FEED1"]}', policy, used), "critical");
  assert.equal(
    fallbackKind("getMultipleAccounts", '{"params":[["X","Y"]]}', policy, used),
    "critical",
    "batched reads count as critical",
  );
  assert.equal(fallbackKind("getAccountInfo", '{"params":["X"]}', policy, used), "normal");
  assert.equal(fallbackKind("getLatestBlockhash", "{}", policy, used), "critical", "every send needs one");
  let t = 0;
  const calls: string[] = [];
  const fake = (async (input: unknown) => (
    calls.push(String(input)),
    new Response("{}", { status: String(input).includes("public") ? 429 : 200 })
  )) as typeof fetch;
  const f = fallbackOn429(
    "https://send",
    () => {},
    fake,
    policy,
    () => t,
  );
  const read = (method: string, acct: string) =>
    f("https://public", { method: "POST", body: JSON.stringify({ method, params: [acct] }) });
  const st = async (method: string, acct: string) => (await read(method, acct)).status;
  assert.deepEqual(
    [await st("getAccountInfo", "X"), await st("getAccountInfo", "X"), await st("getAccountInfo", "X")],
    [200, 200, 429],
    "normal cap 2/min",
  );
  assert.deepEqual(
    [
      await st("getAccountInfo", "FEED1"),
      await st("getAccountInfo", "FEED1"),
      await st("getAccountInfo", "FEED1"),
      await st("getAccountInfo", "FEED1"),
    ],
    [200, 200, 200, 429],
    "critical cap 3/min",
  );
  assert.equal(await st("getProgramAccounts", "FEED1"), 429, "scans never");
  t = 60_000; // next minute
  assert.equal(await st("getAccountInfo", "X"), 200, "cap resets each minute");
});

test("fail-fast reads (MM): a 429 the fallback policy declines throws at once, no web3 backoff", async () => {
  const { Connection } = await import("@solana/web3.js");
  const { fallbackOn429 } = await import("../src/lib/cluster.ts");
  const policy = { critical: ["FEED1"], capPerMin: 0, criticalCapPerMin: 0 }; // nothing may fall back
  const fake = (async () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }), {
      status: 429,
      statusText: "Too Many Requests",
    })) as typeof fetch;
  const conn = new Connection("https://public.example", {
    commitment: "confirmed",
    fetch: fallbackOn429("https://send", () => {}, fake, policy),
    disableRetryOnRateLimit: true,
  });
  const t0 = Date.now();
  await assert.rejects(
    conn.getAccountInfo(new (await import("@solana/web3.js")).PublicKey("11111111111111111111111111111111")),
  );
  assert.ok(Date.now() - t0 < 300, `returned in ${Date.now() - t0} ms (web3's own backoff would take >= 7.5 s)`);
});
