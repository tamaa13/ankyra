// How often this browser asks the server to settle a market: seldom, and less each time it is refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mayAsk, nextAsk, readAnswer, type SettleHelp } from "./settleHelp";

const T = 1_000_000;

test("a market the account does not hold is asked once; a refusal leaves it to the keeper", () => {
  assert.equal(mayAsk(undefined, T), true);
  const h = nextAsk(undefined, "refused", false, T);
  assert.equal(h.gaveUp, true);
  for (const later of [T + 8_000, T + 3_600_000, T + 86_400_000]) assert.equal(mayAsk(h, later), false);
  // the request failing is given one more try, then dropped
  const f1 = nextAsk(undefined, "failed", false, T);
  assert.equal(mayAsk(f1, T + 14_000), false);
  assert.equal(mayAsk(f1, T + 15_000), true);
  assert.equal(nextAsk(f1, "failed", false, T + 15_000).gaveUp, true);
});

test("a market the account holds is asked again after a refusal, more and more slowly", () => {
  let h: SettleHelp | undefined;
  const waits: number[] = [];
  let now = T;
  for (let i = 0; i < 6; i += 1) {
    h = nextAsk(h, "refused", true, now);
    assert.equal(h.gaveUp, undefined);
    waits.push((h.until - now) / 60_000);
    now = h.until;
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 10, 10], "minutes");
  // over the first hour that is a handful of requests, not hundreds
  assert.ok(waits.reduce((a, b) => a + b, 0) >= 35);
  // once it goes through, the count starts over
  assert.deepEqual(nextAsk(h, "done", true, now), { until: now + 30_000, fails: 0 });
});

test("not yet is soon; nothing to do is half a minute; a failed request backs off to five minutes", () => {
  assert.equal(nextAsk(undefined, "not-yet", true, T).until, T + 8_000);
  assert.equal(nextAsk(undefined, "nothing", false, T).until, T + 30_000);
  let h: SettleHelp | undefined;
  const waits: number[] = [];
  for (let i = 0; i < 7; i += 1) {
    h = nextAsk(h, "failed", true, T);
    waits.push((h.until - T) / 1000);
  }
  assert.deepEqual(waits, [15, 30, 60, 120, 240, 300, 300]);
});

test("the server's answer is read by what it says, and a request that did not come back properly is a failure", () => {
  assert.equal(readAnswer(true, { done: true }), "done");
  assert.equal(readAnswer(true, { done: false, why: "not yet" }), "not-yet");
  assert.equal(readAnswer(true, { done: false, why: "refused" }), "refused");
  assert.equal(readAnswer(true, { done: false, why: "settled, nothing to claim" }), "nothing");
  assert.equal(readAnswer(false, { done: true }), "failed");
  assert.equal(readAnswer(true, null), "failed");
});

test("a market whose account is gone (settled, paid and closed by the keeper) is never asked about again (it was a 404 in every page's console)", () => {
  assert.equal(readAnswer(true, { done: false, why: "gone" }), "gone");
  for (const held of [false, true]) {
    const h = nextAsk(undefined, "gone", held, 1_000);
    assert.equal(h.gaveUp, true);
    assert.equal(mayAsk(h, 10_000_000), false);
  }
});
