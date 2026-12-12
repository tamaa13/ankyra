---
title: Introduction
group: Get started
order: 1
description: "Perpetual futures and price-protection contracts in one margin account on Solana, where the protection you buy lowers your margin and moves your liquidation price."
code:
  - program/programs/ankyra/src/lib.rs
  - program/INTERFACE.md
---

Ankyra is a trading venue on Solana for **perpetual futures** (SOL-PERP and BTC-PERP) and **outcome contracts** ("Will SOL be below $66.60 at 15:00?"). Both live in the **same margin account**. That is the point of it.

When you open a long, you can buy a contract that pays $1 if the price falls below a level you choose. The margin engine sees that the contract pays exactly when your long loses, so it:

- **lowers the margin** the position needs (SOL up to 20x instead of 10x; BTC up to 40x instead of 20x);
- **moves your liquidation price** further away, because the protection's value counts toward your equity as the price falls.

You open both in **one signature**. You can let the protection **renew itself** before it expires, up to a price you set.

> **Note.** Ankyra runs on **Solana devnet only**. All dollars are mock USDC from a faucet and have no value. Nothing here is an offer of a financial product. See [Limits, stated](/docs/limits).

## What you can do

- **Trade perps** on SOL and BTC with the oracle price (CoinGecko, pushed on-chain) as the index; up to 10x (SOL) and 20x (BTC) without protection.
- **Protect a position:** buy "SOL below K" with a long, or "SOL above K" with a short, in the same transaction. The protection lowers the margin and pushes the liquidation price away.
- **See the contracts behind Protect** (Markets): the daily and weekly protection ladders, and the same contract an hour long ("SOL above $72.00 at 01:00?"), which you can buy on its own. Each contract pays $1 if it ends in the money and nothing otherwise, and settles from the oracle.
- **Auto-renew** protection before it expires, within a maximum cost per renewal that you choose.

## Who is behind each part

| Part | What it does |
|---|---|
| The program | One Anchor program on devnet: margin accounts, order books, margin engine, settlement, liquidation. Program ID `3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF` |
| The keeper | Lists markets, posts volatility, cranks funding, settles at expiry, liquidates, renews protection that users opted into. It holds one key the program trusts for those jobs, and nothing else ([Instructions](/docs/instructions)) |
| The market maker | The team's own bot. It quotes both books; there are no outside market makers on devnet |
| The web app | Signs you in with an email (an embedded wallet) and pays your transaction fees through a relay, so your wallet never needs SOL |

## Where to go next

- [How Ankyra works](/docs/how-it-works): the whole flow on one page.
- [Quickstart](/docs/quickstart): sign in, get test USDC, open a protected long, close it, withdraw.
- [Protection and liquidation](/docs/protection-and-liquidation): the worked example.
- [Verify it yourself](/docs/verify): check the deployed code and the vault's solvency without any keys.
