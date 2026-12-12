---
title: Instructions
group: Reference
order: 2
description: "Every instruction the program exposes, who must sign it, and what the program checks before it does anything."
code:
  - program/programs/ankyra/src/lib.rs
  - program/INTERFACE.md
---

"Signs" lists the accounts that must sign. "Payer" is any account that pays rent; on the web it is the relay. Exact account lists and argument types are in the IDL and in `program/INTERFACE.md`.

## Your margin account (signed by you, the owner)

| Instruction | Signs | What it does and checks |
|---|---|---|
| `init_user(sub_id)` | owner, payer | Creates margin account `["user", owner, sub_id]` |
| `deposit(amount)` | owner | Wallet USDC → vault; credits your cash |
| `withdraw(amount)` | owner | Vault → wallet. Afterwards the account must still pass the initial margin check, and cash must cover what resting orders reserve |
| `place_order(args)` | owner | One order: limit, IOC or post-only; reduce-only for IOC. Price band for perps, margin check after matching |
| `place_orders(orders)` | owner | Up to 8 orders on one market, one margin check |
| `place_orders_with_expiry(orders, expires_at)` | owner | As `place_orders`. Every order is refused if it lands at or after `expires_at`, and can fill only before it |
| `place_protected(perp, outcome)` | owner | A perp order and a protection order in one instruction with one margin check. The protection must fill in full, or nothing opens (`ProtectionNotFilled`). Emits `ProtectedOpened` with margin without and with the protection |
| `place_protected_with_expiry(perp, outcome, expires_at)` | owner | As `place_protected`, with both orders refused if it lands at or after `expires_at` |
| `cancel_order(order_id, client_order_id)` | owner | By order id, or by client id when the order id is 0 (a live order is preferred over an expired one) |
| `cancel_all()` | owner | All your orders on one market |
| `set_auto_roll(max_premium)` | owner | Turns auto-renew on for one protection position with a cap per renewal; 0 turns it off |
| `faucet(amount)` | owner, payer | **Devnet build only.** Mints up to 10,000 mock USDC to your wallet |

## Anyone may call

| Instruction | Signs | What it does and checks |
|---|---|---|
| `settle_outcome()` | (none) | After expiry, settles from the asset's oracle with the first push at or after expiry (from its ring of recent pushes); refuses while there is none or once the ring no longer proves it; late if > 120 s after |
| `claim()` | (none) | Pays a settled position: $1 per winning contract, debt repaid first; frees the slot |
| `crank_funding()` | (none) | Once an hour per perp: funding from the live book mid vs the oracle, capped at 0.05%/h |
| `liquidate(max_lots)` | liquidator's owner | Only if the target's equity < maintenance. Takes over up to `max_lots` of its perp at the oracle price and cancels its perp orders on both markets. The liquidator's own account must pass the initial check afterwards |
| `resolve_bankruptcy()` | (none) | Only for an account with no perp, no resting perp order and a cash shortfall. Runs the [waterfall](/docs/bad-debt-and-insurance) |
| `cancel_unbacked()` | (none) | Cancels an account's orders on one market, only if that account fails the initial check |
| `prune_expired()` | (none) | Cancels expired orders on one market whose owners are passed, releasing what they reserved |
| `sweep_fees()` | (none) | Moves a market's fee pool into the insurance fund |
| `fund_insurance(amount)` | funder | Adds USDC to the insurance fund |

## The keeper (Config.keeper)

| Instruction | Signs | What it does and checks |
|---|---|---|
| `init_market(args)` | keeper, payer | Lists an outcome market (above/below K at T, with a series: hourly, daily, weekly or 10-minute) |
| `close_market()` | keeper | Closes an outcome market only when nothing is owed: no holders, no escrow, no pairs, no orders; an unsettled one only until 5 minutes before expiry. The rent goes back to the keeper |
| `set_sigma(asset, sigma)` | keeper | Posts the volatility used by the outcome model; it goes stale after 6 hours |
| `roll_protection(args)` | keeper | Renews a protection position whose owner opted in, within every [auto-renew rule](/docs/auto-renew) |

The keeper can't move user funds, trade for a user (except an opted-in renewal within its rules), enter a price, or touch the vault. It does post σ, which feeds the outcome model; see [Limits, stated](/docs/limits).

## The admin (Config.admin)

| Instruction | Signs | What it does and checks |
|---|---|---|
| `init_config(args)` | admin, payer | One-time setup |
| `set_asset(asset, params)` | admin | Oracle, σ and risk parameters; the lot and tick sizes are frozen once the perp exists |
| `set_keeper(keeper)` | admin | Rotates the keeper key |
| `pause_market()` | admin | Only when that market's oracle has been stale for more than **30 minutes**. There is no way to settle at a typed price |
| `resume_market()` | admin | Un-pauses a paused market |
| `init_oracle(asset, price, publish_time)` | admin, payer | Creates the asset's price account with a first price |
| `set_oracle_params(authority, max_jump, max_skew)` | admin | Sets who may push prices and the guards: the jump cap (at most 50%) and the clock skew (at most 300 s) |

## The oracle authority (Config.oracle_authority)

| Instruction | Signs | What it does and checks |
|---|---|---|
| `push_price(asset, price, publish_time)` | oracle authority | Writes CoinGecko's price and timestamp: positive, strictly newer than the last, not ahead of the clock, and at most the jump cap from the last price ([Settlement and the oracle](/docs/settlement)) |
