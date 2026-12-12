// Visitor counting is off until this app has a GoatCounter site of its own; once it has one, only the
// production deployment counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GOATCOUNTER_ENDPOINT, GOATCOUNTER_SCRIPT, countsVisits } from "./analytics";

test("off: no site to count into, so no deployment counts, production included", () => {
  assert.equal(GOATCOUNTER_ENDPOINT, null);
  for (const env of ["production", "preview", "development", undefined]) assert.equal(countsVisits(env), false);
});

test("with a site of its own, only the production deployment would count", () => {
  const site = "https://example.goatcounter.com/count";
  assert.equal(countsVisits("production", site), true);
  assert.equal(countsVisits("preview", site), false);
  assert.equal(countsVisits("development", site), false);
  assert.equal(countsVisits(undefined, site), false);
  assert.equal(GOATCOUNTER_SCRIPT, "https://gc.zgo.at/count.js");
});

test("no count address is written into the app while counting is off", () => {
  for (const f of ["src/lib/analytics.ts", "src/app/layout.tsx"])
    assert.ok(!/https:\/\/[a-z0-9-]+\.goatcounter\.com/i.test(readFileSync(f, "utf8")), f);
});
