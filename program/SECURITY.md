# Ankyra program: security notes

Status: **hackathon devnet build. Not audited.** This file is the authors' self-review plus three independent AI review passes (§8, §8b, §8c). The first found a critical bug, and all three found economic holes; all are fixed or documented here. It is not a professional audit. Do not deploy to mainnet or hold real funds with it.

- Program: `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF` (devnet). Versions are those of [INTERFACE.md](INTERFACE.md).
- Upgrade authority: a single devnet deployer key (`7dGrYd…`). On mainnet this would be a multisig with a timelock.
- Scope: `programs/ankyra/src` (Anchor 1.2.2). Out of scope: the off-chain keeper, market maker, CoinGecko pusher (trusted, §0) and web app; Anchor and SPL Token (trusted dependencies); the Solana runtime.

## 0. The oracle's trust model, stated plainly

Prices are **written by our own key**, not by an independent oracle network. The team's off-chain pusher reads CoinGecko's `/simple/price` (a new `last_updated_at` about every 25–30 s) and calls `push_price` with the oracle authority key in Config. Devnet only, mock USDC.

- **What you trust.** You trust that the oracle authority pushes CoinGecko's price honestly and on time, and that CoinGecko's aggregate is right.
  - Whoever holds the oracle authority key can move prices within the guards, and so can move margin, funding, liquidations and settlement.
  - The admin key can change the authority and the guards.
- **What the program enforces on every push** (exact rules in INTERFACE §0):
  - only the oracle authority signs;
  - a positive price;
  - a strictly newer timestamp, so no replays and no going back;
  - no more than the clock skew ahead of the cluster clock;
  - at most the jump cap (default 10%, at most 50%) from the last price.
- **No confidence check.** CoinGecko publishes no confidence interval, so there is none to check. The single trusted pusher, the jump cap and the age bound take its place. A wide or disputed market is not detected on-chain.
- **The jump cap fails closed.** If the real price moves more than the cap between two pushes, the push is refused and the oracle keeps its last price.
  - Once that price is older than `max_oracle_age_sec`, every instruction that needs a price stops: trades, withdrawals with exposure, liquidations, funding.
  - That is deliberate: one wrong push cannot liquidate anyone by itself.
  - The way out is the admin: `set_oracle_params` raises the cap for the push that catches up, then lowers it again. The pusher must never split a real move into smaller pushes to pass the cap, which would defeat the guard.
  - The cost: a fast crash can leave accounts under maintenance for longer than with a live feed.
- **Settlement** uses the first push with publish_time ≥ T, from a 32-push ring in the oracle account (about 15 minutes of pushes).
  - If nobody settles before the ring wraps past T, the market cannot settle from the oracle (`SettlementPriceLost`). The program refuses rather than use a later price.
  - The keeper settles within a minute of T.
- **Precision and age.** Prices are micro-USD (CoinGecko's float rounded to 6 decimals), and settlement compares at that precision.
  - `max_oracle_age_sec` is 300 s, so a short CoinGecko or pusher outage pauses nothing.
  - The cost: trades and liquidations can use a price up to five minutes old.
- **Before any mainnet use:** a second, independent oracle network checked against the push, several pusher keys (threshold), and a bound on how far a settlement price may sit from the other source.

## 1. Threat model

| Actor | Can do | Must not be able to |
|---|---|---|
| Any user | open sub-accounts, deposit, withdraw, trade, protect, claim, settle, crank funding, liquidate others | withdraw more than their margin allows; create value; avoid margin by omitting or substituting accounts; settle at a price of their choosing; liquidate a healthy account; take someone else's funds |
| Market maker | same as a user, many sub-accounts | lock others out of the book; be filled without paying |
| Keeper (team key) | create/close markets, set σ, roll **opted-in** protection within the user's cap | move user funds, set prices, roll without opt-in or beyond the cap, close a market anyone is still owed from |
| Admin (deployer key) | configure assets, risk parameters and the oracle guards, rotate the keeper and the oracle authority, pause a market | set or override any price (impossible by construction); pause a market with a live oracle; re-scale open positions (lots/tick are frozen once a perp exists) |
| Oracle authority (team key, CoinGecko pusher) | push prices within the guards (§0) | push from another key, go back in time, push from the future, move more than the jump cap in one push |

Trust assumptions:
- The oracle authority pushes CoinGecko's price honestly, and CoinGecko's price is right (§0).
- The keeper sets a sane σ. σ only moves the outcome model, never a perp price, and if it goes stale, new risk pauses (§4).
- The admin chooses sane risk parameters.

## 2. Authority matrix (checked in code)

| Instruction | Signer / authority check |
|---|---|
| `init_config` | `admin` signer becomes admin (see L9, front-running of a fresh deploy) |
| `set_asset`, `set_keeper`, `pause_market`, `resume_market`, `init_oracle`, `set_oracle_params` | `has_one = admin` on Config |
| `push_price` | signer == `Config.oracle_authority` |
| `set_sigma`, `init_market`, `close_market`, `roll_protection` | `has_one = keeper` on Config |
| `init_user` | `owner` signer; PDA seeds include the owner key |
| `deposit`, `withdraw`, `place_order(s)`, `place_orders_with_expiry`, `cancel_*`, `place_protected(_with_expiry)`, `set_auto_roll` | `has_one = owner` on the UserAccount |
| `faucet` (devnet feature only) | owner signer; mint authority is the Config PDA |
| `liquidate` | `liquidator.owner == liquidator_owner` signer; target ≠ liquidator |
| `settle_outcome`, `claim`, `crank_funding`, `sweep_fees`, `fund_insurance`, `resolve_bankruptcy`, `cancel_unbacked`, `prune_expired` | permissionless by design; each moves value only by fixed rules (`cancel_unbacked` only for accounts failing the initial check, `prune_expired` only for expired orders) |

Every instruction that creates an account takes a separate `payer` signer, so a relay can pay rent without gaining authority over the account.

## 3. Account, oracle and arithmetic validation

- **Program accounts** (`Config`, `Market`, `UserAccount`, `PriceOracle`) are loaded through Anchor `AccountLoader`, which checks the owner and the 8-byte discriminator.
  - Config, Vault, Insurance, the mint and each PriceOracle are PDA-checked with seeds.
  - Markets can only be created by `init_market` (keeper), so any program-owned `Market` is genuine. There is one perp market per asset, recorded in Config.
- **`remaining_accounts`:**
  - Markets are accepted only if program-owned with the Market discriminator, and are matched by key to the legs and perp markets the account actually holds. A missing one fails with `MissingMarginAccount`.
  - Oracles are accepted only if the key equals `Config.assets[a].oracle`.
  - Maker UserAccounts must match the resting order's `user` and be writable.
  - Markets already borrowed by the instruction are skipped, so there is no double borrow.
- **Token accounts:** vault and insurance are PDA-checked. User token accounts are constrained to the configured mint (deposit also to the owner's authority). Transfers out of the vault are signed by the Config PDA.
- **Oracle reads** (margin, funding, liquidation): a `PriceOracle` owned by this program, whose key is the asset's configured oracle, for that asset, with price > 0 and age ≤ `max_oracle_age_sec`.
- **Settlement:** the first push with publish_time ≥ T, from the oracle's ring. It is refused while there is none, or once the ring no longer proves which push was first, and flagged `settled_late` beyond T + 120 s. The YES/NO decision compares in micro-USD, so a tie at K resolves both YES to 0.
- **Arithmetic:**
  - Release builds keep `overflow-checks = true`.
  - Hot loops in the margin engine use `wrapping_mul` only where a comment proves the bound, and position caps enforce those bounds (A1).
  - u128/i128 are used for every notional and scenario sum.
- **Rounding** is always against the account:
  - losses and IM rounded up; credits rounded down;
  - funding and socialized loss: payers round up, receivers down;
  - liquidation transfer price rounded against the target;
  - partial-close cost basis rounded down.
  - Model values are widened by 1e-5 per contract.
  - Fills themselves never round (tick_e6 is a multiple of lots_per_unit).

## 4. Invariants we test

Every step of the randomized test (`tests/fuzz.rs`) checks the invariants below: 12 seeds × 400 random actions by default, and a longer 40 seeds × 600 steps run.
- The actions cover orders on 2 perps + 3 outcome markets, cancels, deposits, withdrawals, price random walks, funding, liquidations, and settle + claim.
- The end-to-end tests (`tests/e2e.rs`) check the conservation invariant (1) after every step as well.

1. **No value created.** The vault always holds at least everything owed: Σ collateral + Σ perp quote (Σ base = 0, so this equals Σ uPnL) − unsettled funding − unsettled socialized loss + Σ outcome escrow + Σ fees. The difference is rounding dust ≥ 0.
2. **Perp positions net to zero** per market, and `open_interest_lots` equals Σ longs.
3. **Outcomes:** YES outstanding = NO outstanding = `open_pairs`. Escrow = pairs × 1 USDC before settlement and = unclaimed winners × 1 USDC after.
4. **Reservations are exact:** `locked_e6` = Σ worst-case cash of the account's resting outcome orders. Open-lot counters equal the resting orders on the books.
5. **Bookkeeping:** books are sorted by price-time; `holders` counts exactly the accounts with a leg on the market; `has_perp` and `leg_count` are exact.
6. **Markets drain:** after settlement and claims, escrow, pairs, holders and both books are zero, and the market can be closed.

Margin-engine properties (`src/math/margin.rs`, `tests/vectors.rs`):
- Unprotected IM is exactly 10% (SOL) / 5% (BTC).
- IM never falls below the protected floor (5% / 2.5%).
- The interval bound is never less conservative than a 2001-point brute force over 400 random portfolios.
- A strike placed between grid points cannot buy unearned credit.
- 504 fair values and 7 margin cases match the independent TypeScript reference (`@ankyra/shared`) within 7.4e-6, and the program is always the more conservative side.

## 5. Findings and fixes

Found by the self-audit (tests in `tests/audit.rs` and `tests/e2e.rs`):

| # | Finding | Fix | Test |
|---|---|---|---|
| A1 | Positions could grow past the range where the margin engine is exact. The engine clamps a size of 2^36 perp lots or u32::MAX contracts, so a larger position would be under-margined. The perp cap is unreachable under margin; the leg cap was reachable. | Order entry refuses any order whose worst case (position + all resting + new) exceeds the caps (`BadQty`) | `a1_position_caps` |
| A2 | `set_asset` could change `lots_per_unit` / `tick_e6` after positions exist, silently re-scaling every open notional | Frozen once the asset's perp market exists | `a2_set_asset_cannot_rescale_live_positions` |
| A3 | Settlement must use one deterministic price, never one the settler picks after T | The first push with publish_time ≥ T, from the oracle's ring; refused once the ring no longer proves which push was first | `a3_settlement_first_push_at_or_after_t` |
| A4 | Book-full DoS: 64 one-contract orders (64 × $0.01 of reserved cash) could lock a market maker out of a book side | A strictly better order evicts the worst resting order, releasing its owner's reservation (owner passed writable); otherwise `BookFull` | `a4_book_full_eviction` |
| A5 | Bad debt beyond the insurance fund was undefined: left as negative collateral, borne by whoever withdrew last | Waterfall in `resolve_bankruptcy`: own collateral → insurance → socialized loss to the opposite side of the asset that produced it, through a one-sided per-lot index → `Config.bad_debt_e6`. Covered amount recorded as `debt_e6` | `bad_debt_gap_through_bankruptcy`, `r3_*`, `r5_*` |
| A6 | With a book-capped credit, liquidation could be triggered by pulling bids from a thin outcome book | Maintenance values protection by the model only; initial checks keep min(bid, model) | `protection_opens_and_saves_the_position` |
| A7 | Self-trade cancel freed the taker's leg slot mid-match (found by the fuzz test) | The slot is never freed while in use | `fuzz_invariants` |

Found by the first independent review (§8), fixed in v0.3:

| # | Root cause (one line) | Fix | Test |
|---|---|---|---|
| **C1** critical | Perp order prices had no band around the oracle, and resting orders were margined at the oracle only, so a taker could sell into a bid at u32::MAX ticks and withdraw the vault (PoC: $102k → 0). | Perp orders must lie within ±2× the IM buffer of the oracle (SOL ±5%, BTC ±2.5%). Resting orders the oracle has left behind are cancelled at match time, never filled. Initial margin charges band × resting notional, so a fill at the band edge is pre-funded. | `c1_offmarket_order_cannot_drain_vault`, `c1_stale_out_of_band_order_is_cancelled_not_filled`, `c1_resting_orders_carry_band_charge` |
| **H1** high | Insurance covered the whole account's mark-to-market deficit after a partial liquidation, so a 1-lot self-liquidation bought a free option on the insurance fund (PoC: deposit $80, withdraw $99.63). | Insurance and socialized loss cover a deficit only once the account holds no perp on any asset. Liquidator rewards are paid only from the target's remaining equity. | `h1_partial_liquidation_gets_no_insurance`, `bad_debt_gap_through_bankruptcy` |
| **H2** high | `settle_outcome` accepted any price account, so someone could post their own price and pick a favourable one after T. | Only the asset's configured oracle account can settle. | `h2_settlement_only_from_configured_price_account` |
| **M2** medium | `roll_protection` let the keeper (who also runs the MM) replace an in-the-money leg with far-OTM protection at near-zero premium. | Same strike only; contracts ≤ the old size; the close must be ≥ 90% of the leg's model value. | `m2_roll_constraints` |
| L-a low | Fill notional cast `as i64` could wrap in theory | `i64::try_from` → `MathOverflow` | covered by existing fill tests |

Found by an end-to-end run of the app, fixed in v0.6 (devnet upgrade [`2DRANh7m…`](https://explorer.solana.com/tx/2DRANh7mBsJCMdBkfHVKd8AAkYAh3PHVdyembUBpgNn9ou9ufmygkJKtkUqijNHD842qv3xM25VLANoCkCQ925ms?cluster=devnet)):

| # | Root cause (one line) | Fix | Test |
|---|---|---|---|
| **P1** high (user harm; no solvency risk) | `place_protected` never checked how much of the protection filled. An IOC protection that filled 0 or partly (the market maker re-quoting) still opened the perp. The margin check ran on what had filled, so the vault was never at risk, but the user held a perp with less protection, or none, than they signed for. | The protection leg is fill-or-kill: anything less than its full quantity fails the instruction with `ProtectionNotFilled`, so the perp does not open either. `place_protected_with_expiry` gives orders with a time in force the same rule in one instruction. `roll_protection` was already all or nothing. | `protected_order_is_fill_or_kill_for_the_protection` (filled 0, partly, in full), `protected_order_with_expiry` |

## 6. Compute headroom

Measured by `cu_report_per_instruction` and `worst_case_compute_units`. Every path stays under the 200k per-instruction default, so clients never need a compute-budget instruction.

| Path | CU |
|---|---|
| typical: deposit / place_order (IOC, 1 fill) / place_protected / withdraw | 12.8k / 17.2k / 31.3k / 26.5k |
| typical: settle_outcome / claim / crank_funding / close_market / cancel_all | 4.0k / 2.1k / 5.1k / 3.9k / 2.5k |
| worst case, 8 legs + 2 perps: 5-maker sweep / resting bid / withdraw / liquidate | 96.2k / 118.6k / 83.9k / 74.0k |

## 7. Known limitations (honest list)

- **L1. Makers are not re-margined at fill.**
  - Resting perp orders pass the initial check at their worst side, including a band charge, and must be backed by free cash (R2). They only fill inside the oracle band (C1), and anyone may cancel the orders of an account that fails the initial check (`cancel_unbacked`).
  - Residual: cash backing can still be eroded by realized losses on the other asset or by funding before someone cancels.
  - Outcome makers reserve worst-case cash, so their fills are always funded.
- **L2. Reserved outcome cash is not segregated from perp losses.** Realized perp losses can take collateral below `locked_e6`. A later outcome maker fill is then paid from an under-water account, and the deficit flows into the liquidation / bad-debt waterfall.
- **L3. Funding uses the book mid,** which a thin book lets anyone move. Impact is capped at 500 ppm/hour (0.05%/h).
- **L4. Settlement needs a settler within the ring window.** `settle_outcome` uses the first push at or after T from the oracle's ring of its last 32 pushes, about 15 minutes at the current push rate. After that the ring no longer proves which push was first, and settlement refuses (`SettlementPriceLost`) rather than use a later price.
  - Normal case: the keeper settles within a minute of T. Anything published more than 120 s after T is flagged `settled_late` (on the Market account and in the `Settled` event).
  - Mitigation: settlement is permissionless, so the keeper, a standby keeper and the web app can all call it right after T.
- **L5. σ is a keeper parameter,** not an on-chain estimator. If σ is older than 6 h, new model-reliant risk pauses; liquidation keeps the last σ.
- **L6. Bankrupt accounts keep their outcome legs,** but the covered amount is recorded as `debt_e6`, and claims repay it first (into the fee pool, swept to insurance). Only claims repay debt: new deposits and perp profits of that account don't.
- **L7. Liquidation is a takeover at the oracle price,** not a sale on the book. It needs a liquidator with margin, and the liquidator chooses the size: there is no "liquidate to health" sizing.
- **L8. Book capacity** is 64 orders per side. Eviction (A4) needs the evicted owner's account in the transaction.
- **L9. `init_config` can be front-run** on a fresh deployment: the first caller becomes admin. On devnet, Config was initialized in the same session as the deploy. A production fix ties `init_config` to the program's upgrade authority.
- **L10. Single keys:**
  - The upgrade authority, admin, keeper and oracle authority are single devnet keys.
  - The faucet mints unlimited mock USDC (≤ 10k per call); it exists only in builds with the `devnet` feature.
  - USDC is a mock mint.
- **L11. Not covered:** formal verification, economic attack simulation (for example oracle manipulation on mainnet liquidity), and audits of the off-chain keeper, market maker, pusher and web relay.
- **L12. (review M1) The book cap on *initial* outcome credit can be spoofed.**
  - A user can place a high YES bid from another sub-account and cancel it in the same transaction, so the cap effectively becomes "model" for withdrawals and new risk.
  - The haircut and σ accuracy bound what can be extracted.
  - Maintenance and liquidation never use the book (A6), so this cannot cause liquidations.
  - A proper fix uses a size-weighted price for the held quantity, ignoring orders placed in the same slot.
- **L13. Operational (from the reviews):**
  - When σ is stale, accounts with a perp and legs can't withdraw until they reduce the perp (`SigmaStale`, by design: "pause new risk").
  - An account exposed to both assets can't be liquidated while either oracle is stale.
  - An expired but unsettled leg is valued at its intrinsic value at the current price until someone settles it.
  - Funding's book mid can be nudged with 1-lot orders (capped at 500 ppm/h).
  - Many 1-lot top-of-book orders from distinct sub-accounts can make Limit orders fail (a maker account is missing) or stop IOC orders early.
  - Socialized loss has no per-account cap, so it can cascade into further liquidations.
- **L14. The insurance fund is empty on this deployment.** Until it holds something, bad debt goes straight to step 3 (socialized loss). It fills from the swept fee pools, and anyone may add to it (`fund_insurance`). Mainnet would need a real fund.
- **L15. Order expiry cleans up lazily.**
  - An expired order can never fill and sets no price: the outcome credit cap (best bid), the funding mid, the post-only cross check and the roll estimate all read the live book. So an expired high bid can't keep other accounts' protection credit up, and a dead quote can't steer funding.
  - It keeps its owner's reservations (open lots, cash backing, outcome escrow) until it is removed: by a taker that passes the owner's account, by the owner (`cancel_order` / `cancel_all`), or by anyone with `prune_expired`. That errs on the safe side for solvency; the cost falls on the owner.
  - A taker that doesn't pass the owner steps past the dead order, so the book can be "crossed with dead orders" (a live order resting beyond an expired one). Book readers should skip orders with `expires_at != 0 && expires_at <= now`.
  - Expiry uses the cluster clock (`Clock::unix_timestamp`), which can differ from wall-clock time by seconds; market makers should keep a margin. `expires_at` is a u32 (year 2106).
  - "Expired never fills" assumes the cluster clock never goes backwards (I3).
  - A maker that never prunes its dead orders keeps paying cash backing for them. If that makes it fail the initial check, `cancel_unbacked` lets anyone cancel all its orders on that market, live ones included (I1).
  - `cancel_order` by client id prefers a live order over an expired one with the same client id (F2). Order ids wrap after 2^32 − 1 (F1), so an id is unique per market only among orders placed within that span.
- **L16. The auto-roll window is min(6 h, life/4),** so daily and weekly legs can roll from T − 6 h.
  - The M2 floor (close at ≥ 90% of model) then applies to a leg with more time value left, so the keeper may give up to 10% of a larger amount. The user's per-roll premium cap still bounds the net cost of every roll.
  - A leg rolls only into the same or a slower series cadence, at least one period later, so a daily leg rolls at most once a day (F3). The new expiry must also lie beyond the new leg's own window (R4a).

## 8. Independent review

A first independent AI reviewer read the v0.2 program source cold, given the code and INTERFACE.md but not this file or our conclusions. It wrote LiteSVM proofs of concept in a scratch copy and reported (findings in code that has since been replaced are left out):

| Finding | Severity | Status |
|---|---|---|
| C1: off-market resting perp order drains the vault | critical (PoC) | **fixed** in v0.3 (§5) |
| H1: insurance pays the deficit of a partially liquidated account | high (PoC) | **fixed** in v0.3 |
| H2: the settler can choose the settlement price | high | **fixed** in v0.3 (residual: L4) |
| M1: the initial-credit book cap can be spoofed | medium | documented (L12) |
| M2: the roll premium cap doesn't bound a keeper-controlled roll | medium | **fixed** in v0.3 |
| fill notional cast | low | **fixed** in v0.3 |
| stale σ blocks withdraw; one stale oracle blocks liquidation of dual-asset accounts; expired-unsettled valuation; funding mid nudging; book griefing; uncapped socialized loss; per-market cancel on liquidation | low / info | documented (L3, L13) |

Its "checked and correct" list covered:
- signer and authority checks; PDA and mint validation;
- account aliasing; remaining_accounts filtering;
- oracle validation; escrow algebra; claim/settle idempotence; close-market preconditions;
- rounding direction; funding conservation; overflow settings.

C1 was a vault-draining bug that the self-audit and a 12-seed fuzz test had missed: the fuzz test generated prices near the oracle, exactly where C1 hid.

### 8b. Second independent review (v0.3; fixes in v0.4)

A second, fresh AI reviewer read the v0.3 changes plus the matching engine and liquidation paths cold. It had not seen the first review or this file. It wrote 7 LiteSVM proofs of concept and found no vault-draining bug, but found these economic holes, all fixed with regression tests in `tests/audit.rs`:

| # | Severity | Root cause (one line) | Fix | Test |
|---|---|---|---|---|
| R2 | high (PoC) | A resting perp order could outlive the margin backing it (backed by outcome-leg credit that expired worthless, or kept on the other perp market through a bailout), and a sibling could fill it: a free option on the insurance fund. | Resting perp orders must be backed by free **cash** at unprotected IM + band; liquidation cancels the target's orders on every perp market; permissionless `cancel_unbacked` for accounts failing the initial check | `r2_liquidation_cancels_orders_on_other_perp`, `r2b_resting_orders_need_cash_and_can_be_cancelled_when_unbacked` |
| R1 | medium (PoC) | Reduce-only fills skipped margin checks, so an under-margined account could dump its position to a sibling at the band edge and leave the hole to insurance. | Below IM, a reduce-only fill must keep E ≥ 0 and not lower E − MM | `r1_reduce_only_band_dump_is_refused` |
| R3 | medium (PoC) | The socialized loss went to whichever market made the account flat, so a 1-lot BTC position could route a SOL bankruptcy onto BTC longs. | `resolve_bankruptcy` routes the loss to each asset in proportion to its recorded liquidation loss | `r3_socialized_loss_routed_to_the_loss_making_asset` |
| R5 | medium (PoC) | The bailout counted unsettled leg value, so legs expiring worthless afterwards left negative collateral that no waterfall step recorded: a hidden shortfall. Our conservation check netted negatives and missed it. | Deficit = cash shortfall; covered amount recorded as `debt_e6` and repaid first from later claims; new harness check `check_no_shortfall` (no netting) | `r5_kept_legs_repay_debt_and_leave_no_hidden_shortfall` |
| R4a | medium (PoC) | The keeper could chain rolls through 1-second-apart expiries and charge the per-roll cap repeatedly. | The new expiry must exceed the new leg's own roll window | `r4a_no_chain_rolls` |
| R4b | medium (PoC) | A roll sold the whole leg but could re-open 1 contract. | Close exactly what is re-opened | `r4b_roll_closes_only_what_it_reopens` |

Documented, not changed:
- A bankrupt account pays the liquidator nothing (rewards only from remaining equity), so liquidating deeply bankrupt accounts is the keeper's duty, not a profit.
- The socialized loss is applied when `resolve_bankruptcy` runs, so the paying side can exit before that transaction. The keeper resolves immediately after the last liquidation.
- If `floor < buffer` were ever configured, the band could exceed MM (today floor = buffer).

### 8c. Third independent review (v0.5; fixes in v0.5.1)

A third, fresh AI reviewer read the v0.5 changes cold, with the code they touch: order time in force, `prune_expired`, the u32 order id + `expires_at` layout, the index-cursor matcher, live-book pricing, the 6 h roll window.
- It wrote 15 LiteSVM tests, including a targeted fuzz with random maker subsets (missing, read-only, writable): 3 modes × 16 seeds × 2,500 steps.
- That fuzz checks every fill against the pre-transaction book.

It found **no critical or high issue**: no expired order filled or set a price, no reservation leaked, and conservation and no-shortfall held throughout. Its findings, all fixed with tests in `tests/review3.rs` (its PoCs rewritten to assert the fix):

| # | Severity | Root cause (one line) | Fix | Test |
|---|---|---|---|---|
| F3 | medium (PoC), present since v0.4, keeper only | R4a measured the new leg's window from the new market's `created_ts`, which the keeper chooses. Markets listed seconds before each expiry therefore allowed a chain of rolls (PoC: 3 rolls in 6 s, the user paid 120 USDC). | A leg rolls only into the same or a slower series cadence, at least one period of the old series later (hourly 1 h, daily and weekly 24 h, 10-minute 10 min). A daily leg rolls at most once a day. | `f3_keeper_chain_rolls_are_refused` |
| F1 | low (PoC), new in v0.5 | `order_id` became u32 and placement failed after 2^32 resting orders. The single perp market per asset can't be re-created, so its book would be dead for good (≈ 894 SOL of griefing, or years of honest use). | Ids wrap within 1..=u32::MAX; time priority comes from the book position, and lookups are per user | `f1_order_ids_wrap_instead_of_exhausting` |
| F2 | low (PoC) | `cancel_order` by client id cancelled the first match in book order, even an expired duplicate, so a requoting maker's live quote survived its cancel and filled. | A live match is preferred; an expired match is cancelled only if no live one exists | `f2_cancel_by_client_id_prefers_the_live_order` |
| I2 | info | An evicted order that had expired was reported as "evicted" | Reported with reason 3 (expired) | `evict_worst_with_dead_worst_order` |

Documented, not changed (L15, L16):
- **I1.** Unpruned dead orders keep costing their owner. A maker that never prunes can fail the initial check, and then `cancel_unbacked` cancels its live orders too.
- **I3.** "Expired never fills" assumes the cluster clock never goes backwards (documented by `info_clock_regression_would_revive_unpruned_order`).
- **I5.** Clients should pass the owners of all crossing orders rather than guess expiry from wall-clock time.
- **I6.** The 6 h window gives the keeper more timing discretion against the σ-based 90% floor; the per-roll cap still binds each roll.

**Totals across the three AI reviews:** 1 critical, 3 high, 8 medium, 3 low. All are fixed except M1 (documented as L12). None of this is a professional audit, and the number of real findings each fresh pass turned up is itself the argument for one before mainnet.
