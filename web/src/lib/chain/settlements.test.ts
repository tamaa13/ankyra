// A settled contract's history from the chain's own records, on one real devnet claim and the settlement of its
// market (fixtures/settle-logs.json: the keeper's claim transaction 5uNYWSko… paid 38 NO on "SOL above 71.00", and
// x7eg35uK… settled that hour's markets). The market account was closed a minute later: nothing here reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import recorded from "./fixtures/settle-logs.json";
import { RECORDED_PROGRAM, asThisProgram } from "./fixtures/asThisProgram";
import { recoverTerms, settleEvents, settledLine, strikeCandidates, type Terms } from "./settlements";

const fx = asThisProgram(recorded);

const row = fx.rows[0];
const f = {
  price: (_a: string, v: number) => v.toFixed(2),
  usd: (v: number) => "$" + v.toFixed(2),
  when: (ms: number) => new Date(ms).toISOString().slice(11, 16),
};

test("a claim transaction pays several accounts: the events say who and what, and ours is found by its account", () => {
  const all = settleEvents(row.claim.logs);
  assert.ok(all.length >= 2 && all.every((e) => e.kind === "claimed"));
  const mine = all.filter((e) => e.kind === "claimed" && e.user === row.user);
  assert.deepEqual(mine, [{ kind: "claimed", market: row.market, user: row.user, payout: 38 }]);
  // someone else in the same transaction was on the losing side
  assert.ok(all.some((e) => e.kind === "claimed" && e.user !== row.user && e.payout === 0));
  assert.deepEqual(settleEvents(null), []);
  assert.deepEqual(settleEvents(["Program log: nothing of ours"]), []);
});

test("the settlement of a market is in the market's own history: price, when it was published, which side won, the late mark", () => {
  const all = settleEvents(row.settle.logs);
  const s = all.find((e) => e.kind === "settled" && e.market === row.market);
  assert.ok(s && s.kind === "settled");
  assert.equal(s.price, 70.923568);
  assert.equal(s.publishTime - s.expiry, 5);
  assert.equal(s.yes, false, "SOL was not above 71.00: NO won");
  assert.equal(s.late, false);
  // (that transaction settled the hour's other markets too)
  assert.ok(all.filter((e) => e.kind === "settled").length > 1);
});

test("a closed market's terms are found again from its address, its expiry and the price it settled on", async () => {
  const expiry = 1796266800;
  const now = () => Promise.resolve();
  assert.deepEqual(await recoverTerms(row.market, expiry, 70.923568, now, RECORDED_PROGRAM), {
    asset: "SOL",
    side: "above",
    strike: 71,
    expiry,
  });
  // the wrong hour, or an address that is no market: nothing is made up
  assert.equal(await recoverTerms(row.market, expiry + 3600, 70.923568, now, RECORDED_PROGRAM), null);
  // (and under this program's id, the recorded address is no market of its own)
  assert.equal(await recoverTerms(row.market, expiry, 70.923568, now), null);
  assert.equal(await recoverTerms("11111111111111111111111111111111", expiry, 70.923568, now), null);
});

test("the strikes tried cover the keeper's ladders and the hourly steps, nearest first, in a number a browser can do", () => {
  const sol = strikeCandidates(70.92);
  for (const k of [71, 70.5, 73.5, 68.4, 66.6, 64.8, 61.2, 75.6, 82.8]) assert.ok(sol.includes(k), `SOL ${k}`);
  assert.equal(sol[0], 70.9);
  assert.ok(sol.length < 800);
  const btc = strikeCandidates(59_400);
  for (const k of [59_500, 56_600, 54_950, 62_350, 50_500]) assert.ok(btc.includes(k), `BTC ${k}`);
  assert.ok(btc.length < 800);
});

test("the history line says what is known and nothing more", () => {
  const terms: Terms = { asset: "SOL", side: "above", strike: 71, expiry: 1796266800 };
  const settle = { price: 70.923568, lag: 5, late: false };
  assert.equal(
    settledLine({ terms, settle, held: -38, payout: 38 }, f),
    "Settled: SOL above 71.00 at 03:00. It settled on 70.92, a price published 5 s after its time. You held 38 No: paid $38.00.",
  );
  assert.equal(
    settledLine({ terms, settle, held: 35, payout: 0 }, f),
    "Settled: SOL above 71.00 at 03:00. It settled on 70.92, a price published 5 s after its time. You held 35 Yes: nothing paid.",
  );
  // a late price is said
  assert.match(
    settledLine({ terms, settle: { price: 70.9, lag: 131, late: true }, held: 35, payout: 0 }, f),
    /published 131 s after its time \(marked late: over 120 s\)/,
  );
  // what was held is not known (another device bought it): the payout still is
  assert.equal(
    settledLine({ terms, settle, held: null, payout: 38 }, f),
    "Settled: SOL above 71.00 at 03:00. It settled on 70.92, a price published 5 s after its time. Paid $38.00.",
  );
  // nothing but the payout is known
  assert.equal(
    settledLine({ terms: null, settle: null, held: null, payout: 0 }, f),
    "Settled: a contract. Nothing paid.",
  );
});
