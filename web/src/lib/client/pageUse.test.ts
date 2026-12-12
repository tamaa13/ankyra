// The pace readers take from how much the page is used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { IDLE_AFTER_MS, LEFT_AFTER_MS, beatMs, stateAt } from "./pageUse";

test("used, then idle after 45 s, then left after five minutes; hidden whatever the time", () => {
  assert.equal(stateAt(0, false), "active");
  assert.equal(stateAt(IDLE_AFTER_MS, false), "active");
  assert.equal(stateAt(IDLE_AFTER_MS + 1, false), "idle");
  assert.equal(stateAt(LEFT_AFTER_MS, false), "idle");
  assert.equal(stateAt(LEFT_AFTER_MS + 1, false), "left");
  for (const t of [0, 60_000, 3_600_000]) assert.equal(stateAt(t, true), "hidden");
});

test("the beat: 2.5 s in use, 10 s idle, 30 s left alone, and no read at all in the background", () => {
  assert.equal(beatMs("active"), 2_500);
  assert.equal(beatMs("idle"), 10_000);
  assert.equal(beatMs("left"), 30_000);
  assert.equal(beatMs("hidden"), null);
  // a reader with its own pace keeps the rule and changes the numbers
  assert.equal(beatMs("idle", 5_000, 20_000, 60_000), 20_000);
});
