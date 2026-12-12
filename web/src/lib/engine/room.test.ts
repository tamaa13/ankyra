import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTRACT_ROOM, MAX_CONTRACT_PRICE, atMost, roomLimit } from "./room";

test("an immediate contract order may pay one cent above its quote's worst level, never past 99¢", () => {
  assert.equal(CONTRACT_ROOM, 0.01);
  assert.equal(roomLimit(0.2), 0.21);
  assert.equal(roomLimit(0.01), 0.02);
  // (prices read off the book carry float noise: 0.35000000000000003 is the 35¢ level)
  assert.equal(roomLimit(0.35000000000000003), 0.36);
  assert.equal(roomLimit(0.76), 0.77);
  // at the top of the range: no room past 99¢
  assert.equal(roomLimit(0.98), 0.99);
  assert.equal(roomLimit(0.99), MAX_CONTRACT_PRICE);
});

test("'at most' is every contract at the limit, in whole cents", () => {
  assert.equal(atMost(3, 0.78), 2.34);
  assert.equal(atMost(71, 0.31), 22.01);
  assert.equal(atMost(0, 0.5), 0);
});
