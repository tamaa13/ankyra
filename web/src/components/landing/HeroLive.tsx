"use client";
// The hero's live half: what the product is and what protection costs, in one sentence, and one trade priced both ways
// beside it (lib/landing/reference, from /api/reference: the ticket's own engine on the live books, for an account
// with nothing in it). Every figure here is one the trade ticket shows for $100 at 10x on SOL with Protect on. Until
// the example is in, bars stand where its figures will be (as tall as the figures: nothing moves when they come);
// when it cannot be priced, the sentence goes without its figure and the table shows dashes.
import { useEffect, useState, type ReactNode } from "react";
import { Skel } from "@/components/ui/Loading";
import type { Reference } from "@/lib/landing/reference";
import { pct, price, usd, utcClock as utc } from "@/lib/format";

export function HeroLive({ actions }: { actions: ReactNode }) {
  // (undefined: on its way; null: cannot be priced right now)
  const [r, setR] = useState<Reference | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetch("/api/reference")
      .then((res) => (res.ok ? (res.json() as Promise<Reference>) : null))
      .then((j) => live && setR(j && j.without ? j : null))
      .catch(() => live && setR(null));
    return () => {
      live = false;
    };
  }, []);
  const p = r?.protection ?? null;
  const day = p?.perDay ?? null;
  const fig = (v: string | null, w: string) => (v !== null ? v : r === undefined ? <Skel w={w} /> : "—");
  const a = r?.asset ?? "SOL";

  return (
    <div className="mx-auto mt-[clamp(20px,3.4svh,34px)] grid max-w-[1080px] items-start gap-x-[clamp(32px,5vw,80px)] gap-y-8 text-left md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <div>
        <p className="text-lede text-fg-2">
          Perpetual futures on SOL and BTC, on Solana, with protection in the same margin account: a position needs less
          margin and its liquidation price moves away
          {day !== null ? (
            <>
              , from about <span className="tabular font-medium text-fg">{usd(day, true)}</span> a day on a $1,000
              position
            </>
          ) : r === undefined ? (
            <>
              , from about <Skel w="3.2em" /> a day on a $1,000 position
            </>
          ) : null}
          . <span className="text-fg">Prices by CoinGecko, on-chain.</span>
        </p>
        <div className="mt-[clamp(20px,3svh,28px)] flex flex-wrap items-center gap-3">{actions}</div>
      </div>

      <figure>
        <table className="w-full border-collapse text-[15px]">
          <caption className="label pb-2.5 text-left text-fg-2">
            A $1,000 {a} long at 10x, priced {r ? `at ${utc(r.at)}` : "now"}
          </caption>
          <thead>
            <tr className="border-y border-rule">
              <th scope="col" className="py-2 text-left font-normal">
                <span className="sr-only">What</span>
              </th>
              <th scope="col" className="label w-[26%] py-2 text-right font-normal text-fg-3">
                Without
              </th>
              <th scope="col" className="label w-[26%] py-2 text-right font-normal text-fg">
                Protected
              </th>
            </tr>
          </thead>
          <tbody>
            <Row
              k="Margin it needs"
              a={fig(r ? usd(r.without.margin, true) : null, "4.6ch")}
              b={fig(p ? usd(p.margin, true) : null, "4.6ch")}
            />
            <Row
              k="Liquidation price"
              a={fig(r && r.without.liquidation !== null ? price(a, r.without.liquidation) : null, "4ch")}
              b={fig(p && p.liquidation !== null ? price(a, p.liquidation) : null, "4ch")}
            />
            <Row
              k="Room to liquidation"
              a={fig(r && r.without.room !== null ? pct(r.without.room) : null, "3.4ch")}
              b={fig(p && p.room !== null ? pct(p.room) : null, "3.4ch")}
            />
          </tbody>
        </table>
        {/* what protection is, in plain words, once: the contracts this example holds */}
        <figcaption className="mt-3 min-h-[2lh] text-[13px] leading-relaxed text-fg-3">
          {p ? (
            <>
              Protected means holding {p.contracts} contracts that each pay $1 if {a} is {p.side} {price(a, p.strike)}{" "}
              at {utc(p.expiry * 1000)}, like a put
              {day !== null ? `, about ${usd(day, true)} a day` : `, ${usd(p.cost, true)} in all`}. From the live books
              and the oracle: the trade ticket shows the same for ${r!.amount} at 10x with Protect on.
            </>
          ) : r === undefined ? (
            <>
              <Skel w="92%" />
              <br />
              <Skel w="70%" wave={1} />
            </>
          ) : r === null ? (
            "The live example cannot be priced right now. The trade ticket prices any order as you type it."
          ) : (
            "No protection is on offer for this example right now: the ticket says so, and prices it without."
          )}
        </figcaption>
      </figure>
    </div>
  );
}

function Row({ k, a, b }: { k: string; a: ReactNode; b: ReactNode }) {
  return (
    <tr className="border-b border-rule">
      <th scope="row" className="whitespace-nowrap py-2.5 pr-3 text-left font-normal text-fg-2">
        {k}
      </th>
      <td className="tabular py-2.5 text-right text-fg-2">{a}</td>
      <td className="tabular py-2.5 text-right font-medium text-fg">{b}</td>
    </tr>
  );
}
