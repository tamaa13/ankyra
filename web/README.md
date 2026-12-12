# Ankyra web

The frontend of Ankyra (Greek ἄγκυρα, an anchor): SOL and BTC perps on Solana where protection sits in the same margin
account, so it lowers your margin and moves your liquidation price away. Every price is CoinGecko's: the program's
on-chain oracle carries CoinGecko's price (pushed by the team's pusher), and the chart, the live price and the 24-hour
figures come from CoinGecko's API (see "Prices: CoinGecko" below). Next.js 16 (App Router), React 19, Tailwind 4,
TypeScript. The product's name is one constant, `src/lib/brand.ts`.

```bash
pnpm install
pnpm dev        # http://localhost:3200
pnpm test       # one-engine identity, ticket, evidence, program PDAs, relay rules, chart candles, film, docs
                # (on the keeper's default ladder, the one live on devnet: the ticket tests read whatever ladder the
                #  keeper runs, and the 10 October page is what the ticket would have picked from it)
pnpm typecheck
```

## Pages

| route                      | what                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/trade/sol`, `/trade/btc` | trading, as one of two screens chosen with the Simple\|Pro switch on the page's market row (see below). Simple: the price and its 24-hour change, a plain chart with both liquidation prices on it, a short ticket (long/short, an amount, a leverage, Protect), and three figures: what you pay, the liquidation price with and without protection, what protection costs a day. Pro: the order book, recent trades, market and resting limit orders, strikes and terms, and the account's tables |
| `/markets`                 | the contracts behind Protect: the daily and weekly protection ladders the ticket buys from (both sides of the price) and the hourly questions, one order form for all of them. `/predict`, its former path, redirects here                                                                                                                                                                                                                                                                         |
| `/portfolio`               | equity, margin, positions, protection countdown and auto-renew, contracts held on their own, history                                                                                                                                                                                                                                                                                                                                                                                               |
| `/`                        | landing, light: the claim over the evening of 10 Oct 2025 as a chart of machined candles (every load opens on it in stages, from a grid and one candle to the chart, and it then plays on by itself), a dive into that chart to the scroll film of the same evening, then the night in one number, three cards, the settlement price live, auto-renew and one-signature panels, questions, footer                                                                                                  |
| `/docs`, `/docs/<slug>`    | the documentation: Markdown pages from three folders of the repository, with a sidebar, "On this page", copy and previous/next                                                                                                                                                                                                                                                                                                                                                                     |

**Simple and Pro.** One choice, made with the switch at the right end of the Trade page's market row and kept in the
browser (`src/lib/mode.ts`, `useMode.ts`); a first visit is Simple. `TradeShell.tsx` shows one screen or the other:

- _Simple_ (`src/components/trade/SimpleTradeView.tsx`). The ticket asks three things: long or short, how much to
  put in, and how many times over (2x, 5x, 10x, 20x, of which a market offers those it allows). The position is the
  amount times the leverage. Protect is on to begin with and picks its own contract, the ticket's default strike at
  the nearest term, and says it in one sentence ("Pays out if SOL is below 60.40 on Fri 15:00. Costs $0.80."), or
  says why there is none. Above the leverage a position may have alone, protection is part of the order and the
  switch says so. The chart is the Pro chart with less on it: the same candle sizes (1m to 1D, one remembered
  choice shared by both screens), no crosshair and no going back through the history. The price has the plot's
  height; a liquidation price beyond it is named at the edge it lies beyond with how far it is ("Liq. without 59.14
  · 16.3% below"), and "Show liquidation levels" brings both into the scale with the room between them. Open positions are cards under the chart: result, liquidation price, protection and
  when it ends, Close.
- _Pro_ (`src/components/pro/`): its own compact header, the full chart, the book with depth, recent trades from the
  program's fill events, market and limit orders (post-only, reduce-only, an expiry), the protection ladder's strikes
  and terms, and tables for positions, open orders, history and funding. Its code is fetched only when Pro is shown.

Both tickets are priced by the same engine and send the same order: `src/components/trade/useTicket.ts` holds the
quote, the protection in force, the two liquidation levels for the chart, what the order takes from the wallet, and
the one action the button offers with what stands in its way. The page is built on the server for Simple; a browser
that chose Pro says so on `<html>` before the first paint, and the Simple screen is held back until the Pro one has
taken its place (checked frame by frame: it is never shown).

## One engine for every number

The app does no margin math of its own. Margin, liquidation and fair value come from `@ankyra/shared`
(`bots/shared/src`), the float mirror of the program's fixed-point margin engine that the bots also use, kept in step
with the Rust code by cross-check vectors there. `tsconfig.json` and `next.config.ts` alias three modules from the repo:

| alias                      | source                    | used for                                                                              |
| -------------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| `@ankyra/shared`           | `bots/shared/src`         | margin, equity, liquidation price, fair value, ladders, expiry schedule, realized vol |
| `@ankyra/bots/keeper/plan` | `bots/src/keeper/plan.ts` | which outcome markets the mock lists (the keeper's own series table)                  |
| `@ankyra/bots/mm/quotes`   | `bots/src/mm/quotes.ts`   | what the mock's books quote (the market maker's own quote function)                   |

What `web/` decides itself, in `src/lib/engine/quote.ts`, is only what to price: the protection is YES on a listed
"below K" market for a long ("above K" for a short); the count is the fewest contracts that make the order admissible
at the margin posted and move liquidation twice the engine's scenario range further away (SOL 15%, BTC 7.5%), capped
at four times that range in payout; the default strike is the cheapest listed one that manages both.

## Two clients, one interface

The pages talk to one interface, `TradeClient` (`src/lib/client/types.ts`). Which implementation runs is one setting:

| `NEXT_PUBLIC_ANKYRA_CLIENT` | client                    | what it is                                                                    |
| --------------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| unset / `mock` (default)    | `src/lib/client/mock.ts`  | a browser stand-in (see "What is mocked" below)                               |
| `devnet`                    | `src/lib/client/chain.ts` | the program on Solana devnet (`3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF`) |

```bash
cp .env.example .env.local      # fill in ANKYRA_RPC_URL and ANKYRA_FEE_PAYER_PATH
NEXT_PUBLIC_ANKYRA_CLIENT=devnet ANKYRA_DIST_DIR=.next-devnet pnpm exec next dev -p 3201
node --import tsx scripts/devnet-smoke.ts http://localhost:3201   # a 0-SOL owner through the relay, on devnet
```

The relay's fee payer is the keypair file named by `ANKYRA_FEE_PAYER_PATH`. On a host with no files it is given as
`ANKYRA_FEE_PAYER_SECRET`, the same content as a string (the JSON array of the keypair's 64 bytes), read only when the
path is not set, so a wrong path fails visibly and never switches keys quietly (`src/lib/server/payer.ts`, tested).
Neither is logged or returned; a failure logs its reason, never what was read. The deployed build (Vercel, root
directory `web`, branch `main`) sets `NEXT_PUBLIC_ANKYRA_CLIENT=devnet`, `NEXT_PUBLIC_PRIVY_APP_ID`, `ANKYRA_RPC_URL`
and `ANKYRA_FEE_PAYER_SECRET`.

### The devnet client

- **Reads** go through `/api/rpc`, a proxy to the server's RPC endpoint (its URL can hold an API key, so it never
  reaches the browser). It forwards a short list of read methods and refuses the rest (`requestAirdrop`,
  `sendTransaction`, program-account scans of other programs): `src/app/api/rpc/route.ts`.
  Config (σ, margin parameters, fees), the PriceOracle accounts (CoinGecko's price as pushed on-chain, with a ring of
  the last 32 pushes), every Market with its book, the owner's margin account
  and USDC token account are decoded in `src/lib/chain/read.ts` with the program's IDL.
- **Writes** are built in `src/lib/chain/tx.ts` with the relay as fee payer, signed by the owner, and posted to
  `/api/relay`, which co-signs and sends. The owner never needs SOL. The relay co-signs only this program's user
  instructions, with its key as fee payer and rent payer and nowhere else; the rule and its tests are
  `src/lib/server/relay.ts` and `relay.test.ts` (a transfer of the relay's own SOL is refused, as are keeper and admin
  instructions, a forged signature, a second owner). Account-creating transactions are rate-limited per caller.
- **One signature.** A new owner's first transaction is init_user, faucet and deposit together. A protected open is
  deposit, `place_protected` and `set_auto_roll` in one transaction with one owner signature (auto-renew is per
  protection leg, so `set_auto_roll` names the leg's market); a close is reduce-only; a withdrawal is its own
  transaction.
- **Sending.** The owner signs once; the same bytes are posted to the relay again on a 429, a timeout or a lost
  answer, and the relay's signature over them is deterministic, so it is always the same transaction
  (`src/lib/chain/send.ts`, `relaySend` in `src/lib/server/relay.ts`; the bots' rule, `bots/src/lib/send.ts`). A refusal
  is believed only after the signature's status has been looked up; "expired" only after the blockhash is gone. A
  new order is never rebuilt and sent by itself. The order buttons lock at the click, and the client refuses a second
  write while one is on its way. Tests cover "landed but 429 on confirm", a lost answer, a refusal on a re-post, expiry.
  `scripts/devnet-smoke.ts` posts each of its transactions a second time and checks that the same signature comes back.
- **Still a stand-in in devnet mode:**
  - Sign-in. With `NEXT_PUBLIC_PRIVY_APP_ID` set, the devnet build signs in through **Privy**
    (`@privy-io/react-auth` 3.52.2), in **our own dialog** on Privy's headless hooks: Privy's own screens are never
    opened (`src/components/shell/SignInModal.tsx`, `SignInPrivy.tsx`; the provider is `PrivySession.tsx`). Three
    ways in: _Continue with Google_ (the page leaves for Google and comes back signed in), _an email and a six-digit
    code_, and _Connect a wallet_. Google and email make an embedded Solana wallet that signs without a popup. A
    wallet connects, then signs a sign-in message (not a transaction, no fee), and that signature is the sign-in.
    _The wallet panel_ always names Phantom and Solflare. One that is in the browser connects. One that is not is a
    link to its download page with a line saying to reload afterwards (on a computer), or a link that opens this page
    inside the wallet's own app (on a phone: `https://phantom.com/ul/browse/<url>?ref=<origin>` and
    `https://solflare.com/ul/v1/browse/<url>?ref=<origin>`, as the two wallets document them). Any other wallet found
    that is on Solana, connects and signs messages there is listed after those two; a wallet that announces itself
    but holds only other chains is not. The wallets are found by the Wallet Standard's own handshake
    (`src/lib/standardWallets.ts`), so the list is there at once, and everything asked of a wallet is asked of that
    object, the page's own reference to it: connect (silent when the site is already trusted), then sign the
    message, with the wallet's first Solana account. Privy is used for two things only: the message, which carries
    its nonce, and taking the signature. _The message names mainnet, on purpose._ It has a "Chain ID" line, and a
    Phantom reads the message before showing it and refuses, without asking its owner, one that names another
    network than the wallet is on (code -32000, "the chain ID does not match the provided chain ID for
    verification": a real Phantom on production, when the line said devnet as this app's cluster does).
    Every ordinary Phantom is on mainnet. Privy will not take a message without the line (400), but writes it for
    whichever network it is asked for and accepts either, so the wallet is asked with mainnet's message first, and
    only if it refuses that unasked (its Testnet Mode is on) with devnet's, then testnet's; if it refuses them all
    and offers `solana:signIn`, it is asked that way last. Nothing on chain depends on that line: the signature only
    proves who holds the address, and every transaction still goes to devnet through this app's RPC route and relay.
    Under the rows, a Phantom owner is told that Phantom is on mainnet unless its Testnet Mode is on, and where that
    is, because what Phantom shows before a signature is worked out on its own network (said for Phantom only: it is
    the one wallet this was measured and documented for). While a wallet has been asked and has
    not answered, the panel says what it is waiting for and offers _Stop waiting_. A failure is a plain sentence
    with the wallet's own words under it as _Details_ (name, code, message; anything long enough to be a signature,
    a token or a key is cut out), and the same line goes to the console, so a report from a real browser says what
    happened. A request closed in the wallet is said as that: a locked wallet cannot be told apart from a dismissed
    prompt (Phantom answers 4001 for both), so the sentence only suggests unlocking. The rows, the links, the choice
    of account and the sentences are in `src/lib/signin.ts`, tested.
    **Run with the Privy dashboard's test account** (a fixed test email and code, not a person's inbox): sign-in in
    the browser makes the embedded wallet and reads its account; the wallet holds 0 SOL, and its transactions
    (init_user with faucet, deposit, place_protected with set_auto_roll, place_order) carry the relay as fee payer and
    the wallet's own signature.
    The wallet path was run end to end in headless Chromium with stand-in wallets that speak the Wallet Standard,
    one built to behave as a real Phantom was measured to (announced by the handshake only, a new features object
    on every reading, its own account object insisted on, a sign-in message checked against the page's host and
    origin before it is shown): connect, sign, Privy accepts the signature, the header shows the wallet's own
    address; and the same through `solana:signIn` when the message is refused unasked. Also run: a closed request
    at each step, a wallet that never answers, one that shares no account, and an Ethereum-only wallet (not
    listed). The stand-in refuses a Chain ID that is not its network as the real Phantom does: a message that names
    devnet fails as it does on production, and with this flow it signs in on mainnet at the first asking and with
    Testnet Mode on at the second (siws/authenticate 200 each time). **Not yet run:** the real Phantom with
    this flow; whether a Phantom on mainnet will sign this app's devnet transactions after signing in (its
    documentation says it warns when it cannot simulate a transaction, and that Testnet Mode is how test networks
    are used; it does not say it refuses); a real person's email
    inbox; a real Google account (only the hand-over to Google was checked); the real Phantom and Solflare
    extensions; and a real phone, so the two open-in-app links are built as documented but were not followed on a
    device. A **test wallet** (a devnet keypair made in the browser and kept in its localStorage,
    `src/lib/session.ts`) is offered only when the page's address carries `?testwallet=1`: it is for scripted
    end-to-end runs and is not something a visitor sees. The relay does not verify a Privy token.
  - The chart: CoinGecko's candles (`/api/prices/history`, see "Prices: CoinGecko"), with live candles from the
    on-chain oracle on top. The 24-hour figures are computed from the five-minute candles. If no source answers, the
    page says so and draws from the live price. The short candles are one Solana pool's trades (SOL/USDC; cbBTC/USDC
    for BTC) and the oracle's is CoinGecko's aggregated price: they differ by a few basis points, and the price the
    ticket trades on is the oracle's.
  - History is read back from the chain, so every browser signed into the same wallet sees the
    same list, whoever sent each transaction: this browser or another, Simple or Pro, the relay, the keeper. The
    reader (`src/lib/client/chain.ts`) lists the signatures of the margin account and of the owner's USDC account (the
    faucet touches only that one), reads each transaction once per device and keeps the decoded facts in this browser
    by signature; `src/lib/chain/history.ts` decodes them from the program's events (deposits, withdrawals, fills on
    either side, protected opens, renewals and skipped renewals, liquidations, claims, resting orders) and from its
    instructions for what no event says (auto-renew on with its cap or off, the faucet's amount);
    `src/lib/client/historyLines.ts` replays them oldest first, so a line says what a trade did to the position and,
    on a close, which protection stayed in the account because nobody bought it back. Both are tested on two real
    devnet histories (`src/lib/chain/fixtures/history-logs.json`). Cost: the two addresses' newest signatures once a
    minute and just after a send, and each transaction once per device; a browser with nothing kept rebuilt the test
    wallet's 12 transactions in under 8 s for 22 calls. A line this browser writes for a transaction it has just sent
    is shown until the chain's own line for it arrives.
  - Close asks first and says what it will do: the position sold to the book; each protection leg sold
    back where someone bids for it, or kept under Contracts (still paying if the price ends past its strike) when nobody
    does; auto-renew stopped; nothing withdrawn. It is one transaction. The result says what became of the protection
    ("Sold 40 of 200 protection contracts; 160 kept, under Contracts") and offers taking the free cash out as its
    own step; a withdrawal of everything from an account that holds nothing else takes the balance to the last
    micro-dollar, so no dust is left (`src/lib/client/closePlan.ts`, `src/components/trade/CloseFlow.tsx`). Checked on
    devnet: one transaction for the close, then the withdrawal when asked. The mock client follows the same rules.
  - The ticket offers only protection rungs on the keeper's current ladder (`isActiveRung` from `@ankyra/shared`: the
    ones the market maker quotes); a rung left behind by a re-laid ladder shows in Portfolio if held, never on the ticket.
  - A resting order may carry a time after which it cannot fill. Every book the app reads leaves such
    orders out once their time has passed (`live` in `src/lib/chain/read.ts`), so the prices on the ticket are only
    ones that can fill, and a book made of expired quotes counts as "Liquidity paused". The app's own orders fill at
    once or not at all and carry no expiry. The renewal window follows the program's six hours. An account's debt
    after a resolved bankruptcy is shown on Portfolio.
  - Settling without the keeper: `/api/settle` builds `settle_outcome` (and `claim` for the caller's position) from
    what is on chain and the relay pays; the client asks for it 20 s after the time of a market it holds, and for one
    market it is looking at after 45 s. It has been run only up to the program's answer (`BadOracle` while the oracle
    had no price past the time yet, and the keeper settling first, about 28 s after the time); it has not itself landed
    a settlement. It asks seldom (`src/lib/client/settleHelp.ts`, tested), so a page with a few markets the oracle has
    no price for does not send dozens of failed requests a minute: a market the account holds is asked again after a
    refusal at 1, 2, 4, 8 and then every 10 minutes; one it does not hold is asked once, and only in the quarter of an
    hour after its time. A refusal by the program is answered as "nothing done" with the program's reason, not as a
    failed request.
  - What an open tab costs the RPC plan (a scan of the program's accounts is 10 credits, any other call 1; measured
    with `scripts/rpc-credits.py`, signed out). The page reads on a beat that follows its use, so a tab left alone or
    in the background costs little (`src/lib/client/chain.ts`: 2.5 s while it is used, 10 s once untouched for 45 s,
    30 s after five minutes): it reads nothing in the background and everything once when it comes back; the venue's
    four accounts are a call of their own, the same from every visitor; the markets already known are re-read by
    address (1 credit) and the scan that finds new ones runs every 5 minutes. Measured: 660 an hour left alone, about
    1,400 while in use, 0 in the background. The proxy (`src/app/api/rpc/route.ts`) remembers answers for a time
    that suits each call (the venue read 2.4 s, the books 15 s, the scan a minute, a confirmed transaction ten
    minutes) and shares requests in flight, so visitors at the same time cost about what one does: three idle tabs
    together sent 33 calls upstream in 180 s, the same as one alone, with 66 answered from memory. A read made just
    after a transaction asks past that memory. The landing's live price is read only while it is on screen.
  - The first price on Trade waits only for the config (the oracle's address) and one read of the oracle, never for the
    scan of every market or the relay's key (behind them, a cold page can wait 40 s). The config's figures are kept in
    this browser and read again in the background, so a page opened again asks for the price at once. Measured on a
    production build: 2.1 s on a server's very first request, 0.5 to 0.8 s for a new browser, 0.3 s for a browser that
    has been here before.
  - Upkeep banners come from accounts only (`health` in `src/lib/client/view.ts`): "Liquidity paused" when a perp book
    has had no live quote on a side for twenty seconds (a quote refresh is not a pause), "Keeper delayed since HH:MM"
    for what the keeper has actually missed: funding three minutes overdue, or a market still open 120 s after the
    oracle has had a price at or past its time, the program's own line for a late settlement (the oracle is pushed
    every minute or two, so a settlement up to two minutes after the time is ordinary and is not called late: a banner
    a minute after the time, or 45 s after the price, would go up on most 10-minute expiries). They never block closing
    or withdrawing.
  - What became of a settled contract is read back from the chain, so it is in the history whether or not this
    browser was open when the keeper paid it out, and after the market account has been closed: the account's own
    transactions hold the program's `Claimed` event (what was paid, and the transaction the line links to), the
    market's hold `Settled` (the price, how long after its time that price was published, the late mark). A closed
    market's terms are in neither; its address is derived from them, so they are found again by trying the strikes
    near the settlement price (`src/lib/chain/settlements.ts`, tested on a real devnet claim whose market was closed
    a minute later). What the account held comes from replaying its history; when that does not reach the account's
    creation, only the payout is said.
  - A renewal the keeper skipped is shown on the protection's row and once in the history ("Protection did not renew:
    it would cost $6.10, above your cap of $5.00. Trying again until 07:55."), read from the program's `RollSkipped`
    event in the keeper's transactions (`src/lib/chain/history.ts`, tested on two real devnet transactions); a renewal
    is recorded from `ProtectionRolled` with its cost. The mock keeper reports its skips the same way.
  - The account's equity subtracts what its perps owe and the program has not yet taken: funding since the position's
    snapshot and its side's share of any socialized loss (`owed` in `src/lib/chain/read.ts`).
  - What the ticket shows before signing is the shared engine's preview with the program's own parameters and books;
    the program's margin check decides. A perp order deposits a 0.5% buffer so a price move before the block does not
    fail it; the buffer stays free in the account. A purchase of contracts on their own (Markets) deposits what the
    order can cost at its limit price, in cash: the program requires the account's cash to stay at zero or above, and
    contracts already held do not count as cash (`outcomeDeposit` in `src/lib/client/view.ts`; the Trade ticket's
    deposit has the same floor for its fee and its protection's price).
  - Close turns auto-renew off on the position's protection in the same transaction, before it sells it: what the
    book does not take back stays until it settles, and does not renew. Portfolio lists such a contract under
    Contracts as "Protection, its position is closed", with its renew state and, while it is still on, the switch.
  - Opening with protection sets that protection's auto-renew by one rule (`src/lib/client/rollPlan.ts`, tested): a
    new leg is opted in; a leg left over from a closed position, taken up by a new one, is opted in again (closing
    switches it off, and without this the new position's protection would not renew although the ticket says it
    will); a leg that already renews has its ceiling raised to cover the larger leg; a leg its owner switched off
    while the position was open stays off.

## What is mocked today

In the default (mock) client nothing talks to Solana. Every item below is a stand-in, and each file says so at its top.

| what                                                                   | stand-in                                                                                                                                                                                                                                                                                                    | file                                                     | replaced by                                                                        |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| wallet and margin account, orders, settlement, liquidation, auto-renew | kept in the browser's localStorage behind the `TradeClient` interface; orders fill level by level against the mock books and fail whole if the book or the margin check cannot take them; "signatures" start with `mock:`; funding is not simulated                                                         | `src/lib/client/mock.ts`                                 | `src/lib/client/chain.ts` against the program (`NEXT_PUBLIC_ANKYRA_CLIENT=devnet`) |
| which outcome markets exist                                            | the keeper's listing rules run in the browser (hourly strikes near the money; Protect strikes at fixed distances on both sides of the price); ladders are centred on the current price (on-chain a strike never moves once listed)                                                                          | `src/lib/venue/sim.ts`                                   | the program's Market accounts                                                      |
| order books                                                            | the market maker's quote function at zero inventory and zero oracle confidence                                                                                                                                                                                                                              | `src/lib/venue/sim.ts`                                   | the books inside the Market accounts                                               |
| σ per asset                                                            | 30-day realized vol of hourly closes (CoinGecko's market chart over 30 days, one price an hour), computed like the bots' vol service (`/api/sigma`); 0.737 / 0.582 if no source answers                                                                                                                     | `src/app/api/sigma/route.ts`, `src/lib/engine/params.ts` | the program's Config (`sigma_bps`)                                                 |
| live prices                                                            | the program's own oracle accounts through `/api/prices` (CoinGecko's price as the pusher wrote it on-chain), with the 24-hour change from CoinGecko's simple price, asked at most every 15 minutes; when the oracle cannot be read, CoinGecko's own price, at most once a minute, and the answer says which | `src/app/api/prices/route.ts`                            | on devnet, the chain's oracle feeds the chart and the ticket                       |
| sign-in and wallet                                                     | a practice account with a placeholder address (the app shows no "demo" label: the sign-in panel says the market and the account are simulated); no wallet, no signing (Privy is only loaded in the devnet build)                                                                                            | `src/lib/session.ts`                                     | the devnet build                                                                   |
| faucet                                                                 | adds $1,000 to the mock wallet                                                                                                                                                                                                                                                                              | `src/lib/client/mock.ts`                                 | the program's `faucet` instruction through a server relay                          |
| the landing's settlement price                                         | none: in both builds it is read from the program's oracle accounts (`/api/oracle`); while they cannot be read (before the program is deployed, say) the route answers with CoinGecko's own price and the page says so                                                                                       | `src/app/api/oracle/route.ts`                            | —                                                                                  |

Known differences between the mock and the program, beyond the above: auto-renew (switched on per protection leg in
both) rolls into the same strike at the next expiry of the same series, as the keeper does (the keeper's next Protect
expiry is the next daily one; the mock adds one period of the leg's own series); a close always completes (beyond the book's depth the
mock fills the rest at the last level); perp taker fee 5 bps and liquidation fee 1% are the proposed values.

## Prices: CoinGecko

Every market price in the app is CoinGecko's, and every page that shows one says so: "Price data by CoinGecko",
linked, under the chart, under the landing's live price, in the site's footer and at the foot of every app page
(`src/components/ui/CoinGeckoCredit.tsx`).

| what                                                                     | CoinGecko endpoint                                                                                                                                                                                     | where                                                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| the price contracts settle on, margin, liquidation                       | `/simple/price` (with `last_updated_at`), pushed on-chain to the program's `PriceOracle` accounts by the team's pusher (bots/)                                                                         | read from the chain: `src/lib/chain/read.ts` (`readOracle`, `settlementOf`) |
| the live price (landing; the 24-hour change)                             | the oracle accounts on-chain; `/simple/price` for the 24-hour change (every 15 minutes) and when the oracle cannot be read (once a minute)                                                             | `src/app/api/prices/route.ts`, `src/app/api/oracle/route.ts`                |
| 1-hour, 4-hour, daily candles                                            | `/coins/{id}/ohlc` (`interval=hourly\|daily` and `/ohlc/range` for older pages on the paid plan; 4-hour candles from `days=30` on any plan). Its times are each candle's close, moved to its start     | `src/lib/server/candles.ts`                                                 |
| 1-, 5-, 15-minute candles (and the others when the OHLC does not answer) | on-chain DEX OHLCV, `/onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}`: the trades of Orca's SOL/USDC pool, and of Orca's cbBTC/USDC pool for BTC (pinned in `src/lib/prices/gecko.ts`) | `src/lib/server/candles.ts`                                                 |
| candles drawn from prices, last resort                                   | `/coins/{id}/market_chart` (about every five minutes for a day, hourly for a month)                                                                                                                    | `src/lib/server/candles.ts`                                                 |
| σ for the mock build                                                     | `/coins/{id}/market_chart?days=30` (hourly)                                                                                                                                                            | `src/app/api/sigma/route.ts`                                                |

The key is `COINGECKO_API_KEY`, a server-only variable (never `NEXT_PUBLIC_`): with it the server uses the paid API
(`pro-api.coingecko.com`, the key in the `x-cg-pro-api-key` header, never in a URL or a log line);
`COINGECKO_API_PLAN=demo` for a free Demo key instead. Without a key it falls back to the public API, which allows a
few calls a minute (enough to work on the app, not to host it), and to GeckoTerminal's public API for the on-chain
candles. Every CoinGecko answer goes through Next's shared Data Cache (one upstream call per URL per its life, for
every server instance together): the 24-hour change 15 minutes, candle histories 5 minutes (1-minute candles) to 30
(hourly and longer), six hours for older pages, which the CDN also keeps; σ six hours. Under that, a daily budget per
server instance (`COINGECKO_DAILY_CALLS`, 300 by default; nothing keyed for 15 minutes after a 429) keeps a Demo key
(10,000 calls a month) inside its limit: when it holds, candles come from GeckoTerminal's public API (CoinGecko's own
on-chain data, no key) and the prices from the oracle (`src/lib/server/geckoBudget.ts`). `src/lib/server/coingecko.ts` does the fetching; `src/lib/prices/gecko.ts` holds the ids,
the pools and the reading of answers, with tests.

The 10 October 2025 evidence below is the one exception, and says so: it is that night's one-minute candles from
Coinbase's public market data, a fixed historical record (CoinGecko's aggregated history has nothing as fine as one
minute, and coarser candles would smooth away the wick the page is about).

## The 10 Oct 2025 evidence

The landing quotes that night as static evidence. `src/content/oct10-2025.json` holds real one-minute SOL and BTC
candles for 10 Oct 2025, 19:40–23:40 UTC, and the 30-day realized volatility up to the event, cut from the bots'
Coinbase fixture (`bots/fixtures/replay-2025-10-10.coinbase.json`) by `scripts/cut-oct10.mjs`.
`src/lib/evidence/oct10.ts` asks the app's own ticket what it would have offered at 20:00 UTC (same `quote()` as the
Trade page, same listing and quote rules, the shared engine), then runs the night's prices past the two accounts. The
landing's copy is generated from the result, whatever it is. It is an engine preview, not on-chain transactions. The
protection figures follow the keeper's listing constants and the market maker's quote constants, so they move when
the bots change either.

The full figures are the docs page "10 October 2025, priced" (`/docs/10-october-2025`, the file
`content/docs/10-october-2025.md`): for SOL and for BTC, the order priced twice, each account minute by minute, what
the protection was and what it cost, and every strike listed that evening. The page is written by
`scripts/oct10-page.ts` from `src/lib/evidence/oct10Page.ts`, never by hand, and `pnpm test` fails while the page and
the engine disagree; so this README quotes no numbers from it. The landing links to it from the night section.

The "$19 billion liquidated" figure is CoinGlass's, linked on the landing and on that page to Decrypt's report of
11 Oct 2025.

## Icons and link previews

The tab icon is the Wordmark's mark, a candle whose wick ends in an anchor's crown (on a 12 x 18 grid: a wick 1.5
wide through a body, then the lower half of a ring): `src/app/icon.svg` on a 16-pixel grid, ink that turns light on a
dark tab bar (`prefers-color-scheme`); `src/app/icon.png` (32) and `public/favicon.ico` (16, 32, served without a link
tag, for clients that ask for it by name) draw it on the paper ground for browsers that take no SVG;
`src/app/apple-icon.png` (180) for a phone's home screen. `scripts/icons.py` draws the rasters (eight times larger,
then scaled down: the crown is a curve). A shared link shows
`src/app/opengraph-image.png` (and its twin `twitter-image.png`, 1200 x 630, 15 KB): the Wordmark, the tagline in
the display face, a label that names CoinGecko, and SOL's five-minute candles on 10 Oct 2025 (Coinbase's, named under them) falling through the liquidation price without
protection and staying above the one with protection, from the same evidence as the landing
(`scripts/og-image.ts` writes the page, `scripts/og-image.py` photographs it). Titles and descriptions are in
`src/lib/siteMeta.ts`; a docs page shows its own over the same image. Checked in real Chromium tabs, light and dark.

## The docs

`/docs` is built from Markdown files in three folders of the repository, merged by slug, a later folder winning:
`web/content/docs`, then `bots/docs/site`, then `program/docs/site`. Each part of the repository keeps its pages in
its own folder: `web/content/docs` holds this app's own page ("10 October 2025, priced"), and the others are the
bots' and the program's. `ANKYRA_DOCS_DIRS=<dir>:<dir>` adds folders, to preview pages before they are merged.

- Frontmatter: `title` and `group` (required), `order`, `description`, optional `slug` (default: the file name) and
  `code` (repository paths, listed at the foot as "In the code"). A file without a title or group is left out with a
  warning. Groups, in order: Get started, Concepts, Reference, Operate, Background.
- Body: plain Markdown with GFM. It is read with `marked`'s lexer and turned into React elements by
  `src/components/docs/Markdown.tsx`: no HTML from a page is ever injected (an HTML block is shown as text), and only
  `http(s)`, `mailto`, site paths and `#` anchors become links.
- Pages are generated when the site is built (`generateStaticParams`, `dynamicParams = false`); nothing is read from
  disk at request time. `/docs/<slug>/raw` is the page as Markdown ("View as Markdown", and for programs).
- The page: the sidebar by group, "Copy page" (the page's Markdown), "On this page" following the scroll, previous
  and next, light and dark. The pipeline is `src/lib/docs/` (tested).

## Design

Tokens (colour, type scale, rules and motion) are defined in `src/app/globals.css`. Fonts: Apfel Grotezk (SIL OFL,
`src/fonts/OFL.txt`) and Erode (served by Fontshare).

**No hue, with one exception:** ink, graphite, silver and paper everywhere. The exception, for the app alone, is
direction: a muted green and red (`--up`, `--down` in `globals.css`; `text-up`, `text-down`, `bg-up/10`,
`bg-down/10`) for a price that rose or fell, a long or a short, a gain or a loss, and for nothing else. The landing,
the film and the docs do not use them. Colour is never the only sign: a result keeps its plus or minus, an up candle
is hollow and a down candle filled, a side says long or short. The two colours clear 4.5:1 as text on every ground of
ours and on their own tenth-strength tint, and stay apart for red-green colour blindness. Levels, labels and other
numbers are ink; a status is a solid, hollow or dim square beside its word. Charts have a hover and keyboard readout
and a table of the same data.

**The landing and the docs** follow one layout system: one framed container the same width in every section,
hairlines down its sides and across the page between sections with a small cross where they meet, sections
alternating between paper and night, section heads with the heading on the left in the display face and a short line
on the right, three cards each with a small mock of the product, half-and-half panels, a questions accordion, a
closing line with two buttons, and a footer of four link columns (`src/components/site/`, and `band`, `frame`,
`cross`, `dots` in `globals.css`).

**Waiting** is drawn, not written: no sentence on the screen while something loads, and no spinner. One kit,
`src/components/ui/Loading.tsx`, in the motif of the landing's opening, small candles whose pins extend and whose
bodies grow one after another: `ChartSkeleton` where a chart's candles will be (the Trade chart with
no candles yet; the Pro screen while its code arrives, or before the page's script runs for a browser that chose
Pro); `CandleLoader`, three small candles in a line of text (a button that is sending, earlier candles being read,
another candle size being read while the previous one stays dimmed); `Skel` and `SkelRows`, bars where figures and
rows will be (the ticket's figures and the big price before the price is read, Markets' ladders before they are
read, Portfolio before the account is read: an account that has not been read is marked `loading` and its figures
are bars, not $0.00). Each is the size of what replaces it, so nothing moves when it does; each says what it stands
for to a screen reader only; with reduced motion nothing moves. A failure still says so in words, with Retry.

**Light and dark**, for the whole site (`src/lib/theme.ts`, tested). One choice, made with the moon or sun in either
header and kept in the browser. Until it is made, the landing and the docs are light and the app (Trade, Markets,
Portfolio) follows the system. A script in the document's head applies it before the first paint, so no page comes up
in the wrong theme; the toggle keeps it right on a move between the app and the rest of the site, and when the system
itself changes. Every component reads the tokens, so both themes are the same markup.

**The app's header** is one row on a wide screen and stays at the top. Under 1024 px the places (Trade, Markets,
Portfolio) take a row of their own under it, and that row is the one that stays while the page scrolls.

**The hero and the film are one pinned screen** (`src/components/landing/HeroStory.tsx`), built from one unit, the
machined candle.

- _The chart._ On paper: the claim, two buttons, and SOL on the evening of 10 Oct 2025 in five-minute candles
  (19:50 to 22:30 UTC, from Coinbase's one-minute prices), each drawn as a small machined candle: aluminium when it
  closed up, graphite when it closed down, steel wick pins, a candle thinner than a dollar drawn a dollar thick. The
  two liquidation prices of a 10x long opened at 20:00 UTC run across it. It is a 2D canvas: 32 candles, shaded with
  gradients whose graphite and steel are the tones sampled from the film's first frame.
- _The opening_, on every full load of the page, a refresh included. About 3.1 s, drawn on the same canvas as the
  chart: a grid of cells on the paper; one cell darkens and a candle stands in it, the 20:55 one whose wick dips
  under the liquidation price; then a plus of five;
  the view goes right into that candle (brushed graphite, the steel pin, the bevel) and out again through the
  scales, one candle, a few, a field of them scattered over the grid; the field settles into the chart, each
  column's own candle coming from where it waited to its place and its real size while the rest leave; and the
  words come in out of a blur. No spinner. The field's candles are all one size: nothing in it is data until it
  settles.
  The words are held back and the page does not scroll while it plays (`data-loader` and `data-lock` on `<html>`,
  set before paint by the script in `Hero.tsx`; `HeroStory.tsx` ends both when its opening ends, so they stay in
  step however late the script arrives, and the head script ends them by itself after 3.5 s if it never does). A
  scroll, a key or a press hurries it: it is not cut, it plays out six times as fast. It does not play under reduced
  motion; when the page comes back up part-way down (a refresh or a step back while scrolled: the browser puts the
  page where it was) or with a `#hash` (the page goes to the anchor); on a move back to the page inside the site; or
  with `?loader=0`, which the scripted checks use.
- _Left alone._ The evening plays on: a candle every 1.3 s, through the fall to 22:30, then it starts over.
- _Scrolling_ dives into the chart onto that 20:55 candle while the ground turns dark, and ends on the underside of
  its body and its wick. There the film takes over: its first frame is the same candle from the same place.
  The page's candle is five minutes long and the film's is fifteen (20:45 to 21:00): they share their close and their
  low, so their lower halves are the same, and at the hand-over the frame shows only that (the body's upper end and
  the wick's tip are out of frame in both).
- _Reduced motion._ The finished chart, still; no dive, no pinned track; the film's last frame follows as a still
  with its figures (`FilmStill.tsx`).

**The film** is a scroll-driven sequence of frames of a machined object, the same evening as a row of 15-minute
candles standing on pins. It opens on a close-up of the crash candle and pulls back to the row as it stands at 20:59
(36 frames; 18 for the phone framing), then continues with the first cut from that frame on: 133 frames in all, 67
on a phone.

- _What it shows._ Bodies are bars from open to close, brushed aluminium when the candle closed up and graphite when it
  closed down; wicks are polished pins to the high and the low; each candle stands on a dark pin with a groove per
  dollar; a smoked-glass blade sits at the unprotected liquidation price and the steel base's top is the protected one.
  Everything is to scale from the real tape (Coinbase 1-minute candles, the bots' fixture), with one drawing convention:
  a body thinner than about a dollar is drawn a dollar thick so it can be seen. The night's low stops 14.45 above the
  steel, and that gap is in the picture.
- _Where the numbers come from._ The two levels are read from `assets/blender/levels.json`, which
  `scripts/hero-levels.ts` writes from the same evidence the landing quotes, so the picture and the page cannot
  disagree; re-run both when the engine's or the bots' rules change. The film itself has no text in it: every figure
  on screen is HTML laid on the object at positions exported from the film's own camera
  (`src/content/hero-film.json`).
- _How it is made._ `assets/blender/candles.py` (Blender 5.2, Cycles, 320 samples and OpenImageDenoise, AgX, a 110 mm
  lens, softboxes only: no emissive material, no glow, no compositing). It is self-contained: it needs Blender, this
  folder and the fixture in `bots/fixtures`. `--shot film` renders the first cut (151 frames at 1600x1000; `--portrait
--frames 76` the phone framing at 720x1080), `--shot open` the opening (36 frames; 18 with `--portrait`), `--shot
track` the label positions for the film as the page plays it; `film_encode.py` puts the opening and the first cut
  from its 20:59 frame on in order, flattens the frames over the film's ground and writes WebP into
  `public/hero/film/` (3.0 MB for the desktop set, 0.8 MB for the phone's).
- _How it plays_ (`HeroStory.tsx`, `film.ts`, `frames.ts`). Scroll drives it; the frame on screen follows the scroll's
  frame a part of the way each tick, and a position between two frames is drawn as the two blended, so it never
  steps. Every frame's file is fetched once (the opening first); only the frames around the film's place are kept
  decoded (`createImageBitmap`; 22 ahead and 10 behind on a desktop, 14 and 6 on a phone) and the rest released, and
  the film only moves through decoded frames: if scroll runs ahead of decoding it holds, it never skips. Five
  captions follow it at the frame's inner edge, and its figures are HTML laid on the object at positions exported
  from the film's own camera.
- _How smooth it is_ is measured, not judged: `python3 scripts/hero-smoothness.py <url>` times every frame of the
  opening (from the moment it starts drawing to the end of the words coming in, loaded by itself after one unmeasured
  warm-up load), of the chart left alone and of one scripted scroll through the story, on a desktop, the same with
  the CPU slowed four times, and a phone. On a production build in GPU-rendered Chromium, in all three: the opening
  119.5 to 120 fps on average, no frame over 20 ms, worst 17.1 ms; the chart left alone and the scroll 120 fps, no
  frame over 20 ms, worst 9.4 ms, nothing blank and nothing waited for. `python3 scripts/chart-smoothness.py <url>`
  does the same for the Trade chart (left alone, under the pointer, dragged, zoomed, and by touch on a phone) and
  measures how much a page moves while it loads.
