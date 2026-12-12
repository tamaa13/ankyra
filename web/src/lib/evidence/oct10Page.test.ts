// The docs page about 10 October 2025 says what the engine says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDoc } from "@/lib/docs/parse";
import { night } from "./oct10";
import { oct10Page, PAGE_FILE } from "./oct10Page";

test("the committed page is what the engine writes today (run scripts/oct10-page.ts after changing either)", () => {
  assert.equal(
    readFileSync(PAGE_FILE, "utf8"),
    oct10Page(),
    "content/docs/10-october-2025.md is out of date: pnpm exec tsx scripts/oct10-page.ts",
  );
});

test("it is a docs page in Background, first, with the slug the landing links to", () => {
  const d = parseDoc(PAGE_FILE, oct10Page());
  assert.ok(!("skip" in d));
  if ("skip" in d) return;
  assert.equal(d.slug, "10-october-2025");
  assert.equal(d.group, "Background");
  assert.equal(d.order, 0);
  assert.equal(d.title, "10 October 2025, priced");
});

test("its words follow the engine, and avoid the words the product never uses", () => {
  const page = oct10Page();
  for (const a of ["SOL", "BTC"] as const) {
    const n = night(a);
    const head = page.indexOf(`## ${a}: one order, priced twice`);
    assert.ok(head > 0);
    const table = page.slice(head, page.indexOf("### Minute by minute", head));
    const row = table.split("\n").find((l) => l.startsWith("| After that night"));
    assert.ok(row, `${a}: the outcome row`);
    assert.equal(
      row.includes("Liquidated at") && row.split("Liquidated at").length - 1,
      [n.bare, n.covered].filter((f) => f.liquidated).length || false,
    );
  }
  assert.doesNotMatch(page, /\bbets?\b|binary option|\bdemo\b/i);
});

test("the stop-loss and more-margin section says what the engine says, in plain words", () => {
  const page = oct10Page();
  const head = page.indexOf("## Why not a stop-loss, or more margin?");
  assert.ok(head > 0);
  const part = page.slice(head, page.indexOf("## How the figures were made"));
  const n = night("SOL");
  assert.ok(n.stop.i !== null && n.marginForSameLiq !== null);
  // the stop fires in the first minute that reaches it, and no earlier minute after the order did
  assert.ok(n.bars[n.stop.i].low <= n.stop.level);
  for (let i = n.open + 1; i < n.stop.i; i += 1) assert.ok(n.bars[i].low > n.stop.level);
  assert.ok(part.includes(`a stop at $${n.stop.level.toFixed(2)}`));
  assert.ok(part.includes(`$${n.marginForSameLiq.toFixed(2)} of margin`));
  // pinned, so the figures can be checked by hand from the prices the prose names: size x (price - entry)
  const end = n.bars[n.heldEnd.i];
  assert.equal(n.quote.size, 2.433);
  assert.equal(n.quote.entry.toFixed(3), "205.543");
  assert.equal(n.stop.fill, 195);
  assert.equal(end.close, 194.13);
  assert.equal((n.quote.size * (n.stop.fill - n.quote.entry)).toFixed(2), n.stop.result.toFixed(2));
  assert.equal(n.stop.result.toFixed(2), "-25.65");
  assert.equal(n.heldEnd.pnl.toFixed(2), (n.quote.size * (end.close - n.quote.entry)).toFixed(2));
  assert.equal(n.heldEnd.pnl.toFixed(2), "-27.77");
  for (const named of [
    "bought at an average of $205.543",
    "would have sold at $195.00",
    "where the record ends, SOL was $194.13",
  ])
    assert.ok(part.includes(named), named);
  assert.ok(!part.includes("—"), "no em dash in the prose");
});
