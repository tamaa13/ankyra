// The one rounding rule for money that moves between the wallet and the margin account (the deposit
// was a cent off "You pay now", +1¢ on one build and −1¢ on the next). Every part the ticket lists is rounded up to the
// cent, the total is the sum of those cents, and the deposit is that total less what is already free in the account
// (rounded down to the cent). The ticket shows these numbers and the transaction builders send them, so what the
// reader is told and what leaves the wallet are the same cents. Shared by lib/engine/quote, lib/client/chain (Simple's
// orders) and components/pro (Pro's).

/** up to the cent. (Float noise below a millionth of a cent is not a cent: 135.85000000000002 is $135.85.) */
export const upCents = (x: number) => Math.max(0, Math.ceil(x * 100 - 1e-6)) / 100;
/** down to the cent, with the same tolerance */
export const downCents = (x: number) => Math.floor(x * 100 + 1e-6) / 100;
/** the sum of amounts that are whole cents, as whole cents (no float drift) */
export const sumCents = (...xs: number[]) => xs.reduce((t, x) => t + Math.round(x * 100), 0) / 100;

/** what the reader pays for an order, part by part, each a whole number of cents */
export type Pay = {
  /** the margin posted for the position */
  margin: number;
  /** the protection's price (0 without) */
  protection: number;
  /** the fee, the spread and the buffer that stays in the account */
  costs: number;
  /** margin + protection + costs */
  total: number;
  /** of the total, what is already free in the margin account */
  fromAccount: number;
  /** of the total, what the order moves from the wallet: what the transaction deposits */
  deposit: number;
};

/**
 * `posted` margin, `cost` of the protection, `costs` (fee, spread, buffer), `free` in the margin account before the
 * order, and `cashFloor`: the least the deposit may be (what leaves the account in cash, less its collateral, since
 * the program keeps the account's cash at zero or above).
 */
export function payOf(v: { posted: number; cost: number; costs: number; free: number; cashFloor: number }): Pay {
  const margin = upCents(v.posted);
  const protection = upCents(v.cost);
  const costs = upCents(v.costs);
  const total = sumCents(margin, protection, costs);
  const deposit = Math.max(0, sumCents(total, -downCents(Math.max(0, v.free))), upCents(v.cashFloor));
  return { margin, protection, costs, total, fromAccount: Math.max(0, sumCents(total, -deposit)), deposit };
}
