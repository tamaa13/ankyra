// The deposit must equal "You pay now" to the cent. One rounding rule (./money) gives the parts the
// ticket lists, their total and the deposit; the transaction builders send the deposit through the same rule. These
// tests sum the same parts the ticket shows and check them against what the builder would send and what the screen
// prints, over many tickets, both assets, both sides, with and without protection, on empty and funded accounts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ACCOUNT, type AccountState } from "@/lib/client/types";
import { usd } from "@/lib/format";
import { mockVenue } from "@/lib/venue/mock";
import { downCents, payOf, sumCents, upCents, type Pay } from "./money";
import { autoRenewable, costPerDayMeans, FAIR_MULTIPLE, fairlyPriced, quote, type TicketInput } from "./quote";

const NOW = 1_796_220_000; // 2 Dec 2026 13:20 UTC
const venue = mockVenue({ SOL: 72.4137, BTC: 59_412.77 }, { SOL: 0.737, BTC: 0.582 }, NOW, true);
const whole = (x: number) => Math.abs(x * 100 - Math.round(x * 100)) < 1e-6;
/** what the screen prints, read back as a number */
const shown = (x: number) => Number(usd(x, true).replace(/[^0-9.]/g, ""));
/** what the deposit instruction carries, in micro-USDC (lib/chain/tx: deposit(c, usdc) → e6) */
const e6 = (x: number) => Math.round(x * 1e6);

test("the rule: up to the cent, with float noise below a millionth of a cent ignored", () => {
  assert.equal(upCents(135.85000000000002), 135.85);
  assert.equal(upCents(135.84999999999999), 135.85);
  assert.equal(upCents(135.850001), 135.86);
  assert.equal(upCents(0.1 + 0.2), 0.3);
  assert.equal(upCents(-0.004), 0);
  assert.equal(downCents(12.3456), 12.34);
  assert.equal(downCents(0.29999999999999993), 0.3);
  assert.equal(sumCents(33.67, 0.01, 0.1 + 0.2), 33.98);
});

test("payOf: the parts are whole cents, the total is their sum, the deposit is the total less what is free", () => {
  const p = payOf({ posted: 33.6712, cost: 1.6049, costs: 0.40013, free: 0.0049, cashFloor: 0 });
  assert.deepEqual([p.margin, p.protection, p.costs], [33.68, 1.61, 0.41]);
  assert.equal(p.total, 35.7);
  assert.equal(p.deposit, 35.7); // half a cent free is not a cent
  assert.equal(p.fromAccount, 0);
  const q = payOf({ posted: 100, cost: 0, costs: 2.5, free: 40.019, cashFloor: 0 });
  assert.deepEqual([q.total, q.deposit, q.fromAccount], [102.5, 62.49, 40.01]);
  // never less than what leaves the account in cash
  const r = payOf({ posted: 10, cost: 5, costs: 1, free: 100, cashFloor: 5.6001 });
  assert.deepEqual([r.deposit, r.fromAccount], [5.61, 10.39]);
});

const funded = (collateral: number): AccountState => ({ ...EMPTY_ACCOUNT, wallet: 10_000, collateral });
const accounts: [string, AccountState][] = [
  ["empty", { ...EMPTY_ACCOUNT, wallet: 10_000 }],
  ["a fraction of a cent free", funded(0.004)],
  ["some cash free", funded(12.3456)],
  ["plenty free", funded(5_000)],
];
const tickets: TicketInput[] = [];
for (const asset of ["SOL", "BTC"] as const)
  for (const side of ["long", "short"] as const)
    for (const notional of [99.99, 500, 1234.567, 2500, 17_003.33])
      for (const leverage of asset === "SOL" ? [2, 5, 10, 15, 20] : [2, 10, 20, 30, 40])
        tickets.push({ asset, side, notional, leverage, expiry: null, strike: null });

test("every quote: what the ticket shows is what the transaction deposits, to the cent", () => {
  let checked = 0;
  let protectedOnes = 0;
  for (const [name, account] of accounts)
    for (const t of tickets) {
      const q = quote(t, account, venue);
      if (!q) continue;
      for (const which of ["without", "with"] as const) {
        if (which === "with" && !q.with) continue;
        const pay: Pay = q.pay[which];
        const key = `${name} ${t.asset} ${t.side} ${t.notional} ${t.leverage}x ${which}`;
        for (const x of [pay.margin, pay.protection, pay.costs, pay.total, pay.deposit, pay.fromAccount])
          assert.ok(whole(x), `${key}: ${x} is whole cents`);
        // the parts the ticket lists sum to the total, and the total less what is free is the deposit
        assert.equal(sumCents(pay.margin, pay.protection, pay.costs), pay.total, key);
        assert.equal(sumCents(pay.deposit, pay.fromAccount), pay.total, key);
        assert.equal(q.need[which], pay.total, key);
        assert.equal(q.deposit[which], pay.deposit, key);
        // what the builder sends (the same rule again) and what the screen prints are the same cents
        assert.equal(upCents(q.deposit[which]), q.deposit[which], key);
        assert.equal(e6(upCents(q.deposit[which])), e6(shown(q.deposit[which])), key);
        // on an empty account, or with less than a cent free, "You pay now" is the whole total
        if (account.collateral < 0.01) assert.equal(pay.deposit, pay.total, key);
        checked += 1;
        if (which === "with") protectedOnes += 1;
      }
    }
  assert.ok(checked > 300, `checked ${checked}`);
  assert.ok(protectedOnes > 50, `checked ${protectedOnes} with protection`);
});

test("a cost per day is meant only for daily and weekly protection", () => {
  assert.equal(costPerDayMeans("protect-daily"), true);
  assert.equal(costPerDayMeans("protect-weekly"), true);
  assert.equal(costPerDayMeans("demo-10m"), false);
  assert.equal(costPerDayMeans("predict-hourly"), false);
});

test("the ticket never defaults to protection priced over twice its value, and says so instead of overpaying", () => {
  // as the venue is: whatever it pre-selects is fairly priced
  for (const t of tickets) {
    const q = quote(t, { ...EMPTY_ACCOUNT, wallet: 10_000 }, venue);
    if (q?.with)
      assert.ok(
        fairlyPriced(q.with),
        `${t.asset} ${t.side} ${t.notional} ${t.leverage}x: default at ${q.with.markup.toFixed(2)}x its value`,
      );
  }
  // every contract asks the 1¢ floor while worth far less (a calm market: σ tiny), as on devnet's far rungs at 13:16
  const calm = mockVenue({ SOL: 72.4137, BTC: 59_412.77 }, { SOL: 0.05, BTC: 0.04 }, NOW, true);
  const floor = {
    ...calm,
    book: (m: Parameters<typeof calm.book>[0]) => ({
      ...calm.book(m),
      asks: [{ price: 0.01, size: 100_000 }],
      bids: [],
    }),
  };
  const t: TicketInput = { asset: "SOL", side: "long", notional: 1000, leverage: 20, expiry: null, strike: null };
  const q = quote(t, { ...EMPTY_ACCOUNT, wallet: 10_000 }, floor)!;
  assert.equal(q.with, null, "nothing bought by itself at 1¢ for a contract worth far less");
  if (q.options.some((o) => o.allowed && o.contracts > 0)) {
    assert.equal(q.unfair, true, "the ticket knows why: only overpriced protection would do");
    assert.ok(q.fairMaxLeverage < 20, `offers less than 20x (${q.fairMaxLeverage}x)`);
    // a strike picked by hand is still bought, and its markup is there to be shown
    const s = q.options.find((o) => o.allowed && o.contracts > 0)!;
    const picked = quote(
      { ...t, expiry: s.market.expiry, strike: s.market.strike },
      { ...EMPTY_ACCOUNT, wallet: 10_000 },
      floor,
    )!;
    assert.equal(picked.with?.market.id, s.market.id);
    assert.ok(picked.with!.markup > FAIR_MULTIPLE);
  }
});

test("auto-renew is for daily and weekly protection only", () => {
  assert.equal(autoRenewable("protect-daily"), true);
  assert.equal(autoRenewable("protect-weekly"), true);
  assert.equal(autoRenewable("demo-10m"), false);
  assert.equal(autoRenewable("predict-hourly"), false);
});
