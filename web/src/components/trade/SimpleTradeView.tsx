"use client";
// Trade, the Simple way (lib/mode.ts; a first visit lands here): the price and how it has moved today, a plain
// chart (the candle size can be chosen, as in Pro) with the order's two liquidation prices named on it, a short
// ticket, and the open positions as cards.
//
// The ticket asks three things: long or short, how much to put in, and how many times over. Protect is on to begin
// with and chooses its own contract (the ticket's default strike and the nearest term; the Pro view lets the reader
// pick). Above the leverage the position may have alone, protection is not a choice and the switch says so. What
// comes back is three figures: what is paid now, where the position would be liquidated (with protection, and
// without), and what the protection costs a day. Everything is priced by the same engine and sent by the same order
// as the Pro view (./useTicket.ts).

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Arrow, Button, Label, Rule, Status, Switch, dirTone } from "@/components/ui";
import { CandleLoader, Skel, SrStatus } from "@/components/ui/Loading";
import { Odometer } from "@/components/ui/Odometer";
import { client, protectionOf, type Summary } from "@/lib/client";
import { closePlan } from "@/lib/client/closePlan";
import { CloseConfirm, ClosedNote } from "./CloseFlow";
import type { AccountState, Venue } from "@/lib/client/types";
import { cx } from "@/lib/cx";
import { ASSETS, type Asset } from "@/lib/engine/params";
import type { Side } from "@/lib/engine/quote";
import {
  cents,
  decimalInput,
  left,
  lev,
  pct,
  pctSigned,
  price as fmtPrice,
  size as fmtSize,
  usd,
  usdSigned,
  when,
} from "@/lib/format";
import { dayNote } from "@/lib/prices/legend";
import { usePrices } from "@/lib/prices/store";
import { CandleChart } from "./CandleChart";
import { SideSwitch } from "./SideSwitch";
import { useTicket } from "./useTicket";
import { AUTO_RENEW_WHY, autoRenewable, costPerDayMeans, fairlyPriced } from "@/lib/engine/quote";

/** the leverages offered, of which those the market allows are shown */
const PRESETS = [2, 5, 10, 20];

export function SimpleTradeView({ asset }: { asset: Asset }) {
  const [side, setSide] = useState<Side>("long");
  const [amount, setAmount] = useState("100");
  const [leverage, setLeverage] = useState(5);
  const [protect, setProtect] = useState(true);

  const put = Math.max(0, Number(amount) || 0);
  const presetAtMost = (v: number) => [...PRESETS].reverse().find((p) => p <= v + 1e-9) ?? PRESETS[0];
  const t = useTicket(
    { asset, side, notional: put * leverage, leverage, protect, strike: null, expiry: null },
    {
      notional: (v) => setAmount(String(Math.max(1, Math.floor(v / leverage)))),
      leverage: (v) => setLeverage(presetAtMost(v)),
    },
    { leverages: PRESETS },
  );
  const { venue, px, plain, cap, q, w, buying, legsCover, tooDear, dry, col, deposit, pay, action, note } = t;
  const prices = usePrices();
  const day = prices.day[asset];
  const change = day && px ? (px - day.open) / day.open : null;
  const dayTitle = dayNote(prices.daySource[asset], prices.live ?? (venue.source === "devnet" ? "chain" : null));
  // past the leverage a position may have alone, protection is part of the order
  const required = leverage > plain + 1e-9;
  const presets = PRESETS.filter((p) => p <= cap + 1e-9);

  // what the Protect line says: the contract in force in one sentence, or why there is none
  const protection: ReactNode = !protect ? (
    "Off. It lowers your margin and moves liquidation away."
  ) : buying && w ? (
    <>
      Pays out if {asset} is {t.hurt} {fmtPrice(asset, w.market.strike)} on {when(w.market.expiry * 1000)}. Costs{" "}
      {usd(w.cost, true)}
      {w.maxCost > w.cost + 0.005 ? `, at most ${usd(w.maxCost, true)}` : ""}.
    </>
  ) : dry ? (
    required ? (
      `Above ${lev(plain)} needs protection, and none is on offer right now.`
    ) : (
      "None is on offer right now. The position opens without it."
    )
  ) : legsCover ? (
    "Covered by the protection you already hold: nothing more to buy."
  ) : q?.unfair ? (
    // (the strikes that would do cost more than twice their value; the button offers the leverage fair protection allows)
    `No fair protection for ${lev(leverage)} right now: the strikes on offer cost more than twice their value.`
  ) : tooDear && q?.best && !fairlyPriced(q.best) ? (
    "Not added: the strikes on offer cost more than twice their value right now."
  ) : tooDear && q?.best ? (
    costPerDayMeans(q.best.market.series) ? (
      `Not added: right now it would cost ${pct(q.best.costPerDay, 2)} of the position a day.`
    ) : (
      `Not added: right now it would cost ${usd(q.best.cost, true)}, ${q.best.contracts} contracts at ${cents(q.best.avgPrice)}, for ${left(q.best.left * 1000)}.`
    )
  ) : q && w ? (
    "Nothing to protect at this leverage: the position is not liquidated within range."
  ) : q ? (
    "No protection is listed for this side right now."
  ) : (
    "\u00a0"
  );

  const liq = col
    ? col.allowed
      ? col.liquidation !== null
        ? fmtPrice(asset, col.liquidation)
        : "none in range"
      : "—"
    : "—";
  const other = !q ? null : buying ? q.without : w && w.contracts > 0 ? w : null;
  const liqOther =
    other && other.allowed && other.liquidation !== null
      ? `${fmtPrice(asset, other.liquidation)} ${buying ? "without protection" : "with protection"}`
      : buying && q && !q.without.allowed
        ? `not possible without protection (max ${lev(plain)})`
        : "";
  // per day only where a day means something (daily and weekly protection); a 10-minute contract is its total
  const daily = !!w && costPerDayMeans(w.market.series);
  const perDay = buying && w && daily ? w.costPerDay * (q?.notional ?? 0) : null;

  return (
    <div className="wrap grid gap-x-[clamp(32px,4.5vw,72px)] gap-y-10 pb-24 pt-7 lg:grid-cols-[minmax(0,1fr)_minmax(360px,420px)] lg:pt-8">
      {/* ── the market ─────────────────────────────────────────────────────────────────────────── */}
      <section className="min-w-0 max-lg:contents">
        <div className="max-lg:order-1">
          {/* what the large figure is: the price positions are marked and liquidated at */}
          <span
            className="label text-fg-2"
            title={
              venue.source === "devnet"
                ? "The price in the program's oracle on devnet: CoinGecko's, written on-chain. Margin and liquidation use it."
                : "The live price this build runs on: CoinGecko's, or the program's on-chain oracle when CoinGecko cannot be reached."
            }
          >
            Mark price{venue.source === "devnet" ? " · Oracle (CoinGecko)" : ""}
          </span>
          <div className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-3">
            {/* (until the price is read, a bar in a box exactly as tall as the number will be: the line is as tall with either) */}
            <h1 className="text-[clamp(3.5rem,1.6rem+7.4vw,8rem)] font-bold leading-[0.86] tracking-[-0.055em] text-fg">
              {px ? (
                <Odometer value={fmtPrice(asset, px)} />
              ) : (
                <span className="inline-flex h-[1em] items-center">
                  <Skel w="2.5em" h="0.7em" />
                  <SrStatus>Reading the price</SrStatus>
                </span>
              )}
            </h1>
            <p title={dayTitle} className="tabular pb-1 text-[15px] leading-tight text-fg-2 lg:pb-2.5">
              {/* (as wide with a dash as with a figure: the words after it do not move when it arrives) */}
              <span className={cx("inline-block min-w-[4.7ch] font-medium", dirTone(change ?? 0))}>
                {change !== null ? pctSigned(change) : <Skel w="4.4ch" />}
              </span>{" "}
              in 24 hours
            </p>
          </div>
        </div>
        {/* (on a narrow screen: price, chart, ticket, then the positions) */}
        <div className="max-lg:order-2 max-lg:-mt-4 lg:mt-7">
          <Rule strong />
          <div className="mt-4">
            {/* (the Pro chart with less on it: the same candle sizes, one remembered choice for both screens, but no
                crosshair and no going back through the history. The price has the plot's height; a liquidation level
                beyond it is named at the edge it lies beyond, and the switch over the chart brings both into the scale) */}
            <CandleChart asset={asset} levels={t.levels} band={t.band} crosshair={false} explore={false} />
          </div>
          <p className="mt-4 max-w-[62ch] text-[14px] leading-snug text-fg-2">
            The two liquidation prices of this order, without protection and with it, are named at the edge of the chart
            when they lie beyond it. “Show liquidation levels” brings both into view, with the room protection buys
            between them.
          </p>
        </div>
        <div className="max-lg:order-4">
          <Positions account={t.account} venue={venue} summary={t.summary} signedIn={t.session.status === "in"} />
        </div>
      </section>

      {/* ── the ticket ─────────────────────────────────────────────────────────────────────────── */}
      <section
        aria-label="Order"
        className="min-w-0 max-lg:order-3 lg:sticky lg:top-[calc(var(--header-h)+24px)] lg:self-start"
      >
        <SideSwitch value={side} onChange={setSide} />

        <div className="mt-6 flex items-end justify-between gap-4">
          <label htmlFor="amount" className="label text-fg-2">
            Amount
          </label>
          <span className="tabular text-[13px] text-fg-2">
            {q ? (
              `a position of ${fmtSize(asset, q.size)} ${asset} (about ${usd(Math.round(q.notional))})`
            ) : !px ? (
              <Skel w="24ch" />
            ) : (
              "\u00a0"
            )}
          </span>
        </div>
        <div className="mt-2 flex h-14 items-center border border-rule-strong focus-within:border-fg">
          <input
            id="amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(decimalInput(e.target.value))}
            className="tabular h-full min-w-0 flex-1 bg-transparent px-4 text-[26px] font-medium tracking-[-0.03em] text-fg focus:outline-none"
          />
          <span className="label pr-4 text-fg-2">USDC</span>
        </div>

        <div className="mt-6 flex items-end justify-between gap-4">
          <Label>Leverage</Label>
          <span className="font-mono text-[11px] text-fg-3">above {lev(plain)}: with protection</span>
        </div>
        <div
          role="radiogroup"
          aria-label="Leverage"
          className="mt-2 grid border border-rule-strong"
          style={{ gridTemplateColumns: `repeat(${presets.length}, minmax(0, 1fr))` }}
        >
          {presets.map((p, i) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={leverage === p}
              onClick={() => {
                setLeverage(p);
                if (p > plain) setProtect(true);
              }}
              className={cx(
                "tabular h-11 text-[15px] font-medium tracking-[-0.01em] transition-colors duration-200 ease-out",
                i > 0 && "border-l border-rule-strong",
                leverage === p ? "bg-fg text-bg" : "text-fg-2 hover:bg-hover hover:text-fg",
              )}
            >
              {p}x
            </button>
          ))}
        </div>

        <Rule strong className="mt-6" />
        <div className="flex items-start justify-between gap-4 py-4">
          <label htmlFor="protect-simple" className="flex min-w-0 flex-col gap-1.5">
            <span className="text-[19px] font-medium leading-none tracking-[-0.02em] text-fg">
              Protect
              {required ? (
                <span className="ml-2 font-mono text-[11px] font-normal tracking-normal text-fg-2">
                  required above {lev(plain)}
                </span>
              ) : null}
            </span>
            {/* (two lines kept: the figures under it do not move when the sentence changes) */}
            <span className="min-h-[2lh] text-[13px] leading-snug text-fg-2">{protection}</span>
          </label>
          <Switch
            id="protect-simple"
            label="Protect"
            checked={protect}
            onChange={(v) => {
              setProtect(v);
              // (without it the position may only have the plain limit)
              if (!v && leverage > plain) setLeverage(presetAtMost(plain));
            }}
          />
        </div>

        <dl className="border-t border-rule-strong">
          {/* (what leaves the wallet, to the cent: the transaction deposits exactly this, and the parts under it sum to it.
               lib/engine/money) */}
          <Figure
            k="You pay now"
            sub={
              pay
                ? `${usd(pay.margin, true)} margin${pay.protection > 0 ? ` + at most ${usd(pay.protection, true)} protection` : ""} + ${usd(pay.costs, true)} fees and a buffer that stays yours${pay.fromAccount > 0 ? ` − ${usd(pay.fromAccount, true)} already in your account` : ""}`
                : "\u00a0"
            }
          >
            {q && pay ? usd(deposit, true) : !px ? <Skel w="5.2ch" /> : "—"}
          </Figure>
          <Figure k="Liquidation price" sub={liqOther || "\u00a0"}>
            {!px ? <Skel w="4.4ch" wave={1} /> : liq}
          </Figure>
          <Figure
            k="Protection cost"
            sub={
              buying && w
                ? daily
                  ? `${pct(w.costPerDay, 2)} of the position a day, for ${left(w.left * 1000)}`
                  : `${w.contracts} contracts at ${cents(w.avgPrice)} each, for ${left(w.left * 1000)}`
                : "\u00a0"
            }
          >
            {perDay !== null ? (
              `${usd(perDay, true)} a day`
            ) : buying && w ? (
              usd(w.cost, true)
            ) : !px && protect ? (
              <Skel w="8ch" wave={2} />
            ) : (
              "—"
            )}
          </Figure>
        </dl>

        <Button full arrow className="mt-5" onClick={action.onClick} disabled={action.disabled || !action.onClick}>
          {action.label}
          {action.busy && <CandleLoader label={null} className="ml-2.5" />}
        </Button>
        {/* (two lines kept for what stands in the way of the action: the lines under it do not move when it comes or goes) */}
        <p className="mt-2.5 min-h-[2lh] text-[13px] leading-snug text-fg-2">{action.hint}</p>
        {note && (
          <div className="enter mt-4 flex items-center justify-between gap-4 border-t border-rule pt-3">
            <Status tone={note.tone}>{note.tone === "ok" ? "Done" : "Not sent"}</Status>
            <span className="min-w-0 flex-1 text-[14px] leading-snug text-fg">{note.text}</span>
            {note.link && (
              <Link
                href="/portfolio"
                className="group ulink inline-flex shrink-0 items-center gap-1.5 text-[14px] text-fg"
              >
                Portfolio <Arrow className="nudge inline-block size-[10px]" />
              </Link>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** one of the ticket's three figures: its name, the figure, and a line under it (kept even when empty, so nothing moves) */
function Figure({ k, sub, children }: { k: string; sub: string; children: ReactNode }) {
  return (
    <div className="border-b border-rule py-3">
      <div className="flex items-baseline justify-between gap-4">
        <dt className="text-[14px] leading-snug text-fg-2">{k}</dt>
        <dd className="tabular text-[19px] font-medium leading-none tracking-[-0.02em] text-fg">{children}</dd>
      </div>
      <dd className="tabular mt-1.5 text-right text-[12px] leading-snug text-fg-2">{sub}</dd>
    </div>
  );
}

/** the open positions, one card each: the result so far, where it would be liquidated, its protection, and Close */
function Positions({
  account,
  venue,
  summary: s,
  signedIn,
}: {
  account: AccountState;
  venue: Venue;
  summary: Summary;
  signedIn: boolean;
}) {
  const [busy, setBusy] = useState<Asset | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Close asks first (what it will do), then says what it did
  const [confirming, setConfirming] = useState<Asset | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const open = ASSETS.filter((a) => account.perps[a]);
  if (!signedIn || (open.length === 0 && !result)) return null;
  const close = async (a: Asset) => {
    setBusy(a);
    setError(null);
    try {
      setResult((await client.close(a)).text);
      setConfirming(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The position was not closed.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="lg:mt-12">
      <div className="flex items-baseline justify-between gap-6">
        <h2 className="text-title font-medium text-fg">Your positions</h2>
        <Link href="/portfolio" className="group ulink inline-flex items-center gap-1.5 text-[14px] text-fg">
          Portfolio <Arrow className="nudge inline-block size-[10px]" />
        </Link>
      </div>
      {result && (
        <div className="mt-4">
          <ClosedNote text={result} free={s.withdrawable} onDismiss={() => setResult(null)} />
        </div>
      )}
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {open.map((a) => {
          const p = account.perps[a]!;
          const pnl = s.pnl[a] ?? 0;
          const liq = s.liquidation[a];
          // (a position may be covered by more than one contract: one bought with it, and one left over from an
          //  earlier position at another strike. The card speaks for all of them.)
          const legs = protectionOf(account, a);
          const until = legs.length ? Math.min(...legs.map((l) => l.market.expiry)) : 0;
          // (a sub-day leg never renews, whatever its cap says on chain)
          const renewing = legs.filter((l) => (l.roll ?? 0) > 0 && autoRenewable(l.market.series)).length;
          const subDay = legs.some((l) => !autoRenewable(l.market.series));
          return (
            <li key={a} className="border border-rule-strong p-4">
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-[17px] font-medium tracking-[-0.02em] text-fg">
                  {a} <span className={dirTone(p.size)}>{p.size > 0 ? "long" : "short"}</span>
                </span>
                <span className="tabular text-[13px] text-fg-2">
                  {fmtSize(a, Math.abs(p.size))} {a} from {fmtPrice(a, p.entry)}
                </span>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
                <div>
                  <dt className="label text-fg-2">Result</dt>
                  <dd
                    className={cx(
                      "tabular mt-1 text-[19px] font-medium leading-none tracking-[-0.02em]",
                      dirTone(pnl, 0.005),
                    )}
                  >
                    {usdSigned(pnl)}
                  </dd>
                </div>
                <div>
                  <dt className="label text-fg-2">Liquidation</dt>
                  <dd className="tabular mt-1 text-[19px] font-medium leading-none tracking-[-0.02em] text-fg">
                    {liq != null ? fmtPrice(a, liq) : "none in range"}
                  </dd>
                </div>
              </dl>
              <p className="mt-4 text-[13px] leading-snug text-fg-2">
                {legs.length ? (
                  <>
                    <span className="text-fg">Protected</span> until {when(until * 1000)}
                    {venue.now && until > venue.now ? ` (${left((until - venue.now) * 1000)} left)` : ""}.{" "}
                    {renewing === legs.length
                      ? "It renews by itself."
                      : renewing === 0
                        ? subDay
                          ? `It does not renew. ${AUTO_RENEW_WHY}`
                          : "It does not renew."
                        : "Part of it renews by itself."}
                  </>
                ) : (
                  "No protection."
                )}
              </p>
              {confirming === a ? (
                <div className="mt-4">
                  <CloseConfirm
                    plan={closePlan(account, venue, a)!}
                    busy={busy === a}
                    onConfirm={() => close(a)}
                    onCancel={() => setConfirming(null)}
                  />
                </div>
              ) : (
                <Button variant="line" small className="mt-4" onClick={() => setConfirming(a)} disabled={busy !== null}>
                  Close
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-3 text-[14px] text-fg">{error}</p>}
    </div>
  );
}
