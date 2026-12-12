---
title: Margin, in plain words
group: Concepts
order: 2
description: "Equity, initial and maintenance margin, how protection is credited, and why the credit differs between opening a position and liquidating one."
code:
  - program/programs/ankyra/src/math/margin.rs
  - program/programs/ankyra/src/engine/risk.rs
  - program/programs/ankyra/src/math/fixed.rs
---

## Equity

Your **equity** is:

- your cash in the margin account;
- plus your perps' profit or loss at the oracle price;
- minus funding and any socialized loss you owe but haven't paid yet;
- plus what your outcome contracts are worth (contracts you sold count against you).

Contracts are valued by the **model**: the chance that the price ends above or below K at T, given a volatility σ. Anything counted in your favour takes a **10% haircut**.

## Initial margin (IM)

IM asks: **if the price moved anywhere within a range right now, what is the worst your account could lose?**

- **Range:** ±7.5% for SOL, ±3.75% for BTC.
- **Scenarios:** 13 prices across that range, plus two prices just around each strike you hold.
- **Between scenarios:** each position is taken at the worse end of every gap, so no strike can hide between two scenario prices.

```text
IM = buffer + max(worst loss, floor)          (in % of perp notional)

           buffer   floor   range    unprotected IM   lowest IM
SOL        2.5%     2.5%    ±7.5%    10%  (10x)       5%   (20x)
BTC        1.25%    1.25%   ±3.75%   5%   (20x)       2.5% (40x)
```

You need **equity ≥ IM** to open or increase risk, and to withdraw.

## Maintenance margin (MM)

**MM = half of IM.** When equity falls below MM, anyone may liquidate the perp ([Protection and liquidation](/docs/protection-and-liquidation)).

## How contracts count: the asymmetric credit

| Check | A contract counts as | Why |
|---|---|---|
| **Initial** (open, increase, withdraw) | the lower of the best live **bid** and the **model**, less 10% | You can't borrow against a value nobody would pay you right now |
| **Maintenance** (liquidation) | the **model**, less 10% | A liquidation must never hinge on a thin book. Pulling bids would otherwise be a way to liquidate protected accounts |

The model's inputs are the oracle price and the keeper's σ, which is on-chain in Config. If σ hasn't been updated for **6 hours**, new risk that relies on the model pauses (`SigmaStale`); liquidation keeps working with the last σ.

## Rules that keep margin honest

- **Price band.** A perp order must be priced within ±5% (SOL) / ±2.5% (BTC) of the oracle. A resting order the price has moved away from is cancelled when someone meets it, never filled.
- **Resting perp orders need cash.** Each resting perp order must be backed by free **cash** of 15% (SOL) / 7.5% (BTC) of its notional. Contracts and unrealized profit don't count. Anyone may cancel the orders of an account that no longer passes the initial check (`cancel_unbacked`).
- **Closing below IM.** If your equity is below IM, you can still reduce a position. The fill must not take equity below zero or make you less healthy against maintenance: no dumping a position to a friend at the edge of the band.
- **Outcome orders reserve their worst case.** A resting YES bid reserves its full cost; a resting ask reserves $1 minus its price per contract.
- **Rounding** always goes against the account.

All math is integer fixed point (no floating point), so every node computes exactly the same margin. The heaviest instruction we measured (a resting order on an account with 8 contracts and 2 perps) uses about 120,000 compute units.
