"use client";
// The Pro ticket. Market orders are the Simple ticket's own (components/trade/useTicket: the quote, refreshed off the
// page's thread, the protection in force, the deposit, and the one action with what stands in its way),
// so the two screens can't drift. Pro sends the order its own way: one signature, place_protected + set_auto_roll with
// the cap the reader set; with an expiry, protection then perp as place_orders_with_expiry in one transaction; and it
// reports what the transaction's own events say filled. Limit orders
// rest on the book and are backed by cash at the program's resting rate (lib/math.ts limitTicket): protection does not
// lower what a resting order needs, so it is offered on market orders only, and the ticket says so.

import { useEffect, useMemo, useRef, useState } from "react";
import { SideSwitch } from "@/components/trade/SideSwitch";
import { useTicket, type TicketOrder } from "@/components/trade/useTicket";
import { Button, Choices, Label, Segmented, Switch } from "@/components/ui";
import { CandleLoader, Skel } from "@/components/ui/Loading";
import { CLIENT_MODE, client, summarize, useAccount, useVenue } from "@/lib/client";
import { rollPlan } from "@/lib/client/rollPlan";
import { cx } from "@/lib/cx";
import { BUFFER, plainCap, protectedCap, rollCeiling, type Asset } from "@/lib/engine/params";
import { cents, decimalInput, lev, pct, price as fmtPrice, size as fmtSize, usd, when, left } from "@/lib/format";
import { protectionPaid } from "@/lib/client/protectFill";
/** what an expiry is called next to its date (two weekly ones are listed: the date and the time left tell them apart) */
const TERM_NAME: Record<string, string> = {
  "protect-daily": "Daily",
  "protect-weekly": "Weekly",
  "demo-10m": "10 min",
};
import { requestSignIn, SIGN_IN_HINT, useSession } from "@/lib/session";
import {
  expiresAt,
  limitTicket,
  onTick,
  reduceOnlySize,
  restingRate,
  sizeOf,
  band,
  type ExpiryChoice,
  type ProSide,
  type Unit,
} from "./lib/math";
import { pro, usePro } from "./lib/usePro";
import { AUTO_RENEW_WHY, autoRenewable, costPerDayMeans, FAIR_MULTIPLE, fairlyPriced } from "@/lib/engine/quote";

type Kind = "market" | "limit";
const NOTHING = "Nothing filled: the book moved before the block. Nothing changed.";
const EXPIRY: { value: ExpiryChoice; label: string }[] = [
  { value: "none", label: "None" },
  { value: "1m", label: "1 min" },
  { value: "5m", label: "5 min" },
  { value: "1h", label: "1 h" },
  { value: "1d", label: "1 day" },
];

export function ProTicket({
  asset,
  pickedPrice,
}: {
  asset: Asset;
  /** a price clicked on the book, with a counter so the same price can be picked twice */ pickedPrice: {
    price: number;
    n: number;
  } | null;
}) {
  const venue = useVenue();
  const account = useAccount();
  const session = useSession();
  const ps = usePro();
  const devnet = CLIENT_MODE === "devnet";
  const P = venue.params[asset];
  const plain = plainCap(P);
  const cap = protectedCap(P);
  const px = venue.price[asset] ?? 0;
  const tick = ps.units[asset]?.tick ?? (asset === "SOL" ? 0.001 : 0.1);

  const [side, setSide] = useState<ProSide>("long");
  const [kind, setKind] = useState<Kind>("market");
  const [unit, setUnit] = useState<Unit>("usdc");
  const [amount, setAmount] = useState("500");
  const [limitPrice, setLimitPrice] = useState("");
  const [leverage, setLeverage] = useState(Math.min(5, plain));
  const [reduceOnly, setReduceOnly] = useState(false);
  const [postOnly, setPostOnly] = useState(true);
  const [expiry, setExpiry] = useState<ExpiryChoice>("none");
  const [protect, setProtect] = useState(false);
  const [term, setTerm] = useState<number | null>(null);
  const [strike, setStrike] = useState<number | null>(null);
  const [auto, setAuto] = useState(true);
  const [autoCap, setAutoCap] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string; sig?: string } | null>(null);

  // a price clicked on the book: a limit order at it
  useEffect(() => {
    if (!pickedPrice) return;
    setKind("limit");
    setLimitPrice(String(pickedPrice.price));
  }, [pickedPrice]);
  // past the plain limit the order exists only with protection: switch it on
  useEffect(() => {
    if (kind === "market" && !reduceOnly && leverage > plain + 1e-9 && !protect) setProtect(true);
  }, [kind, reduceOnly, leverage, plain, protect]);

  const s = summarize(account, venue);
  const held = account.perps[asset];
  const size = sizeOf(Number(amount) || 0, unit, px);
  const notional = size * px;

  // ── market: the shared ticket (priced only while the ticket is a market order that can grow the position) ──────────
  const marketOn = kind === "market" && !reduceOnly;
  const tk = useTicket(
    { asset, side, notional: marketOn ? notional : 0, leverage, protect, strike, expiry: term },
    {
      notional: (v) => {
        setUnit("usdc");
        setAmount(String(v));
      },
      leverage: setLeverage,
    },
    // (pressing "Open …" sends it Pro's way: sendMarket below, called at the click, after this render has run)
    pro ? { send: (o) => sendMarket(o), canPick: true } : { canPick: true },
  );
  const q = marketOn ? tk.q : null;
  // the protection picked (a strike too dear to pre-select is not shown as picked)
  const w = q?.with ?? null;
  const buying = marketOn && tk.buying;
  const marketDeposit = q ? tk.deposit : 0;
  // Auto-renew follows the Simple ticket's rule (lib/client/rollPlan): a new leg, or one left from a closed position,
  // is opted in; one that renews gets a ceiling that covers the larger leg; one its owner switched off while the
  // position is open stays off. A ceiling typed here is the reader's own choice, and it is set as typed.
  const heldLeg = buying && w ? account.legs.find((l) => l.market.id === w.market.id) : undefined;
  const heldRoll = heldLeg?.roll ?? 0;
  const adding = buying && w ? w.contracts * (w.limit ?? 0.99) : 0;
  const plan =
    buying && w
      ? rollPlan({ held: heldLeg ? { cost: heldLeg.cost, roll: heldRoll } : null, hadPosition: !!held, adding })
      : null;
  const capDefault = plan ?? (heldRoll > 0 ? heldRoll : rollCeiling((heldLeg?.cost ?? 0) + adding));
  const capValue = autoCap === null ? capDefault : Math.max(0, Number(autoCap) || 0);
  const keptOff = !!heldLeg && heldRoll <= 0 && !!held && autoCap === null;
  /** the ceiling this order sets (null: no instruction) */
  // (a sub-day contract is never renewed: no instruction, and the ticket says why)
  const renewable = !!w && autoRenewable(w.market.series);
  const rollToSet =
    !buying || !auto || !renewable
      ? null
      : autoCap !== null
        ? Math.abs(capValue - heldRoll) > 0.005
          ? capValue
          : null
        : plan;

  // ── reduce-only ──────────────────────────────────────────────────────────────────────────────────────────────────
  const ro = reduceOnly && kind === "market" ? reduceOnlySize(held?.size ?? 0, side, size) : null;
  const roLimit = useMemo(() => {
    if (!ro || !ro.size || !px) return 0;
    const book = venue.perpBook(asset);
    const levels = side === "long" ? book.asks : book.bids;
    const [lo, hi] = band(px, P);
    // An immediate close may take the whole resting side, never past the program's band: the book can move between
    // this screen and the block (the market maker re-quotes every minute), and a close must not miss it.
    const far = levels.at(-1)?.price ?? (side === "long" ? hi : lo);
    return side === "long" ? Math.min(Math.max(far, px), hi) : Math.max(Math.min(far, px), lo);
  }, [ro, px, venue, asset, side, P]);

  // ── limit ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const lp = onTick(Number(limitPrice) || 0, tick, side);
  const restingBacking = ps.orders
    .filter((o) => o.kind === "perp")
    .reduce((t, o) => t + o.size * (venue.price[o.asset] ?? o.price) * restingRate(venue.params[o.asset]), 0);
  // (the account summary does not know the account's resting orders; the program charges them in both checks: the
  //  cash they must be backed by, and the initial margin of their worst side. Both come off what is free.)
  const freeCash = Math.max(0, Math.min(s.free - restingBacking, account.collateral - restingBacking));
  const lt =
    kind === "limit" && px
      ? limitTicket({
          side,
          size,
          price: lp,
          postOnly,
          oracle: px,
          book: venue.perpBook(asset),
          params: P,
          takerFee: venue.fees.taker,
          freeCash,
          buffer: BUFFER,
        })
      : null;

  const nowSec = Math.floor(Date.now() / 1000);
  const deposit = kind === "limit" ? (lt?.deposit ?? 0) : ro ? 0 : marketDeposit;

  const done = (sig: string, text: string) =>
    setNote({ tone: "ok", text, sig: sig.startsWith("mock") ? undefined : sig });
  const lotsPer = ps.units[asset]?.lotsPerUnit ?? (asset === "SOL" ? 1000 : 10000);
  /** what an order did, in words, from its own transaction's events (null: nothing filled, and the note says so) */
  const said = (
    o: {
      sig: string;
      filledLots: number;
      restedLots: number;
      value: number;
      protection?: { contracts: number; paid: number } | null;
    },
    verb: string,
  ): string | null => {
    const filled = o.filledLots / lotsPer;
    const rested = o.restedLots / lotsPer;
    if (!filled && !rested) {
      setNote({ tone: "bad", text: NOTHING, sig: o.sig });
      return null;
    }
    const parts = [];
    if (filled)
      parts.push(`${verb} ${fmtSize(asset, filled)} ${asset} at ${fmtPrice(asset, o.value / filled)} on average`);
    if (rested) parts.push(`${fmtSize(asset, rested)} ${asset} resting`);
    // (what the protection actually cost: it may fill a cent a contract above its quote)
    const prot = protectionPaid(o.protection ?? null, (v) => usd(v, true), cents);
    if (prot) parts.push(prot);
    const text = parts.join("; ");
    done(o.sig, text + ".");
    return text;
  };
  /** an immediate order's limit: the book's level it was priced at, with 0.3% of room, never past the band */
  const slip = (limit: number) => {
    const [lo, hi] = band(px, P);
    return side === "long" ? Math.min(limit * 1.003, hi) : Math.max(limit * 0.997, lo);
  };
  const run = async (f: () => Promise<void>) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setNote({ tone: "bad", text: e instanceof Error ? e.message : "The order did not go through." });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  /** the market order, sent Pro's way (useTicket's `send`): its expiry, the auto-renew set above, its fills read back */
  const sendMarket = async (o: TicketOrder): Promise<{ text: string }> => {
    setNote(null);
    try {
      const r = await pro!.placeMarket({
        asset,
        side,
        size: o.size,
        limit: slip(o.limit),
        reduceOnly: false,
        deposit: o.deposit,
        protect: o.protect,
        autoRoll: rollToSet,
        expiresAt: expiresAt(expiry, Math.floor(Date.now() / 1000)),
      });
      const text = said(
        r,
        o.protect
          ? `${side === "long" ? "Bought" : "Sold"} (with protection, one signature)`
          : side === "long"
            ? "Bought"
            : "Sold",
      );
      if (text === null) throw new Error(NOTHING);
      return { text };
    } catch (e) {
      if (!(e instanceof Error && e.message === NOTHING))
        setNote({ tone: "bad", text: e instanceof Error ? e.message : "The order did not go through." });
      throw e;
    }
  };
  const submit = () =>
    run(async () => {
      const exp = expiresAt(expiry, Math.floor(Date.now() / 1000));
      if (kind === "limit" && lt) {
        if (!pro) throw new Error("Resting orders need the devnet build.");
        const o = await pro.placeLimit({ asset, side, size, price: lp, postOnly, expiresAt: exp, deposit: lt.deposit });
        if (o.restedLots && !o.filledLots)
          done(
            o.sig,
            `${postOnly ? "Post-only" : "Limit"} ${side === "long" ? "bid" : "ask"} for ${fmtSize(asset, o.restedLots / lotsPer)} ${asset} at ${fmtPrice(asset, lp)} resting${exp ? `, expiring ${when(exp * 1000)}` : ""}.`,
          );
        else said(o, side === "long" ? "Bought" : "Sold");
      } else if (ro) {
        if (pro) {
          const o = await pro.placeMarket({
            asset,
            side,
            size: ro.size,
            limit: roLimit,
            reduceOnly: true,
            deposit: 0,
            protect: null,
            autoRoll: null,
            expiresAt: exp,
          });
          said(o, `Reduced the ${held!.size > 0 ? "long" : "short"} by`);
        } else {
          const r = await client.close(asset);
          done(r.sig, r.text);
        }
      }
    });

  // ── the one action, and what stands in its way ───────────────────────────────────────────────────────────────────
  let action: { label: string; onClick?: () => void; disabled?: boolean; hint?: string; busy?: boolean };
  if (session.status !== "in")
    action = {
      label: "Sign in to trade",
      onClick: requestSignIn,
      disabled: session.status === "loading",
      hint: SIGN_IN_HINT,
    };
  else if (!px) action = { label: "Waiting for the price", disabled: true };
  else if (kind === "limit") {
    if (!devnet)
      action = {
        label: "Resting orders need devnet",
        disabled: true,
        hint: "This build simulates the venue; limit orders rest on the program's book on devnet.",
      };
    else if (!lt || lt.reason)
      action = {
        label: lt?.reason?.startsWith("Enter") ? lt.reason.replace(/\.$/, "") : "Check the order",
        disabled: true,
        hint: lt?.reason ?? undefined,
      };
    else if (account.wallet < lt.deposit - 1e-6)
      action = {
        label: "Get test USDC",
        onClick: () => run(async () => void (await client.faucet())),
        hint: `This order takes ${usd(lt.deposit, true)} from your wallet.`,
      };
    else
      action = {
        label: busy ? "Placing" : `Place ${postOnly ? "post-only " : ""}${side === "long" ? "bid" : "ask"}`,
        busy,
        onClick: submit,
        disabled: busy,
        hint: "A resting order is backed by cash at the program's resting rate. Protection does not lower it; protect the position once it fills.",
      };
  } else if (ro) {
    if (ro.reason) action = { label: "Reduce-only", disabled: true, hint: ro.reason };
    else if (!ro.size) action = { label: "Enter a size", disabled: true };
    else
      action = {
        label: busy ? "Reducing" : `Reduce by ${fmtSize(asset, ro.size)} ${asset}`,
        busy,
        onClick: submit,
        disabled: busy,
        hint: "An immediate order that can only shrink the position.",
      };
  } else action = tk.action; // the shared ticket's, every state of it; its "Open …" sends through sendMarket

  // (the simulated build sends market orders through the shared ticket's client.open, whose note is the ticket's own)
  const shown: { tone: "ok" | "bad"; text: string; sig?: string } | null =
    note ?? (!pro && tk.note ? { tone: tk.note.tone, text: tk.note.text } : null);

  // a figure not known yet (the price or the account not read) is a bar; "—" only means there is none
  const wait = !px || !!account.loading;
  let wave = 0;
  const fig = (v: React.ReactNode | null, w = "6ch") =>
    v !== null && v !== undefined ? v : wait ? <Skel w={w} wave={wave++} /> : "—";
  const row = (k: string, v: React.ReactNode, strong = false) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-[14px]">
      <span className="text-fg-2">{k}</span>
      <span className={cx("tabular text-right", strong ? "font-medium text-fg" : "text-fg")}>{v}</span>
    </div>
  );

  return (
    <div className="grid gap-4">
      <SideSwitch value={side} onChange={setSide} />
      <Segmented
        label="Order type"
        value={kind}
        onChange={setKind}
        options={[
          { value: "market", label: "Market" },
          { value: "limit", label: "Limit" },
        ]}
      />

      {kind === "limit" && (
        <label className="grid gap-1.5">
          <Label>Limit price</Label>
          <span className="flex h-11 items-center border border-rule-strong px-3 focus-within:border-fg">
            <input
              inputMode="decimal"
              value={limitPrice}
              placeholder={px ? fmtPrice(asset, px) : ""}
              onChange={(e) => setLimitPrice(decimalInput(e.target.value))}
              className="tabular w-full bg-transparent text-[15px] outline-none"
              aria-label="Limit price"
            />
            <span className="label text-fg-3">USD</span>
          </span>
        </label>
      )}

      <label className="grid gap-1.5">
        <span className="flex items-baseline justify-between">
          <Label>Size</Label>
          <span className="tabular text-[13px] text-fg-3">
            {size > 0 ? (
              unit === "usdc" ? (
                `${fmtSize(asset, size)} ${asset}`
              ) : (
                usd(notional, false)
              )
            ) : !px && Number(amount) > 0 ? (
              <Skel w="8ch" />
            ) : (
              "\u00a0"
            )}
          </span>
        </span>
        <span className="flex h-11 items-center border border-rule-strong px-3 focus-within:border-fg">
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(decimalInput(e.target.value))}
            className="tabular w-full bg-transparent text-[15px] outline-none"
            aria-label="Size"
          />
          <button
            type="button"
            onClick={() => setUnit(unit === "usdc" ? "asset" : "usdc")}
            className="label shrink-0 text-fg-2 hover:text-fg"
            title="Enter the size in the other unit"
          >
            {unit === "usdc" ? "USDC" : asset} ⇄
          </button>
        </span>
      </label>

      {kind === "market" && !reduceOnly && (
        <div className="grid gap-1.5">
          <span className="flex items-baseline justify-between">
            <Label>Leverage</Label>
            <span className="tabular text-[15px] font-medium">{lev(leverage)}</span>
          </span>
          <input
            type="range"
            min={1}
            max={cap}
            step={0.5}
            value={leverage}
            onChange={(e) => setLeverage(Number(e.target.value))}
            aria-label="Leverage"
            className="w-full accent-[var(--fg)]"
          />
          <span className="flex justify-between text-[12px] text-fg-3 tabular">
            <span>1x</span>
            <span>{lev(plain)} plain</span>
            <span>{lev(cap)} with protection</span>
          </span>
        </div>
      )}

      <div className="grid gap-2 border-y border-rule py-3">
        {kind === "market" ? (
          <ToggleRow
            label="Reduce-only"
            hint="Only shrinks the position"
            checked={reduceOnly}
            onChange={setReduceOnly}
          />
        ) : (
          <ToggleRow
            label="Post-only"
            hint="Rest on the book or be refused"
            checked={postOnly}
            onChange={setPostOnly}
          />
        )}
        <div className="grid gap-1.5">
          <Label>Order expiry</Label>
          <Choices
            label="Order expiry"
            value={expiry}
            onChange={setExpiry}
            options={EXPIRY.map((e) => ({ value: e.value, label: e.label }))}
          />
          <span className="text-[12px] leading-snug text-fg-3">
            {expiry === "none"
              ? kind === "limit"
                ? "Good till cancelled."
                : "No time limit on reaching the network."
              : kind === "limit"
                ? `It cannot fill after ${when((nowSec + { "1m": 60, "5m": 300, "1h": 3600, "1d": 86400 }[expiry]) * 1000)}; the program refuses it if it lands later.`
                : "Refused by the program if it reaches the network after this."}
          </span>
        </div>
      </div>

      {kind === "market" && !reduceOnly && (
        <div className="grid gap-3">
          <ToggleRow
            label="Protect"
            hint={`Pays if ${asset} is ${side === "long" ? "below" : "above"} the strike at expiry`}
            checked={protect}
            onChange={setProtect}
          />
          {protect && q && (
            <>
              {q.terms.length > 1 && (
                <Choices
                  label="Protection expiry"
                  value={q.term?.expiry ?? 0}
                  onChange={(e) => {
                    setTerm(e);
                    setStrike(null);
                  }}
                  options={q.terms.map((t) => ({
                    value: t.expiry,
                    label: `${TERM_NAME[t.series] ?? "Protect"} \u00b7 ${when(t.expiry * 1000)} \u00b7 ${left(t.left * 1000)} left`,
                  }))}
                />
              )}
              <div role="radiogroup" aria-label="Protection strike" className="grid">
                <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 pb-1">
                  <Label>{side === "long" ? "Below" : "Above"}</Label>
                  <Label className="text-right">Contracts</Label>
                  <Label className="text-right">Cost</Label>
                  {/* (per day only for daily and weekly protection; a 10-minute contract shows its price each) */}
                  <Label className="text-right">{q.term && !costPerDayMeans(q.term.series) ? "Each" : "Per day"}</Label>
                </div>
                {q.options.length === 0 && (
                  <p className="py-2 text-[13px] text-fg-3">No protection is listed for this side right now.</p>
                )}
                {q.options.map((o) => {
                  const on = w?.market.id === o.market.id;
                  const none = o.available <= 0;
                  return (
                    <button
                      key={o.market.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={none}
                      onClick={() => setStrike(o.market.strike)}
                      className={cx(
                        "rowtint grid grid-cols-[1fr_auto_auto_auto] items-baseline gap-x-3 border-l-2 py-1.5 pl-2 text-left text-[14px] tabular [--tint-bleed:0px] disabled:opacity-45",
                        on ? "border-fg font-medium" : "border-transparent",
                      )}
                    >
                      <span>{fmtPrice(asset, o.market.strike)}</span>
                      <span className="text-right text-fg-2">{none ? "—" : o.contracts}</span>
                      {/* (a strike asking more than twice its value says so, beside its price) */}
                      <span
                        className="text-right text-fg-2"
                        title={
                          none
                            ? undefined
                            : `${cents(o.markup === Infinity ? 0 : o.avgPrice || 0)} each against a value of ${cents(o.fair)}`
                        }
                      >
                        {none ? "—" : usd(o.cost, true)}
                        {!none && !fairlyPriced(o) && (
                          <span className="ml-1 text-fg-3">
                            {o.markup === Infinity
                              ? "· value 0"
                              : `· ${o.markup < 10 ? o.markup.toFixed(1) : Math.round(o.markup)}× value`}
                          </span>
                        )}
                      </span>
                      <span className="text-right text-fg-3">
                        {none ? "—" : costPerDayMeans(o.market.series) ? pct(o.costPerDay, 2) : cents(o.avgPrice)}
                      </span>
                    </button>
                  );
                })}
              </div>
              {buying && w && !renewable && (
                <p className="text-[12px] leading-snug text-fg-3">
                  {AUTO_RENEW_WHY} This one ends in {left(w.left * 1000)} and is not renewed.
                </p>
              )}
              {buying && w && renewable && (
                <div className="grid gap-2">
                  <ToggleRow
                    label="Auto-renew"
                    hint="The keeper renews it before it ends, at no more than the cap"
                    checked={auto}
                    onChange={setAuto}
                  />
                  {auto && (
                    <label className="flex items-center justify-between gap-3 text-[14px]">
                      <span className="text-fg-2">Most one renewal may cost</span>
                      <span className="flex h-9 w-28 items-center border border-rule-strong px-2 focus-within:border-fg">
                        <span className="text-fg-3">$</span>
                        <input
                          inputMode="decimal"
                          value={autoCap ?? String(capDefault)}
                          onChange={(e) => setAutoCap(decimalInput(e.target.value))}
                          className="tabular w-full bg-transparent text-right outline-none"
                          aria-label="Auto-renew cap"
                        />
                      </span>
                    </label>
                  )}
                  {auto && keptOff && (
                    <p className="text-[12px] leading-snug text-fg-3">
                      You switched auto-renew off for this protection while the position was open, so adding to it keeps
                      it off. Type a cost above to switch it on.
                    </p>
                  )}
                  {auto && !keptOff && autoCap === null && plan === null && heldRoll > 0 && (
                    <p className="text-[12px] leading-snug text-fg-3">
                      It already renews, at no more than {usd(heldRoll, true)} a renewal.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="border-t border-rule pt-2">
        {/* (every kind of order has its rows from the first paint, a dash until its figures are known: they change text, never height) */}
        {kind === "limit" ? (
          <>
            {row("Notional", fig(lt ? usd(lt.notional, false) : null, "5ch"))}
            {row(
              "Fills at once / rests",
              fig(lt ? `${fmtSize(asset, lt.fills)} / ${fmtSize(asset, lt.rests)} ${asset}` : null, "12ch"),
            )}
            {row("Cash it needs", fig(lt ? usd(lt.cashNeeded, true) : null))}
            {row("Most leverage resting", fig(lt ? lev(lt.maxRestingLeverage) : null, "4ch"))}
            {row("From your wallet", fig(lt && !account.loading ? usd(lt.deposit, true) : null), true)}
          </>
        ) : ro ? (
          <>
            {row("Closes", ro.size ? `${fmtSize(asset, ro.size)} ${asset}` : "—")}
            {row("Worst price", roLimit ? fmtPrice(asset, roLimit) : ro.size ? fig(null) : "—")}
          </>
        ) : (
          <>
            {row("Notional", fig(q ? usd(q.notional, false) : null, "5ch"))}
            {row("Entry (book)", fig(q ? fmtPrice(asset, q.entry) : null, "5ch"))}
            {row(
              "Margin",
              fig(
                !q || account.loading
                  ? null
                  : buying && w
                    ? `${usd(q.without.margin, true)} → ${usd(w.margin, true)}`
                    : usd(q.without.margin, true),
              ),
            )}
            {row(
              "Liquidation",
              !q || account.loading
                ? fig(null)
                : buying && w
                  ? `${q.without.liquidation != null ? fmtPrice(asset, q.without.liquidation) : "—"} → ${w.liquidation != null ? fmtPrice(asset, w.liquidation) : "none in range"}`
                  : q.without.liquidation != null
                    ? fmtPrice(asset, q.without.liquidation)
                    : "none in range",
            )}
            {protect &&
              row(
                "Protection",
                fig(
                  q && buying && w
                    ? `${w.contracts} × ${cents(w.avgPrice)} = ${usd(w.cost, true)}${w.maxCost > w.cost + 0.005 ? `, at most ${usd(w.maxCost, true)}` : ""}`
                    : null,
                  "12ch",
                ),
              )}
            {protect &&
              q &&
              buying &&
              w &&
              w.markup > FAIR_MULTIPLE + 1e-9 &&
              row(
                "Its value",
                `${cents(w.fair)} each: you pay ${w.markup === Infinity ? "far more" : `${w.markup < 10 ? w.markup.toFixed(1) : Math.round(w.markup)}×`}`,
              )}
            {row("Fee and spread", fig(q ? usd(q.fee + q.spread, true) : null, "5ch"))}
            {row("From your wallet", fig(q && !account.loading ? usd(deposit, true) : null), true)}
          </>
        )}
      </div>

      <div className="grid gap-2">
        <Button full arrow={!action.disabled} disabled={action.disabled} onClick={action.onClick}>
          {action.label}
          {action.busy && <CandleLoader label={null} className="ml-2.5" />}
        </Button>
        {action.hint && <p className="text-[13px] leading-snug text-fg-2">{action.hint}</p>}
        {shown && (
          <p role="status" className={cx("text-[13px] leading-snug", shown.tone === "bad" ? "text-fg" : "text-fg-2")}>
            <span className="label mr-2">{shown.tone === "bad" ? "Not sent" : "Done"}</span>
            {shown.text}{" "}
            {shown.sig && (
              <a
                className="ulink"
                href={`https://explorer.solana.com/tx/${shown.sig}?cluster=devnet`}
                target="_blank"
                rel="noreferrer"
              >
                View transaction
              </a>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="grid">
        <span className="text-[15px] font-medium">{label}</span>
        {hint && <span className="text-[12px] text-fg-3">{hint}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}
