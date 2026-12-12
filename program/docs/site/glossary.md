---
title: Glossary
group: Background
order: 4
description: "The words used in these docs and in the app, in one line each."
---

| Term | Meaning |
|---|---|
| **Auto-renew** | The keeper replaces expiring protection with the same strike at the next expiry, within a window and a cost cap you set ([Auto-renew](/docs/auto-renew)) |
| **Bad debt** | What a liquidated account still owes after its cash is gone; covered by the [waterfall](/docs/bad-debt-and-insurance) |
| **Buffer** | The part of initial margin every perp needs regardless of protection: 2.5% (SOL), 1.25% (BTC) of notional |
| **Contract** | An outcome position unit: pays $1 if its question resolves YES (or NO, for the NO side) |
| **Equity** | Cash + perp profit/loss − unpaid funding + the value of your contracts ([Margin](/docs/margin)) |
| **Escrow** | The $1 per matched YES/NO pair that each outcome market holds until claims |
| **Expiry (T)** | The time an outcome question resolves at; also the end of a protection |
| **Floor** | The lowest the worst-case loss counts for: 2.5% (SOL), 1.25% (BTC), so the lowest initial margin is buffer + floor: 5% / 2.5% |
| **Funding** | Hourly payment between longs and shorts that keeps the perp near the oracle ([Funding](/docs/funding)) |
| **Haircut** | The 10% taken off a contract's value when it counts in your favour |
| **IM, initial margin** | Equity needed to open risk or withdraw |
| **Keeper** | The team's bot with a key for market listing, σ, renewals; settles and liquidates too (anyone can) |
| **Lot** | The perp size unit: 0.001 SOL, 0.0001 BTC |
| **Maintenance margin (MM)** | Half of IM; below it the perp can be liquidated |
| **Model value** | A contract's fair value from the oracle price, the strike, the time left and σ (a digital option) |
| **Oracle** | The program's push oracles: SOL/USD and BTC/USD from CoinGecko, written on-chain only by the oracle authority; the only prices the program reads |
| **Perp** | A perpetual future: a leveraged position with no expiry, kept near the oracle by funding |
| **Protection** | An outcome contract bought with a perp that pays when the perp loses: "below K" for a long, "above K" for a short |
| **Relay** | The web app's fee payer: it pays fees and rent so your wallet needs no SOL |
| **Scenario grid** | The 13 prices across ±7.5% (SOL) / ±3.75% (BTC) at which the engine reprices everything to find the worst case |
| **Series** | An outcome market's cadence: hourly, daily (08:00 UTC), weekly (the Friday daily), and on devnet a 10-minute series of protection contracts, so a settlement and its payout can be seen within minutes |
| **σ (sigma)** | Annualized volatility the outcome model uses; posted by the keeper |
| **Sub-account** | Another margin account under the same wallet (`sub_id`), to keep risks apart |
| **Time in force** | An order's expiry (`expires_at`): it can't fill after it |
