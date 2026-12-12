// Which protection expiry the ticket uses by default (the keeper lists two weekly expiries, so a 10x SOL
// long can stay protected on a Thursday night when the night's own expiry is a few hours away and dear per day).
// By default, of the expiries not about to be renewed, the one whose default protection costs least per day, within
// the fair rule (an ask at most twice the model value) and the cost cap; an expiry picked by hand always wins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ACCOUNT } from "@/lib/client/types";
import type { Venue } from "@/lib/client/types";
import { mockVenue } from "@/lib/venue/mock";
import { yesFairValue } from "@ankyra/shared";
import { quote, rollWindow, type TicketInput } from "./quote";

const NOW = 1_796_220_000; // 2 Dec 2026 13:20 UTC
const SIGMA = { SOL: 0.737, BTC: 0.582 };
const WEEK = 7 * 86_400;
const base = mockVenue({ SOL: 70, BTC: null }, SIGMA, NOW, false);
const ticket = (over: Partial<TicketInput> = {}): TicketInput => ({
  asset: "SOL",
  side: "long",
  notional: 500,
  leverage: 10,
  expiry: null,
  strike: null,
  ...over,
});

/** the listing with a second expiry a week after the farthest one (same strikes, same series), its books quoted by
 *  `markup` times the model value: the weekly the keeper lists next */
function withSecondWeek(markup: (fair: number) => number): Venue {
  const listed = base.markets.SOL;
  const last = Math.max(
    ...listed.filter((m) => m.series === "protect-weekly" || m.series === "protect-daily").map((m) => m.expiry),
  );
  const next = listed
    .filter((m) => m.expiry === last)
    .map((m) => ({ ...m, id: `${m.id}+week`, expiry: last + WEEK, series: "protect-weekly" as const }));
  const later = new Set(next.map((m) => m.id));
  return {
    ...base,
    markets: { ...base.markets, SOL: [...listed, ...next] },
    book: (m) => {
      if (!later.has(m.id)) return base.book(m);
      const fair = yesFairValue({
        spot: 70,
        strike: m.strike,
        sigma: SIGMA.SOL,
        tauSeconds: m.expiry - NOW,
        side: m.side,
      });
      return {
        bids: [],
        asks: [{ price: Math.min(0.99, Math.max(0.01, Math.round(markup(fair) * 100) / 100)), size: 5_000 }],
      };
    },
  };
}

test("two expiries: the default is the one whose fairly priced protection costs least per day", () => {
  const v = withSecondWeek((fair) => fair * 1.15);
  const q = quote(ticket(), EMPTY_ACCOUNT, v)!;
  assert.ok(q.terms.length >= 2, "both expiries are on offer");
  // each expiry priced on its own (picked by hand): what its default protection costs a day
  const perDay = q.terms
    .map((term) => ({ term, w: quote(ticket({ expiry: term.expiry }), EMPTY_ACCOUNT, v)!.with }))
    .filter((x) => x.w && x.term.series !== "demo-10m");
  assert.ok(perDay.length >= 1, "at least one expiry has protection in force");
  const cheapest = perDay.sort((a, b) => a.w!.costPerDay - b.w!.costPerDay)[0];
  assert.equal(q.term!.expiry, cheapest.term.expiry, "the default expiry is the cheapest per day");
  assert.equal(q.with!.market.expiry, cheapest.term.expiry);
  assert.ok(q.with!.markup <= 2 + 1e-9, "and fairly priced");
});

test("an expiry asking more than twice the model value is never the default, however cheap it looks per day", () => {
  // the far week's books at 3x the model value: out, whatever it costs a day
  const v = withSecondWeek((fair) => fair * 3);
  const far = Math.max(...quote(ticket(), EMPTY_ACCOUNT, v)!.terms.map((x) => x.expiry));
  const q = quote(ticket(), EMPTY_ACCOUNT, v)!;
  assert.notEqual(q.term?.expiry, far);
});

test("an expiry picked by hand is kept, and with no default anywhere the nearest is shown, as before", () => {
  const v = withSecondWeek((fair) => fair * 1.15);
  const terms = quote(ticket(), EMPTY_ACCOUNT, v)!.terms.filter((x) => x.series !== "demo-10m");
  for (const term of terms)
    assert.equal(quote(ticket({ expiry: term.expiry }), EMPTY_ACCOUNT, v)!.term!.expiry, term.expiry);
  // every book dear: nothing in force anywhere; the ticket shows the nearest expiry's strikes
  const dear: Venue = { ...v, book: () => ({ bids: [], asks: [{ price: 0.99, size: 5_000 }] }) };
  const q = quote(ticket(), EMPTY_ACCOUNT, dear)!;
  assert.equal(q.with, null);
  const nearest = terms.filter((x) => x.left > rollWindow(x.series)).sort((a, b) => a.expiry - b.expiry)[0];
  assert.equal(q.term!.expiry, nearest.expiry);
});
