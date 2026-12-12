import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTHING_BOUGHT, boughtText, nothingBought } from "./outcomeFill";

const usd = (v: number) => `$${v.toFixed(2)}`;
const cents = (v: number) => `$${v.toFixed(2)}`;

test("a contract order's receipt says what filled and what was actually paid, not what was asked", () => {
  assert.equal(boughtText(3, "yes", { contracts: 3, paid: 2.31 }, usd, cents), "Bought 3 Yes at $0.77 each, $2.31");
  assert.equal(boughtText(3, "no", { contracts: 3, paid: 2.76 }, usd, cents), "Bought 3 No at $0.92 each, $2.76");
  assert.equal(
    boughtText(3, "yes", { contracts: 2, paid: 1.56 }, usd, cents),
    "Bought 2 of the 3 Yes at $0.78 each, $1.56: the rest were no longer offered when the order landed",
  );
  assert.equal(boughtText(3, "yes", null, usd, cents), "Order filled", "not read back: no claim either way");
});

test("an order that filled nothing says so, and where the money sent with it is", () => {
  assert.ok(NOTHING_BOUGHT.startsWith("Nothing was bought"));
  assert.ok(NOTHING_BOUGHT.includes("Nothing changed"));
  assert.equal(nothingBought(0, usd), NOTHING_BOUGHT);
  assert.equal(
    nothingBought(2.58, usd),
    "Nothing was bought: the offer moved before the order landed. The $2.58 sent with it is in your margin account. Try again.",
  );
});
