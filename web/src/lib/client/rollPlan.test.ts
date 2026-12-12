// When opening with protection sets the protection's auto-renew.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rollCeiling } from "@/lib/engine/params";
import { rollPlan } from "./rollPlan";

test("a new protection is opted into auto-renew, with a ceiling from what it costs", () => {
  assert.equal(rollPlan({ held: null, hadPosition: false, adding: 12 }), rollCeiling(12));
  assert.equal(rollPlan({ held: null, hadPosition: true, adding: 12 }), rollCeiling(12));
});

test("protection left over from a closed position renews again when a new position takes it up", () => {
  // (closing set its ceiling to 0; 40 of its contracts' cost stayed in the account)
  assert.equal(rollPlan({ held: { cost: 40, roll: 0 }, hadPosition: false, adding: 12 }), rollCeiling(52));
});

test("switched off by its owner while the position is open: adding to the position leaves it off", () => {
  assert.equal(rollPlan({ held: { cost: 40, roll: 0 }, hadPosition: true, adding: 12 }), null);
});

test("already renewing: the ceiling is raised to cover the larger leg, and not touched when it already does", () => {
  const before = rollCeiling(40);
  assert.equal(rollPlan({ held: { cost: 40, roll: before }, hadPosition: true, adding: 12 }), rollCeiling(52));
  assert.ok(rollCeiling(52) > before);
  // a ceiling the owner set higher by hand already covers it: no instruction
  assert.equal(rollPlan({ held: { cost: 40, roll: rollCeiling(52) + 5 }, hadPosition: true, adding: 12 }), null);
});

test("the ceiling is three times the cost to the cent, without float noise", () => {
  // (96 contracts at $0.10: 96 * 0.1 is 9.600000000000001; three times it, $28.80, was set as $28.81)
  assert.equal(rollCeiling(96 * 0.1), 28.8);
  assert.equal(rollCeiling(95 * 0.1), 28.5);
  assert.equal(rollCeiling(7.681), 23.05);
  assert.equal(rollCeiling(1), 5);
});
