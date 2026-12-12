// What a close says before and after: what will happen, withdrawing nothing by itself, and, when it cannot
// sell all its protection, that it cannot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { when } from "@/lib/format";
import type { Book, OutcomeMarket } from "@/lib/venue/sim";
import { closeLines, closePlan, closedText } from "./closePlan";
import { EMPTY_ACCOUNT, type AccountState, type Leg, type Venue } from "./types";

const EXP = 1_800_000_000;
const market: OutcomeMarket = {
  id: "m1",
  asset: "SOL",
  side: "below",
  strike: 61.2,
  expiry: EXP,
  series: "protect-daily",
} as OutcomeMarket;
const leg = (qty: number, roll = 5): Leg => ({ market, qty, cost: qty * 0.05, openedAt: 0, roll });
const account = (legs: Leg[]): AccountState => ({
  ...EMPTY_ACCOUNT,
  collateral: 60,
  perps: { SOL: { asset: "SOL", size: 3.666, entry: 68.33, openedAt: 0, bareLiquidation: 62 } },
  legs,
});
const venue = (bids: Book["bids"]): Venue =>
  ({ price: { SOL: 68.25, BTC: null }, book: () => ({ bids, asks: [] }) }) as unknown as Venue;
const at = when(EXP * 1000);

test("nobody bidding: the protection is kept, it says so, and nothing is withdrawn", () => {
  const p = closePlan(account([leg(40)]), venue([]), "SOL")!;
  assert.deepEqual(closeLines(p), [
    "Sells 3.666 SOL to the best bids on the book (SOL is 68.25 now).",
    `Keeps its 40 protection contracts (SOL below 61.20 at ${at}) under Contracts: nobody is buying them right now. They still pay $40 if SOL is below 61.20 at ${at}. Its auto-renew stops.`,
    "Nothing is withdrawn: the cash stays in your margin account, to take out or to use for your next order.",
  ]);
  assert.equal(
    closedText(p, [leg(40)]),
    "SOL long closed. Its 40 protection contracts are kept, under Contracts: nobody was buying them back.",
  );
});

test("bids for part of it: what sells, at about what, and what stays (150 of 396)", () => {
  const p = closePlan(account([leg(396, 0)]), venue([{ price: 0.01, size: 150 }]), "SOL")!;
  assert.equal(p.legs[0].sellable, 150);
  assert.equal(
    closeLines(p)[1],
    `Sells 150 of its 396 protection contracts (SOL below 61.20 at ${at}) at today's bids, about $1.50. The other 246 stay under Contracts and still pay $246 if SOL is below 61.20 at ${at}.`,
  );
  assert.equal(
    closedText(p, [leg(246, 0)]),
    "SOL long closed. Sold 150 of 396 protection contracts; 246 kept, under Contracts.",
  );
});

test("enough bids: all of it is sold back; a position without protection is just closed", () => {
  const p = closePlan(
    account([leg(40)]),
    venue([
      { price: 0.04, size: 30 },
      { price: 0.03, size: 100 },
    ]),
    "SOL",
  )!;
  assert.match(
    closeLines(p)[1],
    /^Sells its protection back: 40 contracts of SOL below 61\.20 at .+, about \$1\.50 at today's bids\. Its auto-renew stops\.$/,
  );
  assert.equal(closedText(p, []), "SOL long closed, and its protection sold back.");
  const bare = closePlan(account([]), venue([]), "SOL")!;
  assert.equal(closeLines(bare).length, 2);
  assert.equal(closedText(bare, []), "SOL long closed.");
  assert.equal(closePlan(EMPTY_ACCOUNT, venue([]), "SOL"), null);
});
