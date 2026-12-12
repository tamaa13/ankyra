use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";
#[constant]
pub const USDC_MINT_SEED: &[u8] = b"usdc_mint";
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const INSURANCE_SEED: &[u8] = b"insurance";
#[constant]
pub const MARKET_SEED: &[u8] = b"market";
#[constant]
pub const USER_SEED: &[u8] = b"user";

/// USDC decimals (mock USDC on devnet).
#[constant]
pub const USDC_DECIMALS: u8 = 6;
/// Faucet cap per call (devnet only): 10_000 USDC.
#[constant]
pub const FAUCET_MAX_E6: u64 = 10_000_000_000u64;
/// Admin may pause a market only if its oracle is older than this.
#[constant]
pub const PAUSE_MIN_STALE_SEC: i64 = 1_800;
/// σ older than this pauses new risk that relies on the outcome model (SigmaStale).
/// Maintenance/liquidation keeps using the last σ (never the book).
#[constant]
pub const MAX_SIGMA_AGE_SEC: i64 = 6 * 3_600;
/// Auto-roll window: the keeper may roll only in the last min(6 h, life/4) before expiry (v0.5; was 1 h).
#[constant]
pub const ROLL_WINDOW_MAX_SEC: i64 = 6 * 3_600;
/// An unsettled (empty) outcome market cannot be closed in the last 5 minutes before expiry.
#[constant]
pub const CLOSE_UNSETTLED_BEFORE_EXPIRY_SEC: i64 = 300;
/// Max orders in one place_orders call.
#[constant]
pub const MAX_BATCH_ORDERS: u8 = 8;

/// Price source labels stored in Config (`feed_id`): which CoinGecko coin each asset's oracle is pushed from.
#[constant]
pub const SOL_SOURCE_LABEL: [u8; 32] = label32("coingecko:solana");
#[constant]
pub const BTC_SOURCE_LABEL: [u8; 32] = label32("coingecko:bitcoin");

const fn label32(s: &str) -> [u8; 32] {
    let b = s.as_bytes();
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < b.len() && i < 32 {
        out[i] = b[i];
        i += 1;
    }
    out
}
