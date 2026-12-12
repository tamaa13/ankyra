use anchor_lang::prelude::*;

#[error_code]
pub enum AnkyraError {
    #[msg("Not implemented yet (interface-first build)")]
    NotImplemented,
    #[msg("Signer is not allowed to do this")]
    Unauthorized,
    #[msg("Oracle price is stale, unverified, or for the wrong feed")]
    BadOracle,
    #[msg("Invalid parameters")]
    InvalidParams,
    #[msg("Asset is not configured or disabled")]
    AssetDisabled,
    #[msg("Market is not active")]
    MarketNotActive,
    #[msg("Market has expired")]
    MarketExpired,
    #[msg("Market has not expired yet")]
    MarketNotExpired,
    #[msg("Market is already settled")]
    AlreadySettled,
    #[msg("Market is not settled")]
    NotSettled,
    #[msg("Price is outside the allowed range or not on a tick")]
    BadPrice,
    #[msg("Quantity is zero or too large")]
    BadQty,
    #[msg("Order book side is full")]
    BookFull,
    #[msg("Post-only order would cross the book")]
    PostOnlyWouldCross,
    #[msg("A maker UserAccount needed for matching was not passed")]
    MakerAccountMissing,
    #[msg("A Market or oracle account needed for the margin check was not passed")]
    MissingMarginAccount,
    #[msg("Insufficient margin: equity below initial margin")]
    InsufficientMargin,
    #[msg("Insufficient free collateral")]
    InsufficientCollateral,
    #[msg("No free outcome position slot (max 8 per sub-account)")]
    LegSlotsFull,
    #[msg("Account is not liquidatable (equity >= maintenance margin)")]
    NotLiquidatable,
    #[msg("Order not found")]
    OrderNotFound,
    #[msg("Market still has holders or resting orders")]
    MarketHasHolders,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Faucet amount above the per-call cap")]
    FaucetLimit,
    #[msg("Reduce-only order would increase the position")]
    ReduceOnlyViolation,
    #[msg("Wrong market for this instruction")]
    WrongMarket,
    #[msg("Too many orders in one batch")]
    TooManyOrders,
    #[msg("Oracle is not stale enough to pause the market")]
    OracleNotStale,
    #[msg("Funding was already cranked for this hour")]
    FundingTooEarly,
    #[msg("Auto-roll is off or the premium exceeds the user's limit")]
    RollNotAllowed,
    #[msg("Volatility (sigma) is stale: new risk relying on the outcome model is paused")]
    SigmaStale,
    #[msg("Outside the auto-roll window before expiry")]
    RollWindow,
    #[msg("Account still holds a perp position or resting perp orders")]
    StillHasPositions,
    #[msg("Account is not bankrupt (collateral covers its reservations)")]
    NotBankrupt,
    #[msg("Account passes the initial margin check; its orders cannot be cancelled by others")]
    AccountHealthy,
    #[msg("Order expiry is not in the future")]
    OrderExpired,
    #[msg("Pushed price is not newer than the last one")]
    PriceNotMonotonic,
    #[msg("Pushed price has a timestamp in the future")]
    PriceFromFuture,
    #[msg("Pushed price moves more than the jump cap from the last price")]
    PriceJumpTooLarge,
    #[msg("The first price at or after expiry is no longer in the oracle's ring: cannot settle from it")]
    SettlementPriceLost,
    #[msg("The protection did not fill in full: nothing was opened")]
    ProtectionNotFilled,
}
