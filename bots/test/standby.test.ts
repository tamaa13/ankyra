import { test } from "node:test";
import assert from "node:assert/strict";
import { newStandbyState, standbyStep } from "../src/mm/standby.ts";

test("standby MM: idle while the primary heartbeats, takes over after 120 s of silence, steps down when it returns", () => {
  const t0 = 1_800_000_000;
  const s = newStandbyState(t0);
  assert.equal(standbyStep(s, ["11", "12"], t0 + 10), null);
  assert.equal(standbyStep(s, ["21", "22"], t0 + 70), null, "primary requoted: alive");
  assert.equal(standbyStep(s, ["21", "22"], t0 + 150), null, "80 s of silence: still waiting");
  assert.equal(standbyStep(s, ["21", "22"], t0 + 190), "take-over", "120 s without new primary orders");
  assert.equal(s.active, true);
  assert.equal(standbyStep(s, ["21", "22"], t0 + 250), null, "the dead primary's leftovers do not count");
  assert.equal(standbyStep(s, [], t0 + 260), null, "leftovers cancelled (e.g. by the band rule): still active");
  assert.equal(standbyStep(s, ["31", "32"], t0 + 400), "step-down", "fresh primary orders");
  assert.equal(s.active, false);
});

test("standby MM: a primary with no perp orders at all is dead after 120 s", () => {
  const t0 = 1_800_000_000;
  const s = newStandbyState(t0);
  assert.equal(standbyStep(s, [], t0 + 60), null);
  assert.equal(standbyStep(s, [], t0 + 121), "take-over");
});
