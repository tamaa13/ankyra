use anchor_lang::prelude::*;

pub const MAX_ASSETS: usize = 2;
/// Max scenario grid points stored per asset.
pub const MAX_GRID_STORED: usize = 13;

/// Asset ids.
pub const ASSET_SOL: u8 = 0;
pub const ASSET_BTC: u8 = 1;

/// Per-asset risk and market parameters.
#[zero_copy]
#[derive(Debug)]
pub struct AssetConfig {
    /// The asset's PriceOracle PDA ["oracle", asset] (pushed from CoinGecko by the oracle authority).
    pub oracle: Pubkey,
    /// A label for the price source (e.g. `coingecko:solana`); not checked against the oracle account.
    pub feed_id: [u8; 32],
    /// The asset's perp Market PDA (set by init_market).
    pub perp_market: Pubkey,
    /// Perp base lots per whole unit (SOL 1_000, BTC 10_000).
    pub lots_per_unit: u64,
    /// Perp price tick in micro-USD (SOL 1_000, BTC 100_000). Multiple of lots_per_unit.
    pub tick_e6: u64,
    /// Scenario grid: price multipliers (1e9 = spot) and their ln (Q32), first grid_n used.
    pub grid_mult_e9: [u64; 13],
    pub grid_ln_q32: [i64; 13],
    /// ln(1 + δ), ln(1 - δ) in Q32 for strike-adjacent scenarios.
    pub eps_up_ln_q32: i64,
    pub eps_dn_ln_q32: i64,
    /// Annualised volatility for the outcome model (keeper-updated).
    pub sigma_bps: u32,
    /// Scenario range (SOL 750 = ±7.5%, BTC 375).
    pub range_bps: u32,
    /// IM buffer (SOL 250, BTC 125).
    pub buffer_bps: u32,
    /// Minimum scenario loss (SOL 250, BTC 125) → max 20x / 40x with protection.
    pub floor_bps: u32,
    /// Haircut on outcome value counted as collateral (1000 = 10%).
    pub haircut_bps: u32,
    /// δ for strike-adjacent scenarios (5 = 0.05%).
    pub strike_eps_bps: u32,
    /// Max oracle age accepted for margin/funding/liquidation.
    pub max_oracle_age_sec: u32,
    /// Funding rate cap per hour, parts per million.
    pub funding_cap_ppm: u32,
    pub grid_n: u8,
    pub enabled: u8,
    pub _pad: [u8; 6],
    /// When sigma_bps was last set by the keeper (vol authority).
    pub sigma_updated_ts: i64,
    pub _reserved: [u8; 24],
}

#[account(zero_copy)]
#[derive(Debug)]
pub struct Config {
    pub admin: Pubkey,
    /// Creates/closes markets, updates σ, may run auto-roll.
    pub keeper: Pubkey,
    pub usdc_mint: Pubkey,
    /// Token account PDA ["vault"]: all user USDC and outcome escrow.
    pub vault: Pubkey,
    /// Token account PDA ["insurance"]: insurance fund.
    pub insurance: Pubkey,
    /// Total taker fees swept from markets to the insurance fund.
    pub total_fees_swept_e6: u64,
    /// Total paid by insurance to cover negative equity.
    pub total_insurance_paid_e6: u64,
    pub taker_fee_bps: u16,
    pub liq_fee_bps: u16,
    pub bump: u8,
    pub vault_bump: u8,
    pub insurance_bump: u8,
    pub mint_bump: u8,
    pub layout_version: u8,
    pub _pad: [u8; 7],
    /// Socialized to the opposite side after insurance (bad-debt waterfall step 3).
    pub total_socialized_e6: u64,
    /// Uncovered bad debt (step 4: insurance empty and no opposite open interest).
    pub bad_debt_e6: u64,
    /// The only key that may push prices (push_price). Set to the admin at init_config.
    pub oracle_authority: Pubkey,
    /// The largest move one push may make from the last price, bps (0 reads as the default, 1000 = 10%).
    pub max_jump_bps: u16,
    /// How far a pushed timestamp may be ahead of the cluster clock, seconds (0 reads as the default, 5).
    pub max_future_skew_sec: u16,
    pub _reserved: [u8; 12],
    pub assets: [AssetConfig; 2],
}

const _: () = assert!(core::mem::size_of::<AssetConfig>() == 408);
const _: () = assert!(core::mem::size_of::<Config>() == 160 + 16 + 16 + 64 + 2 * 408); // 1072
