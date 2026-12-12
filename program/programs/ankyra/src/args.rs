use anchor_lang::prelude::*;

pub const ORDER_BID: u8 = 0;
pub const ORDER_ASK: u8 = 1;

pub const ORDER_LIMIT: u8 = 0;
pub const ORDER_IOC: u8 = 1;
pub const ORDER_POST_ONLY: u8 = 2;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OrderArgs {
    /// 0 = bid (buy; outcome: buy YES), 1 = ask (sell; outcome: sell YES = buy NO at 1-p).
    pub side: u8,
    pub price_ticks: u64,
    pub qty_lots: u64,
    /// 0 = Limit, 1 = IOC, 2 = PostOnly.
    pub order_type: u8,
    pub client_order_id: u64,
    pub reduce_only: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default)]
pub struct InitConfigArgs {
    pub keeper: Pubkey,
    pub taker_fee_bps: u16,
    pub liq_fee_bps: u16,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default)]
pub struct AssetParams {
    /// The asset's PriceOracle PDA ["oracle", asset] (created first with init_oracle).
    pub oracle: Pubkey,
    pub feed_id: [u8; 32],
    pub lots_per_unit: u64,
    pub tick_e6: u64,
    pub sigma_bps: u32,
    pub range_bps: u32,
    pub buffer_bps: u32,
    pub floor_bps: u32,
    pub haircut_bps: u32,
    pub strike_eps_bps: u32,
    pub max_oracle_age_sec: u32,
    pub funding_cap_ppm: u32,
    /// Odd, 3..=13. Default 13.
    pub grid_n: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default)]
pub struct InitMarketArgs {
    pub asset: u8,
    /// 0 = perp, 1 = above, 2 = below.
    pub side: u8,
    /// Outcome strike (micro-USD); 0 for perp.
    pub strike_e6: u64,
    /// Outcome expiry (unix s); 0 for perp.
    pub expiry_ts: i64,
    /// 0 perp, 1 hourly, 2 daily, 3 weekly, 4 demo10m.
    pub series: u8,
    /// 0 = use asset σ.
    pub sigma_override_bps: u32,
}

/// All prices in YES ticks (1..=99). The side of each order follows the old leg:
/// YES holder: close = sell YES (min price close_price_ticks), open = buy YES (max open_price_ticks).
/// NO holder:  close = buy YES (max close_price_ticks),  open = sell YES (min open_price_ticks).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default)]
pub struct RollArgs {
    /// Limit for closing the expiring leg via IOC; 0 = don't close (let it settle).
    pub close_price_ticks: u64,
    /// Limit for opening the new protection via IOC (must fill completely).
    pub open_price_ticks: u64,
    /// Contracts to open on the new market; 0 = same size as the old leg.
    pub contracts: u64,
}
