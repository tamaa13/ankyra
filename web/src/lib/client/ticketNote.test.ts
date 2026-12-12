// The ticket's note after an order goes with the position it describes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { watchNote, type NoteWatch } from "./ticketNote";

const opened = { tone: "ok" as const, text: "Position and protection opened.", link: true };

test("an order's note stays while its position has not shown yet, and while it is open", () => {
  let s: NoteWatch = { note: opened, saw: false };
  s = watchNote(s, false); // (the confirmation came before the account shows the position)
  assert.equal(s.note, opened);
  s = watchNote(s, true);
  assert.deepEqual(s, { note: opened, saw: true });
  s = watchNote(s, true);
  assert.equal(s.note, opened);
});

test("when the position it describes is closed (or liquidated), the note goes", () => {
  let s: NoteWatch = { note: opened, saw: false };
  s = watchNote(watchNote(s, true), false);
  assert.deepEqual(s, { note: null, saw: false });
});

test("a refusal's note is about the order, not a position: closing a position leaves it alone", () => {
  const refused = { tone: "bad" as const, text: "The order did not go through." };
  assert.equal(watchNote({ note: refused, saw: false }, false).note, refused);
  assert.equal(watchNote({ note: refused, saw: false }, true).note, refused);
});
