---
title: Quickstart
group: Get started
order: 3
description: "Sign in with an email, get test USDC, open a protected SOL long, close it and withdraw, in about five minutes and with no SOL in your wallet."
code:
  - program/programs/ankyra/src/instructions/trade.rs
  - program/programs/ankyra/src/instructions/users.rs
---

> **Note.** Devnet only. The USDC is mock money from a faucet. Your wallet never needs SOL: a relay pays every fee and every account's rent.

## 1. Sign in

Press **Sign in** and choose one:
- **Continue with Google**, or **an email and a code**: Privy creates an embedded Solana wallet for you. It signs without a pop-up: the ticket shows you the order before you press the button.
- **Connect a wallet** (Phantom or Solflare): your own wallet signs each order.

## 2. Get test USDC

Press **Faucet** at the top right. One transaction creates your margin account and sends $1,000 of mock USDC to your wallet. The program caps the faucet at 10,000 USDC per call.

## 3. Open a protected long

On **Trade → SOL-PERP**, in **Simple** (what Trade opens with):

1. Choose **Long**.
2. Type an **Amount**: what you put in, for example 100 USDC. Pick a leverage: 2x, 5x, 10x or 20x. The position is the amount times the leverage (100 at 5x is about $500 of SOL).
3. **Protect** is on. It picks its contract (the suggested strike at the nearest expiry) and says it in one line, for example "Pays out if SOL is below 60.40 on Fri 15:00. Costs $0.80." At 20x it can't be switched off (it reads "required above 10x"), because the program allows no more than 10x on SOL without protection.
4. Read the three figures:
   - **You pay now:** the margin, the protection and the fees, with a small buffer that stays yours;
   - **Liquidation price** with protection, and under it the price without;
   - **Protection cost** a day.
5. Press **Open long with protection**. One signature, one transaction: it deposits what the order needs, buys the protection, opens the perp and switches auto-renew on with a cap.

The **Simple / Pro** switch, at the right of the SOL-PERP / BTC-PERP row on Trade, changes the screen to [Pro](/docs/pro-mode): there you pick the strike and the expiry yourself, set any leverage up to the cap with a slider, place limit orders that rest on the book, and see the book, the trades and your open orders.

## 4. Watch it

On **Trade**, in Simple, the open position is a card under the chart: its result, its liquidation price, "Protected until …" with whether it renews by itself, and **Close**.

**Portfolio** shows your equity, the margin used, what is free, and each position's liquidation price with and without protection. The protection is listed as "Protection on SOL long", with its expiry countdown and its auto-renew switch. Anything else you hold in outcome markets is under **Contracts**.

## 5. Close and withdraw

Press **Close** on the position (on Trade or in Portfolio). The app sends two transactions:
1. the close: auto-renew off for the position's protection, a reduce-only market order, and a sale of the protection to whatever bids are on the book;
2. a withdrawal of the cash that is now free, back to your wallet.

If the book can't take all of your protection, the rest stays in your account until it expires. Portfolio lists it under **Contracts** as "Protection, its position is closed"; it pays $1 per contract if it ends in the money, and it no longer renews.

## Next

- Open **Markets** to see the contracts behind Protect, including the same contract an hour long, which settles on the hour.
- Read [Protection and liquidation](/docs/protection-and-liquidation) to see why the numbers on the ticket come out the way they do.
