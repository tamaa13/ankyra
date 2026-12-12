// A quote priced from a venue's snapshot (what crosses to the worker) is the quote priced from the venue itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ACCOUNT, type AccountState } from "@/lib/client/types";
import { mockVenue } from "@/lib/venue/mock";
import { quote, type TicketInput } from "./quote";
import { accountForJob, inputKey, snapshotVenue, venueOf } from "./quoteJob";

const NOW = 1_796_220_000; // 2 Dec 2026 13:20 UTC
const SIGMA = { SOL: 0.737, BTC: 0.582 };
const venue = mockVenue({ SOL: 72.4, BTC: 59_400 }, SIGMA, NOW, true);
/** as a worker receives it: a structured clone, with nothing shared and no functions */
const across = <T>(v: T): T => structuredClone(v);

const tickets: TicketInput[] = [
  { asset: "SOL", side: "long", notional: 500, leverage: 5, expiry: null, strike: null },
  { asset: "SOL", side: "long", notional: 2500, leverage: 15, expiry: null, strike: null },
  { asset: "SOL", side: "short", notional: 800, leverage: 8, expiry: null, strike: null },
  { asset: "BTC", side: "long", notional: 1000, leverage: 30, expiry: null, strike: null },
];

test("an empty account: the same quote from the snapshot as from the venue, for longs, shorts, both assets, past the plain limit", () => {
  for (const t of tickets) {
    const here = quote(t, EMPTY_ACCOUNT, venue);
    const there = quote(
      across(t),
      across(accountForJob(EMPTY_ACCOUNT)),
      venueOf(across(snapshotVenue(venue, t.asset, EMPTY_ACCOUNT))),
    );
    assert.ok(here, `${inputKey(t)} prices`);
    assert.ok(here.options.length > 0, `${inputKey(t)} has protection on offer`);
    assert.deepEqual(there, here, inputKey(t));
  }
});

test("an account that already holds a position and protection on the other asset: its books cross too", () => {
  const first = quote(tickets[3], EMPTY_ACCOUNT, venue)!;
  const leg = first.best!;
  const account: AccountState = {
    wallet: 1000,
    collateral: 400,
    perps: { BTC: { asset: "BTC", size: 0.01, entry: 59_400, openedAt: 0, bareLiquidation: null } },
    legs: [{ market: leg.market, qty: Math.max(1, leg.contracts), cost: leg.cost, openedAt: 0 }],
    events: [{ id: "x", at: 1, kind: "open", text: "not read by the pricing" }],
  };
  // a SOL ticket: the snapshot carries SOL's markets, and the BTC market the account holds
  const t = tickets[0];
  const snap = snapshotVenue(venue, "SOL", account);
  assert.ok(leg.market.id in snap.books);
  assert.equal(snap.markets.BTC.length, 0);
  const here = quote(t, account, venue);
  const there = quote(across(t), across(accountForJob(account)), venueOf(across(snap)));
  assert.deepEqual(there, here);
  // and with a strike picked by hand
  const picked = { ...t, strike: here!.options[here!.options.length - 1].market.strike, expiry: here!.term!.expiry };
  assert.deepEqual(
    quote(across(picked), across(accountForJob(account)), venueOf(across(snap))),
    quote(picked, account, venue),
  );
  // (the history is left behind: the pricing does not read it)
  assert.equal(accountForJob(account).events.length, 0);
  assert.equal(accountForJob(EMPTY_ACCOUNT), EMPTY_ACCOUNT);
});

test("a quote belongs to the ticket it was priced for: the key changes with anything on the ticket", () => {
  const t = tickets[0];
  assert.equal(inputKey(t), "SOL|long|500|5|null|null");
  for (const other of [
    { ...t, side: "short" as const },
    { ...t, notional: 501 },
    { ...t, leverage: 5.5 },
    { ...t, strike: 63.8 },
    { ...t, expiry: NOW + 3600 },
    { ...t, asset: "BTC" as const },
  ])
    assert.notEqual(inputKey(other), inputKey(t));
});
