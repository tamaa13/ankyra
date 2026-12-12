use anchor_lang::prelude::*;

#[event]
pub struct OrderPlaced {
    pub market: Pubkey,
    pub user: Pubkey,
    pub order_id: u64,
    pub client_order_id: u64,
    pub side: u8,
    pub price_ticks: u64,
    pub qty_lots: u64,
    /// v0.5: unix s after which the order can't fill; 0 = good till cancelled.
    pub expires_at: i64,
}

#[event]
pub struct OrderCancelled {
    pub market: Pubkey,
    pub user: Pubkey,
    pub order_id: u64,
    pub client_order_id: u64,
    pub remaining_lots: u64,
    /// v0.5: CANCEL_* reason (0 owner, 1 self-trade, 2 out of band, 3 expired, 4 evicted from a
    /// full book, 5 forced: liquidation / cancel_unbacked, 6 market settled).
    pub reason: u8,
}

pub const CANCEL_BY_OWNER: u8 = 0;
pub const CANCEL_SELF_TRADE: u8 = 1;
pub const CANCEL_OUT_OF_BAND: u8 = 2;
pub const CANCEL_EXPIRED: u8 = 3;
pub const CANCEL_EVICTED: u8 = 4;
pub const CANCEL_FORCED: u8 = 5;
pub const CANCEL_SETTLED: u8 = 6;

#[event]
pub struct Fill {
    pub market: Pubkey,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub maker_order_id: u64,
    pub maker_client_order_id: u64,
    pub price_ticks: u64,
    pub qty_lots: u64,
    /// 0 = taker bought, 1 = taker sold.
    pub taker_side: u8,
    pub taker_fee_e6: u64,
}

#[event]
pub struct Deposited {
    pub user: Pubkey,
    pub amount_e6: u64,
    pub collateral_e6: i64,
}

#[event]
pub struct Withdrawn {
    pub user: Pubkey,
    pub amount_e6: u64,
    pub collateral_e6: i64,
}

#[event]
pub struct FundingUpdated {
    pub market: Pubkey,
    pub rate_ppm: i64,
    pub cum_funding: i64,
    pub oracle_e6: u64,
    pub mid_e6: u64,
    pub ts: i64,
}

#[event]
pub struct Liquidated {
    pub user: Pubkey,
    pub liquidator: Pubkey,
    pub asset: u8,
    pub lots: i64,
    pub price_e6: u64,
    pub equity_before_e6: i64,
    pub mm_e6: u64,
    pub insurance_used_e6: u64,
}

#[event]
pub struct Settled {
    pub market: Pubkey,
    pub price_e6: u64,
    pub publish_time: i64,
    pub outcome: u8,
    pub late: bool,
    /// The market's expiry T, so lag = publish_time - expiry_ts is auditable after close.
    pub expiry_ts: i64,
}

#[event]
pub struct Claimed {
    pub market: Pubkey,
    pub user: Pubkey,
    pub payout_e6: u64,
}

/// Bad-debt waterfall step 3: the deficit left after the bankrupt account's collateral and the
/// insurance fund is charged pro-rata to the opposite side of the perp market.
#[event]
pub struct SocializedLoss {
    pub market: Pubkey,
    pub bankrupt: Pubkey,
    /// 0 = longs pay, 1 = shorts pay.
    pub paying_side: u8,
    pub amount_e6: u64,
    /// Charged per lot, 1e-12 USDC (rounded up).
    pub per_lot_e12: i64,
    pub open_interest_lots: u64,
}

/// Bad-debt waterfall, run by resolve_bankruptcy once the account holds no perp and no resting
/// perp order. deficit = cash shortfall (locked - collateral).
#[event]
pub struct BankruptcyResolved {
    pub user: Pubkey,
    pub deficit_e6: u64,
    pub insurance_e6: u64,
    /// Socialized per asset (0 SOL, 1 BTC) to the side opposite the liquidated position.
    pub socialized_e6: [u64; 2],
    pub bad_debt_e6: u64,
    pub debt_after_e6: u64,
}

/// A claim credited to an account with debt repays the debt first (into the market fee pool,
/// swept to the insurance fund).
#[event]
pub struct DebtRepaid {
    pub user: Pubkey,
    pub market: Pubkey,
    pub amount_e6: u64,
    pub debt_after_e6: u64,
}

#[event]
pub struct MarketClosed {
    pub market: Pubkey,
    pub keeper: Pubkey,
    /// false = closed empty before expiry (ladder re-centring).
    pub settled: bool,
    pub rent_lamports: u64,
}

#[event]
pub struct ProtectionRolled {
    pub user: Pubkey,
    pub old_market: Pubkey,
    pub new_market: Pubkey,
    pub closed_contracts: u64,
    pub opened_contracts: u64,
    /// Net premium paid (opening cost - closing proceeds), micro-USDC; negative = received.
    pub premium_e6: i64,
}

/// The keeper tried to roll but did not trade. reason: 1 = premium above the user's cap,
/// 2 = not enough liquidity to open the new protection, 3 = the account would fall below MM.
#[event]
pub struct RollSkipped {
    pub user: Pubkey,
    pub old_market: Pubkey,
    pub new_market: Pubkey,
    pub reason: u8,
    pub est_premium_e6: i64,
    pub max_premium_e6: u64,
}

#[event]
pub struct ProtectedOpened {
    pub user: Pubkey,
    pub perp_market: Pubkey,
    pub outcome_market: Pubkey,
    pub perp_lots: i64,
    pub contracts: i64,
    pub im_without_e6: u64,
    pub im_with_e6: u64,
}

/// A price written to an asset's push oracle (from CoinGecko, by the oracle authority).
#[event]
pub struct PricePushed {
    pub asset: u8,
    pub price_e6: u64,
    pub publish_time: i64,
    pub slot: u64,
    pub authority: Pubkey,
}

#[event]
pub struct OracleParamsSet {
    pub authority: Pubkey,
    pub max_jump_bps: u16,
    pub max_future_skew_sec: u16,
}
