---
title: Protection and liquidation
group: Concepts
order: 1
description: "How a contract that pays when your position loses lowers your margin and moves your liquidation price, with a worked example and its proof."
code:
  - program/programs/ankyra/src/math/margin.rs
  - program/programs/ankyra/src/engine/risk.rs
  - program/programs/ankyra/tests/e2e.rs
---

## The idea

A long SOL position loses money when SOL falls. **"SOL below K at T"** is a contract that pays **$1 at time T if SOL is below K**, and nothing otherwise. Hold both, and part of what the long loses in a fall comes back through the contract.

Ankyra's margin engine prices both **in the same scenarios**, so it sees the offset and asks for less margin. For a short, the matching protection is "SOL above K at T".

## Worked example

From the end-to-end test `protection_opens_and_saves_the_position`, run against the real program binary:

| | Without protection | With protection |
|---|---|---|
| Deposit | $100 | $100 |
| Position | long 15 SOL at $72 ($1,080) | long 15 SOL at $72, plus 100 × "SOL below $70" at $0.20 ($20) |
| Initial margin | **$108.00**: more than $100, **refused** | **$54.00**: opened, in one instruction |
| SOL dips to $69: equity | $34.46 | $123.41 |
| Maintenance margin at $69 | $51.75 | $51.22 |
| Result | **liquidatable** (equity < maintenance) | **safe** |

Why the numbers come out this way:

- **Without protection**, a SOL position needs 10% of its notional as initial margin: $1,080 × 10% = $108. That is more than the $100 deposit.
- **With protection**, the worst case the engine finds in a fall of up to 7.5% is much smaller. Below $70, every contract is worth close to $1. The margin falls to the floor of 5%: $54.
- **At $69**, the long has lost 15 × $3 = $45. The 100 contracts are now almost certain to pay $1 each, so the engine counts them at their model value less a 10% haircut: about $89. That keeps equity at $123.41, far above maintenance.

## How far protection can go

| | Without protection | With protection (best case) |
|---|---|---|
| SOL | initial margin 10% of notional: **10x** | floor 5%: **20x** |
| BTC | 5%: **20x** | 2.5%: **40x** |

More protection does not lower the margin below the floor. A small part of each position's margin (the buffer: 2.5% SOL, 1.25% BTC) is always required, protected or not. See [Margin, in plain words](/docs/margin).

## Liquidation

- **When.** Your account can be liquidated when its equity is below the **maintenance margin**, which is half of the initial margin. Anyone may call `liquidate`; the keeper does it in practice.
- **How.** The liquidator takes over part or all of your perp at the **oracle price**, not on the book.
- **The fee.** 1% of the notional taken over, paid only out of what your account still has: half to the liquidator, half to the market's fee pool, which is swept to the insurance fund.
- **Your orders.** Your resting perp orders on both perp markets are cancelled first.
- **Your protection stays yours.** Liquidation takes only the perp. The contracts stay in your account and pay at expiry if they win.

> **Note.** Maintenance values protection **by the model only**, never by the order book. If the only bidder pulled its bids, a book-based rule would value your protection at zero and could liquidate you. The test above checks this: with every bid pulled at $69, the account stays safe.

## Liquidation price on the ticket

The web app's ticket and Portfolio show the price at which equity would meet maintenance, with and without protection. They use the program's own parameters and the same formulas.
