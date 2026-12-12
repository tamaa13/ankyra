---
title: Limits, stated
group: Background
order: 3
description: "What Ankyra is not, yet; every mock, every trusted party and every known gap, in one place."
code:
  - program/SECURITY.md
---

- **Devnet only.** Ankyra runs on Solana devnet. The USDC is a mock token from a faucet (up to 10,000 per call) and has no value. Nothing here is an offer of a financial product.
- **Not audited.** The program has had three independent AI reviews and a self-review ([Security](/docs/security)), and is tested with unit, end-to-end, regression and randomized tests. It has had **no professional audit**.
- **One market maker: ours.** The order books are quoted by the team's own bot. There are no outside market makers on devnet, so books are thin and prices are the bot's.
- **The insurance fund is empty.** It fills only from swept fees and from anyone who adds to it. A real deployment would need a real fund.
- **Single keys.** The program's upgrade authority, its admin and its keeper are each a single team key on devnet.
- **The keeper posts σ.** Volatility for the outcome model comes from the keeper (`set_sigma`), not from an on-chain estimator. If it is older than 6 hours, new risk that relies on the model pauses; liquidation keeps the last value.
- **Settlement needs a settler within about 15 minutes.** It uses the first push at or after expiry, from the oracle's ring of its last 32 pushes; after that it can no longer prove which push was first, and refuses rather than use a later price.
- **If the keeper stops:**
  - Settlement, claims, funding and liquidation are all **permissionless**: anyone (the web app included) can call them.
  - New markets aren't listed and σ goes stale after 6 hours, which pauses new protected risk.
  - **Protection isn't renewed**, so it expires unless you renew it yourself.
  - The market maker's quotes carry an expiry and stop filling by themselves.
- **Liquidation is a takeover at the oracle price**, not a sale on the book. It needs a liquidator with enough margin, and the liquidator chooses the size.
- **Limits per account:** 8 outcome positions per margin account (open a sub-account for more); 64 orders per book side.
- **Price history comes from outside the chain.**
  - The chart's history is 25 hours of five-minute candles from the first public source that answers: Coinbase, Binance, Binance's public data mirror, then CoinGecko and DefiLlama. The 24-hour figures are computed from those candles.
  - Live candles come from the on-chain oracle. If no outside source answers, the chart says so and draws from the live price only.
  - The prices you trade, are margined and settle at always come from the oracle authority's CoinGecko pushes (one trusted pusher on devnet; see [Security](/docs/security)).
- **The web relay** pays fees and rent for web users and co-signs only this program's user instructions. It does not yet verify the Privy session behind a request.
- **A liquidated position's protection keeps its auto-renew setting.** Close switches auto-renew off; a liquidation doesn't. Portfolio shows such protection with its switch.
- **Not proven on devnet:** a liquidation, which needs a real price move (proven in tests instead).

The program's own list of known limitations, with their reasoning, is `program/SECURITY.md` §7.
