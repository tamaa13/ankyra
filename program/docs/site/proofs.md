---
title: Proofs
group: Background
order: 2
description: "Each claim we make, next to a test you can run."
code:
  - program/programs/ankyra/tests/e2e.rs
  - program/programs/ankyra/tests/oracle.rs
---

Every claim below has a test in `program/programs/ankyra/tests` (`cargo test -p ankyra`, run against the real program binary). Devnet amounts are mock USDC.

## Product

| Claim | Proof |
|---|---|
| One signature opens a perp and its protection, past the plain leverage limit | test `protection_opens_and_saves_the_position` |
| Protection lowers margin: exactly 10x / 20x without, up to 20x / 40x with | test `leverage_caps_are_10x_without_protection` |
| Protection moves the liquidation: at $69 the protected account is safe and the same unprotected one is liquidatable | test `protection_opens_and_saves_the_position` |
| Pulling bids can't liquidate a protected account | same test, with every bid pulled |
| Auto-renew within the cap, skip above it | test `auto_roll_before_expiry_cap_and_closed_positions` |
| Prices come only from the oracle authority, within its guards | tests in `tests/oracle.rs` (wrong signer, older or future timestamp, zero price, jump cap) |
| Outcomes settle from the first push at or after expiry; nobody else can enter a price | tests `settlement_waits_for_a_push_at_or_after_expiry`, `a3_settlement_first_push_at_or_after_t`, `settlement_refuses_when_the_ring_no_longer_proves_the_first_push` |

## Safety

| Claim | Proof |
|---|---|
| The vault holds exactly what the program owes | the solvency fuzzer (`tests/fuzz.rs`) checks it after every random step; `npm run verify` reads it on devnet |
| An off-market order can't drain the vault | tests `c1_offmarket_order_cannot_drain_vault`, `c1_resting_orders_carry_band_charge` |
| An expired order is never filled | tests `expired_perp_order_is_cancelled_and_cash_backing_released`, `placing_an_expired_order_fails` |
| Partial liquidations get no insurance; only the configured oracle settles | tests `h1_partial_liquidation_gets_no_insurance`, `h2_settlement_only_from_configured_price_account` |
| A stale oracle stops new risk | test `the_engine_refuses_a_stale_push` |
| A protected order opens both legs or nothing | tests `protected_order_is_fill_or_kill_for_the_protection` (protection filled 0, partly, in full), `protected_order_with_expiry` |
| The margin engine matches an independent reference | test `vectors.rs`: 504 price cases within 7.4e-6 of the bots' TypeScript, the program always the more conservative side |

## Not claimed

- **A devnet liquidation:** it needs a real price move across a liquidation price, and we don't fake prices. The proof is the tests above.
