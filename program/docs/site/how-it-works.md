---
title: How Ankyra works
group: Get started
order: 2
description: "One margin account holds your cash, your perps and your outcome contracts; one engine prices them together against the oracle."
code:
  - program/programs/ankyra/src/engine/risk.rs
  - program/programs/ankyra/src/math/margin.rs
  - program/programs/ankyra/src/instructions/trade.rs
---

## The pieces

```text
 your wallet (signs)          relay (pays fees and rent)
        │                            │
        ▼                            ▼
 ┌──────────────────────── ankyra program ─────────────────────────┐
 │  Margin account (one per wallet, more as sub-accounts)          │
 │    cash (USDC) · SOL-PERP and BTC-PERP positions ·              │
 │    up to 8 outcome positions                                    │
 │                                                                 │
 │  Markets, each with its own order book (64 bids + 64 asks)      │
 │    SOL-PERP, BTC-PERP                                           │
 │    "SOL/BTC above|below K at T" (10-minute to weekly)           │
 │                                                                 │
 │  Margin engine: reprices everything you hold at 13+ prices      │
 │    around the oracle price, using a volatility σ for outcomes   │
 └─────────────────────────────────────────────────────────────────┘
        │                                  ▲
        ▼                                  │
 vault (all USDC)  · insurance fund     push oracles (CoinGecko)
```

- **One vault.** Every user's USDC sits in one program-owned token account. Your margin account records what is yours. `npm run verify` checks that the vault always holds at least everything the program owes ([Verify it yourself](/docs/verify)).
- **One margin account per wallet.** It holds your cash, one perp position per asset, and up to 8 outcome positions. A wallet can open more sub-accounts if it needs to keep risks apart.
- **Order books on-chain.** Each market has a book: limit, immediate-or-cancel and post-only orders, price-time priority, partial fills. Perp orders must be priced within ±5% (SOL) / ±2.5% (BTC) of the oracle.
- **Order expiry.** Any order can carry an expiry time. The program refuses it if it lands later, and a resting order can't fill after it. The market maker's quotes all carry one, so they stop filling by themselves if it stops.
- **One price source, pushed on-chain.** The program reads each asset's oracle account inside each instruction: written only by the oracle authority from CoinGecko's price, owned by the program, at most 300 s old. Nobody else can type a price in.

## A trade, start to finish

1. **Sign in** with an email. The web app creates an embedded Solana wallet for you.
2. **Get test USDC** from the faucet; it lands in your wallet.
3. **Open a position,** from Trade's Simple screen or its [Pro](/docs/pro-mode) screen. The app moves what the order needs from your wallet into your margin account in the same transaction.
   - With **Protect** on, one instruction (`place_protected`) buys the protection and opens the perp, and runs a single margin check over both.
   - The protection must fill in full. If the book cannot fill all of it (for example while the market maker re-quotes), the whole transaction fails and no perp opens.
   - The transaction also records your auto-renew choice.
4. **While it is open:**
   - Your equity moves with the oracle price.
   - Funding is charged or paid every hour.
   - The protection is valued by the margin engine.
   - If equity falls below the **maintenance margin**, anyone may liquidate the perp at the oracle price.
5. **Before the protection expires**, the keeper may renew it into the next expiry if you switched auto-renew on, at no more than your cap.
6. **At the protection's expiry**, anyone may settle it from the first pushed price at or after expiry. Winning contracts pay $1 each into your margin account.
7. **Close and withdraw.** Closing the perp realizes the profit or loss. Withdraw moves free USDC back to your wallet, as long as what stays covers your remaining positions.

Why protection lowers the margin and moves the liquidation price, with numbers: [Protection and liquidation](/docs/protection-and-liquidation) and [Margin, in plain words](/docs/margin).
