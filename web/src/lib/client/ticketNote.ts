// The note an order leaves on its ticket ("Position and protection opened.") describes the position that order opened.
// Once that position is gone (closed, liquidated), the note goes too: it must not stay on under "SOL long closed,
// and its protection sold back."

export type TicketNote = { tone: "ok" | "bad"; text: string; link?: boolean };
/** the note, and whether the position it describes has been seen in the account since */
export type NoteWatch = { note: TicketNote | null; saw: boolean };

/**
 * The note as the account now holds (`held`) or no longer holds a position on the ticket's asset. An order's note stays
 * until its position has been seen (the order's own confirmation may come before the account shows it), then goes when
 * the position is gone. A refusal's note ("bad") is about the order, not a position: it is left alone.
 */
export function watchNote(s: NoteWatch, held: boolean): NoteWatch {
  if (!s.note || s.note.tone !== "ok") return s.saw ? { note: s.note, saw: false } : s;
  if (held) return s.saw ? s : { note: s.note, saw: true };
  return s.saw ? { note: null, saw: false } : s;
}
