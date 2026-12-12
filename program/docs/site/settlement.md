---
title: Settlement and the oracle
group: Concepts
order: 3
description: "Outcome contracts settle from the first CoinGecko price pushed on-chain at or after expiry, permissionlessly; only the oracle authority writes prices, and late settlement is flagged."
code:
  - program/programs/ankyra/src/instructions/outcome.rs
  - program/programs/ankyra/src/engine/oracle.rs
---

## The oracle

Ankyra reads one **push oracle** account per asset, written on-chain from **CoinGecko's** price (a new one about every 25–30 s):

| Asset | Oracle account (PDA `["oracle", asset]`) | Source |
|---|---|---|
| SOL/USD | `2ZtSwS3ZWkp5t1EfqjZqzF5m4qcKcvkuaUJygRnj9mVV` | CoinGecko `solana` |
| BTC/USD | `H9ywJNPj2MgH6wbpeQiQ8zx1R3KcVNnTKLC4eq6AfXik` | CoinGecko `bitcoin` |

Only the **oracle authority** in Config (the team's pusher) can write a price, and every push must:
- have a positive price;
- carry CoinGecko's timestamp, strictly newer than the last push and not in the future;
- move at most **10%** from the last price (a guard against one wrong push; a real move larger than that waits for the admin to raise the cap for the push that catches up).

Every read then checks that the account is the asset's configured oracle, owned by the program, and at most **300 s** old. CoinGecko publishes no confidence interval, so there is no confidence check. This is a trust model, stated in [Security](/docs/security): you trust the pusher to push CoinGecko's price honestly.

## Settling an outcome

After expiry T, anyone may call `settle_outcome`. The program:

1. requires the asset's **configured** oracle account;
2. uses the **first push at or after T**, read from the oracle's ring of its last 32 pushes, however late the call comes;
3. refuses if no push at or after T exists yet, and refuses if the ring has rolled past T and no longer proves which push was first (about 15 minutes of pushes);
4. compares the price with the strike in micro-USD:
   - "above K": YES wins if the price is **above** K;
   - "below K": YES wins if the price is **below** K;
   - **exactly at K, NO wins on both sides**;
5. flags the settlement **late** if that first push was published more than **120 s after T**.

The keeper settles each expired market soon after the first push at or after its expiry. The `Settled` event records the price, its publish time, the expiry and the late flag, so anyone can audit the lag.

## Claiming

`claim` is permissionless; the keeper claims for everyone after settlement.
- Each winning contract pays **$1** into the holder's margin account. A losing one pays nothing.
- The position's slot is freed either way.
- If the account owes debt from an earlier bankruptcy, the payout repays that first ([Bad debt and insurance](/docs/bad-debt-and-insurance)).

Every contract is fully backed: when a YES and a NO meet, the two sides pay exactly $1 into the market's escrow. Escrow always equals open pairs × $1 before settlement, and unclaimed winners × $1 after.
