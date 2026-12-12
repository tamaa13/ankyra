// An immediate contract order (protection, or a contract bought on its own) may fill up to one cent a contract above the
// worst level its quote reaches, and never past 99¢. The market maker re-prices its books every
// tick (about 30 s; a book close to its expiry at the moment it is sent), so an order priced exactly at the quoted
// level is refused often: whenever its book moves a cent before the order lands (the program's fill-or-kill on
// protection and the app's guards refuse it rather than fill it short). Before the order the room is shown as "at most $X", every contract at the limit; the receipt says what was paid.

/** the room an order gets over its quote's worst level, per contract */
export const CONTRACT_ROOM = 0.01;
/** a contract pays $1: no order pays more than this for one */
export const MAX_CONTRACT_PRICE = 0.99;

/** the order's limit for a quote whose worst level is `worst` (dollars per contract, on the 1¢ grid) */
export function roomLimit(worst: number): number {
  return Math.min(MAX_CONTRACT_PRICE, Math.round((worst + CONTRACT_ROOM) * 100 + 1e-9) / 100);
}

/** the most `contracts` can cost at `limit`: every one at the limit, in whole cents */
export function atMost(contracts: number, limit: number): number {
  return Math.round(contracts * limit * 100 + 1e-9) / 100;
}
