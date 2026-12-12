// CoinGecko's simple price, read into both assets (the answer's shape as it came on 11 Dec 2026), and the pools and
// attribution the pages name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COINGECKO_URL, CREDIT, DEX_POOL, GECKO_ID, freshSimple, openFresh, openOf, readSimple } from "./gecko";

const ANSWER = {
  solana: { usd: 56.06910441561826, usd_24h_change: -5.614874716293786, last_updated_at: 1797001436 },
  bitcoin: { usd: 45700.910736153244, usd_24h_change: -3.85394078678964, last_updated_at: 1797001444 },
};

test("both assets, their 24-hour change and CoinGecko's time for each", () => {
  const j = readSimple(ANSWER);
  assert.deepEqual(j.SOL, { price: 56.06910441561826, change24h: -5.614874716293786, updated: 1797001436 });
  assert.equal(j.BTC.price, 45700.910736153244);
  // where the price stood a day ago: the change undone (down 5.6% since, so it was higher)
  assert.ok(Math.abs(openOf(j.SOL)! - 56.06910441561826 / (1 - 0.05614874716293786)) < 1e-9);
  assert.ok(openOf(j.SOL)! > j.SOL.price);
});

test("a half answer is no answer; a missing change or time is said to be missing", () => {
  assert.throws(() => readSimple({ solana: ANSWER.solana }), /no BTC price/);
  assert.throws(() => readSimple({ ...ANSWER, solana: { usd: 0 } }), /no SOL price/);
  assert.throws(() => readSimple(null), /no SOL price/);
  const bare = readSimple({ solana: { usd: 56 }, bitcoin: { usd: 45700 } });
  assert.deepEqual(bare.SOL, { price: 56, change24h: null, updated: 0 });
  assert.equal(openOf(bare.SOL), null);
});

test("the ids, the pinned Solana pools and the attribution", () => {
  assert.deepEqual(GECKO_ID, { SOL: "solana", BTC: "bitcoin" });
  for (const p of Object.values(DEX_POOL)) assert.match(p.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(CREDIT, "Price data by CoinGecko");
  assert.equal(COINGECKO_URL, "https://www.coingecko.com/");
});

// The answer as CoinGecko last updated it at `updatedS` (unix seconds).
const answerAt = (updatedS: number) => ({
  solana: { ...ANSWER.solana, last_updated_at: updatedS },
  bitcoin: { ...ANSWER.bitcoin, last_updated_at: updatedS },
});
const NOW = 1797092700_000; // 12 Dec 2026 16:25 UTC

test("a cached answer twelve hours old is asked again past the cache, and the current one is used", async () => {
  const asked: boolean[] = [];
  const j = await freshSimple(
    async (pastCache) => {
      asked.push(pastCache);
      return answerAt(pastCache ? NOW / 1000 - 20 : NOW / 1000 - 12 * 3600);
    },
    NOW,
    15 * 60,
  );
  assert.deepEqual(asked, [false, true]);
  assert.equal(j.SOL.updated, NOW / 1000 - 20);
});

test("a cached answer within twice its life is used as it is, with one call", async () => {
  const asked: boolean[] = [];
  const j = await freshSimple(
    async (pastCache) => {
      asked.push(pastCache);
      return answerAt(NOW / 1000 - 25 * 60);
    },
    NOW,
    15 * 60,
  );
  assert.deepEqual(asked, [false]);
  assert.equal(j.BTC.updated, NOW / 1000 - 25 * 60);
});

test("figures still old past the cache, or of unknown time, are never passed on as current", async () => {
  await assert.rejects(
    freshSimple(async () => answerAt(NOW / 1000 - 12 * 3600), NOW, 15 * 60),
    /43200 s old, past 1800 s/,
  );
  await assert.rejects(freshSimple(async () => ({ solana: { usd: 56 }, bitcoin: { usd: 45700 } }), NOW, 60));
});

test("a kept 24-hour open is dropped once the figures behind it are older than allowed", () => {
  const j = readSimple(answerAt(NOW / 1000 - 31 * 60));
  assert.equal(openFresh(j.SOL, NOW, 30 * 60), null);
  assert.equal(openFresh(j.SOL, NOW, 40 * 60), openOf(j.SOL));
});
