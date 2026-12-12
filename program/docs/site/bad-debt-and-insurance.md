---
title: Bad debt and insurance
group: Concepts
order: 5
description: "What happens when a liquidated account can't cover its losses: a fixed waterfall of the account's cash, the insurance fund, a socialized loss, and recorded bad debt."
code:
  - program/programs/ankyra/src/instructions/perp.rs
  - program/programs/ankyra/src/engine/risk.rs
---

If the price gaps past an account's liquidation price, liquidating its perp can leave it with **less cash than it owes**. That shortfall is **bad debt**. Ankyra covers it in a fixed order, recorded on-chain at every step.

## The waterfall

Once a liquidated account holds no perp and no resting perp order, anyone may call `resolve_bankruptcy` on it. The keeper does this right after the last liquidation. The **deficit** is the account's cash shortfall: what its reservations need minus the cash it has. Its outcome contracts don't count here, because they might expire worthless.

```text
deficit
  1. the account's own cash          (already used up: that is why there is a deficit)
  2. the insurance fund              → pays as much as it holds
  3. socialized loss                 → the rest is charged to the opposite side of the
                                       asset that lost: shorts if a SOL long went bankrupt,
                                       in proportion to each asset's liquidation losses
  4. recorded bad debt               → only if nobody holds the opposite side
```

- **Step 3** works per lot, through a loss index. Each account on the paying side pays its share the next time it is touched, rounded against it.
- **The covered amount becomes debt** on the bankrupt account (`debt_e6`). If its contracts later win, the claim repays that debt first; the money goes to the fee pool and from there to insurance.
- **The liquidator** earns its fee only out of what the account still had, so a bankrupt account pays it nothing.

Events: `Liquidated`, then `BankruptcyResolved` with deficit, insurance used, socialized per asset, bad debt and the debt recorded; `SocializedLoss` per asset; `DebtRepaid` on later claims.

## The insurance fund

- A program-owned USDC account: `2ddR1C7tajehwSPhzZWNtaoZxzFhwveqsXq16kPk6bJ5`.
- It is empty on this deployment, so bad debt would go straight to step 3 until it holds something. A mainnet deployment would need a real fund.
- It grows from the market fee pools (taker fees and half of each liquidation fee), which anyone may sweep into it (`sweep_fees`). Anyone may also add to it (`fund_insurance`).
- `npm run verify` prints its balance and what it has paid out.

The end-to-end test `bad_debt_gap_through_bankruptcy` gaps SOL from $72 to $60 and checks each step: insurance pays first; with thin insurance the shorts pay exactly the rest; the bankrupt account ends at zero.
