// How an expiry is named: never a weekday alone ("at Fri 15:00", written on a Friday for the next Friday, reads as today).
import assert from "node:assert/strict";
import { test } from "node:test";
import { decimalInput, utcClock, when } from "./format";

test("the landing's times are UTC and say so; another day carries its date", () => {
  const now = Date.UTC(2026, 11, 12, 7, 20);
  assert.equal(utcClock(Date.UTC(2026, 11, 12, 7, 14), now), "07:14 UTC");
  assert.equal(utcClock(Date.UTC(2026, 11, 25, 8, 0), now), "25 Dec 08:00 UTC");
  assert.equal(utcClock(Date.UTC(2027, 0, 1, 0, 5), now), "1 Jan 00:05 UTC");
});

test("an amount field keeps digits and the first decimal point only", () => {
  for (const [typed, kept] of [
    ["20", "20"],
    ["20.5", "20.5"],
    [".5", ".5"],
    ["1.2.3", "1.23"],
    ["-5", "5"],
    ["abc", ""],
    ["1e9", "19"],
    ["1,000.50", "1000.50"],
    ["  42 ", "42"],
    ["", ""],
  ])
    assert.equal(decimalInput(typed), kept, typed);
  // whatever is kept reads as a number, or is empty, or is the lone point of ".5" being typed
  for (const typed of ["1.2.3", "-5", "1e9", "..", "$12.34.5"]) {
    const kept = decimalInput(typed);
    assert.ok(kept === "." || !Number.isNaN(Number(kept)), typed);
  }
});

// (local times: the reader's own zone, whatever this machine's is)
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime();
const FRI = at(2026, 11, 4, 12); // Friday 4 Dec 2026, noon

test("an expiry later today is named by its time alone", () => {
  assert.equal(when(at(2026, 11, 4, 15), FRI), "15:00");
});

test("an expiry a week away, on the same weekday, is named by its date: never a weekday that reads as today", () => {
  const s = when(at(2026, 11, 11, 15), FRI);
  assert.equal(s, "11 Dec 15:00");
  assert.doesNotMatch(s, /Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
});

test("an expiry tomorrow, or in a few days, is named by its date too", () => {
  assert.equal(when(at(2026, 11, 5, 15), FRI), "5 Dec 15:00");
  assert.equal(when(at(2026, 11, 8, 8), FRI), "8 Dec 08:00");
});

test("a past expiry (a settled contract) is named by its date, or its time if it was today", () => {
  assert.equal(when(at(2026, 11, 3, 15), FRI), "3 Dec 15:00");
  assert.equal(when(at(2026, 11, 4, 8), FRI), "08:00");
});
