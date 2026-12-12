//! Order book on the Market account: two sorted arrays, best first.
//! Bids: price desc, then order_id asc. Asks: price asc, then order_id asc.
use crate::{args::*, error::AnkyraError, state::*};
use anchor_lang::prelude::*;

pub fn side_len(m: &Market, side: u8) -> usize {
    if side == ORDER_BID {
        m.bid_count as usize
    } else {
        m.ask_count as usize
    }
}

pub fn orders(m: &Market, side: u8) -> &[Order] {
    if side == ORDER_BID {
        &m.bids[..m.bid_count as usize]
    } else {
        &m.asks[..m.ask_count as usize]
    }
}

/// Insert keeping price-time priority. Returns the index.
pub fn insert(m: &mut Market, side: u8, o: Order) -> Result<usize> {
    let n = side_len(m, side);
    require!(n < BOOK_SIDE, AnkyraError::BookFull);
    let arr = if side == ORDER_BID { &mut m.bids } else { &mut m.asks };
    // first index whose price is strictly worse than the new order's
    let pos = arr[..n]
        .iter()
        .position(|e| if side == ORDER_BID { e.price_ticks < o.price_ticks } else { e.price_ticks > o.price_ticks })
        .unwrap_or(n);
    arr.copy_within(pos..n, pos + 1);
    arr[pos] = o;
    if side == ORDER_BID {
        m.bid_count += 1;
    } else {
        m.ask_count += 1;
    }
    Ok(pos)
}

pub fn remove(m: &mut Market, side: u8, idx: usize) -> Order {
    let n = side_len(m, side);
    let arr = if side == ORDER_BID { &mut m.bids } else { &mut m.asks };
    let o = arr[idx];
    arr.copy_within(idx + 1..n, idx);
    arr[n - 1] = Order::default();
    if side == ORDER_BID {
        m.bid_count -= 1;
    } else {
        m.ask_count -= 1;
    }
    o
}

/// Find a user's order by order_id (or by client_order_id when order_id == 0).
/// By client id, a live order is preferred over an expired one with the same client id
/// (a market maker that requotes a level with the same client id must cancel the
/// live quote, not a lapsed one); an expired match is returned only if no live one exists.
pub fn find(m: &Market, user: &Pubkey, order_id: u64, client_order_id: u64, now: i64) -> Option<(u8, usize)> {
    let pick = |live_only: bool| {
        for side in [ORDER_BID, ORDER_ASK] {
            if let Some(i) = orders(m, side).iter().position(|o| {
                o.user == *user
                    && (if order_id != 0 { o.order_id as u64 == order_id } else { o.client_order_id == client_order_id })
                    && !(live_only && o.expired(now))
            }) {
                return Some((side, i));
            }
        }
        None
    };
    if order_id == 0 {
        if let Some(hit) = pick(true) {
            return Some(hit);
        }
    }
    pick(false)
}

/// Best order on `side` that has not expired at `now` (expired orders can never fill, so they
/// must not set prices: outcome credit cap, funding mid, post-only cross check).
pub fn best_live(m: &Market, side: u8, now: i64) -> Option<&Order> {
    orders(m, side).iter().find(|o| !o.expired(now))
}

/// Best live price on `side` in ticks, 0 if none.
pub fn best_live_ticks(m: &Market, side: u8, now: i64) -> u64 {
    best_live(m, side, now).map(|o| o.price_ticks).unwrap_or(0)
}

/// Would an order at `price` on `side` cross the opposite live best?
pub fn crosses(m: &Market, side: u8, price: u64, now: i64) -> bool {
    match best_live(m, 1 - side, now) {
        None => false,
        Some(o) => if side == ORDER_BID { o.price_ticks <= price } else { o.price_ticks >= price },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;

    fn o(id: u32, px: u64) -> Order {
        Order { user: Pubkey::default(), order_id: id, client_order_id: 0, price_ticks: px, qty_lots: 1, expires_at: 0 }
    }

    #[test]
    fn price_time_priority() {
        let mut m: Box<Market> = Box::new(Market::zeroed());
        for (id, px) in [(1, 100), (2, 102), (3, 100), (4, 101), (5, 102)] {
            insert(&mut m, ORDER_BID, o(id, px)).unwrap();
            insert(&mut m, ORDER_ASK, o(id, px)).unwrap();
        }
        let bids: Vec<_> = orders(&m, ORDER_BID).iter().map(|o| o.order_id).collect();
        let asks: Vec<_> = orders(&m, ORDER_ASK).iter().map(|o| o.order_id).collect();
        assert_eq!(bids, vec![2, 5, 4, 1, 3]);
        assert_eq!(asks, vec![1, 3, 4, 2, 5]);
        let r = remove(&mut m, ORDER_BID, 1);
        assert_eq!(r.order_id, 5);
        assert_eq!(orders(&m, ORDER_BID).iter().map(|o| o.order_id).collect::<Vec<_>>(), vec![2, 4, 1, 3]);
        assert!(crosses(&m, ORDER_BID, 100, 0) && !crosses(&m, ORDER_BID, 99, 0));
        assert!(crosses(&m, ORDER_ASK, 102, 0) && !crosses(&m, ORDER_ASK, 103, 0));
        for i in 0..BOOK_SIDE - 4 {
            insert(&mut m, ORDER_BID, o(100 + i as u32, 50)).unwrap();
        }
        assert!(insert(&mut m, ORDER_BID, o(999, 50)).is_err());
    }

    #[test]
    fn expired_orders_do_not_set_prices() {
        let mut m: Box<Market> = Box::new(Market::zeroed());
        insert(&mut m, ORDER_BID, Order { expires_at: 1_000, ..o(1, 90) }).unwrap();
        insert(&mut m, ORDER_BID, o(2, 60)).unwrap();
        insert(&mut m, ORDER_ASK, Order { expires_at: 1_000, ..o(3, 92) }).unwrap();
        insert(&mut m, ORDER_ASK, o(4, 95)).unwrap();
        // before expiry the 90 bid / 92 ask are the best; from t = 1000 on they are ignored
        assert_eq!((best_live_ticks(&m, ORDER_BID, 999), best_live_ticks(&m, ORDER_ASK, 999)), (90, 92));
        assert_eq!((best_live_ticks(&m, ORDER_BID, 1_000), best_live_ticks(&m, ORDER_ASK, 1_000)), (60, 95));
        // a post-only bid at 93 crosses the live 92 ask, but not once it has expired
        assert!(crosses(&m, ORDER_BID, 93, 999) && !crosses(&m, ORDER_BID, 93, 1_000));
        assert!(crosses(&m, ORDER_ASK, 89, 999) && !crosses(&m, ORDER_ASK, 89, 1_000));
    }

    /// Orders written before v0.5 (u64 order_id, high half zero) read back unchanged, never expiring.
    #[test]
    fn pre_v05_order_bytes_read_as_good_till_cancelled() {
        let mut raw = [0u8; 64];
        raw[..32].copy_from_slice(&[7u8; 32]);
        raw[32..40].copy_from_slice(&123_456u64.to_le_bytes()); // old order_id: u64
        raw[40..48].copy_from_slice(&u64::MAX.to_le_bytes()); // client_order_id
        raw[48..56].copy_from_slice(&72_123u64.to_le_bytes()); // price_ticks
        raw[56..64].copy_from_slice(&13_000u64.to_le_bytes()); // qty_lots
        let ord: Order = bytemuck::cast(raw);
        assert_eq!((ord.order_id, ord.expires_at, ord.client_order_id, ord.price_ticks, ord.qty_lots), (123_456, 0, u64::MAX, 72_123, 13_000));
        assert!(!ord.expired(i64::MAX));
    }
}
