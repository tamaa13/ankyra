import assert from "node:assert/strict";
import { test } from "node:test";
import { PROTECTION_NOT_FILLED, PROTECTION_REFUSALS, guardRoll, protectionPaid } from "./protectFill";

test("the receipt says what the protection actually cost, per contract and in all", () => {
  const usd = (v: number) => `$${v.toFixed(2)}`;
  assert.equal(
    protectionPaid({ contracts: 71, paid: 21.41 }, usd, usd),
    "71 protection contracts at $0.30 each, $21.41",
  );
  assert.equal(protectionPaid(null, usd, usd), null);
  assert.equal(protectionPaid({ contracts: 0, paid: 0 }, usd, usd), null);
});

test("the guard's ceiling changes nothing but what the order already meant to set", () => {
  // a new daily or weekly leg: the order's own plan
  assert.equal(guardRoll(12.5, null), 12.5);
  // a 10-minute leg (it never renews): 0, which a new leg has anyway
  assert.equal(guardRoll(null, null), 0);
  // a leg that already renews, and the plan leaves it: its own ceiling, as it is
  assert.equal(guardRoll(null, 30.25), 30.25);
  // a leg its owner switched off while the position was open: stays off
  assert.equal(guardRoll(null, 0), 0);
  // a plan that raises the ceiling wins over the leg's
  assert.equal(guardRoll(40, 30.25), 40);
  // (never negative)
  assert.equal(guardRoll(null, -1), 0);
});

test("a protection that could not be filled reads in plain words, from the program's fill-or-kill and from the guard", () => {
  assert.equal(PROTECTION_NOT_FILLED, "Protection could not be filled at this price. Nothing was opened. Try again.");
  assert.equal(PROTECTION_REFUSALS.ProtectionNotFilled, PROTECTION_NOT_FILLED);
  assert.equal(PROTECTION_REFUSALS.RollNotAllowed, PROTECTION_NOT_FILLED);
});
