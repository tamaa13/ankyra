//! Push oracle: one account per asset, written by the oracle authority in Config from CoinGecko's
//! public price (an off-chain pusher run by the team). The engine reads the latest
//! price (engine/oracle.rs), and settlement reads the first push at or after a market's expiry from the ring.
use anchor_lang::prelude::*;

pub const ORACLE_SEED: &[u8] = b"oracle";
/// Pushes kept for settlement: the first push at or after T stays provable while fewer than 32 have arrived since T.
pub const ORACLE_RING: usize = 32;

#[account(zero_copy)]
#[derive(Debug)]
pub struct PriceOracle {
    /// The key that wrote the latest price (the oracle authority in Config at the time).
    pub authority: Pubkey,
    /// Latest price, micro-USD.
    pub price_e6: u64,
    /// The source's timestamp for that price (CoinGecko `last_updated_at`), unix seconds.
    pub publish_time: i64,
    /// Slot of the push.
    pub slot: u64,
    /// The last ORACLE_RING pushes, oldest overwritten first; `head` is the latest.
    pub ring_publish: [i64; ORACLE_RING],
    pub ring_price: [u64; ORACLE_RING],
    pub head: u32,
    /// Entries filled (ORACLE_RING once the ring has wrapped).
    pub count: u32,
    pub asset: u8,
    pub bump: u8,
    pub _pad: [u8; 6],
}

impl PriceOracle {
    /// Record a price: the latest fields and the ring.
    pub fn record(&mut self, price_e6: u64, publish_time: i64, slot: u64, authority: Pubkey) {
        let next = if self.count == 0 { 0 } else { (self.head as usize + 1) % ORACLE_RING };
        self.ring_publish[next] = publish_time;
        self.ring_price[next] = price_e6;
        self.head = next as u32;
        self.count = (self.count + 1).min(ORACLE_RING as u32);
        self.price_e6 = price_e6;
        self.publish_time = publish_time;
        self.slot = slot;
        self.authority = authority;
    }

    /// Entries oldest first.
    fn entries(&self) -> impl Iterator<Item = (i64, u64)> + '_ {
        let n = self.count as usize;
        let start = if n < ORACLE_RING { 0 } else { (self.head as usize + 1) % ORACLE_RING };
        (0..n).map(move |i| {
            let k = (start + i) % ORACLE_RING;
            (self.ring_publish[k], self.ring_price[k])
        })
    }

    /// The first push with publish_time >= t, if the ring can prove it is the first: either the ring still holds a
    /// push from before t, or it has never wrapped (so it holds every push ever made). Once the ring has wrapped past
    /// t, the first push at or after t may have been overwritten: None, and settlement refuses rather than use a
    /// later price that could favour one side.
    pub fn first_at_or_after(&self, t: i64) -> Option<(i64, u64)> {
        let mut oldest: Option<i64> = None;
        for (pt, px) in self.entries() {
            oldest.get_or_insert(pt);
            if pt >= t {
                let wrapped = self.count as usize == ORACLE_RING;
                if wrapped && oldest == Some(pt) {
                    return None; // the oldest entry kept is already past t
                }
                return Some((pt, px));
            }
        }
        None
    }
}
