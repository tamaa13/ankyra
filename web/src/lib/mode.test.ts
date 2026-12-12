// Simple or Pro: what the head script says before the first paint.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { MODE_KEY, MODE_SCRIPT, isMode } from "./mode";

function head(stored: string | null, broken = false): string | undefined {
  const dataset: Record<string, string> = {};
  vm.runInNewContext(MODE_SCRIPT, {
    document: { documentElement: { dataset } },
    localStorage: {
      getItem: (k: string) => {
        if (broken) throw new Error("storage is not allowed");
        return k === MODE_KEY ? stored : null;
      },
    },
  });
  return dataset.mode;
}

test("a first visit is Simple; Pro is said on the document only when it was chosen", () => {
  assert.equal(head(null), undefined);
  assert.equal(head("simple"), undefined);
  assert.equal(head("pro"), "pro");
  assert.equal(head("expert"), undefined, "an unknown value is no choice");
  assert.equal(head("pro", true), undefined, "a browser that refuses storage: Simple, and nothing throws");
});

test("only the two modes are modes", () => {
  assert.equal(isMode("simple"), true);
  assert.equal(isMode("pro"), true);
  for (const v of ["", "Pro", null, undefined, 1]) assert.equal(isMode(v), false);
});
