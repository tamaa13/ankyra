"use client";
// Markets: the contracts behind Protect. Every protection the Trade ticket buys is one of these yes/no contracts, each
// with its own order book; this page lists them and lets one be bought on its own.
//   - the protection ladders: the daily and the weekly set the ticket picks from now, on both sides of the price
//   - the hourly questions: the same kind of contract, an hour long, around the price
// One order form for all of them.

import { PROTECT_OFFSETS, isActiveRung } from "@ankyra/shared";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Arrow, Button, Label, Rule, Segmented, Status } from "@/components/ui";
import { CandleLoader, Skel } from "@/components/ui/Loading";
import { client, outcomeDeposit, protectionOf, settleState, summarize, useAccount, useVenue } from "@/lib/client";
import { cx } from "@/lib/cx";
import { ASSETS, type Asset } from "@/lib/engine/params";
import { clock, decimalInput, left, pctSigned, price as fmtPrice, usd, when } from "@/lib/format";
import { atMost, roomLimit } from "@/lib/engine/room";
import { SIGN_IN_HINT, requestSignIn, useSession } from "@/lib/session";
import { take, type Level, type OutcomeMarket } from "@/lib/venue/sim";
import { BRAND } from "@/lib/brand";

type Pick = { id: string; pick: "yes" | "no" };
type Row = { market: OutcomeMarket; yes: Level[]; no: Level[] };

const cents = (v: number) => `${Math.round(v * 100)}¢`;
const TERM: Record<string, string> = { "protect-daily": "Daily", "protect-weekly": "Weekly" };
// What the page is laid out for before the contracts are read, so that nothing on it moves when they are: the
// keeper lists a daily and a weekly ladder with a rung at each of its set distances on both sides of the price, and
// five hourly questions (two steps either side of the price, and the middle: bots/src/keeper/plan.ts, DEFAULT_SERIES).
const LADDERS = ["protect-daily", "protect-weekly"] as const;
const rungsOf = (asset: Asset) => PROTECT_OFFSETS[asset].length * 2;
const HOURLY = 5;

/** how many contracts `budget` buys walking the levels, what they cost at the quoted prices, and the order's limit:
 *  the worst level reached plus one cent of room, at most 99¢ (lib/engine/room) */
function afford(levels: readonly Level[], budget: number): { contracts: number; cost: number; limit: number | null } {
  let contracts = 0;
  let cost = 0;
  let limit: number | null = null;
  for (const l of levels) {
    const n = Math.min(l.size, Math.floor((budget - cost) / l.price + 1e-9));
    if (n <= 0) break;
    contracts += n;
    cost += n * l.price;
    limit = l.price;
  }
  return { contracts, cost, limit: limit === null ? null : roomLimit(limit) };
}

export function MarketsView() {
  const venue = useVenue();
  const session = useSession();
  const account = useAccount();
  const [asset, setAsset] = useState<Asset>("SOL");
  const [sel, setSel] = useState<Pick | null>(null);
  const [amount, setAmount] = useState("20");
  const [busy, setBusy] = useState(false);
  // set at the click itself, before React re-renders the disabled button: a double click cannot send twice
  const sending = useRef(false);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const px = venue.price[asset] ?? 0;
  const { ladders, hourly } = useMemo(() => {
    const row = (m: OutcomeMarket): Row => {
      const book = venue.book(m);
      // buying No at q is selling Yes at 1 − q: the No side is the Yes bids, seen from the other end
      return { market: m, yes: book.asks, no: book.bids.map((l) => ({ price: 1 - l.price, size: l.size })) };
    };
    // the ladders the Trade ticket picks from: every daily and weekly expiry open now (the keeper lists two weekly
    // ones), nearest first, each its own ladder with its series, its end and the time left; the rungs on the
    // current ladder only
    const ladders = LADDERS.flatMap((series) => {
      const live = venue.markets[asset].filter(
        (m) => m.series === series && m.expiry - venue.now > 300 && (!px || isActiveRung(m, px)),
      );
      return [...new Set(live.map((m) => m.expiry))].map((expiry) => ({
        series,
        expiry,
        rungs: live
          .filter((m) => m.expiry === expiry)
          .sort((a, b) => b.strike - a.strike)
          .map(row),
      }));
    })
      .filter((l) => l.rungs.length > 0)
      .sort((x, y) => x.expiry - y.expiry);
    // the hourly set open now: the nearest hour that is still more than five minutes away
    const hours = venue.markets[asset].filter((m) => m.series === "predict-hourly" && m.expiry - venue.now > 300);
    const next = hours.length ? Math.min(...hours.map((m) => m.expiry)) : 0;
    return {
      ladders,
      hourly: hours
        .filter((m) => m.expiry === next)
        .sort((a, b) => b.strike - a.strike)
        .map(row),
    };
  }, [venue, asset, px]);

  // The contracts are read once the list of markets and the price are both here. Until then the lines are drawn as
  // placeholders of the same height (below), and the list is not shown half-read: without the price it would hold
  // rungs that are left out the moment the price says they are off the ladder, and the lines under them would jump.
  const ready = px > 0 && venue.markets[asset].length > 0;
  const all = ready ? [...ladders.flatMap((l) => l.rungs), ...hourly] : [];
  const chosen = sel ? all.find((r) => r.market.id === sel.id) : undefined;
  const levels = chosen && sel ? chosen[sel.pick] : [];
  const budget = Math.max(0, Number(amount) || 0);
  const buy = afford(levels, budget);
  const s = summarize(account, venue);
  // (paid in cash: contracts already held do not count towards it, see outcomeDeposit)
  const deposit =
    buy.limit !== null && buy.contracts > 0 ? outcomeDeposit(s.withdrawable, buy.contracts, buy.limit) : 0;
  const protecting = ASSETS.flatMap((a) => protectionOf(account, a));

  const submit = async (m: OutcomeMarket) => {
    if (!sel || buy.contracts < 1 || buy.limit === null || sending.current) return;
    sending.current = true;
    setBusy(true);
    setNote(null);
    try {
      const r = await client.buyOutcome({
        market: m,
        pick: sel.pick,
        contracts: buy.contracts,
        limit: buy.limit,
        deposit,
      });
      setNote({ tone: "ok", text: `${r.text}. It settles at ${when(m.expiry * 1000)}.` });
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

  let action: { label: string; onClick?: () => void; hint?: string };
  if (session.status !== "in") action = { label: "Sign in to buy", onClick: requestSignIn, hint: SIGN_IN_HINT };
  else if (!sel || !chosen)
    action = { label: "Pick Yes or No on a line", hint: "Each line is one contract. Tap its Yes or No price." };
  else if (!levels.length)
    action = {
      label: "No offer on that side right now",
      hint: "The market maker is not quoting this side. Try the other, or another line.",
    };
  else if (buy.contracts < 1)
    action = { label: "Enter an amount", hint: `One contract costs ${cents(levels[0].price)}.` };
  else if (account.wallet < deposit - 1e-6)
    action = {
      label: busy ? "Sending test USDC" : "Get test USDC",
      onClick: busy ? undefined : drip,
      hint: `This costs ${usd(buy.cost, true)}. Your wallet holds ${usd(account.wallet, true)}.`,
    };
  else
    action = {
      label: busy ? "Buying" : `Buy ${sel.pick === "yes" ? "Yes" : "No"} for ${usd(buy.cost, true)}`,
      onClick: busy ? undefined : () => submit(chosen.market),
    };

  const line = (r: Row, name: React.ReactNode) => (
    <div
      key={r.market.id}
      className="grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-x-3 border-b border-rule py-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]"
    >
      {name}
      {(["yes", "no"] as const).map((p) => {
        const on = sel?.id === r.market.id && sel.pick === p;
        const top = r[p][0];
        return (
          <button
            key={p}
            type="button"
            aria-pressed={on}
            aria-label={`${p === "yes" ? "Yes" : "No"} at ${top ? cents(top.price) : "no offer"}`}
            disabled={!top}
            onClick={() => setSel({ id: r.market.id, pick: p })}
            className={cx(
              "tabular h-11 border px-3 text-left text-[16px] font-medium transition-colors duration-200 ease-out disabled:cursor-not-allowed",
              on ? "border-fg bg-fg text-bg" : top ? "border-rule text-fg hover:border-fg" : "border-rule text-fg-3",
            )}
          >
            {top ? cents(top.price) : "—"}
          </button>
        );
      })}
    </div>
  );
  /** a line that is not read yet: the same cells at the same height, a bar where each figure will be (ui/Loading) */
  const blank = (key: number) => (
    <div
      key={key}
      aria-hidden
      className="grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-x-3 border-b border-rule py-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]"
    >
      <span className="text-[17px] font-medium tracking-[-0.02em]">
        <Skel w={`${9 + ((key * 3) % 4)}ch`} wave={key} />
      </span>
      {(["yes", "no"] as const).map((p) => (
        <span key={p} className="tabular flex h-11 items-center border border-rule px-3 text-[16px] font-medium">
          <Skel w="3ch" wave={key} />
        </span>
      ))}
    </div>
  );
  const head = (first: React.ReactNode) => (
    <div className="grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-end gap-x-3 border-b border-rule py-2.5 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]">
      <Label>{first}</Label>
      <Label>Yes</Label>
      <Label>No</Label>
    </div>
  );

  return (
    <div className="wrap grid gap-x-[clamp(32px,4.5vw,72px)] gap-y-10 pb-24 pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] lg:pt-10">
      <section className="min-w-0">
        <Label>Markets</Label>
        <h1 className="mt-4 max-w-[13ch] text-head font-bold leading-[0.95] tracking-[-0.045em] text-fg">
          The contracts behind Protect.
        </h1>
        <p className="mt-5 max-w-[56ch] text-[15px] leading-snug text-fg-2">
          Every protection on {BRAND} is one of these yes/no contracts. Buy them on their own, or let the Trade ticket
          pick one for you. A contract costs its price and pays $1 if the answer is yes when its time comes, nothing if
          it is no.
        </p>
        <div className="mt-8 max-w-[260px]">
          <Segmented
            label="Asset"
            value={asset}
            onChange={(v) => {
              setAsset(v);
              setSel(null);
            }}
            options={[
              { value: "SOL", label: "SOL" },
              { value: "BTC", label: "BTC" },
            ]}
          />
        </div>

        {/* (a) the ladders Protect buys from */}
        <div className="mt-12 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
          <h2 className="text-title font-medium text-fg">Protection ladders</h2>
          <Link
            href={`/trade/${asset.toLowerCase()}`}
            className="group inline-flex items-center gap-2.5 text-[14px] font-medium text-fg"
          >
            <span className="glink">Protect a position on the Trade ticket</span>
            <Arrow className="nudge inline-block size-[10px]" />
          </Link>
        </div>
        <p className="mt-2 max-w-[60ch] text-[14px] leading-snug text-fg-2">
          Daily and weekly contracts at set distances from the price, on both sides. When you switch Protect on, the
          ticket buys from these: “below” for a long, “above” for a short.
        </p>
        {/* not read yet: both ladders at the height they will have, a dash on every line */}
        {!ready && (
          <>
            <p role="status" className="sr-only">
              Reading the contracts.
            </p>
            {LADDERS.map((series) => (
              <div key={series} className="mt-6 border-t border-rule-strong">
                {head(
                  <>
                    {TERM[series]} · <Skel w="18ch" />
                  </>,
                )}
                {Array.from({ length: rungsOf(asset) }, (_, k) => blank(k))}
              </div>
            ))}
          </>
        )}
        {ready && ladders.length === 0 && (
          <p className="mt-5 border-y border-rule py-5 text-[15px] text-fg-2">
            No ladder is listed around this price right now. The keeper lays the next one within minutes.
          </p>
        )}
        {ready &&
          ladders.map((l) => (
            <div key={l.series} className="mt-6 border-t border-rule-strong">
              {head(
                <>
                  {TERM[l.series]} · ends {when(l.expiry * 1000)} ·{" "}
                  {venue.now ? left((l.expiry - venue.now) * 1000) : "—"} left
                </>,
              )}
              {l.rungs.map((r) =>
                line(
                  r,
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className="text-[17px] font-medium tracking-[-0.02em] text-fg">
                      {r.market.side === "below" ? "Below" : "Above"}{" "}
                      <span className="tabular">{fmtPrice(asset, r.market.strike)}</span>
                    </span>
                    {px > 0 && (
                      <span className="tabular font-mono text-[11px] text-fg-3">
                        {pctSigned(r.market.strike / px - 1, 1)}
                      </span>
                    )}
                    <span className="label text-fg-3 max-sm:hidden">used by Protect</span>
                  </span>,
                ),
              )}
            </div>
          ))}

        {/* (b) the same contract, an hour long */}
        <h2 className="mt-14 text-title font-medium text-fg">Hourly questions</h2>
        <p className="mt-2 max-w-[60ch] text-[14px] leading-snug text-fg-2">
          The same contract, an hour long: will {asset} be above a price when the hour closes? A new set opens around
          the price every hour and settles on the oracle price.
        </p>
        <div className="mt-6 border-t border-rule-strong">
          {head(
            ready && hourly.length ? (
              <>
                Closes {clock(hourly[0].market.expiry * 1000)} ·{" "}
                {venue.now ? left((hourly[0].market.expiry - venue.now) * 1000) : "—"} left · {asset} now{" "}
                {px ? fmtPrice(asset, px) : "—"}
              </>
            ) : ready ? (
              <>
                {asset} now {px ? fmtPrice(asset, px) : "—"}
              </>
            ) : (
              <>
                <Skel w="30ch" />
              </>
            ),
          )}
          {!ready && Array.from({ length: HOURLY }, (_, k) => blank(k))}
          {ready && hourly.length === 0 && (
            <p className="border-b border-rule py-5 text-[15px] text-fg-2">The next hourly set is being listed.</p>
          )}
          {ready &&
            hourly.map((r) =>
              line(
                r,
                <span className="text-[17px] font-medium tracking-[-0.02em] text-fg">
                  Above <span className="tabular">{fmtPrice(asset, r.market.strike)}</span>?
                </span>,
              ),
            )}
        </div>
        <p className="mt-3 font-mono text-[11px] leading-relaxed text-fg-3">
          Prices are the best offer on each contract&rsquo;s book, per contract. A dash means the market maker is not
          quoting that side.
        </p>

        <h2 className="mt-16 text-title font-medium text-fg">Your contracts</h2>
        <Rule strong className="mt-4" />
        {account.legs.length === 0 ? (
          <p className="border-b border-rule py-5 text-[15px] leading-snug text-fg-2">
            None yet. Pick Yes or No on a line above, or protect a position on the Trade ticket. What a contract paid
            lands in Portfolio history when it settles.
          </p>
        ) : (
          <ul>
            {account.legs.map((l) => {
              const n = Math.abs(l.qty);
              const st = settleState(
                l,
                venue.now,
                (x) => fmtPrice(l.market.asset, x),
                (x) => usd(x),
              );
              const guards = protecting.includes(l);
              return (
                <li
                  key={l.market.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 border-b border-rule py-3.5"
                >
                  <span className="text-[15px] text-fg">
                    {guards && (
                      <span className="label mb-1 block text-fg-2">
                        Protection on {l.market.asset}{" "}
                        {(account.perps[l.market.asset]?.size ?? 0) > 0 ? "long" : "short"}
                      </span>
                    )}
                    {l.qty > 0 ? "Yes" : "No"}: {l.market.asset} {l.market.side}{" "}
                    <span className="tabular">{fmtPrice(l.market.asset, l.market.strike)}</span> at{" "}
                    {when(l.market.expiry * 1000)}
                    <span className="text-fg-2">
                      {" "}
                      · {n} contracts · paid {usd(l.cost, true)} · pays {usd(n)} if right
                    </span>
                    {st.state !== "open" && <span className="mt-1 block text-[13px] text-fg">{st.text}</span>}
                  </span>
                  <span className="tabular font-mono text-[12px] text-fg-2">
                    {st.state === "open"
                      ? venue.now
                        ? left((l.market.expiry - venue.now) * 1000)
                        : ""
                      : st.state === "settling"
                        ? "Settling…"
                        : "Settled"}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Order" className="min-w-0 lg:sticky lg:top-[calc(var(--header-h)+24px)] lg:self-start">
        <Label>Your pick</Label>
        <p
          className={cx(
            "mt-3 min-h-[3.2em] text-[22px] font-medium leading-[1.15] tracking-[-0.025em]",
            sel && chosen ? "text-fg" : "text-fg-3",
          )}
        >
          {sel && chosen ? (
            <>
              {sel.pick === "yes" ? "Yes" : "No"}, {asset} will {sel.pick === "yes" ? "" : "not "}be{" "}
              {chosen.market.side} {fmtPrice(asset, chosen.market.strike)} at {when(chosen.market.expiry * 1000)}.
            </>
          ) : (
            "Nothing picked yet."
          )}
        </p>
        <div className="mt-6">
          <label htmlFor="spend" className="label text-fg-2">
            Amount
          </label>
        </div>
        <div className="mt-2 flex h-14 items-center border border-rule-strong focus-within:border-fg">
          <input
            id="spend"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(decimalInput(e.target.value))}
            className="tabular h-full min-w-0 flex-1 bg-transparent px-4 text-[26px] font-medium tracking-[-0.03em] text-fg focus:outline-none"
          />
          <span className="label pr-4 text-fg-2">USDC</span>
        </div>
        <dl className="mt-5 border-t border-rule-strong">
          <Line k="Price per contract">
            {buy.contracts ? cents(buy.cost / buy.contracts) : levels[0] ? cents(levels[0].price) : "—"}
          </Line>
          <Line k="Contracts">{levels.length ? buy.contracts : "—"}</Line>
          <Line k="You pay">{buy.contracts ? usd(buy.cost, true) : "—"}</Line>
          {/* (the order may fill a cent a contract above the quote if the book moves as it lands, never more) */}
          <Line k="At most">
            {buy.contracts && buy.limit !== null ? usd(atMost(buy.contracts, buy.limit), true) : "—"}
          </Line>
          <Line k="You get if right">{buy.contracts ? usd(buy.contracts) : "—"}</Line>
        </dl>
        {levels.length > 0 && take(levels, Infinity).filled <= buy.contracts && buy.contracts > 0 && (
          <p className="mt-2 text-[12px] leading-snug text-fg-2">That is everything on offer on this side right now.</p>
        )}
        <Button full arrow className="mt-5" onClick={action.onClick} disabled={!action.onClick || busy}>
          {action.label}
          {busy && <CandleLoader label={null} className="ml-2.5" />}
        </Button>
        {/* (two lines kept for the hint: the lines under it do not move when the session is known or the pick changes) */}
        <p className="mt-2.5 min-h-[2lh] text-[13px] leading-snug text-fg-2">{action.hint}</p>
        {note && (
          <div className="enter mt-4 flex items-center gap-4 border-t border-rule pt-3">
            <Status tone={note.tone}>{note.tone === "ok" ? "Done" : "Not sent"}</Status>
            <span className="min-w-0 flex-1 text-[14px] leading-snug text-fg">{note.text}</span>
          </div>
        )}
        <p className="mt-6 border-t border-rule pt-4 text-[13px] leading-snug text-fg-2">
          Buying a contract here does not size it to a position. To protect a perp, switch Protect on in the{" "}
          <Link href={`/trade/${asset.toLowerCase()}`} className="ulink text-fg">
            Trade ticket
          </Link>
          : it picks the strike and the number of contracts for you.
        </p>
      </section>
    </div>
  );
}

function Line({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-rule py-3">
      <dt className="text-[14px] text-fg-2">{k}</dt>
      <dd className="tabular text-[17px] font-medium tracking-[-0.02em] text-fg">{children}</dd>
    </div>
  );
}
