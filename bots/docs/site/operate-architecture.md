---
title: Off-chain architecture
group: Operate
order: 10
description: The small services that keep Ankyra's markets alive, where the price comes from, and exactly what each service may do on-chain.
---

Ankyra's rules live on-chain: margin, matching, settlement and liquidation are all decided by the Solana program. A few small services off-chain keep the markets alive. One writes the price, the others list markets, settle on time and quote both sides so there is always someone to trade with.

None of them can move user funds or override the program. Each one sends ordinary program instructions, and the program checks every one. Apart from the price push, most of them could be sent by anyone.

## The services at a glance

| Service               | In one sentence                             | What it does on-chain                                                                                                                                                                                              |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Pusher**            | Brings CoinGecko's price on-chain.          | Once a minute, writes CoinGecko's SOL and BTC price, with CoinGecko's own timestamp, to the program's price accounts (`push_price`).                                                                               |
| **Keeper**            | The janitor and the referee.                | Lists markets, settles them at expiry from the pushed prices, cranks hourly funding, liquidates unhealthy accounts, rolls opted-in protection, prunes expired orders, and closes finished markets to reclaim rent. |
| **Market maker (MM)** | The counterparty that is always there.      | Posts bids and asks on every perp and outcome book from its own sub-accounts, and refreshes them as the price moves.                                                                                               |
| **Vol updater**       | Keeps the volatility input current.         | Posts each asset's σ (30-day realized volatility of hourly prices) every hour.                                                                                                                                     |
| **Watchdog**          | The alarm.                                  | Nothing. It only reads the other services' status and raises an alert when one is down, stale or blocked.                                                                                                          |
| **Relay** (web app)   | Pays the network fee, so users need no SOL. | Adds only the fee-payer signature to transactions the user built and signed as owner. It never signs as an owner and cannot move user funds.                                                                       |

```text
                 CoinGecko /simple/price (SOL, BTC)
                          │ every 60 s
                          ▼
                       pusher ── push_price ──┐
                                              ▼
                              price accounts (one per asset, owned by the program)
                          ┌───────────┬───────┴────┬─────────────┐
                          ▼ read      ▼ read       ▼ read        ▼ read
                        keeper        MM       vol updater    web app ── relay
                          │           │            │             │          │
                          └───────────┴────────────┴─────────────┘          │
                                         │ instructions                     │
                                         ▼                                  │
                                 Ankyra program (devnet) ◄──────────────────┘
                                         ▲
                                         │ reads only
                                     watchdog (state files of the services above)
```

## Where prices come from

CoinGecko is the price source. The **pusher** reads CoinGecko's `/simple/price` for SOL and BTC once a minute, with `last_updated_at`, and writes it to the program's price account for that asset. Only the program's configured oracle authority, the pusher's key, can write a price.

| Asset | Price account                                  |
| ----- | ---------------------------------------------- |
| SOL   | `2ZtSwS3ZWkp5t1EfqjZqzF5m4qcKcvkuaUJygRnj9mVV` |
| BTC   | `H9ywJNPj2MgH6wbpeQiQ8zx1R3KcVNnTKLC4eq6AfXik` |

The program enforces the pusher's rules on every push:

- the price is positive;
- the timestamp is CoinGecko's own and strictly later than the last one, and at most 5 s in the future;
- the price moves at most 10% from the last push.

The pusher adds its own:

- **No re-push.** If CoinGecko's timestamp has not moved, nothing is sent.
- **No split moves.** If a real move is larger than 10%, the pusher does **not** walk the price there in smaller steps. It stops pushing that asset and raises an alert. The price account keeps its last price and goes stale, and the program then refuses to price trades in that asset. An administrator raises the cap for the one push that catches up, and lowers it again.
- **Rate limits.** A refused CoinGecko request (HTTP 429) is retried with backoff (CoinGecko's `Retry-After`, otherwise 2 s doubling up to 60 s). After a few refusals, that round is skipped.

Every other service, and the program itself, reads these price accounts. No service ever enters a price by hand. CoinGecko publishes no confidence interval, so none is used.

**Settlement** uses the first push at or after a market's expiry. Each price account keeps its last 32 pushes, about 32 minutes at one push a minute. The program finds that push in this history, so a settlement sent later uses the same price. The limit is that history: once 32 newer pushes have replaced it, the program refuses to settle that market rather than use a later price. The keeper settles within seconds of the first push after expiry, and the watchdog alerts if a market is still unsettled 15 minutes after its expiry.

## How they run today

All services run on one machine in a terminal multiplexer session, each in its own restart loop: if it crashes, it comes back after 5 seconds, then 10, 20 and so on, up to 5 minutes between tries. One command starts, stops or reports on all of them. Logs rotate at 20 MB. They read from and send to the public devnet RPC, and each logs how many requests it made every 10 minutes.

## What each service touches on-chain

### Pusher

It signs as the program's configured oracle authority, and sends only `push_price`: at most one per asset per new CoinGecko timestamp, about 2 transactions a minute in all.

### Keeper

The keeper signs as the program's configured keeper key.

| Job                             | When                                                                                                                                                                                                                                                                                                                                      | Instruction                                                                            | Who may send it     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------- |
| List outcome markets            | Hourly (Markets): next hourly expiry, 3 strikes per asset. 10-minute series: one strike on each side. Protect: daily (08:00 UTC), one near rung on each side per asset (SOL ±5%, BTC ±2.5%); weekly (Friday 08:00 UTC), the next two expiries so one is always at least 7 days away, one rung on each side per asset (SOL ±10%, BTC ±5%). | `init_market`                                                                          | keeper key          |
| Re-centre the protection ladder | When spot has moved more than a quarter of a rung's distance (daily SOL 1.25% / BTC 0.625%, weekly SOL 2.5% / BTC 1.25%)                                                                                                                                                                                                                  | `init_market`, and `close_market` for rungs that left the ladder with no open position | keeper key          |
| Settle                          | On the first push at or after expiry, watched every 2 seconds                                                                                                                                                                                                                                                                             | `settle_outcome` (only the configured price account is accepted)                       | anyone              |
| Claim and close                 | After settlement                                                                                                                                                                                                                                                                                                                          | `claim` for every holder, then `close_market`                                          | anyone / keeper key |
| Funding                         | Once per hour per perp                                                                                                                                                                                                                                                                                                                    | `crank_funding`                                                                        | anyone              |
| Liquidate                       | When an account's equity falls below its maintenance margin                                                                                                                                                                                                                                                                               | `liquidate` for each of its perps, then `resolve_bankruptcy` if it ends short of cash  | anyone              |
| Roll protection                 | For legs whose owner opted in, from the start of the roll window                                                                                                                                                                                                                                                                          | `roll_protection` (same strike, next expiry)                                           | keeper key          |
| Prune expired orders            | Every 5 minutes                                                                                                                                                                                                                                                                                                                           | `prune_expired`                                                                        | anyone              |

The listing set is kept small on purpose: about 22 markets at a time, because each market account holds rent until it is closed.

### Market maker

The market maker signs with its own owner key. It quotes from one sub-account per market, so a problem on one book cannot affect the others.

- **Perps (SOL-PERP, BTC-PERP):** 4 price levels per side around the pushed price, within the program's price band.
- **Outcome books:** 3 levels per side around the model value of each contract.
- Every quote set carries an expiry. If the market maker stops, its quotes stop filling on their own (perps after 3 minutes, outcome books after 20 minutes, and never in the last 2 minutes before expiry).
- Instructions: `place_orders_with_expiry` (with `cancel_all` in the same transaction); `faucet` and `deposit` to top up its sub-accounts with devnet test USDC.

### Relay (web app)

The web app's relay is a server route (`/api/relay`) that holds a fee-payer key.

- **How a transaction goes through:** the user builds the transaction with the relay as fee payer and signs it as owner. The relay checks it, adds only the fee payer's signature, and sends it.
- **What it accepts:** only this program's user instructions: `init_user`, `faucet`, `deposit`, `withdraw`, `place_order(s)`, `place_orders_with_expiry`, `place_protected`, `place_protected_with_expiry`, `cancel_order` / `cancel_all` and `set_auto_roll`. Its key may appear only in the fee-payer and rent-payer slots, with exactly one other signer.
- **What it can't do:** it never signs as an owner, holds no user funds and cannot move them.
- **Late settlement:** a second route (`/api/settle`) sends the permissionless `settle_outcome`, plus `claim` for the caller's position, for a market left unsettled past its time. Again it only pays the fee.

### Vol updater

Once an hour it reads 30 days of hourly prices from CoinGecko (Coinbase or Binance if CoinGecko is unreachable) and computes realized volatility. It posts it with `set_sigma` when it moved by 2% or more, or when the value on-chain is 50 minutes old, so in practice every hour. The program refuses risk-adding orders when σ is older than 6 hours.

### Watchdog

It reads each service's small status file every 30 seconds. It raises an alert, once per incident, when:

- a service has been down for more than 5 minutes;
- the pusher has not completed a round, the keeper has not ticked, or the market maker has not quoted, for 5 minutes;
- an asset's on-chain price is older than 5 minutes;
- the pusher has stopped an asset because of a move above the cap;
- a market is still unsettled 15 minutes after expiry, or its settlement price has left the price history;
- σ on-chain is older than 5 hours;
- the keeper's SOL balance drops below 0.3.

It sends a line to the operators' inbox and a desktop notification, and a "recovered" line when the incident clears.
