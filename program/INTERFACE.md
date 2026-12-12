# Ankyra program interface

Program `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF` (devnet), interface v0.6.

The IDL is the source of truth for every account, argument and type. It ships in `program/client` (`@ankyra/program`) with the Anchor types, PDA helpers and unit constants; use it with `@anchor-lang/core` 1.2.2. This file adds what the IDL can't express: units, layouts, and the rules each instruction enforces. Elsewhere:
- the instructions by role: [Instructions](docs/site/instructions.md);
- every event and error: [Events and errors](docs/site/events-and-errors.md);
- every address: [Program and addresses](docs/site/program-and-addresses.md).

## 0. The CoinGecko push oracle

- **The price account.** There is one `PriceOracle` PDA per asset, with seeds `["oracle", asset u8]`, owned by this program (§3).
  - It holds the latest `price_e6`, its `publish_time` (CoinGecko's `last_updated_at`), the `slot`, the `authority` that pushed it, and a ring of the last 32 pushes.
  - `Config.assets[a].oracle` must be this PDA, which `set_asset` checks. `feed_id` is a label (`coingecko:solana`) and is not checked.
- **Who writes it.** Only `Config.oracle_authority`, an off-chain pusher reading CoinGecko's `/simple/price` with `include_last_updated_at`. `init_config` sets it to the admin; `set_oracle_params` rotates it.

| Instruction | Args | Signer | Rules |
|---|---|---|---|
| `init_oracle` | asset, price_e6, publish_time | admin (+ payer) | creates the PDA with a first price, the jump guard's first reference; once per asset |
| `set_oracle_params` | authority, max_jump_bps, max_future_skew_sec | admin | authority ≠ default; 0 < max_jump_bps ≤ 5000; skew ≤ 300 s; emits `OracleParamsSet` |
| `push_price` | asset, price_e6, publish_time | oracle authority (else `Unauthorized`) | price > 0 (`BadOracle`); publish_time strictly after the last (`PriceNotMonotonic`) and ≤ now + skew, default 5 s (`PriceFromFuture`); \|price − last\| ≤ last × max_jump_bps, default 1000 = 10% (`PriceJumpTooLarge`); emits `PricePushed` |

- **Reads.** Every price the engine uses (margin, funding, liquidation) goes through `engine/oracle.rs read_asset_oracle`. The account must be:
  - `Config.assets[a].oracle`;
  - a `PriceOracle` owned by this program, for that asset;
  - priced above zero, with `publish_time + max_oracle_age_sec ≥ now` (300 s on devnet).

  There is no confidence check, because CoinGecko publishes no confidence interval.
- **Settlement.** `settle_outcome` uses the first push with `publish_time ≥ T`, read from the ring, so the result doesn't depend on when the call comes.
  - It refuses with `BadOracle` while no such push exists.
  - It refuses with `SettlementPriceLost` once the ring has wrapped past T: the ring no longer holds a push from before T, so it can't prove which push was first.
  - The ring's 32 pushes cover about 15 minutes at the current rate of a new CoinGecko price every 25–30 s.
  - `settled_late` is set when that push is more than 120 s after T.
  - Prices compare in micro-USD; at exactly K both YES lose.
- **For a pusher.** Push CoinGecko's price and timestamp as they are, at most once per new `last_updated_at`. Never split a move into smaller pushes to pass the jump cap. When a real move exceeds the cap, the oracle stays at its last price (fail-closed) until the admin raises the cap for the push that catches up, then lowers it again.

## 1. Units and conventions

| Quantity | Unit | Notes |
|---|---|---|
| USDC amounts | micro-USDC (`_e6`), 6 dp | mock USDC mint on devnet |
| Prices | micro-USD per 1 whole base unit (`_e6`) | the pushed price; settlement compares in micro-USD |
| Order price | `price_ticks: u64` | `price_e6 = price_ticks × tick_e6` |
| Order size | `qty_lots: u64` (≤ u32::MAX) | perp lots; for outcomes 1 lot = 1 contract |
| Outcome contract | pays 1 USDC = 1_000_000 at settlement | |
| Time | unix seconds (`i64`) | |

| Asset id | Market | tick | lot | `lots_per_unit` | notional per lot per tick |
|---|---|---|---|---|---|
| 0 | SOL-PERP | $0.001 (`tick_e6` 1_000) | 0.001 SOL | 1_000 | 1 micro-USDC (exact) |
| 1 | BTC-PERP | $0.10 (`tick_e6` 100_000) | 0.0001 BTC | 10_000 | 10 micro-USDC (exact) |
| any | outcome | 0.01 USDC (`tick_e6` 10_000), price_ticks 1..=99 | 1 contract | 1 | |

`tick_e6` is always a multiple of `lots_per_unit` (`set_asset` enforces it), so fill notionals are exact integers.

### Outcome semantics (matches @ankyra/shared)

- An outcome market is (asset, side, strike K, expiry T), with side `1 = above` or `2 = below`.
  - "above K": YES pays iff S_T > K.
  - "below K": YES pays iff S_T < K.
  - At S_T == K both YES pay 0.
- There is one merged YES/NO book per market, in YES terms:
  - A **bid** buys YES at p.
  - An **ask** sells YES at p, which is the same as buying NO at 1 − p.
- A position is a signed `qty`: > 0 YES, < 0 NO. Buying YES closes NO first, and vice versa.
- Outcome positions are always fully paid:
  - Opening YES at p costs p; opening NO costs 1 − p; closing pays you.
  - Pairs are minted and burned against `Market.escrow_e6` (1 USDC per pair).
- **Resting outcome orders reserve worst-case cash** in `locked_e6`: bid p·n, ask (1 − p)·n.
  - This holds even if the ask would close a YES you hold.
  - At fill, the actual flow is applied (closing pays you) and the reservation is released.
- Trading stops at T. Anyone can settle after T.
- Series: 1 hourly, 2 daily, 3 weekly (the Friday daily), 4 `demo10m` (a 10-minute series).

## 2. PDAs

| Account | Seeds | Notes |
|---|---|---|
| Config | `["config"]` | singleton |
| Mock USDC mint | `["usdc_mint"]` | devnet, 6 dp, mint authority = Config |
| Vault (token acct) | `["vault"]` | all user USDC + outcome escrow; authority = Config |
| Insurance (token acct) | `["insurance"]` | insurance fund; authority = Config |
| PriceOracle | `["oracle", asset u8]` | one per asset (§0) |
| Market | `["market", asset u8, side u8, strike_e6 u64 LE, expiry_ts i64 LE]` | perp: side 0, strike 0, expiry 0 |
| UserAccount | `["user", owner Pubkey, sub_id u16 LE]` | each sub-account is its own margin account |

A user's perp and its protection must be in the same sub-account (normally `sub_id = 0`): that is what lets the protection lower the margin. A market maker can spread inventory over as many sub-accounts as it needs.

## 3. Accounts (zero-copy, little-endian; offsets include the 8-byte discriminator)

### UserAccount (1_024 bytes)

| Offset | Field | Type |
|---|---|---|
| 8 | owner | Pubkey |
| 40 | sub_id | u16 |
| **42** | **has_perp** | u8 (1 iff any perp `base_lots != 0`; for gPA memcmp) |
| 43 | _pad1 | u8 |
| 44 | bump | u8 |
| 45 | leg_count | u8 |
| 46 | _pad0 | [u8; 2] |
| 48 | collateral_e6 | i64 (realized USDC) |
| 56 | locked_e6 | u64 (cash reserved by resting outcome orders) |
| 64 | total_deposited_e6 | u64 |
| 72 | total_withdrawn_e6 | u64 |
| 80 | _reserved1 | [u8; 8] |
| 88 | _reserved0 | [u8; 8] |
| 96 | perps | [PerpPosition; 2], by asset id, 48 bytes each |
| 192 | legs | [OutcomePosition; 8], 96 bytes each, empty slot = market all zeros |
| 960 | loss_snap_long / loss_snap_short | [i64; 2] each: the socialized-loss index each perp last paid up to |
| 992 | debt_e6 | u64: bankruptcy debt, repaid first from later claims |
| 1000 | liq_loss_e6 | [u64; 2]: realized liquidation loss per asset (weights for `resolve_bankruptcy`) |
| 1016 | liq_side | [u8; 2]: the side that loss came from |
| 1018 | _pad2 | [u8; 6] |

`PerpPosition` (48 bytes): `base_lots: i64`, `quote_e6: i64` (signed cost basis; entry price = −quote / base), `funding_snapshot: i64`, `open_bid_lots: u64`, `open_ask_lots: u64`, `realized_pnl_e6: i64`.

`OutcomePosition` (96 bytes):
- `market: Pubkey`, `qty: i64`;
- `roll_max_premium_e6: u64`: the auto-roll opt-in for this leg, the max net premium per roll (0 = off);
- `cost_e6: i64`: net cash paid, for display;
- `strike_e6: u64`, `expiry_ts: i64`, `open_bid_lots: u64`, `open_ask_lots: u64`;
- `asset: u8`, `side: u8`, `_pad: [u8; 6]`.

A leg slot is allocated by the first order or fill on a market. It is freed when the position is flat with no resting orders, or by `claim`.

### Market (8_416 bytes = 8 + header 216 + book 8_192)

Header fields, in order:
- u64 / i64: `strike_e6`, `expiry_ts`, `ln_strike_q32`, `tick_e6`, `lots_per_unit`, `next_order_id`, `cum_funding` (1e-12 USDC per lot), `last_funding_ts`, `last_funding_rate_ppm`, `open_interest_lots`, `escrow_e6`, `open_pairs`, `settle_price_e6`, `settle_publish_time`, `created_ts`, `total_volume_lots`
- `holders: u32`, `sigma_override_bps: u32`, `bid_count: u16`, `ask_count: u16`
- u8 flags:
  - `asset`, `side` (0 perp / 1 above / 2 below);
  - `series` (0 perp / 1 hourly / 2 daily / 3 weekly / 4 demo10m);
  - `status` (0 active / 1 paused / 2 settled), `outcome` (0 unset / 1 YES / 2 NO);
  - `_pad0`, `settled_late`, `bump`, `layout_version`, `_pad[3]`.
- `fees_e6: u64`, `cum_loss_long: i64`, `cum_loss_short: i64` (socialized loss per lot, 1e-12 USDC), `_reserved: [u8; 40]`

Book:
- `bids: [Order; 64]`: best first, price desc then time.
- `asks: [Order; 64]`: price asc then time.
- Only `[..bid_count]` / `[..ask_count]` are live.

`Order` (64 bytes): `user` (UserAccount PDA), `order_id: u32`, `expires_at: u32` (0 = good till cancelled), `client_order_id: u64`, `price_ticks: u64`, `qty_lots: u64` (remaining).
- Order ids wrap within 1..=u32::MAX. Time priority is the order's position in the book, and an id identifies an order per user and market.
- Book readers should skip orders with `expires_at != 0 && expires_at <= now`.

### Config (1_080 bytes)

- `admin`, `keeper`, `usdc_mint`, `vault`, `insurance`
- `total_fees_swept_e6`, `total_insurance_paid_e6`, `taker_fee_bps`, `liq_fee_bps`, bumps, `layout_version`
- `total_socialized_e6`, `bad_debt_e6`
- `oracle_authority`, `max_jump_bps`, `max_future_skew_sec` (§0)
- `assets: [AssetConfig; 2]`, 408 bytes each:
  - `oracle` (the asset's PriceOracle PDA), `feed_id` (a label), `perp_market`;
  - `lots_per_unit`, `tick_e6`;
  - the grid: `grid_mult_e9[13]`, `grid_ln_q32[13]`, `eps_up_ln_q32`, `eps_dn_ln_q32`;
  - risk and oracle limits: `sigma_bps`, `range_bps`, `buffer_bps`, `floor_bps`, `haircut_bps`, `strike_eps_bps`, `max_oracle_age_sec`, `funding_cap_ppm`;
  - `grid_n`, `enabled`, `sigma_updated_ts` (set by `set_asset` / `set_sigma`).

### PriceOracle (592 bytes)

`authority` (the key that wrote the latest price), `price_e6: u64`, `publish_time: i64`, `slot: u64`, `ring_publish: [i64; 32]`, `ring_price: [u64; 32]`, `head: u32` (the slot of the latest push), `count: u32`, `asset: u8`, `bump: u8`, `_pad: [u8; 6]`.

## 4. Margin (`src/math/margin.rs` + `src/engine/risk.rs`)

Per asset, for one sub-account:
- **Scenarios:**
  - `grid_n = 13` points over ±`range_bps` (the 7 primaries + midpoints).
  - Plus K(1 ± 0.05%) for each leg strike strictly inside the range.
- **Valuation:**
  - Perp: linear.
  - Each outcome leg: held-side model value, P(S_T > K) = N(d), d = (ln(S/K) − σ²τ/2)/(σ√τ); intrinsic at τ = 0. Widened by ±1e-5 per contract against the account.
  - σ = `sigma_override_bps` if set, else the asset σ.
- **Interval bound** (each component is monotone in S):
  `worst = min over adjacent points of [ min(perp_i, perp_i+1) + (1−h) Σ_legs min(leg_i, leg_i+1) ]`, rounded up once.
- **Requirements:**
  - `IM = buffer + max(worst_loss, floor)`, `MM = ceil(IM/2)`.
  - IM is 0 for an asset with no perp (outcomes are fully paid).
- **Equity:** `E = collateral − locked + Σ perp uPnL at the oracle − unsettled funding − unsettled socialized loss + Σ unsettled-leg credit + Σ settled-unclaimed winning legs (1 USDC each)`.
  - Leg credit in **initial** checks = |q| × min(best live bid for the held side, model) × (1 − h). The held side's best bid is the best YES bid for YES, and 1 − the best YES ask for NO.
  - Leg credit in **maintenance** (liquidation) = |q| × model × (1 − h), with no book cap.
  - Opening risk or withdrawing must not borrow against more than the book would pay. Liquidation must never hinge on a thin book, where an only bidder could pull its bids to push protected accounts under MM. Both rules cap credit at 1 USDC × (1 − h) per contract.
  - **σ staleness.** σ comes only from the keeper (`set_sigma`), which stamps `sigma_updated_ts`. If σ is older than `MAX_SIGMA_AGE_SEC` (6 h), initial checks that rely on the outcome model fail with `SigmaStale`. Maintenance and liquidation keep the last σ. Reduce-only perp orders and outcome-only accounts are unaffected.
- **Initial check** (place order(s), place_protected, withdraw, the liquidator after `liquidate`):
  - E ≥ IM and collateral − locked ≥ 0.
  - Resting perp orders count at the worst side (base + bids, base − asks).
  - IM also charges the price band on resting perp orders: band × (open_bid + open_ask lots) × oracle / lots_per_unit, so a fill at the band's edge is pre-funded.
  - Resting perp orders must be backed by free cash: (collateral − locked) ≥ Σ resting lots × oracle / lots_per_unit × (range + buffer + band). Leg credit and unrealized profit don't count. Otherwise `InsufficientCollateral`.
  - A perp order that only reduces the position (nothing rests) skips the IM check; free cash must still be ≥ 0. Below IM, such a fill must keep E ≥ 0 and must not lower E − MM (`InsufficientMargin`).
  - A sub-account with no perp exposure only needs free cash ≥ 0.
- **Liquidation:** anyone can liquidate when E < MM (computed without open orders).

| Constant | SOL | BTC |
|---|---|---|
| range_bps | 750 | 375 |
| buffer_bps | 250 | 125 |
| floor_bps | 250 | 125 |
| price band (2 × buffer) | ±5% | ±2.5% |
| unprotected IM / max leverage | 10% / 10x | 5% / 20x |
| min IM with protection / max leverage | 5% / 20x | 2.5% / 40x |
| haircut_bps | 1000 | 1000 |
| σ at `set_asset` (the keeper updates it) | 6000 bps | 4000 bps |
| grid_n, strike_eps_bps | 13, 5 | 13, 5 |
| max_oracle_age_sec | 300 | 300 |
| funding_cap_ppm (per hour) | 500 | 500 |
| taker fee (perps) / liq fee | 5 bps / 100 bps | same |

## 5. Instruction rules

**Signers.** Every instruction that creates an account takes a separate **`payer: Signer` (mut)**, so a relay can pay rent without any authority over the account. The user signs as **`owner`**.

**`remaining_accounts`** (any order, duplicates allowed). The program scans them:
1. Program-owned accounts with the Market discriminator become margin snapshots. Pass the Market of every leg, plus the perp Market of every asset with a perp position.
2. Accounts whose key == `Config.assets[a].oracle` are the oracle for asset a. Pass the PriceOracle PDA of every asset the sub-account is exposed to, and of the asset of every perp order.
3. Anything else, such as **maker UserAccounts (writable)**, is used for matching.
   - If a maker is missing, IOC stops matching there, and Limit fails with `MakerAccountMissing`.
   - Markets already named in the fixed accounts are skipped if repeated.

**Orders.** `OrderArgs`:
- `side: u8`: 0 bid, 1 ask;
- `price_ticks: u64`, `qty_lots: u64`;
- `order_type: u8`: 0 Limit, 1 IOC, 2 PostOnly;
- `client_order_id: u64`;
- `reduce_only: bool`: IOC only; clamps qty to the position.

Rules:
- **Matching:** price-time priority and partial fills. A PostOnly order that would cross is rejected. A self-trade cancels the resting order. Perps pay the taker fee (rounded up); outcomes pay none.
- **Price band:** a perp order must be priced within ±2× the asset's IM buffer of the oracle (SOL ±5%, BTC ±2.5%), otherwise `BadPrice`. A resting order the oracle has moved outside the band is cancelled when a taker meets it, never filled.
- **Makers** are not margin-checked at fill. Perp orders were checked at their worst side when placed and are cash-backed (§4); outcome orders reserved their cash.
- **Order expiry.** `place_orders_with_expiry(orders, expires_at)` (1..=8 orders, one market) and `place_protected_with_expiry` take the same accounts as their plain versions.
  - `expires_at` must be in `1..=u32::MAX` (else `InvalidParams`). The instruction fails with `OrderExpired` if it lands at or after it.
  - A resting order fills only while the cluster clock < `expires_at`, and an expired order is not a best bid or ask for the outcome credit cap, the funding mid or the post-only check.
  - It is removed, with its reservation released (`OrderCancelled` reason 3), when a taker meets it and passes its owner's UserAccount, by its owner, or by anyone with `prune_expired`. `prune_expired` takes the market (mut) and owners' UserAccounts (writable) and fails with `OrderNotFound` if nothing expired.
- **Cancel.** `cancel_order(order_id, client_order_id)` cancels by id, or by client id when `order_id == 0`. A live order is preferred over an expired one with the same client id. It works in any market status.

**`place_protected(perp, outcome)`** and **`place_protected_with_expiry(perp, outcome, expires_at)`**:
- The perp market and the outcome market must be the same asset. The outcome order runs first, then the perp, then one margin check. Emits `ProtectedOpened` (IM without vs with the protection).
- The protection is fill-or-kill: unless the outcome order fills its whole `qty_lots`, the instruction fails with `ProtectionNotFilled` and nothing opens. Send it as IOC with a limit price.

**Liquidation and bad debt:**
- `liquidate(max_lots)` (liquidator owner signs) requires the target to have E < MM.
  - It first cancels the target's resting orders on every perp market. If the target has orders on the other perp, pass that Market writable in remaining_accounts, or the call fails with `MissingMarginAccount`.
  - The liquidator takes ≤ `max_lots` at the oracle price, rounded against the target.
  - The fee (`liq_fee_bps` of notional) comes only out of the target's remaining equity: half to the liquidator, half to the fee pool.
  - It covers no deficit. It records the realized loss per asset (`liq_loss_e6`, `liq_side`).
- `resolve_bankruptcy` (permissionless) takes config, target, both perp markets (mut), vault, insurance and token_program.
  - It runs only when the target holds no perp position and no resting perp order (else `StillHasPositions`) and cash < locked (else `NotBankrupt`).
  - The deficit is covered by the insurance fund, then by a socialized loss per asset weighted by `liq_loss_e6` and charged to the opposite side, then by `Config.bad_debt_e6`.
  - The covered amount becomes `debt_e6`. Emits `BankruptcyResolved` and `SocializedLoss`.
- `claim` repays `debt_e6` first (into the market's fee pool, which `sweep_fees` moves to insurance) and emits `DebtRepaid`.
- `cancel_unbacked` (permissionless) takes config, target (mut), market (mut) and the target's margin context. It cancels the target's resting orders on that market if the target fails the initial check, else `AccountHealthy`.

**Markets:**
- `close_market` (keeper) needs an outcome market with `holders == 0`, no escrow, no open pairs and an empty book.
  - A settled market can close at any time. An unsettled one (re-centring a ladder) only before T − 300 s.
  - The rent goes to the keeper. Emits `MarketClosed`.
- `pause_market` / `resume_market` (admin): pause only if the oracle has been stale for over 30 minutes; resume once it is fresh. Neither sets a price.

### 5.1 Auto-roll (`roll_protection`)

The opt-in is per leg: `set_auto_roll(max_premium_e6)` with the leg's `market` account, signed by the owner; 0 switches it off. The leg must hold a position.

Accounts:
- `keeper` (signer), `config`;
- `user` (mut; the user does NOT sign: their per-leg opt-in authorizes it);
- `old_market`, `new_market` (mut);
- remaining: oracles, every Market of the account, and maker UserAccounts on both books.

Rules:
1. The new market has the same asset, side and **strike** and a later expiry (else `WrongMarket`), both markets are active (else `MarketNotActive`), and `contracts` ≤ the old size (else `BadQty`).
2. The new market's series has the same or a slower cadence, and its expiry is at least one period of the old series later. Periods: hourly 1 h, daily 24 h, weekly 24 h, 10-minute 10 min. Its expiry must also exceed the old one by more than the new leg's own roll window. Otherwise the roll fails with `WrongMarket`.
3. The roll happens only inside `[T_old − min(6 h, life/4), T_old)`, where life = T_old − created_ts; otherwise `RollWindow`.
4. The leg on the old market must hold a position with `roll_max_premium_e6 > 0`, otherwise `RollNotAllowed`.
5. `RollArgs` prices are in YES ticks, and the order sides follow the held side:

   | Held side | Close (IOC, reduce-only) | Open (IOC) |
   |---|---|---|
   | YES | sell at ≥ `close_price_ticks` | buy at ≤ `open_price_ticks` |
   | NO | buy YES at ≤ `close_price_ticks` | sell YES at ≥ `open_price_ticks` |

   - `close_price_ticks = 0` skips the close: the old leg settles normally.
   - A non-zero close must be ≥ 90% of the leg's model value in held-side terms, else `BadPrice`.
   - `contracts = 0` opens the old size. The close sells exactly as many contracts as the open buys.
6. The premium is estimated read-only from both books: opening cost − closing proceeds. The instruction then **succeeds without trading** and emits `RollSkipped{reason, est_premium_e6, max_premium_e6}` when:
   - the premium exceeds the cap (reason 1);
   - the open cannot fill completely at the limit (reason 2);
   - free cash would go negative (reason 3).
7. Otherwise both orders go through the matching engine.
   - The open must fill completely and the actual premium must be ≤ the cap; otherwise `RollNotAllowed`, and the close reverts with it.
   - The opt-in moves to the new leg.
   - Free cash must stay ≥ 0, and a perp account must keep E ≥ MM.
   - Emits `ProtectionRolled{closed_contracts, opened_contracts, premium_e6}`.

## 6. Events and errors

Every event with its fields, and every error code, are in the IDL. What each one means is in [Events and errors](docs/site/events-and-errors.md).

## 7. Rent (devnet)

| Account | Bytes | Rent |
|---|---|---|
| UserAccount | 1_024 | ~0.0029 SOL |
| Market | 8_416 | ~0.022 SOL (reclaimed by `close_market`) |
| PriceOracle | 592 | ~0.0019 SOL |
