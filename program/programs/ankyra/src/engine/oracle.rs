//! Oracle reads for margin, funding and liquidation: the asset's PriceOracle PDA, owned by
//! this program and written only by the oracle authority in Config from CoinGecko's public price (instructions/
//! oracle.rs push_price). Checks: the account is the asset's configured oracle, a PriceOracle owned by this program,
//! a positive price, and age <= max_oracle_age_sec.
//!
//! No confidence check: CoinGecko publishes no confidence interval, so there is none to check. What
//! stands in its place: a single trusted pusher, a cap on how far one push may move the price (max_jump_bps), and the
//! age bound. SECURITY.md states this trust model.
use crate::{error::AnkyraError, state::*};
use anchor_lang::prelude::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OraclePx {
    pub price_e6: u64,
    pub publish_time: i64,
    /// Clock.unix_timestamp at the read.
    pub now: i64,
}

/// Convert a decimal (mantissa, exponent) to micro-USD, rounding down (the conversion a pusher applies off-chain).
pub fn decimal_to_e6(price: i64, expo: i32) -> Result<u64> {
    require!(price > 0, AnkyraError::BadOracle);
    let p = price as u128;
    let v = if expo <= -6 {
        let d = 10u128.checked_pow((-6 - expo) as u32).ok_or(AnkyraError::BadOracle)?;
        p / d
    } else {
        let m = 10u128.checked_pow((expo + 6) as u32).ok_or(AnkyraError::BadOracle)?;
        p.checked_mul(m).ok_or(AnkyraError::BadOracle)?
    };
    require!(v > 0 && v <= u64::MAX as u128 / 4, AnkyraError::BadOracle);
    Ok(v as u64)
}

pub fn read_asset_oracle<'info>(cfg: &Config, asset: usize, info: &'info AccountInfo<'info>, clock_now: i64) -> Result<OraclePx> {
    let ac = &cfg.assets[asset];
    require!(ac.enabled == 1, AnkyraError::AssetDisabled);
    require!(info.key() == ac.oracle, AnkyraError::BadOracle);
    // (owner = this program and the PriceOracle discriminator: AccountLoader checks both)
    let loader = AccountLoader::<PriceOracle>::try_from(info).map_err(|_| error!(AnkyraError::BadOracle))?;
    let o = loader.load()?;
    require!(o.asset as usize == asset, AnkyraError::BadOracle);
    require!(o.price_e6 > 0 && o.price_e6 <= u64::MAX / 4, AnkyraError::BadOracle);
    require!(o.publish_time + ac.max_oracle_age_sec as i64 >= clock_now, AnkyraError::BadOracle);
    Ok(OraclePx { price_e6: o.price_e6, publish_time: o.publish_time, now: clock_now })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decimal_conversion() {
        assert_eq!(decimal_to_e6(7_209_452_993, -8).unwrap(), 72_094_529);
        assert_eq!(decimal_to_e6(5_955_101_339_693, -8).unwrap(), 59_551_013_396);
        assert_eq!(decimal_to_e6(72, 0).unwrap(), 72_000_000);
        assert_eq!(decimal_to_e6(7_209_452, -5).unwrap(), 72_094_520);
        assert!(decimal_to_e6(0, -8).is_err());
        assert!(decimal_to_e6(-5, -8).is_err());
    }
}
