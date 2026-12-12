---
title: Events and errors
group: Reference
order: 3
description: "Every event the program emits and every error it can return, as in the deployed IDL."
code:
  - program/programs/ankyra/src/events.rs
  - program/programs/ankyra/src/error.rs
---

Events are Anchor events in the transaction logs ("Program data: …"). Decode them with the IDL, for example with `EventParser` from `@anchor-lang/core`, or run `npm run inspect -- <wallet>` ([Verify it yourself](/docs/verify)). Amounts ending in `_e6` are micro-USDC.

## Events

| Event | When it is emitted |
|---|---|
| `BankruptcyResolved` | a bankrupt account's deficit was covered: insurance used, socialized per asset, bad debt, debt recorded |
| `Claimed` | a settled position was paid out (or closed at 0) |
| `DebtRepaid` | a claim repaid part of an account's bankruptcy debt into the fee pool |
| `Deposited` | USDC moved from a wallet into a margin account |
| `Fill` | two orders traded: maker, taker, price, size, taker fee |
| `FundingUpdated` | the hourly funding crank: rate, index, oracle and book mid |
| `Liquidated` | a perp was taken over at the oracle price: equity before, maintenance, size, fee |
| `MarketClosed` | the keeper closed an empty market and reclaimed its rent |
| `OracleParamsSet` | the admin set the oracle authority, the jump cap or the clock skew |
| `OrderCancelled` | a resting order left the book; `reason`: 0 owner, 1 self-trade, 2 out of band, 3 expired, 4 evicted from a full book, 5 forced (liquidation, `cancel_unbacked`), 6 market settled |
| `OrderPlaced` | an order rested on the book, with its `expires_at` (0 = good till cancelled) |
| `PricePushed` | the oracle authority wrote a price: asset, price, publish time, slot, signer |
| `ProtectedOpened` | a perp and its protection opened together, with initial margin without and with the protection |
| `ProtectionRolled` | auto-renew closed the old contracts and opened new ones, with the premium paid |
| `RollSkipped` | auto-renew did nothing; `reason`: 1 above the cap, 2 not enough liquidity, 3 not enough cash |
| `Settled` | an outcome settled: price, the push's publish time, outcome, late flag, expiry |
| `SocializedLoss` | part of a bankruptcy was charged to the opposite side of an asset |
| `Withdrawn` | USDC moved from a margin account back to the wallet |

## Errors

Errors are Anchor custom errors, numbered from 6000 in the order below.

| Code | Name | Meaning |
|---|---|---|
| 6000 | `NotImplemented` | Not implemented yet (interface-first build) |
| 6001 | `Unauthorized` | Signer is not allowed to do this |
| 6002 | `BadOracle` | Oracle price is stale, unverified, or for the wrong feed |
| 6003 | `InvalidParams` | Invalid parameters |
| 6004 | `AssetDisabled` | Asset is not configured or disabled |
| 6005 | `MarketNotActive` | Market is not active |
| 6006 | `MarketExpired` | Market has expired |
| 6007 | `MarketNotExpired` | Market has not expired yet |
| 6008 | `AlreadySettled` | Market is already settled |
| 6009 | `NotSettled` | Market is not settled |
| 6010 | `BadPrice` | Price is outside the allowed range or not on a tick |
| 6011 | `BadQty` | Quantity is zero or too large |
| 6012 | `BookFull` | Order book side is full |
| 6013 | `PostOnlyWouldCross` | Post-only order would cross the book |
| 6014 | `MakerAccountMissing` | A maker UserAccount needed for matching was not passed |
| 6015 | `MissingMarginAccount` | A Market or oracle account needed for the margin check was not passed |
| 6016 | `InsufficientMargin` | Insufficient margin: equity below initial margin |
| 6017 | `InsufficientCollateral` | Insufficient free collateral |
| 6018 | `LegSlotsFull` | No free outcome position slot (max 8 per sub-account) |
| 6019 | `NotLiquidatable` | Account is not liquidatable (equity >= maintenance margin) |
| 6020 | `OrderNotFound` | Order not found |
| 6021 | `MarketHasHolders` | Market still has holders or resting orders |
| 6022 | `MathOverflow` | Arithmetic overflow |
| 6023 | `FaucetLimit` | Faucet amount above the per-call cap |
| 6024 | `ReduceOnlyViolation` | Reduce-only order would increase the position |
| 6025 | `WrongMarket` | Wrong market for this instruction |
| 6026 | `TooManyOrders` | Too many orders in one batch |
| 6027 | `OracleNotStale` | Oracle is not stale enough to pause the market |
| 6028 | `FundingTooEarly` | Funding was already cranked for this hour |
| 6029 | `RollNotAllowed` | Auto-roll is off or the premium exceeds the user's limit |
| 6030 | `SigmaStale` | Volatility (sigma) is stale: new risk relying on the outcome model is paused |
| 6031 | `RollWindow` | Outside the auto-roll window before expiry |
| 6032 | `StillHasPositions` | Account still holds a perp position or resting perp orders |
| 6033 | `NotBankrupt` | Account is not bankrupt (collateral covers its reservations) |
| 6034 | `AccountHealthy` | Account passes the initial margin check; its orders cannot be cancelled by others |
| 6035 | `OrderExpired` | Order expiry is not in the future |
| 6036 | `PriceNotMonotonic` | Pushed price is not newer than the last one |
| 6037 | `PriceFromFuture` | Pushed price has a timestamp in the future |
| 6038 | `PriceJumpTooLarge` | Pushed price moves more than the jump cap from the last price |
| 6039 | `SettlementPriceLost` | The first price at or after expiry is no longer in the oracle's ring: cannot settle from it |
| 6040 | `ProtectionNotFilled` | The protection did not fill in full: nothing was opened |

> **Note.** `NotImplemented` (6000) is a leftover from the interface-first build; no deployed instruction returns it.
