// The History list, written from the facts read back from the chain (lib/chain/history.ts). The facts are replayed
// oldest first, so a line can say what a trade did to the position ("Opened a SOL long", "Closed the SOL long") and
// what a claim paid on what was held, as long as the history goes back to the account's creation (`complete`; if it
// does not, trades are told as bought and sold). One transaction is one line, with what came with it in the same
// line (the protection bought with a position, auto-renew set on it, the cash paid in), except a withdrawal, which is
// its own line. Pure: the reader in ./chain.ts fetches, this writes.

import type { Fact } from "@/lib/chain/history";
import { settledLine, type Terms } from "@/lib/chain/settlements";
import type { Skipped } from "@/lib/chain/events";
import type { Asset } from "@/lib/engine/params";
import { cents, clock, price, size, usd, when as whenEnds } from "@/lib/format";
import type { AccountEvent, EventKind } from "./types";
import { skippedLine } from "./view";

/** one transaction of the account's history, decoded */
export type HistTx = { sig: string; slot: number; at: number; facts: Fact[] };

export type HistoryCtx = {
  /** the perp markets, by address */
  perps: Readonly<Record<string, { asset: Asset; tick: number; lotsPerUnit: number }>>;
  /** USD per price tick of an outcome market */
  outcomeTick: number;
  /** an outcome market's terms, when known */
  terms(market: string): Terms | null;
  /** how an outcome market settled, when known */
  settled(market: string): { price: number; publishTime: number; expiry: number; late: boolean } | null;
  /** the history goes back to the account's creation */
  complete: boolean;
  /** now (ms), for how times are written: "13:00" today, "Thu 13:00" this week */
  now?: number;
};

export type HistoryOut = {
  /** newest first */
  events: AccountEvent[];
  /** the markets whose terms, or whose settlement, a line needed and did not have: worth looking up */
  want: { terms: string[]; settled: string[] };
  /** the latest skipped renewal of each leg not renewed since (the Portfolio shows it on the leg) */
  skips: Record<string, Skipped>;
};

type Group = { bought: number; sold: number; value: number; fee: number; maker: boolean };

export function historyLines(txs: readonly HistTx[], ctx: HistoryCtx): HistoryOut {
  const pos: Partial<Record<Asset, number>> = {};
  const held = new Map<string, number>();
  const protective = new Set<string>();
  /** the protection bought for each open position (and what it was renewed into): what a close leaves behind */
  const cover: Partial<Record<Asset, Set<string>>> = {};
  const orders = new Map<string, Extract<Fact, { k: "placed" }>>();
  const skips: Record<string, Skipped> = {};
  const skipSaid = new Set<string>();
  const wantTerms = new Set<string>();
  const wantSettled = new Set<string>();
  const out: AccountEvent[] = [];
  const money = (v: number) => usd(v, true);
  /** a contract's expiry: "13:00" if today, else "11 Dec 13:00", past or to come. Never a weekday alone: a week away
   *  it would read as today ("at Fri 15:00" written on a Friday for the next Friday) */
  const when = (ms: number) => whenEnds(ms, ctx.now);
  const termsOf = (m: string) => {
    const t = ctx.terms(m);
    if (!t) wantTerms.add(m);
    return t;
  };
  /** "SOL below 66.50 at Fri 15:00" */
  const name = (m: string) => {
    const t = termsOf(m);
    return t ? `${t.asset} ${t.side} ${price(t.asset, t.strike)} at ${when(t.expiry * 1000)}` : "a contract";
  };
  /** " if SOL is below 66.50 at Fri 15:00" (nothing when the terms are not known yet) */
  const cond = (m: string) => {
    const t = termsOf(m);
    return t ? ` if ${t.asset} is ${t.side} ${price(t.asset, t.strike)} at ${when(t.expiry * 1000)}` : "";
  };
  const perpOf = (a: Asset) => Object.values(ctx.perps).find((p) => p.asset === a);
  const side = (lots: number) => (lots > 0 ? "long" : "short");

  for (const tx of [...txs].sort((x, y) => x.slot - y.slot)) {
    const F = tx.facts;
    const lines: { kind: EventKind; text: string }[] = [];
    const sum = (k: "deposit" | "withdraw" | "faucet") => F.reduce((s, x) => (x.k === k ? s + x.amount : s), 0);

    for (const x of F)
      if (x.k === "faucet")
        lines.push({ kind: "faucet", text: `Received ${usd(x.amount)} test USDC from the faucet.` });

    // the trades in this transaction, by market
    const groups = new Map<string, Group>();
    for (const x of F) {
      if (x.k !== "fill") continue;
      const g = groups.get(x.market) ?? { bought: 0, sold: 0, value: 0, fee: 0, maker: true };
      if (x.buy) g.bought += x.lots;
      else g.sold += x.lots;
      g.value += x.ticks * x.lots;
      g.fee += x.fee;
      g.maker &&= x.maker;
      groups.set(x.market, g);
    }
    const prot = F.find((x): x is Extract<Fact, { k: "protected" }> => x.k === "protected");
    const rolls = F.filter((x): x is Extract<Fact, { k: "rolled" }> => x.k === "rolled");
    const inRoll = new Set(rolls.flatMap((r) => [r.old, r.next]));
    const autos = F.filter((x): x is Extract<Fact, { k: "autoroll" }> => x.k === "autoroll");
    const autoSaid = new Set<string>();
    const trade: string[] = [];
    let kind: EventKind | null = null;
    /** positions closed (or flipped) in this transaction, with the protection that had been bought for them */
    const closed: Set<string>[] = [];

    for (const [m, g] of groups) {
      const P = ctx.perps[m];
      if (!P) continue;
      const net = g.bought - g.sold;
      const lots = g.bought + g.sold;
      if (!lots) continue;
      const a = P.asset;
      const px = price(a, (g.value / lots) * P.tick);
      const sz = `${size(a, Math.abs(net || lots) / P.lotsPerUnit)} ${a}`;
      const before = pos[a] ?? 0;
      const after = before + net;
      pos[a] = after;
      if (ctx.complete && before !== 0 && Math.sign(after) !== Math.sign(before)) closed.push(cover[a] ?? new Set());
      if (before === 0 || Math.sign(after) !== Math.sign(before)) cover[a] = new Set();
      let s: string;
      if (!ctx.complete || !net) s = `${net >= 0 ? "Bought" : "Sold"} ${sz} at ${px}.`;
      else if (before === 0) s = `Opened a ${side(net)} of ${sz} at ${px}.`;
      else if (after === 0) s = `Closed the ${a} ${side(before)}: ${net > 0 ? "bought" : "sold"} ${sz} at ${px}.`;
      else if (Math.sign(after) === Math.sign(before))
        s =
          Math.abs(after) > Math.abs(before)
            ? `Added ${sz} to the ${a} ${side(before)} at ${px}.`
            : `Reduced the ${a} ${side(before)} by ${sz} at ${px}.`;
      else
        s = `Closed the ${a} ${side(before)} and opened a ${side(after)} of ${size(a, Math.abs(after) / P.lotsPerUnit)} ${a}, at ${px}.`;
      if (g.maker) s = `Your order on the book was filled: ${s.charAt(0).toLowerCase()}${s.slice(1)}`;
      if (g.fee >= 0.005) s += ` Fee ${money(g.fee)}.`;
      trade.push(s);
      kind = ctx.complete && after === 0 && before !== 0 ? "close" : "open";
    }

    if (prot) {
      protective.add(prot.outcome);
      const pa = ctx.perps[prot.perp]?.asset;
      if (pa) (cover[pa] ??= new Set()).add(prot.outcome);
      const g = groups.get(prot.outcome);
      const cost = g ? g.value * ctx.outcomeTick : 0;
      held.set(prot.outcome, (held.get(prot.outcome) ?? 0) + prot.contracts);
      let s = `With protection: ${prot.contracts} contracts that pay ${usd(prot.contracts)}${cond(prot.outcome)}${cost ? `, for ${money(cost)}` : ""}.`;
      const ar = autos.find((x) => x.market === prot.outcome);
      if (ar) {
        autoSaid.add(ar.market);
        s += ar.cap > 0 ? ` It renews by itself, up to ${money(ar.cap)} a renewal.` : " It does not renew.";
      }
      trade.push(s);
    }

    // contracts bought and sold on their own: on Markets, or protection sold back when its position closed
    for (const [m, g] of groups) {
      if (ctx.perps[m] || m === prot?.outcome || inRoll.has(m)) continue;
      const net = g.bought - g.sold;
      const lots = g.bought + g.sold;
      if (!lots) continue;
      const yes = (g.value / lots) * ctx.outcomeTick;
      const n = Math.abs(net || lots);
      const before = held.get(m) ?? 0;
      const after = before + net;
      held.set(m, after);
      let s: string;
      // (what one contract went for, and the whole: "for $18.00 ($0.90 each)")
      const paid = (each: number) => `for ${money(n * each)} (${cents(each)} each)`;
      if (!ctx.complete || !net) s = `${net >= 0 ? "Bought" : "Sold"} ${n} Yes on ${name(m)} ${paid(yes)}.`;
      else if (net > 0 && before >= 0) s = `Bought ${n} Yes on ${name(m)} ${paid(yes)}.`;
      else if (net < 0 && before > 0)
        s = protective.has(m)
          ? after > 0
            ? `Sold ${n} of ${before} protection contracts (${name(m)}) ${paid(yes)}; ${after} kept, under Contracts.`
            : `Sold its ${n} protection contracts (${name(m)}) back ${paid(yes)}.`
          : `Sold ${n} Yes on ${name(m)} ${paid(yes)}${after > 0 ? `; ${after} kept` : ""}.`;
      else if (net < 0) s = `Bought ${n} No on ${name(m)} ${paid(1 - yes)}.`;
      else s = `Sold ${n} No on ${name(m)} ${paid(1 - yes)}.`;
      if (g.maker) s = `Your order on the book was filled: ${s.charAt(0).toLowerCase()}${s.slice(1)}`;
      trade.push(s);
      kind ??= "predict";
    }

    // a close that leaves its protection in the account (nobody bought it back, or not all of it): it stays under
    // Contracts and still pays if the price ends past its strike. What a sale in this transaction kept is in its
    // own sentence above.
    for (const had of closed) {
      const kept = [...had].filter((m) => !groups.has(m) && (held.get(m) ?? 0) > 0);
      const n = kept.reduce((t, m) => t + (held.get(m) ?? 0), 0);
      if (n > 0)
        trade.push(
          `${n} protection contracts${kept.length === 1 && termsOf(kept[0]) ? ` (${name(kept[0])})` : ""} kept, under Contracts: nobody bought them back.`,
        );
    }

    // auto-renew switched on or off by itself, or with a close
    for (const ar of autos) {
      if (autoSaid.has(ar.market)) continue;
      const of = termsOf(ar.market) ? ` for ${name(ar.market)}` : "";
      const s = ar.cap > 0 ? `Auto-renew on${of}, up to ${money(ar.cap)} a renewal.` : `Auto-renew off${of}.`;
      if (trade.length) trade.push(s);
      else lines.push({ kind: "protect", text: s });
    }

    const deposit = sum("deposit");
    const withdraw = sum("withdraw");
    if (trade.length) {
      if (deposit > 0) trade.push(`${money(deposit)} paid in from your wallet.`);
      lines.push({ kind: kind ?? "open", text: trade.join(" ") });
    } else if (deposit > 0) lines.push({ kind: "deposit", text: `${money(deposit)} moved into your margin account.` });
    if (withdraw > 0) lines.push({ kind: "withdraw", text: `${money(withdraw)} returned to your wallet.` });

    for (const r of rolls) {
      held.set(r.old, (held.get(r.old) ?? 0) - r.closed);
      if (!held.get(r.old)) held.delete(r.old);
      held.set(r.next, (held.get(r.next) ?? 0) + r.opened);
      protective.add(r.next);
      for (const set of Object.values(cover))
        if (set?.has(r.old)) {
          set.delete(r.old);
          set.add(r.next);
        }
      delete skips[r.old];
      lines.push({
        kind: "rolled",
        text: `Protection renewed: ${r.opened} contracts of ${name(r.next)}, ${r.premium >= 0 ? `for ${money(r.premium)}` : `with ${money(-r.premium)} back`}.`,
      });
    }
    for (const x of F) {
      if (x.k === "skipped") {
        skips[x.old] = { reason: x.reason, est: x.est, cap: x.cap, at: tx.at * 1000 };
        // (the keeper tries again every tick: one line per leg and reason)
        const k = `${x.old}:${x.reason}`;
        if (!skipSaid.has(k)) {
          skipSaid.add(k);
          lines.push({
            kind: "skipped",
            text: skippedLine(skips[x.old], termsOf(x.old)?.expiry ?? tx.at, tx.at, money, clock),
          });
        }
      } else if (x.k === "liquidated") {
        const a: Asset = x.asset === 1 ? "BTC" : "SOL";
        const P = perpOf(a);
        pos[a] = (pos[a] ?? 0) - x.lots;
        lines.push({
          kind: "liquidated",
          text: `The ${a} ${side(x.lots)}${P ? ` of ${size(a, Math.abs(x.lots) / P.lotsPerUnit)} ${a}` : ""} was liquidated at ${price(a, x.price)}.`,
        });
      } else if (x.k === "claimed") {
        const st =
          F.find((y): y is Extract<Fact, { k: "settled" }> => y.k === "settled" && y.market === x.market) ??
          ctx.settled(x.market);
        if (!st) wantSettled.add(x.market);
        const h = held.get(x.market);
        const text = settledLine(
          {
            terms: termsOf(x.market),
            settle: st ? { price: st.price, lag: st.publishTime - st.expiry, late: st.late } : null,
            held: ctx.complete && h ? h : null,
            payout: x.payout,
          },
          { price, usd: money, when },
        );
        lines.push({ kind: x.payout > 0 ? "paid" : "expired", text });
        held.delete(x.market);
      } else if (x.k === "placed") {
        orders.set(x.id, x);
        lines.push({ kind: "open", text: `Placed an order to ${orderText(x)}.` });
      } else if (x.k === "cancelled" && x.byOwner) {
        const o = orders.get(x.id);
        lines.push({ kind: "close", text: o ? `Cancelled the order to ${orderText(o)}.` : "Cancelled an order." });
      }
    }
    lines.forEach((l, i) =>
      out.push({ id: `${tx.sig}:${i}`, at: tx.at * 1000, kind: l.kind, text: l.text, sig: tx.sig }),
    );
  }

  function orderText(o: Extract<Fact, { k: "placed" }>): string {
    const P = ctx.perps[o.market];
    const until = o.expires > 0 ? `, until ${clock(o.expires * 1000)}` : "";
    if (P)
      return `${o.buy ? "buy" : "sell"} ${size(P.asset, o.lots / P.lotsPerUnit)} ${P.asset} at ${price(P.asset, o.ticks * P.tick)}${until}`;
    return `${o.buy ? "buy" : "sell"} ${o.lots} Yes on ${name(o.market)} at ${cents(o.ticks * ctx.outcomeTick)}${until}`;
  }

  // newest first; the lines of one transaction keep their order
  const byTx = new Map<string, AccountEvent[]>();
  for (const e of out) byTx.set(e.sig!, [...(byTx.get(e.sig!) ?? []), e]);
  const events = [...byTx.values()].reverse().flat();
  return { events, want: { terms: [...wantTerms], settled: [...wantSettled] }, skips };
}
