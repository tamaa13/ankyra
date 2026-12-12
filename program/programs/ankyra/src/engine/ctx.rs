//! Margin context: read-only snapshots of the Markets and oracles an account depends on,
//! gathered from remaining_accounts (in any order) plus the markets the instruction
//! already holds mutably.
use super::oracle::{read_asset_oracle, OraclePx};
use crate::{error::AnkyraError, state::*};
use anchor_lang::{prelude::*, Discriminator};

pub const MAX_CTX_MARKETS: usize = 12;

#[derive(Clone, Copy, Debug, Default)]
pub struct MarketSnap {
    pub key: Pubkey,
    pub asset: u8,
    pub side: u8,
    pub status: u8,
    pub outcome: u8,
    pub strike_e6: u64,
    pub ln_strike_q32: i64,
    pub expiry_ts: i64,
    pub sigma_override_bps: u32,
    /// 0 = empty side.
    pub best_bid_ticks: u64,
    pub best_ask_ticks: u64,
    pub tick_e6: u64,
    pub cum_funding: i64,
    pub cum_loss_long: i64,
    pub cum_loss_short: i64,
}

impl MarketSnap {
    /// `now`: clock time; expired orders don't count as best bid/ask.
    pub fn of(key: Pubkey, m: &Market, now: i64) -> Self {
        MarketSnap {
            key,
            asset: m.asset,
            side: m.side,
            status: m.status,
            outcome: m.outcome,
            strike_e6: m.strike_e6,
            ln_strike_q32: m.ln_strike_q32,
            expiry_ts: m.expiry_ts,
            sigma_override_bps: m.sigma_override_bps,
            best_bid_ticks: crate::engine::book::best_live_ticks(m, crate::args::ORDER_BID, now),
            best_ask_ticks: crate::engine::book::best_live_ticks(m, crate::args::ORDER_ASK, now),
            tick_e6: m.tick_e6,
            cum_funding: m.cum_funding,
            cum_loss_long: m.cum_loss_long,
            cum_loss_short: m.cum_loss_short,
        }
    }
}

#[derive(Default)]
pub struct MarginCtx {
    pub markets: [MarketSnap; MAX_CTX_MARKETS],
    pub n_markets: usize,
    pub oracles: [Option<OraclePx>; MAX_ASSETS],
}

impl MarginCtx {
    /// Add or replace a market snapshot (later snapshots win: they reflect this instruction's changes).
    pub fn put_market(&mut self, s: MarketSnap) -> Result<()> {
        if let Some(e) = self.markets[..self.n_markets].iter_mut().find(|e| e.key == s.key) {
            *e = s;
            return Ok(());
        }
        require!(self.n_markets < MAX_CTX_MARKETS, AnkyraError::InvalidParams);
        self.markets[self.n_markets] = s;
        self.n_markets += 1;
        Ok(())
    }

    pub fn market(&self, key: &Pubkey) -> Option<&MarketSnap> {
        self.markets[..self.n_markets].iter().find(|m| m.key == *key)
    }

    pub fn oracle(&self, asset: usize) -> Result<OraclePx> {
        self.oracles[asset].ok_or_else(|| error!(AnkyraError::MissingMarginAccount))
    }

    /// Scan remaining_accounts: program-owned Markets become snapshots, configured oracles are
    /// read. Everything else (e.g. maker UserAccounts) is ignored. Keys in `skip` (markets the
    /// instruction already borrows mutably) are not loaded here.
    pub fn load_remaining<'info>(&mut self, remaining: &'info [AccountInfo<'info>], cfg: &Config, clock_now: i64, skip: &[Pubkey]) -> Result<()> {
        for info in remaining {
            let key = info.key();
            if skip.contains(&key) {
                continue;
            }
            if info.owner == &crate::ID {
                let data = info.try_borrow_data()?;
                if data.len() >= 8 && &data[..8] == Market::DISCRIMINATOR {
                    drop(data);
                    let loader = AccountLoader::<Market>::try_from(info)?;
                    let m = loader.load()?;
                    self.put_market(MarketSnap::of(key, &m, clock_now))?;
                    continue;
                }
            }
            for a in 0..MAX_ASSETS {
                if cfg.assets[a].enabled == 1 && cfg.assets[a].oracle == key && self.oracles[a].is_none() {
                    self.oracles[a] = Some(read_asset_oracle(cfg, a, info, clock_now)?);
                }
            }
        }
        Ok(())
    }
}
