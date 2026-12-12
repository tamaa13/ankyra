"use client";
// Pro mode for Trade (mounted by TradeShell when the mode is "pro"; the shell keeps only the SOL-PERP / BTC-PERP
// tabs above it). Wide: the ticket is a right sidebar the full height of the page (sticky); the left area is
// chart | order book + trades, with the account's tables directly under it. Narrow (390): price, chart, ticket, book
// and trades, tables. Colour only says direction and profit or loss (up / down tokens); everything else is ink.

import { useEffect, useMemo, useState } from "react";
import { Label, Rule } from "@/components/ui";
import { Skel } from "@/components/ui/Loading";
import { CLIENT_MODE, bareLiquidation, useAccount, useVenue } from "@/lib/client";
import { cx } from "@/lib/cx";
import type { Asset } from "@/lib/engine/params";
import { left, price as fmtPrice } from "@/lib/format";
import { depthOf, tradesOf } from "./lib/math";
import { pro, usePro } from "./lib/usePro";
import { OrderBook } from "./OrderBook";
import { ProChart } from "./ProChart";
import { ProTables } from "./ProTables";
import { ProTicket } from "./ProTicket";
import { RecentTrades } from "./RecentTrades";

export const signTone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-fg");
export const fundingText = (ppm: number) => `${ppm >= 0 ? "+" : "−"}${(Math.abs(ppm) / 1e4).toFixed(4)}%`;

export function ProTradeView({ asset }: { asset: Asset }) {
  const venue = useVenue();
  const account = useAccount();
  const ps = usePro();
  useEffect(() => pro?.focusAsset(asset), [asset]);
  const [picked, setPicked] = useState<{ price: number; n: number } | null>(null);
  const [pane, setPane] = useState<"book" | "trades">("book");
  const [totalIn, setTotalIn] = useState<"asset" | "usdc">("asset");
  const px = venue.price[asset];
  const book = venue.perpBook(asset);
  const d = depthOf(book, 1);
  const units = ps.units[asset];
  const trades = useMemo(
    () => (units ? tradesOf(ps.fills[asset], units.tick, units.lotsPerUnit) : []),
    [ps.fills, asset, units],
  );
  const mine = ps.orders.filter((o) => o.kind === "perp" && o.asset === asset).map((o) => o.price);
  // (the funding the venue already reads from the perp's own account: no read of Pro's own for it)
  const st = venue.perpStats(asset);
  const lf = st ? { ratePpm: st.fundingRate * 1e6, at: st.lastFunding } : ps.lastFunding[asset];
  const next = st ? st.nextFunding - venue.now : lf ? lf.at + 3600 - venue.now : null;
  const protectedLegs = account.legs.some((l) => l.market.asset === asset && l.qty !== 0);
  const bare = account.perps[asset] && protectedLegs ? bareLiquidation(account, venue, asset) : null;

  const bookPane = (
    <OrderBook
      asset={asset}
      book={book}
      rows={6}
      loading={!px}
      mine={mine}
      totalIn={totalIn}
      onTotalIn={setTotalIn}
      onPick={(price) => setPicked((p) => ({ price, n: (p?.n ?? 0) + 1 }))}
    />
  );
  const tradesPane = (
    <RecentTrades asset={asset} trades={trades} available={CLIENT_MODE === "devnet"} scanned={ps.scanned[asset]} />
  );

  return (
    // (the same container as the app header, so the body's left edge is the logo's at every width)
    <div className="wrap pb-20 pt-5">
      {/* compact header: the price the program margins at, the book, funding */}
      <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
        <div>
          <Label>Oracle price</Label>
          {/* (each figure holds its width from the first paint: a dash becoming a price moves nothing beside it) */}
          <div
            className={cx(
              "tabular text-[clamp(1.75rem,1.2rem+1.6vw,2.5rem)] font-bold leading-none tracking-[-0.03em]",
              asset === "BTC" ? "min-w-[8.5ch]" : "min-w-[5.5ch]",
            )}
          >
            {px ? fmtPrice(asset, px) : <Skel w="4.4ch" />}
          </div>
        </div>
        <Stat k="Bid / ask" w={asset === "BTC" ? "min-w-[20ch]" : "min-w-[14ch]"}>
          {d.bids[0] && d.asks[0] ? (
            <>
              <span className="text-up">{fmtPrice(asset, d.bids[0].price)}</span> /{" "}
              <span className="text-down">{fmtPrice(asset, d.asks[0].price)}</span>
            </>
          ) : !px ? (
            <Skel w="11ch" />
          ) : (
            "—"
          )}
        </Stat>
        <Stat k="Spread" w="min-w-[9ch]">
          {d.spreadBps != null ? `${d.spreadBps.toFixed(1)} bps` : !px ? <Skel w="6ch" wave={1} /> : "—"}
        </Stat>
        <Stat k="Funding / h" w="min-w-[9ch]">
          {lf ? (
            <span className={signTone(lf.ratePpm)}>{fundingText(lf.ratePpm)}</span>
          ) : !px ? (
            <Skel w="7ch" wave={2} />
          ) : (
            "—"
          )}
        </Stat>
        <Stat k="Next funding" w="min-w-[8ch]">
          {next != null ? next > 0 ? left(next * 1000) : "due" : !px ? <Skel w="6ch" wave={3} /> : "—"}
        </Stat>
      </div>
      <Rule strong className="mt-4" />

      <div className="mt-5 grid items-start gap-x-8 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(320px,360px)]">
        {/* the left area: chart | book + trades, the tables right under them */}
        <div className="grid min-w-0 gap-y-8 max-lg:contents">
          <div className="grid min-w-0 gap-x-6 gap-y-6 max-lg:contents xl:grid-cols-[minmax(0,1fr)_280px]">
            <section className="min-w-0 max-lg:order-1" aria-label="Chart">
              <ProChart asset={asset} bare={bare} />
            </section>
            <section className="min-w-0 max-lg:order-3" aria-label="Order book and trades">
              <div className="flex gap-5 border-b border-rule pb-2 xl:hidden">
                {(["book", "trades"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={pane === k}
                    onClick={() => setPane(k)}
                    className={cx("text-[14px]", pane === k ? "font-medium text-fg" : "text-fg-2")}
                  >
                    {k === "book" ? "Order book" : "Trades"}
                  </button>
                ))}
              </div>
              <div className="max-xl:mt-3">
                <div className={cx(pane === "trades" && "max-xl:hidden")}>
                  <Label className="mb-2 hidden xl:block">Order book</Label>
                  {bookPane}
                </div>
                <div className={cx("xl:mt-6", pane === "book" && "max-xl:hidden")}>
                  <Label className="mb-2 hidden xl:block">Trades</Label>
                  {tradesPane}
                </div>
              </div>
            </section>
          </div>
          <section className="min-w-0 max-lg:order-4" aria-label="Your account">
            <ProTables asset={asset} />
          </section>
        </div>

        {/* the ticket: a right sidebar, sticky, scrolling on its own when taller than the screen */}
        <aside
          className="min-w-0 max-lg:order-2 lg:sticky lg:top-[calc(var(--header-h)+16px)] lg:max-h-[calc(100vh-var(--header-h)-32px)] lg:overflow-y-auto lg:pr-1"
          aria-label="Order ticket"
        >
          <ProTicket asset={asset} pickedPrice={picked} />
        </aside>
      </div>
    </div>
  );
}

function Stat({
  k,
  w,
  children,
}: {
  k: string;
  /** a min-width, so the figure holds its place before it is known */ w?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cx("grid gap-0.5", w)}>
      <Label>{k}</Label>
      <span className="tabular text-[15px]">{children}</span>
    </div>
  );
}
