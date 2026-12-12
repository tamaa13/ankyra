"use client";
// The perp's order book: asks above the spread (best at the bottom), bids below (best at the top), each row a price,
// its size and the running total, with a depth bar tinted faintly in its side's direction colour (asks down, bids up;
// the only colour). A click on a level hands its price to the ticket. Expired quotes are already
// out of the book the venue gives (the live book). Each side always has `rows` rows, from the first paint:
// bars (components/ui/Loading) until the book is read, so data arriving never changes a height. It reads like a book:
// the asks stack up against the spread with "Asks" right under them, the bids hang from the spread with "Bids" right
// over them, and the blank rows are at the outer ends (above the asks, below the bids). The two labels sit against
// the spread line, so they never move. The bars sit in rows built like the real ones, so they are exactly as tall.

import { Label } from "@/components/ui";
import { Skel, SrStatus } from "@/components/ui/Loading";
import { cx } from "@/lib/cx";
import type { Asset } from "@/lib/engine/params";
import { price as fmtPrice, size as fmtSize, usd } from "@/lib/format";
import type { Book } from "@/lib/venue/sim";
import { depthOf, type DepthRow } from "./lib/math";

export function OrderBook({
  asset,
  book,
  rows = 10,
  mine = [],
  totalIn = "asset",
  loading = false,
  onPick,
  onTotalIn,
}: {
  asset: Asset;
  book: Book;
  /** the venue has not been read yet: bars where the levels will be */
  loading?: boolean;
  rows?: number;
  /** prices where the account has a resting order, marked in the row */
  mine?: number[];
  totalIn?: "asset" | "usdc";
  onPick?: (price: number, side: "bid" | "ask") => void;
  onTotalIn?: (u: "asset" | "usdc") => void;
}) {
  const d = depthOf(book, rows);
  const asks = [...d.asks].reverse();
  const pad = (side: "bid" | "ask", i: number) => (
    // (keyed by its slot, so a blank row stays where it is when levels arrive above it)
    <div
      key={`${side}-slot-${i}`}
      aria-hidden
      className="grid grid-cols-[1fr_1fr_1fr] items-center gap-2 py-[3px] text-right text-[13px] tabular"
    >
      <span className="text-left">{loading ? <Skel w="4.6ch" wave={i} /> : "\u00a0"}</span>
      <span>{loading && <Skel w="4ch" wave={i} />}</span>
      <span>{loading && <Skel w="4.4ch" wave={i} />}</span>
    </div>
  );
  const sideOf = (levels: DepthRow[], side: "bid" | "ask", empty: string) => {
    const real = levels.slice(0, rows).map((r) => row(r, side));
    const n = Math.max(0, rows - real.length);
    const pads = Array.from({ length: n }, (_, i) => pad(side, side === "ask" ? i : real.length + i));
    return (
      <div className="relative">
        {side === "ask" ? [...pads, ...real] : [...real, ...pads]}
        {!loading && !real.length && (
          <p className={cx("absolute inset-x-0 py-[3px] text-[13px] text-fg-3", side === "ask" ? "bottom-0" : "top-0")}>
            {empty}
          </p>
        )}
      </div>
    );
  };
  const isMine = (p: number) => mine.some((m) => Math.abs(m - p) < 1e-9);
  const row = (r: DepthRow, side: "bid" | "ask") => (
    <button
      key={`${side}${r.price}`}
      type="button"
      onClick={() => onPick?.(r.price, side)}
      aria-label={`${side === "ask" ? "Ask" : "Bid"} ${fmtPrice(asset, r.price)}, ${fmtSize(asset, r.size)} ${asset}. Use this price.`}
      className="rowtint relative grid w-full grid-cols-[1fr_1fr_1fr] items-center gap-2 py-[3px] text-right text-[13px] tabular [--tint-bleed:0px]"
    >
      <span
        aria-hidden
        className={cx("absolute inset-y-[2px] right-0 -z-10", side === "bid" ? "bg-up/10" : "bg-down/10")}
        style={{ width: `${Math.max(2, r.share * 100)}%` }}
      />
      <span className={cx("text-left font-medium", side === "bid" ? "text-up" : "text-down")}>
        {isMine(r.price) && (
          <span className="mr-1 text-fg" title="Your order">
            •
          </span>
        )}
        {fmtPrice(asset, r.price)}
      </span>
      <span className="text-fg-2">{fmtSize(asset, r.size)}</span>
      <span className="text-fg-3">{totalIn === "asset" ? fmtSize(asset, r.total) : usd(r.totalUsd, false)}</span>
    </button>
  );
  return (
    <div className="min-w-0">
      <div className="grid grid-cols-[1fr_1fr_1fr] gap-2 pb-2 text-right">
        <Label className="text-left">Price</Label>
        <Label>Size {asset}</Label>
        <button
          type="button"
          className="label text-right text-fg-3 hover:text-fg"
          onClick={() => onTotalIn?.(totalIn === "asset" ? "usdc" : "asset")}
          title="Show the running total in the other unit"
        >
          Total {totalIn === "asset" ? asset : "USD"}
        </button>
      </div>
      <div className="relative isolate">
        {sideOf(asks, "ask", "No asks on the book.")}
        <Label className="block pt-1">Asks</Label>
        <div className="my-1 flex items-baseline justify-between border-y border-rule py-1.5 text-[13px] tabular">
          <Label>Spread</Label>
          <span className="text-fg-2">
            {d.spread != null ? (
              `${fmtPrice(asset, d.spread)} · ${d.spreadBps!.toFixed(1)} bps`
            ) : loading ? (
              <Skel w="10ch" />
            ) : (
              "—"
            )}
          </span>
        </div>
        <Label className="block pb-1">Bids</Label>
        {sideOf(d.bids, "bid", "No bids on the book.")}
        {loading && <SrStatus>Loading the order book</SrStatus>}
      </div>
    </div>
  );
}
