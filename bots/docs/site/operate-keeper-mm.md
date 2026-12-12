---
title: Keeper and market maker
group: Operate
order: 20
description: How the keeper and the market maker behave, how they fail over, what can still go wrong, and how to run your own keeper.
---

## In plain English

The **market maker** always shows a price to buy and a price to sell, on every perp and every outcome market. Its prices sit close to a model of what each contract is worth. They widen a little when risk is high, and they are never absurd. Every quote it places has an expiry, so if the market maker stops, its old prices stop being usable within minutes.

The **keeper** does the chores the program needs someone to trigger:

- lists new markets;
- settles them at expiry with the price pushed from CoinGecko;
- charges hourly funding;
- liquidates accounts that run out of margin;
- rolls protection forward for users who asked for it;
- cleans up.

Most of those chores are **permissionless**: anyone can send them, and the program checks everything. So the system does not depend on trusting the keeper, only on someone being awake.

Both can run on two machines at once. The second keeper stays a step behind and acts only if the first one did not. The second market maker quotes only while the first one is silent.

## Market maker

### Perps

|                                                          | SOL-PERP              | BTC-PERP                      |
| -------------------------------------------------------- | --------------------- | ----------------------------- |
| Levels per side                                          | 4                     | 4                             |
| Size per level                                           | 25 / 35 / 40 / 50 SOL | 0.03 / 0.04 / 0.05 / 0.06 BTC |
| Half-spread at the best level                            | 5 bps                 | 3 bps                         |
| Extra distance per level                                 | 5 bps                 | 4 bps                         |
| Inventory limit (the side that grows it shrinks to zero) | 1,500 SOL             | 2 BTC                         |
| Mid shift at the limit                                   | 20 bps                | 12 bps                        |
| Program price band around the oracle                     | ±5%                   | ±2.5%                         |

- Quotes are centred on the pushed price and skewed against inventory. The worst level, with the full skew, is about 0.5% (SOL) and 0.35% (BTC) from the oracle, far inside the program's band.
- Requoted when the quote set changes (at most every 10 s), and **re-placed at least every 60 s** even when nothing changed. That is the heartbeat a standby market maker watches.
- Every quote expires **180 s** after it is placed.

### Outcome books

The model value `v` of a YES contract is the lognormal probability that the asset finishes above (or below) the strike, using the on-chain σ.

| Rule                         | Value                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Levels per side              | 3: 150 / 250 / 400 contracts, 1¢ apart                                                                                            |
| Half-spread `e`              | 0.5¢ + 1.5 × \|Δ\| × S × σ × √(45 s)                                                                                              |
| Cap on `e`                   | 3.5¢ while expiry is 10 min or more away, widening to 6.5¢ at 2 min before expiry                                                 |
| Best ask / best bid          | `v + e` / `v − e`, with the ask at least 5% above `v` and the bid at least 5% of `1 − v` below it; rounded outward to the 1¢ tick |
| Price limits                 | 1¢ to 99¢. A side that would fall outside is quoted at the limit (YES bid 1¢ = NO ask 99¢, or YES ask 99¢), never left blank      |
| Last 2 minutes before expiry | no quotes                                                                                                                         |
| Quote life                   | 1,200 s (re-placed 60 s before expiry); in the last 10 min, 60 s (re-placed every ~40 s) and never past T − 2 min                 |
| Requote                      | when the quote set changes, at most every 30 s per book                                                                           |

What a trader sees:

- **Near the money, more than 10 minutes out:** a spread of about 8¢, so YES ask + NO ask ≈ $1.08.
- **In the last minutes:** up to about 15¢.
- **Far from the money:** 1¢ / 2¢, or 98¢ / 99¢.

The audit script `scripts/books.ts` prints the spread and the ask sum for every hourly rung.

### Roll-close quotes

When a user has opted in to auto-roll, the keeper sells their expiring contracts and buys the same strike in the next expiry. The program refuses to sell below 90% of the model value, so that a keeper which also runs the market maker cannot dump a user's position cheaply.

To make sure that sale always finds a buyer, the market maker rests a dedicated quote on the expiring market, from 2 minutes before the roll window opens:

- a bid for YES holders, or an ask for NO holders;
- for exactly the opted-in size;
- at **94%** of model value.

The keeper sells at no less than **92%**. So 90% (program) < 92% (keeper) ≤ 94% (market maker), and the sale clears.

### Send pacing

The market maker sends at most **0.4 transactions per second**. In each 20 s tick, perps and outcome books in their last 15 minutes are always handled first. At most 10 other books are requoted per tick; the rest catch up on the next ticks.

## Keeper

The keeper ticks every **30 s**.

| Job                      | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settlement               | A separate watcher reads the asset's price account **every 2 seconds** from expiry. As soon as it holds a push with a CoinGecko timestamp at or after expiry, it settles with a priority send; the program takes that first push from the account's last 32 pushes, so a later send uses the same price. If that push is more than 120 s after expiry, the program marks the settlement `late`. The 30 s tick picks up anything the watcher missed after 180 s, and raises an alert for a market still unsettled 15 minutes after expiry (the 32-push history covers about 32 minutes). |
| Hourly listing (Markets) | The next hourly expiry, 3 strikes per asset around spot. A 10-minute series, one strike on each side of spot, runs alongside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Protection listing       | Daily (08:00 UTC): one near rung on each side per asset, SOL ±5%, BTC ±2.5%. Weekly (Friday 08:00 UTC), the next two expiries, so one is always at least 7 days away: one rung on each side per asset, SOL ±10%, BTC ±5%. Strikes are rounded to about 0.25% of spot. About 22 markets are listed at a time, since each holds rent until it is closed.                                                                                                                                                                                                                                  |
| Re-centring              | When spot moves more than a quarter of the rung distance (daily SOL 1.25% / BTC 0.625%, weekly SOL 2.5% / BTC 1.25%), the new target strike is listed. Rungs left outside the ladder (SOL 2.5–20% from spot, BTC 1.25–10%) with no open position are closed after the market maker pulls its quotes, never within 6 minutes of expiry.                                                                                                                                                                                                                                                  |
| Funding                  | Once per hour per perp.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Liquidation              | Accounts whose equity is below maintenance margin, worst first, at most 5 per tick. Every perp of the account is liquidated; if it ends short of cash, `resolve_bankruptcy` covers the deficit (insurance, then socialized loss, then bad debt).                                                                                                                                                                                                                                                                                                                                        |
| Auto-roll                | From the first tick inside the program's roll window (the last 6 hours or the last quarter of the market's life, whichever is shorter), into the same strike at the next expiry. A skipped roll (for example, cost above the user's cap) is retried every tick until 5 minutes before expiry. The target market is listed 30 minutes before the window opens if it does not exist.                                                                                                                                                                                                      |
| Expired orders           | `prune_expired` every 5 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Cleanup                  | Settled markets are claimed for every holder, then closed to return their rent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| SOL alert                | Below 0.3 SOL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Failover

### Two keepers at once

Every keeper action is idempotent on-chain: a market can be settled once, an account can only be liquidated while it is unhealthy, and a leg can only be rolled once. Every transaction is simulated before it is sent, so a duplicate usually fails in simulation and costs no fee.

The keeper recognises these "already done" answers (for example `AlreadySettled` or `NotLiquidatable`), logs them as such, and leaves that job alone for 60 s.

A keeper started with `--role standby` waits **15–30 s** before each action, so a live primary nearly always acts first. This was tested on devnet with a standby next to the primary for 5.5 minutes: every duplicate failed in simulation. The only remaining cost is a same-slot race, in which the second transaction lands and fails for one fee (5,000 lamports).

### A standby market maker

A market maker started with `MM_ROLE=standby` uses **its own sub-accounts**, never the primary's. It watches the primary's perp orders, which are re-placed at least every 60 s:

- after **120 s** with no new primary orders, it starts quoting;
- as soon as fresh primary orders appear, it cancels its quotes and steps down.

In a local test with the primary killed, the standby took over 120 s after the primary's last quote, and stepped down 3 s after the primary restarted. By default the standby quotes perps only, because quoting every outcome book from its own sub-accounts costs about 0.008 SOL of rent each.

## Failure modes

| What breaks                                     | What covers it                                                                                                                                                                                                                             | Residual risk                                                                                                                                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A service crashes                               | Its restart loop brings it back (5 s, doubling to 5 min). The watchdog alerts after 5 min.                                                                                                                                                 | A crash loop is alerted, not fixed.                                                                                                                                                                             |
| A service hangs (alive but idle)                | Watchdog: keeper with no tick, market maker with no quote, for 5 min.                                                                                                                                                                      | Restarted by hand.                                                                                                                                                                                              |
| The machine sleeps, loses network or shuts down | A second machine in standby. Market-maker quotes expire on their own (3 min perps, 10 min outcome books).                                                                                                                                  | Without a second machine: no settlements until it returns (then they are marked `late`), no liquidations (losses can grow into bad debt), no rolls, and no alerts, since the watchdog runs on the same machine. |
| Keeper down, standby keeper running             | The standby acts 15–30 s later. Duplicates fail in simulation.                                                                                                                                                                             | One fee per same-slot race.                                                                                                                                                                                     |
| Market maker down, standby running              | The standby quotes perps after 2 min of silence.                                                                                                                                                                                           | Up to ~3 min without fresh quotes; outcome books are not covered by default.                                                                                                                                    |
| Public RPC rate limits                          | Cached reads, retrying sends, a tick that stops early when it cannot read the markets.                                                                                                                                                     | Settlement can land later; one BTC settlement once landed 52 s after its price update.                                                                                                                          |
| CoinGecko or the pusher stops                   | The price accounts go stale: the program refuses to price trades after 180 s, the market maker holds and then pulls its quotes, and the keeper waits for the first push at or after expiry. The watchdog alerts when a price is 5 min old. | No hand-entered price is ever used, so settlement waits; past ~32 minutes of pushes after expiry, the market can no longer be settled.                                                                          |
| A real move above the 10% cap                   | The pusher stops pushing that asset (never splits the move) and the watchdog alerts. An administrator raises the cap for the one catch-up push.                                                                                            | That asset stays stale until then.                                                                                                                                                                              |
| CoinGecko rate limits (HTTP 429)                | Backoff with `Retry-After`; after a few refusals the round is skipped and the next minute tries again.                                                                                                                                     | A skipped round is one minute without a new price.                                                                                                                                                              |
| σ not refreshed                                 | The watchdog alerts when σ on-chain is older than 5 h. Coinbase falls back to Binance.                                                                                                                                                     | After 6 h the program refuses new risk-adding orders.                                                                                                                                                           |
| Keeper runs out of SOL                          | The watchdog alerts below 0.3 SOL. Rent comes back as markets close.                                                                                                                                                                       | Listings and settlements fail if it runs dry.                                                                                                                                                                   |
| An auto-roll costs more than the user's cap     | Retried every tick until 5 min before expiry; the web app shows "Protection didn't renew".                                                                                                                                                 | The protection lapses; the old contracts settle normally.                                                                                                                                                       |

## Run your own keeper

Settlement, funding, claims, liquidation, bankruptcy resolution and pruning are **permissionless**: any wallet can send them. Listing, closing and rolling need the program's configured keeper key.

| Instruction                                                   | Who may send it                                         |
| ------------------------------------------------------------- | ------------------------------------------------------- |
| `settle_outcome` (with the configured price account only)     | anyone                                                  |
| `claim`                                                       | anyone (pays the holder, not the sender)                |
| `crank_funding`                                               | anyone                                                  |
| `liquidate`                                                   | anyone, from a sub-account that takes over the position |
| `resolve_bankruptcy`, `prune_expired`, `cancel_unbacked`      | anyone                                                  |
| `init_market`, `close_market`, `roll_protection`, `set_sigma` | the configured keeper key                               |

To run the permissionless part with your own devnet wallet:

```sh
cd bots && pnpm install
# a devnet keypair with a little SOL (fees, ~0.01 SOL of sub-account rent), saved with chmod 600 at:
#   ~/.config/ankyra/bots/keeper.json
SOLANA_RPC_URL=https://api.devnet.solana.com ENGINE=anchor \
  KEEPER_PERMISSIONLESS=1 KEEPER_TICK_MS=30000 pnpm keeper
```

It settles markets on the first push at or after expiry, cranks funding, claims for holders, liquidates unhealthy accounts (it funds a liquidator sub-account with devnet test USDC from the faucet), resolves bankruptcies and prunes expired orders. If the official keeper got there first, your attempt fails in simulation and costs nothing. Add `--role standby` to make that the norm.

## Transaction and RPC budget

All services read from and send to the public devnet RPC; there is no paid endpoint. Each service logs the requests it made every 10 minutes (`rpc calls (last 10 min)`, with a per-day rate and the methods), so the load is measured rather than estimated.

| Service                          | Sends                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| Pusher                           | at most 2 transactions a minute (one per asset per new CoinGecko timestamp)          |
| Market maker                     | paced at 0.4 transactions per second at most                                         |
| Keeper and vol updater (one key) | paced at 0.2 + 0.05 transactions per second at most; in practice a few hundred a day |
