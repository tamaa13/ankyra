# Ankyra

Perpetual futures on Solana where the protection you buy sits in the same margin account as the position. The margin engine counts it, so it lowers the margin the position needs and moves its liquidation price away. Every price is CoinGecko's: the program settles, margins and liquidates on CoinGecko's price, pushed on-chain. (Ankyra is Greek for anchor: the oracle's price is the anchor, and a position does not get dragged off by a wick.)

Built for the CoinGecko API × Superteam "Long Tail" hackathon, Trading & Financial Markets track (December 2026). **Devnet only:** test USDC from a faucet, no real money.

- **App (devnet):** https://ankyra.vercel.app
- **Docs:** https://ankyra.vercel.app/docs
- **Video:** https://youtu.be/SEkwnQvrL7g (2:05)
- **Program (devnet):** `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF`, deployed 11 Dec 2026 (every transaction in `program/deployments/devnet-longtail.json`)

| | |
|---|---|
| ![The landing: what Ankyra is and what protection costs, a $1,000 SOL long at 10x priced live without and with protection, over the wick of 10 October 2025](docs/screenshots/landing.png)<br>**The landing.** What it is and what protection costs, priced live, over the wick of 10 October 2025. | ![The trade ticket with Protect on: the liquidation price with and without protection, and what the protection costs at most](docs/screenshots/ticket-protect.png)<br>**Protect on.** Liquidation with and without protection, and what the protection costs at most. |
| ![Portfolio: a protected SOL long, its protection active and renewing by itself, and the history](docs/screenshots/portfolio-protection.png)<br>**Portfolio.** The position, its protection active, and every transaction in History. | ![The price contracts settle on: CoinGecko's price in the program's oracle on-chain, with its age](docs/screenshots/oracle-coingecko.png)<br>**The price you settle on.** CoinGecko's price, in the program's oracle on-chain. |

Screenshots from https://ankyra.vercel.app with a test wallet (devnet, test USDC).

## Try it (two minutes, devnet)

1. Open the app's /trade page and sign in with Google or an email code: a Solana wallet is made for you and the app pays the network fees.
   Or connect your own wallet. With Phantom, turn on Testnet Mode first (Settings → Developer Settings → Testnet Mode, Solana Devnet); in mainnet mode Phantom flags devnet transactions as unsafe.
2. Press **Faucet** for mock USDC.
3. On **Trade** (Simple), with SOL selected, enter 50, pick 10x and switch **Protect** on. The ticket shows the liquidation price with and without protection, and what the protection costs a day.
4. Press **Open long with protection**: one signature opens both. **Portfolio** shows the position, its protection and auto-renew; **History** lists every step.
5. Optional: **Pro** (the on-chain order book and limit orders) and **Markets** (every protection and hourly contract with its own book).

## What it does

- **Trade** SOL-PERP and BTC-PERP against the oracle price (CoinGecko, pushed on-chain): up to 10x (SOL) / 20x (BTC) without protection.
- **Protect** a position in the same signature:
  - "SOL below K at T" with a long, or "above K" with a short; each contract pays $1 at T if it is right;
  - the engine prices the position and its protection in the same scenarios, so margin can drop to 5% (SOL, 20x) / 2.5% (BTC, 40x);
  - the protection's value keeps a falling position above maintenance for longer.
- **Auto-renew** protection before it expires, at no more than a cost you set.

A worked example with its proof:
- In the test `protection_opens_and_saves_the_position`, $100 cannot open a 15 SOL long without protection (margin $108). With 100 contracts of "SOL below $70" it opens (margin $54).
- At $69 the protected account is safe (equity $123.41 vs maintenance $51.22). Unprotected, it would be liquidated ($34.46 vs $51.75).

## How CoinGecko API is used

CoinGecko is the market data from end to end: the price the program trades, margins, liquidates and settles on, and every price the app shows.

1. **The on-chain oracle.** The team's off-chain pusher reads CoinGecko's `/simple/price` for SOL and BTC (with `include_last_updated_at`) and writes each new price, with CoinGecko's own timestamp, to the program's `PriceOracle` account for that asset (`push_price`). It uses the hackathon's CoinGecko Analyst key: a Pro API key, sent as `x-cg-pro-api-key` to `pro-api.coingecko.com` from a key file on the server, never in git or a log. If the key is refused (HTTP 401, 403 or a lasting 429), CoinGecko Pro is unreachable, or the key has expired (31 December 2026), the pusher switches to CoinGecko's public, keyless API by itself, raises one alert, and tries the key again every 10 minutes. On devnet the pusher asks every 10 seconds with the key and pushes each new price as soon as CoinGecko has it (about every 25 s; measured on-chain age 34 s for SOL and 38 s for BTC on average, 90% of the time under 48 s and 53 s), and every minute or two on the public API. The program refuses a push that is not newer than the last, that claims a time in the future, or that moves more than 10% from the last price; on a real move bigger than that, the oracle holds its last price until the admin raises the cap for the push that catches up. Every margin check, funding payment, liquidation and settlement reads this account. A contract settles on the first push at or after its expiry, read from a ring of the last 32 pushes kept in the account. (`program/INTERFACE.md` §0, `program/SECURITY.md` §0.)
2. **The live price** the app shows is that oracle, read on-chain through the app's server: CoinGecko's price as the pusher wrote it, the price contracts settle on. Its 24-hour change comes from `/simple/price` with the 24-hour change, at most every 15 minutes, shared by every server instance and visitor (Next's Data Cache). When the oracle cannot be read, the app shows CoinGecko's own price instead and says so.
3. **The chart.** Hourly, 4-hour and daily candles from `/coins/{id}/ohlc` (with `/coins/{id}/ohlc/range` for older pages). 1-, 5- and 15-minute candles from CoinGecko's on-chain DEX data, `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}`: the trades in Orca's SOL/USDC pool, and in Orca's cbBTC/USDC pool for BTC (CoinGecko's aggregated price has nothing finer than five minutes). `/coins/{id}/market_chart` is the fallback, drawn as candles from prices and labelled as such. The line under the chart names the source of what is on it.
4. **Attribution.** "Price data by CoinGecko", linked to CoinGecko, under the chart, under the landing's live price and at the foot of every page.

The key stays on servers. The web app reads it from `COINGECKO_API_KEY`, a server-only variable, and sends it in a request header; it never reaches a browser, a URL or a log line. Without a key the app falls back to CoinGecko's public API, which is enough to work on the app but not to host it. Details: `web/README.md`, "Prices: CoinGecko".

## How Solana is used

- **One Anchor program** (Rust, Anchor 1.2.2) on devnet holds everything: a margin account per user, an order book inside each market account, the margin engine that prices a perp and its protection in the same scenarios, funding, liquidation, settlement, auto-renew, and the two `PriceOracle` accounts.
- **One margin account, one signature.** A protected open is one transaction that opens the perp and buys the protection contracts. The engine counts them together, so the protection lowers the margin the perp needs.
- **Order books on-chain.** Each market account carries its own book. The team's market maker quotes it; the team's keeper lists the hourly, daily and weekly contracts, cranks funding, settles, liquidates and renews protection.
- **Settlement anyone can send.** Once a contract's time has passed, anyone may call `settle_outcome`; the program takes the price from the oracle's ring itself, so the sender cannot choose it.
- **No SOL needed to trade.** The app's relay pays transaction fees and rent and co-signs only the program's user instructions. Users sign with an embedded wallet (email or Google, through Privy) or their own wallet.
- **Test USDC** is an SPL token the program mints through its faucet.

## Verify it yourself

Read-only, no keys, against the public devnet RPC (Node 22.6 or newer):

```sh
cd program && npm install
npm run verify                       # code hash = recorded build; vault ≥ everything owed; insurance; latest settlements
npm run inspect -- <wallet address>  # one account: cash, positions, protection, decoded events
```

## Repository

| Folder | What | Start here |
|---|---|---|
| `program/` | The Solana program (Anchor 1.2.2): margin accounts, order books, margin engine, settlement, liquidation, auto-renew. Tests run on LiteSVM against the built binary | `program/README.md`, `program/INTERFACE.md`, `program/SECURITY.md` |
| `bots/` | Keeper (markets, σ, funding, settlement, liquidation, renewals), market maker, volatility service (TypeScript) | `bots/README.md` |
| `web/` | The app: trade ticket, Markets (the contracts behind Protect), Portfolio, email sign-in, fee relay (Next.js) | `web/README.md` |
| `docs/` | The screenshots in this README | `docs/screenshots/` |
| `program/docs/site/`, `bots/docs/site/` | The user docs pages, served by the web app at `/docs` | `program/docs/site/introduction.md` |

## Development quickstart

**Program** (toolchain pinned: Agave 4.1.2, Anchor 1.2.2, Rust 1.89.0):

```sh
cd program && source scripts/env.sh
anchor build                                # program + IDL
cargo test --release -- --test-threads=1    # 87 tests: unit, end-to-end, oracle, audit regressions, two fuzzers
```

**Bots** (Node 24, pnpm):

```sh
cd bots && pnpm install
pnpm test && pnpm typecheck
pnpm keeper --dry-run       # what the keeper would list and settle, from live devnet prices
```

**Web** (pnpm):

```sh
cd web && pnpm install
cp .env.example .env.local  # then fill in what you have (see below)
pnpm dev                    # browser-only client at http://localhost:3200
NEXT_PUBLIC_ANKYRA_CLIENT=devnet ANKYRA_DIST_DIR=.next-devnet pnpm exec next dev -p 3201   # against devnet
pnpm test && pnpm typecheck
```

Each folder's README lists its environment variables. Keys live outside the repository, under `~/.config/`.

### `.env.example`

`web/.env.example`, copied to `web/.env.local` (gitignored). Nothing is needed for the browser-only client; the CoinGecko key is needed to host the app.

| variable | what | exposed to the browser |
|---|---|---|
| `NEXT_PUBLIC_ANKYRA_CLIENT` | `devnet` talks to the program; anything else is the browser-only client | yes |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Privy app id for email and Google sign-in | yes |
| `COINGECKO_API_KEY` | CoinGecko API key (Demo or paid); without it, the public API | **no, server only** |
| `COINGECKO_API_PLAN` | `demo` for a free Demo key instead of a paid one | no |
| `ANKYRA_RPC_URL` | the devnet RPC the server reads through (it may hold an API key) | **no, server only** |
| `ANKYRA_FEE_PAYER_PATH` / `ANKYRA_FEE_PAYER_SECRET` | the devnet keypair the relay pays fees and rent with | **no, server only** |
| `NEXT_PUBLIC_DEMO_MODE` | lists the ten-minute expiry series in the browser-only client unless `0` | yes |

## Read more

- **How it works, for traders:** the docs pages (`program/docs/site/`), served at `/docs` in the app.
- **Security:**
  - `program/SECURITY.md`: the oracle's trust model, threat model, invariants, known limitations, and three AI review passes of the engine with every finding and fix. Those passes did not cover the CoinGecko oracle code, which has the authors' own review and its tests.
  - **AI review and self-review only: not an audit by human auditors.**
- **Proofs:** the docs page "Proofs" (`program/docs/site/proofs.md`, served at `/docs/proofs`), every claim next to a test.
- **End-to-end:** `web/scripts/e2e/`, browser checks of the app on devnet: public pages, sign-in, trades on both tickets, outcome contracts and their payout, error paths, a protection that cannot fill, the one-cent room on contract orders, and secrets in the client bundle. Those that trade hold what the page says to what the chain holds. How to run each is at the top of its file.
- **Limits:**
  - devnet only, test USDC, nothing of value;
  - the liquidity is the team's own market maker, and the insurance fund is the team's;
  - the oracle is written by the team's key (the pusher's), not by an independent oracle network: the program bounds what it can write (newer, not in the future, at most a 10% move), but a wrong price inside those bounds would be taken. CoinGecko publishes no confidence interval, so there is no confidence check;
  - single keys for upgrade, admin, keeper and the oracle;
  - settlement uses the first CoinGecko push at or after expiry, from the last 32 pushes the oracle keeps; if settlement comes so late that the ring has moved past the expiry (about an hour at the current pace), the program refuses rather than use a later price;
  - the docs page "10 October 2025, priced" replays that night on Coinbase's one-minute candles, a fixed historical record (CoinGecko's aggregated history has nothing that fine).

  The full list is in the docs page "Limits, stated" (`program/docs/site/limits.md`).
