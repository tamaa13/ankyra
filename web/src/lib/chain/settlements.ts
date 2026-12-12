// What became of a contract once its market settled, read from the chain's own history so that it is there whether
// or not this browser was open at the time, and after the keeper has closed the market account:
//   Claimed   in the transaction that paid the account out (it touches the account, so the account's history has it):
//             the market and what was paid
//   Settled   in the transaction that settled the market: the price, when that price was published, which side won,
//             and whether the program marked it late
// A closed market's terms (asset, side, strike) are in neither. But a market's address is derived from exactly those
// and its expiry, so they can be found again by trying the strikes near the price it settled on (recoverTerms).

import type { Asset } from "@/lib/engine/params";
import type { PublicKey } from "@solana/web3.js";
import { programEvents, type Decoded } from "./events";
import { PROGRAM_ID, SIDE, USDC, key, marketPda, num } from "./program";

export type SettleEvent =
  | { kind: "claimed"; market: string; user: string; payout: number }
  | {
      kind: "settled";
      market: string;
      price: number;
      publishTime: number;
      expiry: number;
      yes: boolean;
      late: boolean;
    };

/** a Claimed or Settled event as the page reads it; null for any other event */
export function settleEventOf(e: Decoded): SettleEvent | null {
  if (e.name === "claimed")
    return {
      kind: "claimed",
      market: key(e.get("market")),
      user: key(e.get("user")),
      payout: num(e.get("payoutE6")) / USDC,
    };
  if (e.name !== "settled") return null;
  return {
    kind: "settled",
    market: key(e.get("market")),
    price: num(e.get("priceE6")) / USDC,
    publishTime: num(e.get("publishTime")),
    expiry: num(e.get("expiryTs")),
    // (Market.outcome: 1 YES, 2 NO)
    yes: num(e.get("outcome")) === 1,
    late: Boolean(e.get("late")),
  };
}

/** the Claimed and Settled events in a transaction's logs */
export const settleEvents = (logs: readonly string[] | null | undefined): SettleEvent[] =>
  programEvents(logs).flatMap((e) => settleEventOf(e) ?? []);

export type Terms = { asset: Asset; side: "above" | "below"; strike: number; expiry: number };

/**
 * The strikes a market that settled on `price` may have had, nearest first. Strikes are listed on round steps (the
 * keeper's ladders: a quarter of a percent of the price rounded to 1, 2 or 5 of a power of ten; hourly ones coarser),
 * so every multiple of half the power of ten under that step, within 22% of the price, covers them.
 */
export function strikeCandidates(price: number): number[] {
  const unit = 10 ** Math.floor(Math.log10(price * 0.0025)) / 2;
  const lo = Math.ceil((price * 0.78) / unit);
  const hi = Math.floor((price * 1.22) / unit);
  const out: number[] = [];
  for (let k = lo; k <= hi; k += 1) out.push(Math.round(k * unit * 1e6) / 1e6);
  return out.sort((a, b) => Math.abs(a - price) - Math.abs(b - price));
}

/**
 * The terms of a market from its address, its expiry and the price it settled on. Tries the candidates a slice at a
 * time and lets the page breathe in between (each try is a hash and a curve check). null when none matches.
 */
export async function recoverTerms(
  market: string,
  expiry: number,
  price: number,
  pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0)),
  program: PublicKey = PROGRAM_ID,
): Promise<Terms | null> {
  // (the two assets trade three orders of magnitude apart: the price says which one it was)
  const asset: Asset = price < 5000 ? "SOL" : "BTC";
  const code = asset === "SOL" ? 0 : 1;
  let n = 0;
  for (const strike of strikeCandidates(price)) {
    for (const side of ["above", "below"] as const) {
      if (marketPda(code, SIDE[side], BigInt(Math.round(strike * 1e6)), BigInt(expiry), program).toBase58() === market)
        return { asset, side, strike, expiry };
    }
    n += 1;
    if (n % 48 === 0) await pause();
  }
  return null;
}

export type Settlement = {
  terms: Terms | null;
  /** the price it settled on, how many seconds after its time that price was published, and the program's late mark */
  settle: { price: number; lag: number; late: boolean } | null;
  /** what the account held: contracts, positive for Yes and negative for No (null when that is not known) */
  held: number | null;
  payout: number;
};

/** One line of history for a settled contract. Says only what is known. */
export function settledLine(
  s: Settlement,
  f: { price(asset: Asset, v: number): string; usd(v: number): string; when(ms: number): string },
): string {
  const name = s.terms
    ? `${s.terms.asset} ${s.terms.side} ${f.price(s.terms.asset, s.terms.strike)} at ${f.when(s.terms.expiry * 1000)}`
    : "a contract";
  const lag = s.settle ? Math.max(0, Math.round(s.settle.lag)) : 0;
  const on = s.settle
    ? ` It settled on ${s.terms ? f.price(s.terms.asset, s.settle.price) : s.settle.price}, a price published ${lag} s after its time${s.settle.late ? " (marked late: over 120 s)" : ""}.`
    : "";
  const held = s.held ? `You held ${Math.abs(s.held)} ${s.held > 0 ? "Yes" : "No"}: ` : "";
  const paid =
    s.payout > 0 ? `${held ? "paid" : "Paid"} ${f.usd(s.payout)}.` : `${held ? "nothing paid" : "Nothing paid"}.`;
  return `Settled: ${name}.${on} ${held}${paid}`;
}
