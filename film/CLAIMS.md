# Claims: every line the film shows, and where it comes from

Numbers are the engine's own (the 10 October page is generated from `web/src/lib/evidence/oct10.ts`, and
`web/src/lib/evidence/oct10Page.test.ts` fails if the page and the engine disagree). Page lines refer to
`web/content/docs/10-october-2025.md`. Chain figures are Solana devnet, program `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF`.
Written by `film/tools/claims6.py` from the take's verification and the film's timeline.

## The Ankyra cut (2:05)

The product is one session on one new devnet account (test wallet A59r…i4cZ) on Ankyra's own app
(a local build of web/ against devnet, the relay paying the fees), recorded 11 Dec 2026 16:57 UTC; the order is 3vBzBfYNtLCUebvJADGwBTAMMATaobGTb7SZM98pJEEj15SBWHLH78xswQBaoWNNnTekq7eAg5jLMh6deVRFYQjE.
Every figure on screen was checked by `film/tools/verify5.ts` (42 checks, 42 passed)
against the transaction, the accounts read back from devnet (through Ankyra's own RPC), the margin engine run on them (at the oracle
price and the protection books as they were at that moment), and the screen's own sums; the order panel was read
every 100 ms from 10x to the press. Results: the take's `verify5.json` (film/clips, not in git).

| At | On screen | Verified against | Status |
|---|---|---|---|
| 0:00 | "Right trade." | The hook. | Hook |
| 0:02 | "Wrong wick." | 10 Oct 2025, 20:59 UTC: SOL's minute opened at $199.34 and fell to $193.06, under the 10x long's $193.54 liquidation price (docs page "10 October 2025, priced", line 107; web/src/lib/evidence/oct10.ts). | Verified |
| 0:05 | The five voices' phrases | Their own words, exact (whisper word timings); sources and seconds in film/CREDITS.md. | Exact words |
| 0:23 | "And $19 billion was liquidated." | Said in the first voice: Laura Shin, Unchained, 12 Oct 2025, "…$19 billion in liquidation…" (CREDITS #1); Forbes's and Decrypt's headlines on the wall. | Verified |
| 0:33 | "SOL/USD · 10 OCT 2025 · ONE-MINUTE CANDLES, UTC · COINBASE" · "LIQ. 10X LONG 193.54" · "LIQUIDATED · $193.54 · 20:59 UTC" · "BACK ABOVE BY 21:30" | The evidence (oct10.ts on Coinbase one-minute candles): $500 at 10x, 2.433 SOL at an average of $205.543 at 20:00 UTC; liquidated at 20:59; back above $193.54 at 21:30 (page lines 33-44). | Verified |
| 0:41 | "The price came back." / "The position didn't." | Page line 44. | Verified |
| 0:47 | "So we put protection" / "in the same margin account." | The order below: its ProtectedOpened event puts the SOL perp and the protection in one margin account, 9sZh…, in the one instruction place_protected; the account read back holds both. | Verified |
| 0:56 | "Priced by CoinGecko." | The program's PriceOracle accounts hold CoinGecko's price, written by the team's pusher (program/INTERFACE.md §0); every margin check, funding payment, liquidation and settlement reads them, this take's order included. The app's chart, live price and 24-hour figures are CoinGecko's too (web/README.md, "Prices: CoinGecko"). | Verified |
| 0:59 | "COINGECKO · SOL/USD" · "56.36" · "UPDATED 15:40:04 UTC" | The SOL PriceOracle account 2ZtSwS3ZWkp5t1EfqjZqzF5m4qcKcvkuaUJygRnj9mVV, read from devnet at 2026-12-11T15:41:25Z (slot 531951249; film/player/gecko.json, film/tools/gecko.mts): price 56.358694, publish time 15:40:04 UTC, which is CoinGecko's own last_updated_at for that price. | Verified |
| 0:59 | "PUSHED ON-CHAIN EVERY MINUTE OR TWO" | The same account's ring: 20 pushes kept, 42 to 356 s apart, mean 109 s. The usual pace, not a bound: one gap was 356 s. | Verified |
| 1:00 | The six pushes, newest first: 15:40:04 56.3587, 15:38:45 56.3785, 15:37:25 56.4370, 15:35:15 56.3462, 15:34:08 56.4284, 15:32:55 56.3147 | The ring's last six entries, as read (gecko.json). | Verified |
| 1:02 | "PRICE DATA BY COINGECKO" | CoinGecko's attribution, as in the app. | Attribution |
| 1:08 | "Nothing to install: we set up a Solana wallet for you and pay the network fees." | fee payer FTQ3…, not the user's wallet A59r… | Verified |
| 1:12 | "$1,000.00 in wallet" (header) → later "$917.22 in wallet" | faucet $1,000 − deposit $82.78 = $917.22; chain balance now $917.22 | Verified |
| 1:14 | "a position of 8.83 SOL (about $500)" | Fill 8830 lots = 8.83 SOL | Verified |
| 1:14 | About $500: 500 | $50 at 10x | Verified |
| 1:19 | Protect off: "Liquidation price 53.35" (a marker under it), then the switch | engine, the same account without its legs: 53.35 | Verified |
| 1:19 | Protect on: "Liquidation price 44.76" (a marker under it), "53.35 without protection" | engine on the account read back from chain: 44.76 | Verified |
| 1:19 | "Pays out if SOL is below 50.60 on … Costs $29.76." | outcome market 9YvT…: below 50.6 | Verified |
| 1:19 | Expiry (WIB): 25 Dec 15:00 | market expiry 2026-12-25T08:00:00.000Z = 25 Dec 15:00 WIB | Verified |
| 1:19 | Protection cost: 29.76 | Fill: 96 contracts × $0.31 = $29.76 | Verified |
| 1:19 | You pay now: 82.78 | Deposited $82.78 | Verified |
| 1:19 | Its parts add up: 50.00 + 29.76 + 3.02 | screen arithmetic | Verified |
| 1:23 | "Your liquidation price moves away." | The ticket: 53.35 without protection → 44.76 with it (engine on the account read back: 44.76 · 53.35). | Verified |
| 1:25 | Cost a day: 2.18 | $29.76 / 13.627 days to expiry = $2.184 | Verified |
| 1:25 | Share of the position a day: 0.44 | 2.184 / $500.25 = 0.437% | Verified |
| 1:25 | Time to expiry: 13d 15h | 1798185600 − screen time = 13d 15h | Verified |
| 1:28 | "For $2.18 a day." | $29.76 / 13.627 days to expiry = $2.184 (the figure on screen at the press: unchanged from the switch on, see below). | Verified |
| 1:30 | Order panel, read every 100 ms from 10x to the press: 69 reads, 0 changes besides Protect's own | the panel's text from 69.50 s to 76.76 s of the recording; the switch at 73.98 s (its own change allowed for 0.6 s) | Verified |
| 1:30 | Ticket rows from Protect on to the press: unchanged: 20 of 20 the same | each row at protect, figures and button landings = the row at the press | Verified |
| 1:30 | At the press: you pay now: 82.78 | Deposited $82.78 | Verified |
| 1:30 | At the press: protection cost: 29.76 | Fill $29.76 | Verified |
| 1:30 | At the press: position size: 8.83 | Fill 8.83 SOL | Verified |
| 1:30 | At the press: liquidation: 44.76 · 53.35 | engine on the account after: 44.76 · 53.35 | Verified |
| 1:33 | "DONE · Position and protection opened." | tx 3vBzBfYN…: no error; deposit, place_protected, set_auto_roll; events Deposited, Fill ×2, ProtectedOpened | Verified |
| 1:35 | "One signature." / "Perp and protection, one margin account." | One transaction, 3vBzBfYNtLCUebvJADGwBTAMMATaobGTb7SZM98pJEEj15SBWHLH78xswQBaoWNNnTekq7eAg5jLMh6deVRFYQjE: deposit, place_protected, set_auto_roll; events Deposited, Fill (perp), Fill (protection), ProtectedOpened. | Verified |
| 1:39 | Portfolio, zoomed: "LIQUIDATION 44.76 · 53.35 without protection" | engine: 44.76 · 53.35 | Verified |
| 1:43 | Portfolio, zoomed: "ACTIVE · … left · Renews by itself, up to $89.28 a renewal" | leg 96 contracts, below 50.6, 25 Dec 15:00 WIB, cost $29.76, market active, 13d 15h left, roll ceiling $89.28 (account: 89.28) | Verified |
| 1:46 | Portfolio unchanged through its piece: the same text at the read, at the position's shot and at the end | the page's text at pf:full = at the end of the piece; the positions row before and after its shot and at the end | Verified |
| 1:46 | Equity (Portfolio): $74.97 | engine on the account at the Portfolio's oracle price 56.6237: 74.97 | Verified |
| 1:46 | Margin used (Portfolio): 38.04 | engine: 38.04 | Verified |
| 1:46 | Free (Portfolio): 36.92 | engine: equity − margin used = 36.92 | Verified |
| 1:46 | Nearest liquidation (Portfolio): 21.0% | (56.62 − 44.76) / 56.62 = 20.95% | Verified |
| 1:46 | Portfolio's own sum: margin used + free = equity: 38.04 + 36.92 = $74.97 | the three are rounded separately: within a cent | Verified |
| 1:46 | Positions row: size, entry: 8.83 SOL, 56.65 | Fill 8.83 SOL at 56.6540 | Verified |
| 1:46 | Positions row: price: 56.62 | oracle at the Portfolio: 56.6237 | Verified |
| 1:46 | Positions row: result: −$0.27 | engine: -0.2680 | Verified |
| 1:46 | History: size: 8.83 | Fill 8.83 SOL | Verified |
| 1:46 | History: price: 56.65 | Fill 56654 ticks × 0.001 = 56.6540 | Verified |
| 1:46 | History: fee: 0.25 | Fill taker fee $0.250128 | Verified |
| 1:46 | History: contracts and payout: 96 / $96 | 96 contracts × $1 | Verified |
| 1:46 | History: strike and expiry: 50.60, 25 Dec 15:00 | below 50.6, 25 Dec 15:00 WIB (market expiry 2026-12-25T08:00:00.000Z) | Verified |
| 1:46 | History: protection cost: 29.76 | $29.76 | Verified |
| 1:46 | History and renew row: renewal ceiling: 89.28 | set_auto_roll max_premium on chain $89.28 (3 × $29.76 = 89.28, rounded up by the app: 89.28) | Verified |
| 1:46 | History: paid in: 82.78 | Deposited $82.78 | Verified |
| 1:47 | "Same night. Same long. With protection." | The evidence (oct10.ts): the same 10x long at 20:00 UTC, with the 12-hour protection the ticket picked that evening. | Verified |
| 1:49 | "LIQ. WITH 12-HOUR PROTECTION 162.39" · "12-HOUR PROTECTION · $1.60" · "Still open at 23:40" · "+$10.95" | Page lines 39, 41, 42, 107 (at 23:40 SOL $194.13: perp $27.77 down, contracts $40.32, less $1.60); the nearest expiry that evening, 12 hours: the keeper's daily Protect rung, SOL 5% under (the ladder live on devnet), so the figures can be had in the app. | Verified |
| 1:56 | "Built on Solana." · "Order books on-chain · CoinGecko prices on-chain · one transaction" | The program on devnet: this take's order filled against the books kept in its market accounts (the transaction's Fill events, decoded by verify5) and was margined on its PriceOracle account; one transaction, 3vBzBfYN…. | Verified |
| 2:00 | ANKYRA · "Perps that hold through the wick." · ankyra.vercel.app · "Price data by CoinGecko" | The tagline (web/src/lib/brand.ts); on the evidence, the protected long was never liquidated that night. The address is the app's planned one. | Tagline |
