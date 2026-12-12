// A newly listed set shows on Markets without a reload, within a minute or two of the keeper listing it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { scanOnFocus, untilListingScan } from "./listing";

const at = (hhmmss: string) => Date.parse(`2026-12-04T${hhmmss}Z`);
const s = (ms: number) => ms / 1000;

test("the list is read again 45 s and 90 s past each hour", () => {
  assert.equal(s(untilListingScan(at("06:00:00"))), 45);
  assert.equal(s(untilListingScan(at("06:00:44"))), 1);
  // (at 45 s past: that read is now; the next is at 90 s)
  assert.equal(s(untilListingScan(at("06:00:45"))), 45);
  assert.equal(s(untilListingScan(at("06:01:29"))), 1);
});

test("after 90 s past, the next read is 45 s past the next hour", () => {
  assert.equal(s(untilListingScan(at("06:01:30"))), 3600 - 90 + 45);
  assert.equal(s(untilListingScan(at("06:30:00"))), 1800 + 45);
  assert.equal(s(untilListingScan(at("06:59:59"))), 46);
});

test("the 06:00 set the keeper listed at 06:00:52 shows by 06:01:30, not at the next five-minute scan", () => {
  const listed = at("06:00:52");
  const first = at("06:00:00") + untilListingScan(at("06:00:00"));
  const second = first + untilListingScan(first);
  assert.ok(first < listed, "45 s past: before the keeper's listing");
  assert.ok(second >= listed && second - listed < 60_000, "90 s past: under a minute after it");
});

test("a window back in focus reads the list again when it is over a minute old", () => {
  assert.equal(scanOnFocus(at("06:00:00"), at("06:00:59")), false);
  assert.equal(scanOnFocus(at("06:00:00"), at("06:01:01")), true);
});
