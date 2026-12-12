// A contract bought on its own (the Markets page) is an immediate (IOC) order: the program fills what the book offers
// at the order's price and no more, and the market maker re-prices its books every few seconds. A No order
// that landed as its book was re-priced filled nothing, while the page said "Done: Order filled"; the deposit sent
// with it sat in the margin account and there was no contract. (A protected order is all or nothing on chain; a
// plain purchase stays an ordinary IOC by design.) So, in lib/client/chain.ts buyOutcome:
//   - with no position in that market before, the order ends with a set_auto_roll on it, which the program refuses for
//     a leg the account does not hold (as for protection, ./protectFill.ts): an order that filled nothing is undone
//     whole, deposit included. Not when a position is held: buying the other side may close it to zero, legitimately;
//   - the order may fill a cent a contract above the quote (lib/engine/room), so the receipt
//     says what was actually paid, read back from the order's own transaction.

/** an order that filled nothing, undone whole by the guard */
export const NOTHING_BOUGHT =
  "Nothing was bought: the offer moved before the order landed. Nothing changed. Try again.";

/** an order that filled nothing beside a position already held (no guard): what happened to the money sent with it */
export function nothingBought(deposit: number, usd: (v: number) => string): string {
  return deposit > 0
    ? `Nothing was bought: the offer moved before the order landed. The ${usd(deposit)} sent with it is in your margin account. Try again.`
    : NOTHING_BOUGHT;
}

/** what the order filled, read back from its transaction: contracts, and dollars paid for them; null: not read back */
export type Filled = { contracts: number; paid: number } | null;

/** the receipt: what filled and what it cost, each contract at the price actually paid. Not read back: the order is
 *  described as sent (the account, read again, shows what it holds) */
export function boughtText(
  asked: number,
  pick: "yes" | "no",
  filled: Filled,
  money: (v: number) => string,
  cents: (v: number) => string,
): string {
  if (filled === null) return "Order filled";
  const what = `${pick === "yes" ? "Yes" : "No"} at ${cents(filled.paid / filled.contracts)} each, ${money(filled.paid)}`;
  return filled.contracts >= asked
    ? `Bought ${filled.contracts} ${what}`
    : `Bought ${filled.contracts} of the ${asked} ${what}: the rest were no longer offered when the order landed`;
}
