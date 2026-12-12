"use client";
// The perp's recent trades, read from the program's Fill events in the market's own transactions (devnet). The side is
// the taker's: Buy or Sell in words, and the price in the up or down colour (never colour alone). Each row links to its transaction.
// The list always has `rows` rows, from the first paint: bars while the first fills are read (components/ui/Loading),
// blank rows below the fills, and a sentence only where it says something (none among the transactions read), laid
// over the empty rows. So fills arriving never move what is below it.

import { Label } from "@/components/ui";
import { Skel, SrStatus } from "@/components/ui/Loading";
import { cx } from "@/lib/cx";
import type { Asset } from "@/lib/engine/params";
import { clock, price as fmtPrice, size as fmtSize } from "@/lib/format";
import type { Trade } from "./lib/math";

export function RecentTrades({
  asset,
  trades,
  available,
  scanned = 0,
  rows = 6,
}: {
  asset: Asset;
  trades: Trade[];
  available: boolean;
  /** transactions read so far */ scanned?: number;
  rows?: number;
}) {
  const shown = available ? trades.slice(0, rows) : [];
  const loading = available && trades.length === 0 && !scanned;
  const message = !available
    ? "Trades are read from the program's fill events on devnet."
    : trades.length === 0 && scanned
      ? `No trades among the market's last ${scanned} transactions read.`
      : null;
  return (
    <div className="min-w-0">
      <div className="grid grid-cols-[1fr_1fr_auto] gap-2 pb-2 text-right">
        <Label className="text-left">Price</Label>
        <Label>Size {asset}</Label>
        <Label className="w-[52px]">Time</Label>
      </div>
      <div className="relative">
        {shown.map((t) => (
          <a
            key={`${t.sig}${t.price}${t.size}`}
            href={`https://explorer.solana.com/tx/${t.sig}?cluster=devnet`}
            target="_blank"
            rel="noreferrer"
            title={`${t.side === "long" ? "Buyer" : "Seller"} took the book · open the transaction`}
            className="rowtint grid grid-cols-[1fr_1fr_auto] items-center gap-2 py-[3px] text-right text-[13px] tabular [--tint-bleed:0px]"
          >
            <span className="flex items-center gap-1.5 text-left">
              <span className={cx("label w-8 shrink-0", t.side === "long" ? "text-up" : "text-down")}>
                {t.side === "long" ? "Buy" : "Sell"}
              </span>
              <span className={t.side === "long" ? "text-up" : "text-down"}>{fmtPrice(asset, t.price)}</span>
            </span>
            <span className="text-fg-2">{fmtSize(asset, t.size)}</span>
            <span className="w-[52px] text-fg-3">{clock(t.at * 1000)}</span>
          </a>
        ))}
        {Array.from({ length: Math.max(0, rows - shown.length) }, (_, i) => (
          // (keyed by its slot, so a blank row stays where it is when fills arrive above it)
          <div
            key={`slot-${shown.length + i}`}
            aria-hidden
            className="grid grid-cols-[1fr_1fr_auto] items-center gap-2 py-[3px] text-right text-[13px] tabular"
          >
            <span className="flex items-center gap-1.5 text-left">
              <span className="label w-8 shrink-0">{loading ? <Skel w="3ch" wave={i} /> : "\u00a0"}</span>
              <span>{loading ? <Skel w="4.6ch" wave={i} /> : "\u00a0"}</span>
            </span>
            <span>{loading && <Skel w="4ch" wave={i} />}</span>
            <span className="w-[52px]">{loading && <Skel w="4.4ch" wave={i} />}</span>
          </div>
        ))}
        {loading && <SrStatus>Loading the latest trades</SrStatus>}
        {message && <p className="absolute inset-x-0 top-0 py-[3px] text-[13px] leading-snug text-fg-3">{message}</p>}
      </div>
    </div>
  );
}
