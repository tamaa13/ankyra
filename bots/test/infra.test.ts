import { test } from "node:test";
import assert from "node:assert/strict";
import { GENESIS, classifyGenesis } from "../src/lib/cluster.ts";
import { clampSigma, shouldPost } from "../src/vol/estimate.ts";
import { sigmaStale } from "@ankyra/shared";

test("cluster guard refuses mainnet and testnet, allows devnet and localhost", () => {
  assert.equal(classifyGenesis(GENESIS.mainnet, "https://api.mainnet-beta.solana.com"), "forbidden");
  assert.equal(
    classifyGenesis(GENESIS.mainnet, "http://localhost:8899"),
    "forbidden",
    "a mainnet fork on localhost is still refused",
  );
  assert.equal(classifyGenesis(GENESIS.testnet, "https://api.testnet.solana.com"), "forbidden");
  assert.equal(classifyGenesis(GENESIS.devnet, "https://devnet.helius-rpc.com/?api-key=x"), "devnet");
  assert.equal(classifyGenesis("LocalGenesis111", "http://127.0.0.1:8899"), "localnet");
  assert.equal(classifyGenesis("UnknownGenesis111", "https://rpc.example.com"), "forbidden");
});

test("vol updater posts on first run, on ≥2% moves, or once the on-chain σ is 50 min old (program limit 6 h); σ is clamped", () => {
  assert.equal(shouldPost(null, 0.7, null, 0), true);
  assert.equal(shouldPost(0.7, 0.71, 0, 60), false);
  assert.equal(shouldPost(0.7, 0.72, 0, 60), true);
  assert.equal(shouldPost(0.7, 0.7, 0, 50 * 60 - 1), false);
  assert.equal(shouldPost(0.7, 0.7, 0, 50 * 60), true);
  assert.equal(shouldPost(0.7, 0.7, null, 60), true, "never set on-chain → post");
  assert.equal(sigmaStale(0, 6 * 3600), false);
  assert.equal(sigmaStale(0, 6 * 3600 + 1), true);
  assert.equal(sigmaStale(null, 0), true);
  assert.equal(clampSigma(0.01), 0.2);
  assert.equal(clampSigma(9), 3);
  assert.equal(clampSigma(0.65), 0.65);
});

test("secrets (RPC URLs with API keys) are redacted from logs and error messages", async () => {
  const { registerSecret, redact, errMsg } = await import("../src/lib/log.ts");
  const url = "https://devnet.example-rpc.test/?api-key=00000000-1111-2222-3333-444444444444";
  registerSecret(url);
  assert.equal(redact(`failed via ${url} ok`), "failed via <redacted> ok");
  assert.equal(errMsg(new Error(`429 from ${url}`)), "429 from <redacted>");
  // fetch puts the network error in `cause`: it is shown (and still redacted)
  const reset = Object.assign(new Error(`read ECONNRESET via ${url}`), { code: "ECONNRESET" });
  assert.equal(
    errMsg(new TypeError("fetch failed", { cause: reset })),
    "fetch failed (cause: ECONNRESET: read ECONNRESET via <redacted>)",
  );
  const attempt = (address: string) =>
    Object.assign(new Error(`connect ETIMEDOUT ${address}:443`), { code: "ETIMEDOUT", address, port: 443 });
  const both = new AggregateError([attempt("2606:4700::6812:29"), attempt("104.18.0.41")], "");
  assert.equal(
    errMsg(new TypeError("fetch failed", { cause: both })),
    "fetch failed (cause: ETIMEDOUT 2606:4700::6812:29:443, ETIMEDOUT 104.18.0.41:443)",
  );
  assert.equal(redact("https://other.test/?api_key=abc123&x=1"), "https://other.test/?api_key=<redacted>&x=1");
});
