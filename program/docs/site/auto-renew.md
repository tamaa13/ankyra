---
title: Auto-renew
group: Concepts
order: 6
description: "Protection can renew itself before it expires, into the next expiry at the same strike, only within a window before expiry and never above the cost you allow."
code:
  - program/programs/ankyra/src/instructions/roll.rs
---

Protection has an expiry; your perp doesn't. **Auto-renew** lets the keeper replace expiring protection with the same protection at the next expiry, so a long-lived position stays protected.

## Switching it on

Auto-renew is **per protection position**, and it is off unless you switch it on:
- The web app's ticket switches it on with a cap when you open protected.
- Portfolio has a switch per protection.
- On-chain it is `set_auto_roll(market, max_premium)`, which only the owner can sign. Setting the cap to 0 switches it off.

## What the keeper may do, and nothing more

The keeper's `roll_protection` closes the old contracts and opens new ones in one transaction. The program enforces every rule:

| Rule | Value |
|---|---|
| When | Only inside the **window** before the old expiry: the last **6 hours**, or the last quarter of the contract's life if that is shorter (an hourly contract listed 90 minutes ahead: 22.5 minutes) |
| Into what | The **same asset, side and strike** |
| Which expiry | A series of the same or a slower cadence, at least one period later: 10-minute → 10 minutes later, hourly → next hour, daily → next day, Friday's weekly → next day. The new expiry must also lie beyond the new contract's own window, so a renewed position can't be renewed again in the same window |
| How much | At most as many contracts as you hold; it closes exactly as many as it reopens |
| Selling the old | Not below **90% of its model value** |
| Cost | The net premium must not exceed **your cap** |

If renewing would cost more than your cap, or the book can't fill it, or you lack the cash, the transaction still succeeds but trades nothing. It emits `RollSkipped` with the reason (1 above cap, 2 no liquidity, 3 no cash), the estimate and your cap. The web app shows that as a warning on the protection, and the keeper tries again until expiry.

When a renewal succeeds, `ProtectionRolled` records what was closed, what was opened and the premium. Your opt-in moves to the new contract.

> **Note.** The cap is per renewal. A daily protection renews at most once a day; the rule on series cadence exists so a keeper can't chain renewals through markets listed seconds apart.
