// When an order that buys protection also sets that protection's auto-renew, and to what ceiling (the most one
// renewal may cost: engine/params rollCeiling of what the leg cost).
//   a leg new to the account             opted in
//   a leg left over from a closed        opted in again: closing switched its renewal off (nothing was left to
//   position, taken up by a new one      protect), and the ticket says a protected position renews by itself
//   a leg that already renews, added to  kept on, its ceiling raised to cover the larger leg
//   a leg its owner switched off while   left off: that was a choice, and adding to the position does not undo it
//   the position was open
// Found on devnet: close, then reopen at the same strike and term, and the new position's
// protection did not renew although the ticket said it would.
import { rollCeiling } from "@/lib/engine/params";

/**
 * `held`: the account's leg in that market before the order (what it cost, its ceiling; 0 = renewal off), or null.
 * `hadPosition`: the account had a perp position in that asset before the order. `adding`: what the order pays for
 * the new contracts. Returns the ceiling to set, or null to send no instruction.
 */
export function rollPlan(v: {
  held: { cost: number; roll: number } | null;
  hadPosition: boolean;
  adding: number;
}): number | null {
  const wanted = rollCeiling((v.held?.cost ?? 0) + v.adding);
  if (!v.held) return wanted;
  if (v.held.roll <= 0) return v.hadPosition ? null : wanted;
  return wanted > v.held.roll + 0.005 ? wanted : null;
}
