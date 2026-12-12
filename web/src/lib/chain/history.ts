// An account's history, read back from the chain: every transaction that touched the margin
// account (the owner's own from any browser, Simple or Pro; the relay's on their behalf; the keeper's renewals, claims
// and liquidations) or the owner's USDC account (the faucet), decoded into plain facts about that account.
//   from the program's events (the transaction's logs): deposits, withdrawals, fills on either side, protected opens,
//     renewals and skipped renewals, liquidations, claims and settlements, resting orders placed and cancelled
//   from the program's instructions, for what no event says: auto-renew switched on (with its cap) or off, the
//     faucet's amount, the account's creation, and whether the owner asked for a cancel
// Pure: a transaction in, facts out. Tested against real devnet transactions (fixtures/history-logs.json).

import { utils } from "@anchor-lang/core";
import { decoded, programCoder, programEvents, type Decoded } from "./events";
import { PROGRAM_ID, USDC, key, num } from "./program";
import { settleEventOf } from "./settlements";

/** one of the program's instructions in a transaction: its accounts and its data (base58) */
export type RawIx = { program: string; accounts: string[]; data: string };
/** a transaction as the history keeps it before decoding */
export type ChainTx = { sig: string; slot: number; at: number; logs: readonly string[]; ixs: readonly RawIx[] };

export type Fact =
  | { k: "created" }
  | { k: "faucet"; amount: number }
  | { k: "deposit"; amount: number }
  | { k: "withdraw"; amount: number }
  /** a trade the account was part of. `buy`: the account's side. `maker`: its resting order was met by someone else */
  | { k: "fill"; market: string; buy: boolean; ticks: number; lots: number; fee: number; maker: boolean }
  | { k: "protected"; perp: string; outcome: string; lots: number; contracts: number }
  /** auto-renew set on a leg: the most one renewal may cost (0: off) */
  | { k: "autoroll"; market: string; cap: number }
  | { k: "rolled"; old: string; next: string; closed: number; opened: number; premium: number }
  | { k: "skipped"; old: string; next: string; reason: 1 | 2 | 3; est: number; cap: number }
  /** `lots`: the position closed, with its sign (positive: a long) */
  | { k: "liquidated"; asset: 0 | 1; lots: number; price: number }
  | { k: "claimed"; market: string; payout: number }
  | { k: "settled"; market: string; price: number; publishTime: number; expiry: number; yes: boolean; late: boolean }
  | { k: "placed"; market: string; id: string; buy: boolean; ticks: number; lots: number; expires: number }
  /** `byOwner`: the owner asked for it (cancel_order / cancel_all in the same transaction), not an expiry or a sweep */
  | { k: "cancelled"; market: string; id: string; left: number; byOwner: boolean };

const PROGRAM = PROGRAM_ID.toBase58();

/** the facts about one margin account (`account`, owned by `owner`) in one transaction, in the order they happened */
export function factsOf(tx: Pick<ChainTx, "logs" | "ixs">, account: string, owner: string): Fact[] {
  const out: Fact[] = [];

  // the instructions first: what the owner asked for in this transaction
  let cancelAsked = false;
  for (const ix of tx.ixs) {
    if (ix.program !== PROGRAM) continue;
    let ixn: Decoded | null = null;
    try {
      const dec = programCoder().instruction.decode(ix.data, "base58");
      ixn = dec && decoded(dec.name, dec.data);
    } catch {
      ixn = null;
    }
    if (!ixn) continue;
    const { name, get: d } = ixn;
    if (name === "inituser" && ix.accounts[2] === account) out.push({ k: "created" });
    else if (name === "faucet" && ix.accounts[0] === owner)
      out.push({ k: "faucet", amount: num(d("amountE6")) / USDC });
    else if (name === "setautoroll" && ix.accounts[1] === account)
      out.push({ k: "autoroll", market: ix.accounts[2], cap: num(d("maxPremiumE6")) / USDC });
    else if ((name === "cancelorder" || name === "cancelall") && ix.accounts.includes(account)) cancelAsked = true;
  }

  // then the program's events
  for (const e of programEvents(tx.logs)) {
    const d = e.get;
    const mine = (field: string) => key(d(field)) === account;
    switch (e.name) {
      case "deposited":
        if (mine("user")) out.push({ k: "deposit", amount: num(d("amountE6")) / USDC });
        break;
      case "withdrawn":
        if (mine("user")) out.push({ k: "withdraw", amount: num(d("amountE6")) / USDC });
        break;
      case "fill": {
        const taker = mine("taker");
        const maker = mine("maker");
        if (!taker && !maker) break;
        // (Fill.taker_side: 0 the taker bought, 1 it sold; a maker was on the other side)
        const takerBuys = num(d("takerSide")) === 0;
        out.push({
          k: "fill",
          market: key(d("market")),
          buy: taker ? takerBuys : !takerBuys,
          ticks: num(d("priceTicks")),
          lots: num(d("qtyLots")),
          fee: taker ? num(d("takerFeeE6")) / USDC : 0,
          maker: !taker,
        });
        break;
      }
      case "protectedopened":
        if (mine("user"))
          out.push({
            k: "protected",
            perp: key(d("perpMarket")),
            outcome: key(d("outcomeMarket")),
            lots: num(d("perpLots")),
            contracts: num(d("contracts")),
          });
        break;
      case "protectionrolled":
        if (mine("user"))
          out.push({
            k: "rolled",
            old: key(d("oldMarket")),
            next: key(d("newMarket")),
            closed: num(d("closedContracts")),
            opened: num(d("openedContracts")),
            premium: num(d("premiumE6")) / USDC,
          });
        break;
      case "rollskipped":
        if (mine("user")) {
          const r = num(d("reason"));
          out.push({
            k: "skipped",
            old: key(d("oldMarket")),
            next: key(d("newMarket")),
            reason: r === 2 ? 2 : r === 3 ? 3 : 1,
            est: num(d("estPremiumE6")) / USDC,
            cap: num(d("maxPremiumE6")) / USDC,
          });
        }
        break;
      case "liquidated":
        if (mine("user"))
          out.push({
            k: "liquidated",
            asset: num(d("asset")) === 1 ? 1 : 0,
            lots: num(d("lots")),
            price: num(d("priceE6")) / USDC,
          });
        break;
      case "claimed":
      case "settled": {
        const v = settleEventOf(e);
        if (v?.kind === "settled")
          out.push({
            k: "settled",
            market: v.market,
            price: v.price,
            publishTime: v.publishTime,
            expiry: v.expiry,
            yes: v.yes,
            late: v.late,
          });
        else if (v?.kind === "claimed" && v.user === account)
          out.push({ k: "claimed", market: v.market, payout: v.payout });
        break;
      }
      case "orderplaced":
        if (mine("user"))
          out.push({
            k: "placed",
            market: key(d("market")),
            id: String(num(d("orderId"))),
            buy: num(d("side")) === 0,
            ticks: num(d("priceTicks")),
            lots: num(d("qtyLots")),
            expires: num(d("expiresAt")),
          });
        break;
      case "ordercancelled":
        if (mine("user"))
          out.push({
            k: "cancelled",
            market: key(d("market")),
            id: String(num(d("orderId"))),
            left: num(d("remainingLots")),
            byOwner: cancelAsked,
          });
        break;
    }
  }
  return out;
}

/** a transaction response's program instructions, in the form the history keeps (and the fixtures hold) */
export function programIxs(
  keys: { get(i: number): { toBase58(): string } | undefined },
  ixs: readonly { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array }[],
): RawIx[] {
  const out: RawIx[] = [];
  for (const ix of ixs) {
    const program = keys.get(ix.programIdIndex)?.toBase58();
    if (program !== PROGRAM) continue;
    out.push({
      program,
      accounts: ix.accountKeyIndexes.map((i) => keys.get(i)?.toBase58() ?? ""),
      data: utils.bytes.bs58.encode(ix.data),
    });
  }
  return out;
}
