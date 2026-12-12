use anchor_lang::prelude::*;

pub const BOOK_SIDE: usize = 64;

pub const SIDE_PERP: u8 = 0;
pub const SIDE_ABOVE: u8 = 1;
pub const SIDE_BELOW: u8 = 2;

pub const SERIES_PERP: u8 = 0;
pub const SERIES_HOURLY: u8 = 1;
pub const SERIES_DAILY: u8 = 2;
pub const SERIES_WEEKLY: u8 = 3;
pub const SERIES_DEMO10M: u8 = 4;

/// Roll cadence of a series: a leg rolls only into the same or a slower cadence,
/// at least one period of the old series later. Weekly markets roll at most daily (on devnet the
/// Friday daily carries the weekly label). 0 = not rollable (perp).
pub fn series_period_sec(series: u8) -> i64 {
    match series {
        SERIES_HOURLY => 3_600,
        SERIES_DAILY | SERIES_WEEKLY => 86_400,
        SERIES_DEMO10M => 600,
        _ => 0,
    }
}

pub const STATUS_ACTIVE: u8 = 0;
pub const STATUS_PAUSED: u8 = 1;
pub const STATUS_SETTLED: u8 = 2;

pub const OUTCOME_UNSET: u8 = 0;
pub const OUTCOME_YES: u8 = 1;
pub const OUTCOME_NO: u8 = 2;

/// Outcome price tick: 0.01 USDC per contract. Prices 1..=99 ticks.
pub const OUTCOME_TICK_E6: u64 = 10_000;
pub const OUTCOME_MAX_TICKS: u64 = 99;
/// 1 outcome contract pays 1 USDC.
pub const CONTRACT_E6: u64 = 1_000_000;
/// Settlement later than T + this is flagged `settled_late`.
pub const SETTLE_LATE_SEC: i64 = 120;

/// One resting order (64 bytes).
/// v0.5: `order_id` was a u64; its high half is now `expires_at`. Ids issued before v0.5 were
/// all far below 2^32, so every order written before v0.5 reads as expires_at = 0 (good till
/// cancelled) with the same id, price and size. Ids wrap within 1..=u32::MAX:
/// time priority comes from the order's position in the book, and lookups are per user.
#[zero_copy]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Order {
    /// UserAccount PDA of the maker (not the wallet).
    pub user: Pubkey,
    pub order_id: u32,
    /// Unix seconds; the order can fill only while clock < expires_at. 0 = good till cancelled.
    pub expires_at: u32,
    pub client_order_id: u64,
    pub price_ticks: u64,
    /// Remaining size.
    pub qty_lots: u64,
}

impl Order {
    /// Expired orders never fill; they are cancelled when the matcher or `prune_expired` meets them.
    pub fn expired(&self, now: i64) -> bool {
        self.expires_at != 0 && now >= self.expires_at as i64
    }
}

/// A perp or outcome market with its order book.
/// Outcome book is in YES terms: bid = buy YES at p, ask = sell YES at p (= buy NO at 1 - p).
#[account(zero_copy)]
#[derive(Debug)]
pub struct Market {
    /// Outcome strike (micro-USD). 0 for perps.
    pub strike_e6: u64,
    /// Outcome expiry T (unix s). 0 for perps.
    pub expiry_ts: i64,
    /// ln(strike_e6) in Q32 (outcomes).
    pub ln_strike_q32: i64,
    /// Price tick in micro-USD (perp) or micro-USDC per contract (outcome, 10_000).
    pub tick_e6: u64,
    /// Base lots per unit (perp) or 1 (outcome: 1 lot = 1 contract).
    pub lots_per_unit: u64,
    pub next_order_id: u64,
    /// Perp: cumulative funding per lot, 1e-12 USDC (longs pay when it rises).
    pub cum_funding: i64,
    pub last_funding_ts: i64,
    pub last_funding_rate_ppm: i64,
    /// Perp: total long lots.
    pub open_interest_lots: u64,
    /// Outcome: USDC held for minted YES/NO pairs (= open_pairs * 1e6 until claims start).
    pub escrow_e6: u64,
    /// Outcome: YES/NO pairs outstanding.
    pub open_pairs: u64,
    /// Outcome: settlement price (micro-USD, rounded down; the YES/NO decision uses full precision).
    pub settle_price_e6: u64,
    pub settle_publish_time: i64,
    pub created_ts: i64,
    pub total_volume_lots: u64,
    /// Outcome: number of user accounts holding a leg here (close_market needs 0).
    pub holders: u32,
    /// Outcome: σ override (0 = asset σ).
    pub sigma_override_bps: u32,
    pub bid_count: u16,
    pub ask_count: u16,
    pub asset: u8,
    pub side: u8,
    pub series: u8,
    pub status: u8,
    pub outcome: u8,
    pub _pad0: u8,
    pub settled_late: u8,
    pub bump: u8,
    pub layout_version: u8,
    pub _pad: [u8; 3],
    /// Perp taker fees accrued in the vault, swept to insurance by `sweep_fees`.
    pub fees_e6: u64,
    /// Perp: cumulative socialized loss per lot (1e-12 USDC) charged to longs / shorts.
    /// One-sided (unlike funding): only the side that profited from a bankrupt position pays.
    pub cum_loss_long: i64,
    pub cum_loss_short: i64,
    pub _reserved: [u8; 40],
    /// Best first: price desc, then order_id asc. Only [..bid_count] live.
    pub bids: [Order; 64],
    /// Best first: price asc, then order_id asc. Only [..ask_count] live.
    pub asks: [Order; 64],
}

const _: () = assert!(core::mem::size_of::<Order>() == 64);
const _: () = assert!(core::mem::size_of::<Market>() == 216 + 64 * 2 * 64);

impl Market {
    pub fn is_perp(&self) -> bool {
        self.side == SIDE_PERP
    }
}
