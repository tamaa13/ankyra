// A protected order is all or nothing: the program fills the protection in full or refuses the whole order
// (place_protected and place_protected_with_expiry are fill-or-kill: ProtectionNotFilled). An IOC protection alone
// could fill nothing while the perp opened, whenever the margin check passed without it, for example when an order
// landed as the market maker re-quoted. The web keeps a guard as well (defense in depth), used by both tickets (lib/client/chain.ts open,
// components/pro/lib/proChain.ts placeMarket):
//   guardRoll        a protected order always ends with a set_auto_roll on the protection's market: the order's own
//                    plan (rollPlan), or the ceiling the leg already has, so it changes nothing else. The program
//                    refuses it when the account holds nothing there.
//   PROTECTION_REFUSALS  either refusal, in plain words.

/** the ceiling the guard sets: the order's plan (null: leave the leg as it is), else the leg's own (0 when none) */
export function guardRoll(planned: number | null, heldRoll: number | null | undefined): number {
  return planned ?? Math.max(0, heldRoll ?? 0);
}

/** what a protection that could not be filled means to the person who sent it, in plain words */
export const PROTECTION_NOT_FILLED = "Protection could not be filled at this price. Nothing was opened. Try again.";

/** a protected order's refusals, by the program's error name: its own fill-or-kill, and the app's guard */
export const PROTECTION_REFUSALS: Record<string, string> = {
  ProtectionNotFilled: PROTECTION_NOT_FILLED,
  RollNotAllowed: PROTECTION_NOT_FILLED,
};

/** the protection's part of a receipt: the contracts and what was actually paid for them (the order may fill a cent a
 *  contract above its quote: lib/engine/room); null when the transaction was not read back */
export function protectionPaid(
  filled: { contracts: number; paid: number } | null,
  money: (v: number) => string,
  cents: (v: number) => string,
): string | null {
  if (!filled || !(filled.contracts > 0)) return null;
  return `${filled.contracts} protection contracts at ${cents(filled.paid / filled.contracts)} each, ${money(filled.paid)}`;
}
