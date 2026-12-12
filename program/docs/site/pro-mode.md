---
title: Pro mode
group: Get started
order: 4
description: "The Trade page with the order book, recent trades, limit orders, reduce-only, post-only, an order expiry and the protection's strike, still in one signature."
code:
  - web/src/components/pro/ProTicket.tsx
  - web/src/components/pro/lib/math.ts
  - program/programs/ankyra/src/instructions/trade.rs
---

Trade has two views of the same account: **Simple** (size, leverage and a Protect switch) and **Pro**. Switch between them with **Simple / Pro** at the right of the SOL-PERP / BTC-PERP row on Trade; the app remembers your choice. Positions, orders and protection are the same in both.

## The screen

| Part | What it shows |
|---|---|
| Price line | The oracle price the program margins at, the best bid and ask, the spread in basis points, this hour's funding rate and the time to the next funding |
| Chart | The same chart as Simple, with your position's liquidation price with protection and without it |
| Order book | Asks above the spread, bids below, each with its size and the running total (in the asset or in USD). A dot marks your own orders. Click a level to put its price in the ticket |
| Trades | The latest fills on this perp, read from the program's own `Fill` events. Buy or Sell is the side that took liquidity |
| Positions | Size, entry, mark, result, the liquidation price with protection and without it, funding owed, and **Close** (the same close as in Simple) |
| Open orders | Each resting order with its price, size and expiry; **Cancel** one, or **Cancel all** on a market |
| History and Funding | What the account did, and each hourly funding with its rate |

Colour only ever says direction (bids and buys in one colour, asks and sells in the other) or profit and loss. The words are always there too.

## The ticket

| Field | What it does |
|---|---|
| **Long / Short** | The side |
| **Market / Limit** | Market fills against the book at once, up to a worst price a little past the best one and never outside the price band; what doesn't fill is cancelled, and the ticket says what did. Limit trades at your price or better and rests on the book for the rest |
| **Size** | In the asset or in USDC (the **⇄** button switches) |
| **Leverage** (market) | 1x up to 10x (SOL) / 20x (BTC) plain. Past that the order exists only with protection, so the ticket switches **Protect** on; up to 20x (SOL) / 40x (BTC) |
| **Reduce-only** (market) | The order can only shrink your position. The ticket sizes it to the position and shows the worst price it accepts |
| **Post-only** (limit) | The order only rests. If it would trade at once, the program refuses it |
| **Order expiry** | None, 1 min, 5 min, 1 h or 1 day. See below |
| **Protect** (market) | The protection's expiry, then its strike from the listed ladder, each with the contracts it takes, its cost and its cost per day |
| **Auto-renew** | The keeper renews the protection before it ends, at no more than the cap per renewal. The cap starts at three times what the protection cost, and never under $5. The rule is the same as Simple's: if you switched auto-renew off for this protection while its position was open, adding to it keeps it off, unless you type a cap here |

The summary under the fields depends on the order:
- **Market:** notional, entry from the book, margin and liquidation without and with protection, the protection's contracts and cost, fee and spread, and what comes from your wallet.
- **Limit:** notional, how much fills at once and how much rests, the cash it needs, the most leverage a resting order can carry, and what comes from your wallet.
- **Reduce-only:** how much it closes and the worst price.

## Order expiry

Any order can carry an expiry time:
- The program refuses the order if the transaction lands at or after that time (error `OrderExpired`).
- A resting order can't fill after it, and it no longer counts as the best price on the book. Anyone may remove it with `prune_expired`, which releases what it reserved.
- **None** on a limit order means good till cancelled.

The team's market maker puts an expiry on every quote, so if it stops, its quotes stop filling by themselves.

## What a limit order needs

A resting perp order is backed by free cash, because it can fill at any time while you are away: 15% of its notional on SOL and 7.5% on BTC (the margin of a plain position plus the price band). So the most leverage a resting order can carry is about 6.7x (SOL) / 13.3x (BTC). Protection doesn't lower what a resting order needs, so Protect is offered on market orders only.

## One signature

Every order is one transaction and one signature, and the relay pays the fee:
- **Market with protection:** what the order needs is deposited, the protection is bought and the perp opened in one instruction with one margin check (`place_protected`, or `place_protected_with_expiry` with an order expiry), and auto-renew is set. The protection must fill in full: if the book cannot fill all of it at your price, for example while the market maker re-quotes, nothing opens and you can try again.
- **Limit:** the deposit and the order.
- **Reduce-only** that closes the whole position also switches off the auto-renew of that asset's protection, since there is nothing left for it to protect.

## What the program checks

| Check | Error |
|---|---|
| A perp order priced outside ±5% (SOL) / ±2.5% (BTC) of the oracle | `BadPrice` |
| Reduce-only on an order that could rest (reduce-only is for immediate orders) | `InvalidParams` |
| Reduce-only that would grow the position | `ReduceOnlyViolation` |
| Post-only that would cross the book | `PostOnlyWouldCross` |
| An order expiry that is not in the future | `OrderExpired` |
| A market order with protection whose protection cannot fill in full | `ProtectionNotFilled` (nothing opens) |
| Not enough free cash or margin after the order | the margin check's error |

The full list: [Events and errors](/docs/events-and-errors) and [Instructions](/docs/instructions).
