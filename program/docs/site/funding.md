---
title: Funding
group: Concepts
order: 4
description: "Perps pay or receive funding every hour toward the oracle price; the rate follows the book's premium, capped at 0.05% an hour."
code:
  - program/programs/ankyra/src/instructions/perp.rs
---

A perpetual has no expiry, so something must keep its price near the index. That is **funding**: when the perp trades above the oracle price, longs pay shorts; below it, shorts pay longs.

## The rate

Once an hour, anyone may call `crank_funding` on a perp market (the keeper does). The program:

1. takes the **mid** of the live book: the best bid and best ask that haven't expired. If either side is empty, the mid is the oracle price;
2. computes the **premium** = (mid − oracle) / oracle;
3. sets the **hourly rate** = premium ÷ 8, capped at **±0.05% an hour** (±500 ppm);
4. adds rate × oracle price × hours elapsed to the market's funding index. If the crank was missed, at most 24 hours are charged at once.

A positive rate means **longs pay**; a negative one means shorts pay.

## Paying it

Funding is not moved hour by hour. Each position records the funding index it last paid up to. Whenever the position trades or is liquidated, the difference is settled into your cash, rounded against you.

Until then, every margin check already subtracts what you owe from your equity, so funding can never hide a shortfall. Funding is zero-sum between longs and shorts and never creates value; the end-to-end tests check this after every step.

> **Note.** The mid comes from a thin book, so a small order can nudge it. The cap keeps the effect to at most 0.05% of notional an hour.
