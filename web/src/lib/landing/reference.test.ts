import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ACCOUNT } from "@/lib/client/types";
import { quote } from "@/lib/engine/quote";
import { mockVenue } from "@/lib/venue/mock";
import { REFERENCE, referenceOf } from "./reference";

const NOW = 1_796_220_000;
const SIGMA = { SOL: 0.737, BTC: 0.582 };
const venue = (sol: number | null) => mockVenue({ SOL: sol, BTC: 95_000 }, SIGMA, NOW, true);

test("the landing's example is the ticket's own quote for $100 at 10x on SOL, Protect on, for an empty account", () => {
  const v = venue(160);
  const r = referenceOf(v, 1)!;
  assert.equal(r.amount, 100);
  assert.equal(r.notional, REFERENCE.notional);
  const q = quote(
    { asset: "SOL", side: "long", notional: 1000, leverage: 10, expiry: null, strike: null },
    EMPTY_ACCOUNT,
    v,
  )!;
  assert.equal(r.without.margin, q.without.margin);
  assert.equal(r.without.liquidation, q.without.liquidation);
  const w = q.with ?? q.best!;
  assert.ok(r.protection);
  assert.equal(r.protection.contracts, w.contracts);
  assert.equal(r.protection.liquidation, w.liquidation);
  assert.equal(r.protection.strike, w.market.strike);
});

test("protection moves the liquidation away and lowers the margin it needs; its daily cost is the ticket's", () => {
  const r = referenceOf(venue(160))!;
  const p = r.protection!;
  assert.ok(p.margin < r.without.margin, "less margin with protection");
  assert.ok(
    p.liquidation === null || (r.without.liquidation !== null && p.liquidation < r.without.liquidation),
    "a long's liquidation moves down",
  );
  assert.ok((p.room ?? 1) > (r.without.room ?? 0), "more room");
  assert.equal(p.side, "below");
  assert.ok(p.perDay === null || (p.perDay > 0 && p.perDay < p.cost + 1e-9));
});

test("no price, no example", () => {
  assert.equal(referenceOf(venue(null)), null);
});
