---
title: "10 October 2025, priced"
group: Background
order: 0
description: "The evening crypto lost $19 billion to liquidations, run through Ankyra's margin engine: a SOL and a BTC long, with and without protection, minute by minute."
code:
  - web/src/lib/evidence/oct10.ts
  - web/src/lib/evidence/oct10Page.ts
  - web/src/content/oct10-2025.json
# Written by web/scripts/oct10-page.ts from web/src/lib/evidence/oct10Page.ts. Do not edit by hand: change the
# generator and run it again (pnpm test fails while this page and the engine disagree).
---

On 10 October 2025 more than $19 billion of crypto derivatives positions were liquidated in 24 hours, the largest liquidation event CoinGlass has recorded ([as Decrypt reported on 11 Oct 2025](https://decrypt.co/343941/bitcoin-ethereum-dogecoin-down-record-19-billion-crypto-liquidations)). That evening SOL fell 13.9% from 20:00 UTC to its low at 21:25, and BTC 8.3% to its low at 21:26.

This page asks Ankyra's order ticket what it would have said at 20:00 UTC that evening, before the fall, and runs that night's real one-minute prices past the two accounts it would have opened: a long on its own, and the same long with the protection the ticket picks by default on its nearest expiry, 12 hours away (for BTC it picks none that evening; the account takes the cheapest that does the job, as a trader would by hand). It does it for SOL and for BTC. Both longs were liquidated without protection; both stayed open with it.

Ankyra did not exist that night. These are its margin engine's figures on those prices, not on-chain transactions, and nothing in them is tuned to the outcome ([how the figures were made](#how-the-figures-were-made)).

## The prices

| | SOL | BTC |
|---|---:|---:|
| 20:00 UTC | $205.44 | $116,732 |
| The night's low | $176.85 at 21:25 | $107,000 at 21:26 |
| From 20:00 to the low | −13.9% | −8.3% |
| 23:40 UTC, where the record ends | $194.13 | $114,723 |

Each price is a one-minute candle's: its close at 20:00 and at the end, its lowest trade at the low.

## SOL: one order, priced twice

At 20:00 UTC the ticket is asked for a $500 long at 10x, the most SOL allows without protection. It buys 2.433 SOL on the book (SOL trades in steps of 0.001 SOL) at an average of $205.54.

| 10x SOL long, 2.433 SOL ($499.84) | Without protection | With protection |
|---|---:|---:|
| Minimum margin | $49.98 | $24.99 |
| Highest leverage allowed | 10x | 20x |
| Liquidation price | $193.54 | $162.39 |
| Room before liquidation | 5.8% | 21.0% |
| Protection, for 12 hours | — | $1.60 (0.32% of the position) |
| After that night | Liquidated at 20:59 UTC | Open |

Without protection the long was liquidated at 20:59 UTC, at $193.54. SOL closed back above that level at 21:30, 31 minutes later; the position was gone by then. With protection the liquidation price was $162.39, $14.46 under the night's low, and the long was never liquidated. At its closest, at 21:25, it still had $33.41 of equity over maintenance margin.

### Minute by minute

| UTC | SOL | Without protection | With protection |
|---|---|---:|---:|
| 20:00 | $205.44, the order | $27.49 over | $40.85 over |
| 20:59 | $193.06 at the minute's low | liquidated at $193.54 | $50.91 over |
| 21:25 | $176.85, the night's low | closed | $33.41 over |
| 21:30 | $195.47 at the close, back above $193.54 | closed | $54.96 over |
| 23:40 | $194.13 at the close, where the record ends | closed | $49.51 over |

Each figure is the account's equity over its maintenance margin at that minute's lowest price, a long's worst moment in the minute (at 20:00, at that minute's close). Under zero, an account is liquidated.

### What the $1.60 bought

- **The contract.** “SOL below $195.00 at 08:00 UTC, 11 Oct 2025”. Each pays $1 if SOL is below $195.00 then, and nothing otherwise.
- **Why this one.** The cheapest strike that moves liquidation far enough, among those fairly priced: the one the ticket pre-selects.
- **How many.** 80, so they pay $80.00 at most: the fewest that move liquidation at least 15% of the price further away than without protection.
- **The price paid.** $1.60 in all: 80 at $0.02. That is the market maker's offer at that price, from its own quote rule.
- **What the model said it was worth.** $0.012 each. At 62.2% volatility (30-day realized, up to the event) the model gave “SOL below $195.00 within 12 hours” a chance of 1.2%.

The contracts did their work long before they could pay anything. The engine prices the long and the contracts in the same scenarios, so it sees that a fall which costs the long money makes the contracts worth more: it asks for less margin, and it moves the liquidation price away ([Protection and liquidation](/docs/protection-and-liquidation)).

Whether they paid at 08:00 UTC the next morning is outside this record, which ends at 23:40 UTC with SOL at $194.13, below the strike: had it stayed there, they paid $80.00.

## BTC: one order, priced twice

At 20:00 UTC the ticket is asked for a $500 long at 20x, the most BTC allows without protection. It buys 0.0042 BTC on the book (BTC trades in steps of 0.0001 BTC) at an average of $116,767.

| 20x BTC long, 0.0042 BTC ($490.27) | Without protection | With protection, picked by hand |
|---|---:|---:|
| Minimum margin | $24.51 | $12.26 |
| Highest leverage allowed | 20x | 40x |
| Liquidation price | $113,137 | $104,346 |
| Room before liquidation | 3.1% | 10.6% |
| Protection, for 12 hours | — | $0.80 (0.16% of the position) |
| After that night | Liquidated at 20:56 UTC | Open |

Without protection the long was liquidated at 20:56 UTC, at $113,137. BTC closed back above that level at 21:33, 37 minutes later; the position was gone by then. With protection the liquidation price was $104,346, $2,654 under the night's low, and the long was never liquidated. At its closest, at 21:26, it still had $10.86 of equity over maintenance margin.

### Minute by minute

| UTC | BTC | Without protection | With protection |
|---|---|---:|---:|
| 20:00 | $116,732, the order | $14.71 over | $21.07 over |
| 20:56 | $112,941 at the minute's low | liquidated at $113,137 | $26.99 over |
| 21:26 | $107,000, the night's low | closed | $10.86 over |
| 21:33 | $113,449 at the close, back above $113,137 | closed | $28.01 over |
| 23:40 | $114,723 at the close, where the record ends | closed | $20.16 over |

### What the $0.80 bought

- **The contract.** “BTC below $113,750 at 08:00 UTC, 11 Oct 2025”. Each pays $1 if BTC is below $113,750 then, and nothing otherwise.
- **Why this one.** At that evening's quote the ticket pre-selects nothing for a 20x BTC long: every strike that moves liquidation far enough asks more than 2 times its model value (this one 3.0 times). The account here takes the cheapest that does, as a trader picking it by hand would.
- **How many.** 40, so they pay $40.00 at most: the fewest that move liquidation at least 7.5% of the price further away than without protection.
- **The price paid.** $0.80 in all: 40 at $0.02. That is the market maker's offer at that price, from its own quote rule.
- **What the model said it was worth.** $0.0066 each. At 28.2% volatility (30-day realized, up to the event) the model gave “BTC below $113,750 within 12 hours” a chance of 0.66%. Most of what was paid is the market maker's lowest price, not that chance.

Whether they paid at 08:00 UTC the next morning is outside this record, which ends at 23:40 UTC with BTC at $114,723, above the strike. If it was still there at 08:00, they paid nothing, and $0.80 was the whole price of keeping the position open.

## Why not a stop-loss, or more margin?

**A stop-loss.** Give the same SOL long a stop at $195.00, the strike its protection uses. The long holds 2.433 SOL bought at an average of $205.543. SOL first traded at or under $195.00 in the 20:59 UTC minute (it opened at $199.34 and fell to $193.06), so the stop would have sold at $195.00: a loss of $25.65, locked in, before slippage and fees. The long with protection stayed open. At 23:40 UTC, where the record ends, SOL was $194.13: the perp was $27.77 down from its $205.543, and its 80 contracts counted for $40.32 (the lower of the model's value and the market maker's bid then). Less the $1.60 they cost, it stood $10.95 up at that moment, against $25.65 down for the stop. On-chain a stop depends on a bot sending it and on the book at that moment. Ankyra has no stop orders today; they are on the roadmap.

**More margin.** Without protection, the engine's own rule needs $121.99 of margin to put the long's liquidation price at $162.39, where protection put it. That is 2.4 times the $49.98 of margin and $1.60 of protection the protected order takes: the same $499.84 long at 4x instead of 10x.

**What protection does not do.** It moves the liquidation price. It does not cap the loss, and it costs again every time it is renewed. A stop costs nothing until it fires. Once Ankyra has stops, the two can be held together.

## How the figures were made

- **Prices.** Coinbase Exchange public candles (USD) (coinbase), 1-minute candles, fetched 2026-12-02T14:01:18.076Z. The record is `web/src/content/oct10-2025.json`.
- **Volatility.** 1h closes, log returns, sample stdev, annualized ×√8760; 30d before the event (2025-09-10 → 2025-10-10 00:00 UTC): SOL 62.2%, BTC 28.2%. It is the figure the keeper would have posted that evening.
- **Strikes.** The keeper's listing rule at that price and volatility.
- **Prices paid for protection.** The market maker's quote rule at that price.
- **Margin and liquidation.** The shared margin engine, the same rules the program enforces. [Proofs](/docs/proofs) shows it matching the program.
- **The ticket.** The Trade page's own quote, asked at 20:00 UTC for a $500 long at the plain leverage limit (10x SOL, 20x BTC), with the protection it pre-selects.
- **The night.** Every minute after the order, each account is checked at that minute's lowest price, a long's worst moment. The first minute its equity falls under maintenance margin, it is liquidated at its liquidation price, or at the minute's opening price if the price opened below it.

## What this does not show

- Protection moves liquidation away. It does not remove it: a deeper or longer fall can reach the lower line.
- Protection costs something every time it is bought. This one ran 12 hours; [auto-renew](/docs/auto-renew) buys the next before it ends, at that moment's price, within the cap you set.
- Funding is left out. Over these hours it is small next to the moves.
- A liquidation is assumed to close at its level, with nothing lost to the book. A real close that night could have been at a worse price; that would not change which account was liquidated.
- The protection's price is this venue's market maker quote rule at 20:00, before the fall. Another market maker could have asked more.

## Run it yourself

```sh
cd web
pnpm exec tsx scripts/oct10-page.ts   # writes this page from the price record and the engine
pnpm test                             # fails if this page and the engine disagree
```
