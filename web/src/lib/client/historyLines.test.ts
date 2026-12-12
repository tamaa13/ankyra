// The History list written from what the chain says: wallet B, the case that was missing.
import assert from "node:assert/strict";
import { test } from "node:test";
import recorded from "@/lib/chain/fixtures/history-logs.json";
import { RECORDED_PROGRAM, asThisProgram } from "@/lib/chain/fixtures/asThisProgram";
import { factsOf, type Fact } from "@/lib/chain/history";
import { SIDE, marketPda } from "@/lib/chain/program";
import type { Terms } from "@/lib/chain/settlements";
import { whenPast } from "@/lib/format";
import { historyLines, type HistTx, type HistoryCtx } from "./historyLines";

const fx = asThisProgram(recorded);

const SOL_PERP = "4ViMxYgAJFiwMZMa4U7oeRkU4TafxCZ6NoZHxT9PcMrx";
const T = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const NOW = Date.parse("2026-12-03T07:00:00Z");
// the outcome markets' terms, checked against their addresses (an address is derived from the terms)
const TERMS: Terms[] = [
  { asset: "SOL", side: "above", strike: 70.8, expiry: T("2026-12-03T05:20:00Z") },
  { asset: "SOL", side: "above", strike: 70.8, expiry: T("2026-12-03T05:30:00Z") },
  { asset: "SOL", side: "above", strike: 70.5, expiry: T("2026-12-03T06:00:00Z") },
];
const byAddress = Object.fromEntries(
  TERMS.map((t) => [
    marketPda(
      t.asset === "SOL" ? 0 : 1,
      SIDE[t.side],
      BigInt(Math.round(t.strike * 1e6)),
      BigInt(t.expiry),
      RECORDED_PROGRAM,
    ).toBase58(),
    t,
  ]),
);
const ctx = (over: Partial<HistoryCtx> = {}): HistoryCtx => ({
  perps: { [SOL_PERP]: { asset: "SOL", tick: 0.001, lotsPerUnit: 1000 } },
  outcomeTick: 0.01,
  terms: (m) => byAddress[m] ?? null,
  settled: () => null,
  complete: true,
  now: NOW,
  ...over,
});
const at = (iso: string) => whenPast(Date.parse(iso), NOW);
const B = fx.accounts[0];
const txsOf = (acc: typeof B): HistTx[] =>
  acc.txs.map((t) => ({ sig: t.sig, slot: t.slot, at: t.at, facts: factsOf(t, acc.account, acc.owner) }));

test("wallet B: every action is a line, whoever sent it (the Pro open, the keeper's renewal and claims, auto-renew off)", () => {
  assert.equal(
    Object.keys(byAddress).join(","),
    "Hk6M65HZkKNCa8hNdcJHMLTfqFJPYpQUGoyA5dGRstk5,99UqhMV4ocYsfyToighTWme8DqJ3Jm2fsdEUBKexRz2a,EHKtgQptSys7uwuP55TwhcfJVVGQ5tui2hjKQHHmSsSX",
  );
  const out = historyLines(txsOf(B), ctx());
  assert.deepEqual(
    out.events.map((e) => `${e.kind}|${e.text}`),
    [
      `paid|Settled: SOL above 70.50 at ${at("2026-12-03T06:00:00Z")}. You held 20 No: paid $20.00.`,
      `expired|Settled: SOL above 70.80 at ${at("2026-12-03T05:30:00Z")}. You held 88 Yes: nothing paid.`,
      `predict|Bought 20 No on SOL above 70.50 at ${at("2026-12-03T06:00:00Z")} for $18.00 ($0.90 each).`,
      `protect|Auto-renew off for SOL above 70.80 at ${at("2026-12-03T05:30:00Z")}.`,
      `rolled|Protection renewed: 88 contracts of SOL above 70.80 at ${at("2026-12-03T05:30:00Z")}, for $0.00.`,
      `open|Opened a short of 7.111 SOL at 70.37. Fee $0.25. With protection: 88 contracts that pay $88 if SOL is above 70.80 at ${at("2026-12-03T05:20:00Z")}, for $4.40. It renews by itself, up to $13.20 a renewal. $107.55 paid in from your wallet.`,
      "faucet|Received $1,000 test USDC from the faucet.",
    ],
  );
  // every line carries its transaction, newest first
  assert.ok(out.events.every((e) => e.sig && fx.accounts[0].txs.some((t) => t.sig === e.sig)));
  assert.deepEqual(out.want, {
    terms: [],
    settled: ["99UqhMV4ocYsfyToighTWme8DqJ3Jm2fsdEUBKexRz2a", "EHKtgQptSys7uwuP55TwhcfJVVGQ5tui2hjKQHHmSsSX"],
  });
});

test("a settlement it can look up says the price and when it was published", () => {
  const out = historyLines(
    txsOf(B),
    ctx({
      settled: (m) =>
        m === "EHKtgQptSys7uwuP55TwhcfJVVGQ5tui2hjKQHHmSsSX"
          ? { price: 67.79, publishTime: T("2026-12-03T06:00:32Z"), expiry: T("2026-12-03T06:00:00Z"), late: false }
          : null,
    }),
  );
  assert.equal(
    out.events[0].text,
    `Settled: SOL above 70.50 at ${at("2026-12-03T06:00:00Z")}. It settled on 67.79, a price published 32 s after its time. You held 20 No: paid $20.00.`,
  );
});

test("unknown terms are asked for, and the line says only what is known", () => {
  const out = historyLines(txsOf(B), ctx({ terms: () => null }));
  assert.ok(out.want.terms.includes("Hk6M65HZkKNCa8hNdcJHMLTfqFJPYpQUGoyA5dGRstk5"));
  assert.match(
    out.events.find((e) => e.kind === "open")!.text,
    /With protection: 88 contracts that pay \$88, for \$4\.40\./,
  );
});

test("a history that does not reach the account's creation tells trades as bought and sold", () => {
  const out = historyLines(txsOf(B), ctx({ complete: false }));
  assert.match(out.events.find((e) => e.kind === "open")!.text, /^Sold 7\.111 SOL at 70\.37\./);
  assert.match(out.events.find((e) => e.kind === "paid")!.text, /: Paid \$20\.00\.$|Paid \$20\.00\.$/);
});

const tx = (slot: number, facts: Fact[]): HistTx => ({
  sig: `s${slot}`,
  slot,
  at: T("2026-12-03T06:30:00Z") + slot,
  facts,
});
const M = "EHKtgQptSys7uwuP55TwhcfJVVGQ5tui2hjKQHHmSsSX";

test("a close that cannot sell all its protection says what was sold and what is kept", () => {
  const out = historyLines(
    [
      tx(1, [
        { k: "fill", market: M, buy: true, ticks: 5, lots: 396, fee: 0, maker: false },
        { k: "fill", market: SOL_PERP, buy: true, ticks: 70000, lots: 2000, fee: 0.1, maker: false },
        { k: "protected", perp: SOL_PERP, outcome: M, lots: 2000, contracts: 396 },
      ]),
      tx(2, [
        { k: "autoroll", market: M, cap: 0 },
        { k: "fill", market: SOL_PERP, buy: false, ticks: 70100, lots: 2000, fee: 0.1, maker: false },
        { k: "fill", market: M, buy: false, ticks: 1, lots: 150, fee: 0, maker: false },
      ]),
    ],
    ctx(),
  );
  assert.equal(out.events[0].kind, "close");
  assert.equal(
    out.events[0].text,
    `Closed the SOL long: sold 2 SOL at 70.10. Fee $0.10. Sold 150 of 396 protection contracts (SOL above 70.50 at ${at("2026-12-03T06:00:00Z")}) for $1.50 ($0.01 each); 246 kept, under Contracts. Auto-renew off for SOL above 70.50 at ${at("2026-12-03T06:00:00Z")}.`,
  );
});

test("a close that sells none of its protection says the contracts are kept (a test wallet on devnet)", () => {
  const A = fx.accounts[1];
  const lines = historyLines(txsOf(A), ctx({ terms: () => null }))
    .events.filter((e) => e.kind === "close")
    .map((e) => e.text);
  // newest first: the second position bought 40 more of the contract the first had kept, so its close keeps 80
  assert.deepEqual(
    lines.map((l) =>
      l.replace(
        /^Closed the SOL long: sold [\d.]+ SOL at [\d.]+\. Fee \$0\.1\d\. (\d+) protection contracts kept, under Contracts: nobody bought them back\. Auto-renew off\.$/,
        "$1",
      ),
    ),
    ["40", "80", "40"],
  );
});

test("adding, reducing, flipping, a resting order met by someone else, and a liquidation", () => {
  const f = (slot: number, buy: boolean, lots: number, maker = false): HistTx =>
    tx(slot, [{ k: "fill", market: SOL_PERP, buy, ticks: 70000, lots, fee: 0, maker }]);
  const out = historyLines(
    [
      f(1, true, 1000),
      f(2, true, 500),
      f(3, false, 300),
      f(4, false, 2200, true),
      tx(5, [{ k: "liquidated", asset: 0, lots: -1000, price: 75 }]),
    ],
    ctx(),
  );
  assert.deepEqual(
    out.events.map((e) => e.text),
    [
      "The SOL short of 1 SOL was liquidated at 75.00.",
      "Your order on the book was filled: closed the SOL long and opened a short of 1 SOL, at 70.00.",
      "Reduced the SOL long by 0.3 SOL at 70.00.",
      "Added 0.5 SOL to the SOL long at 70.00.",
      "Opened a long of 1 SOL at 70.00.",
    ],
  );
});

test("a renewal the keeper skipped is one line per leg and reason, and stays on the leg until it is renewed", () => {
  const sk = (slot: number): HistTx => tx(slot, [{ k: "skipped", old: M, next: "x", reason: 1, est: 2, cap: 1 }]);
  const out = historyLines([sk(1), sk(2), sk(3)], ctx());
  assert.equal(out.events.filter((e) => e.kind === "skipped").length, 1);
  assert.deepEqual(Object.keys(out.skips), [M]);
  const renewed = historyLines(
    [sk(1), tx(2, [{ k: "rolled", old: M, next: "y", closed: 1, opened: 1, premium: 0.5 }])],
    ctx(),
  );
  assert.deepEqual(renewed.skips, {});
});

test("a contract's expiry a week away is written as its date, never a weekday that reads as today", () => {
  // read on Thursday 26 Nov, a week before these markets' Thursday 3 Dec expiries
  const out = historyLines(txsOf(B), ctx({ now: Date.parse("2026-11-26T07:00:00Z") }));
  const withExpiry = out.events.filter((e) => / at \d/.test(e.text) || / at [A-Z][a-z][a-z] /.test(e.text));
  assert.ok(withExpiry.length > 0);
  for (const e of withExpiry) {
    assert.doesNotMatch(e.text, / at (Mon|Tue|Wed|Thu|Fri|Sat|Sun) /, e.text);
    assert.match(e.text, / at \d{1,2} Dec \d\d:\d\d/, e.text);
  }
});
