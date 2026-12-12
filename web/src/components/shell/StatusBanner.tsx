"use client";
// What the chain says about upkeep, in plain words under the header. Read from accounts only (lib/client view.ts
// health): no server of ours is asked, so it is true wherever the app is hosted. It informs and never blocks:
// closing and withdrawing do not depend on the keeper or the market maker. Two lines say why the page has no price
// (without them both would leave "Reading the price" with no word why, and the header's dot is hidden on a phone): devnet
// not answering (reads failing for 10 s), and an oracle price older than the program takes (the pusher is late).
import { useRef } from "react";
import { useChainStale, useHealth } from "@/lib/client";
import { clock } from "@/lib/format";
import { useNow } from "@/lib/now";

/** how long a book must have been one-sided before the page says so: quotes are replaced every few minutes, and the
 *  moment between the old ones running out and the new ones landing is not a pause */
const GRACE_MS = 20_000;
/** how long reads of the chain must have been failing before the page says devnet is not answering: one read that
 *  fails (a busy endpoint answering 429 once) and the next one that works is not an outage */
const UNREACHABLE_GRACE_MS = 10_000;

/** the program's age bound in words: 300 → "5 minutes" */
const span = (s: number) => (s % 60 === 0 ? `${s / 60} minute${s === 60 ? "" : "s"}` : `${s} seconds`);

/** the items that have been in `items` without a break for at least `ms` */
function useHeld(items: readonly string[], ms: number): string[] {
  const since = useRef(new Map<string, number>());
  const now = useNow();
  for (const k of [...since.current.keys()]) if (!items.includes(k)) since.current.delete(k);
  // (before mount `now` is 0 and nothing is held yet)
  if (now) for (const k of items) if (!since.current.has(k)) since.current.set(k, now);
  return items.filter((k) => now > 0 && now - (since.current.get(k) ?? now) >= ms);
}

export function StatusBanner() {
  const h = useHealth();
  const paused = useHeld(h?.liquidityPaused ?? [], GRACE_MS);
  // (devnet not answering: said even before anything was read, when there is no health to read at all)
  const unreachable = useHeld(useChainStale() ? ["devnet"] : [], UNREACHABLE_GRACE_MS).length > 0;
  const late = h?.oracleLate ?? [];
  if (!unreachable && (!h || (!paused.length && h.keeperDelayedSince === null && !late.length))) return null;
  return (
    <div role="status" className="border-b border-rule bg-raised">
      <div className="wrap flex flex-col gap-1.5 py-2.5 text-[13px] leading-snug text-fg">
        {unreachable && (
          <p className="flex items-baseline gap-2.5">
            <span aria-hidden className="size-[7px] shrink-0 translate-y-[-1px] border-[1.5px] border-fg" />
            <span>
              <span className="font-medium">Devnet is not answering.</span> The page keeps what it last read and tries
              again on its own. Nothing can be sent until it answers.
            </span>
          </p>
        )}
        {late.map((o) => (
          <p key={o.asset} className="flex items-baseline gap-2.5">
            <span aria-hidden className="size-[7px] shrink-0 translate-y-[-1px] border-[1.5px] border-fg" />
            <span>
              <span className="font-medium">
                {o.asset} price not updated since {clock(o.since * 1000)}.
              </span>{" "}
              The program takes a price at most {span(o.maxAge)} old, so anything that needs it waits for the next
              update.
            </span>
          </p>
        ))}
        {paused.length > 0 && (
          <p className="flex items-baseline gap-2.5">
            <span aria-hidden className="size-[7px] shrink-0 translate-y-[-1px] border-[1.5px] border-fg" />
            <span>
              <span className="font-medium">Liquidity paused on {paused.join(" and ")}.</span> One side of the book has
              no quotes, so a new order may not fill. Closing at the quotes that are there and withdrawing are not
              affected.
            </span>
          </p>
        )}
        {h && h.keeperDelayedSince !== null && (
          <p className="flex items-baseline gap-2.5">
            <span aria-hidden className="size-[7px] shrink-0 translate-y-[-1px] border-[1.5px] border-fg" />
            <span>
              <span className="font-medium">Keeper delayed since {clock(h.keeperDelayedSince * 1000)}.</span> Funding or
              a settlement is running late. The app settles the markets you hold by itself, and withdrawing is not
              affected.
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
