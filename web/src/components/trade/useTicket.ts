"use client";
// What an order ticket knows, whichever screen shows it (the Simple view, the Pro view): the quote for what is on
// the ticket, the protection in force, where the order would be liquidated with and without it, what it takes from
// the wallet, and the one action the button offers, with what stands in its way said plainly. The two views differ
// in what they let the reader set and how much of this they show; the order they send is the same.

import { useEffect, useMemo, useRef, useState } from "react";
import { client, summarize, useAccount, useVenue } from "@/lib/client";
import { watchNote, type TicketNote } from "@/lib/client/ticketNote";
import { plainCap, protectedCap, type Asset } from "@/lib/engine/params";
import type { Side, TicketInput } from "@/lib/engine/quote";
import { lev, size as fmtSize, usd } from "@/lib/format";
import { SIGN_IN_HINT, requestSignIn, useSession } from "@/lib/session";
import type { Level } from "./CandleChart";
import { useQuote } from "./useQuote";

export type TicketState = {
  asset: Asset;
  side: Side;
  /** the position's size in USDC */
  notional: number;
  leverage: number;
  /** the Protect switch */
  protect: boolean;
  /** a strike and a term the reader picked (null: the ticket's own choice) */
  strike: number | null;
  expiry: number | null;
};
/** `busy`: it is being done right now (the button shows the small candles beside its words, not an ellipsis) */
export type TicketAction = { label: string; onClick?: () => void; disabled?: boolean; hint?: string; busy?: boolean };

/** the order the button sends: what `client.open` takes */
export type TicketOrder = Parameters<typeof client.open>[0];

/**
 * `set`: how the action changes the ticket when what stands in the way is its size or its leverage.
 * `opts.send`: another way to send the order when the button is pressed (the Pro ticket's, which adds an expiry and
 * its own auto-renew ceiling); everything before the sending, and what the button says, stays the same.
 */
/**
 * `opts.leverages`: the leverages the screen offers (Simple's presets), so what the ticket offers instead is one of them;
 * `opts.canPick`: the reader can pick a strike by hand (Pro), and the ticket says so when it will not pick one itself.
 */
export function useTicket(
  t: TicketState,
  set: { notional(v: number): void; leverage(v: number): void },
  opts?: { send?: (o: TicketOrder) => Promise<{ text: string }>; leverages?: readonly number[]; canPick?: boolean },
) {
  const venue = useVenue();
  const session = useSession();
  const account = useAccount();
  const { asset, side, notional, leverage, protect, strike, expiry } = t;
  const plain = plainCap(venue.params[asset]);
  const cap = protectedCap(venue.params[asset]);
  const px = venue.price[asset] ?? 0;

  const [busy, setBusy] = useState(false);
  // set at the click itself, before React re-renders the disabled button: a double click cannot send twice
  const sending = useRef(false);
  const [note, setNote] = useState<TicketNote | null>(null);
  // (an order's note describes the position it opened: when that position is gone, closed or liquidated, so is the note)
  const holding = !!account.perps?.[asset];
  const sawHolding = useRef(false);
  useEffect(() => {
    const next = watchNote({ note, saw: sawHolding.current }, holding);
    sawHolding.current = next.saw;
    if (next.note !== note) setNote(next.note);
  }, [holding, note]);

  // (priced at once when the ticket changes, and refreshed off this thread as the venue moves: ./useQuote.ts)
  const ticket = useMemo<TicketInput>(
    () => ({ asset, side, notional, leverage, expiry, strike }),
    [asset, side, notional, leverage, expiry, strike],
  );
  const q = useQuote(ticket, account, venue);
  // the protection in force; when none is pre-selected (too dear), what the cheapest would take
  const w = q?.with ?? q?.best ?? null;

  const s = summarize(account, venue);
  const held = account.perps[asset];
  const opposite = !!held && (held.size > 0 ? "long" : "short") !== side;
  // protection that has nothing to do (no liquidation in range at this leverage) is not bought
  const buying = protect && !!q?.with && q.with.contracts > 0;
  // Protect is on, but no strike is worth pre-selecting and none was picked
  const tooDear = protect && !!q && !q.with && !!q.best;
  // strikes are listed but nobody is quoting them: protection cannot be bought right now, and nothing is shown as its price
  const dry = !!q?.dry;
  const col = q ? (buying && w ? w : q.without) : null;
  const need = q ? (buying ? q.need.with : q.need.without) : 0;
  const deposit = q ? (buying ? q.deposit.with : q.deposit.without) : 0;
  // what the reader pays, part by part, in whole cents: the ticket lists these and the order deposits `deposit`
  const pay = q ? (buying ? q.pay.with : q.pay.without) : null;

  const levels: Level[] = [];
  if (q?.without.liquidation != null)
    levels.push({ price: q.without.liquidation, label: "Liq. without", strong: !protect });
  if (w?.liquidation != null && w.contracts > 0)
    levels.push({ price: w.liquidation, label: "Liq. with protection", strong: protect });
  const band: [number, number] | null =
    q?.without.liquidation != null && w?.liquidation != null && w.contracts > 0
      ? [q.without.liquidation, w.liquidation]
      : null;

  const submit = async () => {
    if (!q || !col || sending.current) return;
    sending.current = true;
    setBusy(true);
    setNote(null);
    try {
      const order: TicketOrder = {
        asset,
        side,
        size: q.size,
        limit: q.perpLimit ?? q.price,
        deposit,
        protect: buying && w ? { market: w.market, contracts: w.contracts, limit: w.limit ?? 0.99 } : null,
      };
      const r = await (opts?.send ? opts.send(order) : client.open(order));
      setNote({ tone: "ok", text: `${r.text}.`, link: true });
    } catch (e) {
      setNote({ tone: "bad", text: e instanceof Error ? e.message : "The order did not go through." });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const drip = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await client.faucet();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  // The account already holds protection on the side that hurts, and with it this order needs no more margin than its
  // leverage posts: past the plain limit it is protected without buying more. (An order is still never sent
  // unprotected above the plain limit; here the protection is the account's own.)
  const holdsCover = account.legs.some(
    (l) => l.market.asset === asset && l.market.side === (side === "long" ? "below" : "above") && l.qty > 0,
  );
  const legsCover =
    !!q &&
    holdsCover &&
    leverage > plain + 1e-9 &&
    !buying &&
    q.without.allowed &&
    (q.without.margin <= 1e-9 || q.notional / q.without.margin >= leverage - 1e-9);

  // the one primary action, and what stands in its way (said plainly)
  let action: TicketAction;
  if (session.status !== "in")
    action = {
      label: "Sign in to trade",
      onClick: requestSignIn,
      disabled: session.status === "loading",
      hint: SIGN_IN_HINT,
    };
  else if (!px) action = { label: "Waiting for the price", disabled: true };
  else if (!q || !col) action = { label: "Enter an amount", disabled: true };
  else if (opposite)
    action = {
      label: `Close your ${held!.size > 0 ? "long" : "short"} first`,
      disabled: true,
      hint: `You have a ${asset} ${held!.size > 0 ? "long" : "short"} open. Close it before opening a ${side}.`,
    };
  else if (q.unfair && strike === null && !legsCover) {
    // Protection is needed at this leverage, and the only strikes that would make the order work cost more than
    // twice their value (the 1¢ tick). Never a silent overpay: say so, and offer the most leverage
    // that fairly priced protection allows.
    const most = opts?.leverages
      ? ([...opts.leverages].reverse().find((l) => l <= q.fairMaxLeverage + 1e-9) ?? plain)
      : q.fairMaxLeverage;
    const dear = q.best
      ? ` The strikes that would do cost ${q.best.markup < 10 ? q.best.markup.toFixed(1) : Math.round(q.best.markup)}× their value${opts?.canPick ? "; pick one by hand to buy it anyway" : ""}.`
      : "";
    action = {
      label: `Lower leverage to ${lev(most)}`,
      onClick: () => set.leverage(most),
      hint: `No fair protection for ${lev(leverage)} right now: ${lev(most)} is the most with protection.${dear}`,
    };
  } else if (!q.perpFillable) {
    const max = Math.floor(q.perpAvailable * q.price);
    action = {
      label: `Lower the size to ${usd(max)}`,
      onClick: () => set.notional(max),
      hint: `The book has ${fmtSize(asset, q.perpAvailable)} ${asset} on offer right now.`,
    };
  } else if (!col.allowed)
    action = {
      label: `Lower leverage to ${lev(col.maxLeverage)}`,
      onClick: () => set.leverage(Math.max(1, Math.floor(col.maxLeverage * 2) / 2)),
      hint: buying
        ? `This protection allows up to ${lev(col.maxLeverage)}. A strike closer to the price allows more.`
        : protect && dry
          ? `No protection is on offer right now, and without it the limit is ${lev(plain)}.`
          : `Without protection the limit is ${lev(plain)}.`,
    };
  else if (buying && w && !w.fillable) {
    const max = Math.floor((q.notional * w.available) / w.contracts);
    action = {
      label: `Lower the size to ${usd(max)}`,
      onClick: () => set.notional(max),
      hint: `The book has ${w.available} contracts at this strike; this position needs ${w.contracts}.`,
    };
  } else if (leverage > plain + 1e-9 && !buying && !legsCover)
    // Past the plain limit an order exists only with protection. An account with funds already free would pass the
    // program's margin check without it, and the ticket would then send the position alone while the screen showed
    // a leverage that is "with protection only": it does not send that.
    action = {
      label: `Choose a protection to trade above ${lev(plain)}`,
      disabled: true,
      hint: dry
        ? `No protection is on offer right now. Up to ${lev(plain)} the position can be opened without it.`
        : `Pick a strike under Protect, or lower the leverage to ${lev(plain)} or less.`,
    };
  else if (account.wallet < deposit - 1e-6)
    action = {
      label: busy ? "Sending test USDC" : "Get test USDC",
      busy,
      onClick: drip,
      disabled: busy,
      hint: `This order takes ${usd(deposit, true)} from your wallet. It holds ${usd(account.wallet, true)}. The faucet adds $1,000 of test USDC.`,
    };
  else
    action = {
      // (with Protect switched on and no protection in force, the button says what is sent: the position alone)
      label: busy
        ? "Opening"
        : buying
          ? `Open ${side} with protection`
          : legsCover
            ? `Open ${side}`
            : protect
              ? `Open ${side} without protection`
              : `Open ${side}`,
      busy,
      onClick: submit,
      disabled: busy,
      hint: buying
        ? "One signature opens the position and its protection together."
        : legsCover
          ? "The protection you already hold covers this leverage: nothing more is bought."
          : protect && dry
            ? "No protection is on offer right now, so this opens the position without it."
            : tooDear
              ? "This opens the position without protection."
              : protect && w
                ? "At this leverage the position is not liquidated within the engine's range, so there is nothing to protect."
                : undefined,
    };

  return {
    venue,
    account,
    session,
    summary: s,
    px,
    plain,
    cap,
    q,
    w,
    buying,
    legsCover,
    tooDear,
    dry,
    col,
    need,
    deposit,
    pay,
    levels,
    band,
    action,
    note,
    busy,
    held,
    opposite,
    hurt: side === "long" ? ("below" as const) : ("above" as const),
  };
}
