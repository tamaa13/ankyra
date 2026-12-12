//! Push oracle instructions: the admin creates each asset's PriceOracle with a first price and
//! sets who may push and the guards; the oracle authority pushes CoinGecko's price. Nobody else can write a price.
use crate::{constants::*, error::AnkyraError, events::*, state::*};
use anchor_lang::prelude::*;

/// Hard bounds on what the admin may set (a raised jump cap is for a real move the guard refused, not a habit).
pub const MAX_JUMP_BPS_LIMIT: u16 = 5_000;
pub const MAX_FUTURE_SKEW_LIMIT: u16 = 300;
pub const DEFAULT_MAX_JUMP_BPS: u16 = 1_000;
pub const DEFAULT_FUTURE_SKEW_SEC: u16 = 5;

#[derive(Accounts)]
#[instruction(asset: u8)]
pub struct InitOracle<'info> {
    pub admin: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump, has_one = admin @ AnkyraError::Unauthorized)]
    pub config: AccountLoader<'info, Config>,
    #[account(init, payer = payer, space = 8 + std::mem::size_of::<PriceOracle>(), seeds = [ORACLE_SEED, &[asset]], bump)]
    pub oracle: AccountLoader<'info, PriceOracle>,
    pub system_program: Program<'info, System>,
}

/// Create an asset's oracle with its first price (the reference the jump guard needs).
pub fn handle_init_oracle(ctx: Context<InitOracle>, asset: u8, price_e6: u64, publish_time: i64) -> Result<()> {
    require!((asset as usize) < MAX_ASSETS, AnkyraError::InvalidParams);
    require!(price_e6 > 0, AnkyraError::BadOracle);
    let cfg = ctx.accounts.config.load()?;
    let clock = Clock::get()?;
    require!(publish_time <= clock.unix_timestamp + skew(&cfg) as i64, AnkyraError::PriceFromFuture);
    let mut o = ctx.accounts.oracle.load_init()?;
    o.asset = asset;
    o.bump = ctx.bumps.oracle;
    o.record(price_e6, publish_time, clock.slot, ctx.accounts.admin.key());
    emit!(PricePushed { asset, price_e6, publish_time, slot: clock.slot, authority: ctx.accounts.admin.key() });
    Ok(())
}

#[derive(Accounts)]
pub struct SetOracleParams<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump, has_one = admin @ AnkyraError::Unauthorized)]
    pub config: AccountLoader<'info, Config>,
}

/// Who may push, the largest move one push may make, and how far ahead of the cluster clock a timestamp may be.
/// The admin's way out when the jump guard refuses a real move: raise the cap (at most MAX_JUMP_BPS_LIMIT) for the
/// push that catches up, then lower it again. The pusher never splits a move into smaller pushes to pass the guard.
pub fn handle_set_oracle_params(ctx: Context<SetOracleParams>, authority: Pubkey, max_jump_bps: u16, max_future_skew_sec: u16) -> Result<()> {
    require!(authority != Pubkey::default(), AnkyraError::InvalidParams);
    require!(max_jump_bps > 0 && max_jump_bps <= MAX_JUMP_BPS_LIMIT, AnkyraError::InvalidParams);
    require!(max_future_skew_sec <= MAX_FUTURE_SKEW_LIMIT, AnkyraError::InvalidParams);
    let mut c = ctx.accounts.config.load_mut()?;
    c.oracle_authority = authority;
    c.max_jump_bps = max_jump_bps;
    c.max_future_skew_sec = max_future_skew_sec;
    emit!(OracleParamsSet { authority, max_jump_bps, max_future_skew_sec });
    Ok(())
}

#[derive(Accounts)]
#[instruction(asset: u8)]
pub struct PushPrice<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, seeds = [ORACLE_SEED, &[asset]], bump)]
    pub oracle: AccountLoader<'info, PriceOracle>,
}

pub(crate) fn skew(c: &Config) -> u16 {
    if c.max_future_skew_sec == 0 { DEFAULT_FUTURE_SKEW_SEC } else { c.max_future_skew_sec }
}
pub(crate) fn jump_cap(c: &Config) -> u16 {
    if c.max_jump_bps == 0 { DEFAULT_MAX_JUMP_BPS } else { c.max_jump_bps }
}

/// Push a price. Only the oracle authority; a positive price; a timestamp strictly after the last one and not in the
/// future (beyond the skew); a move of at most max_jump_bps from the last price, so one wrong push cannot liquidate
/// anyone by itself.
pub fn handle_push_price(ctx: Context<PushPrice>, asset: u8, price_e6: u64, publish_time: i64) -> Result<()> {
    let cfg = ctx.accounts.config.load()?;
    require!(ctx.accounts.authority.key() == cfg.oracle_authority, AnkyraError::Unauthorized);
    require!(price_e6 > 0, AnkyraError::BadOracle);
    let clock = Clock::get()?;
    require!(publish_time <= clock.unix_timestamp + skew(&cfg) as i64, AnkyraError::PriceFromFuture);
    let mut o = ctx.accounts.oracle.load_mut()?;
    require!(o.asset == asset, AnkyraError::BadOracle);
    require!(publish_time > o.publish_time, AnkyraError::PriceNotMonotonic);
    let last = o.price_e6 as u128;
    let diff = (price_e6 as u128).abs_diff(last);
    require!(diff * 10_000 <= last * jump_cap(&cfg) as u128, AnkyraError::PriceJumpTooLarge);
    o.record(price_e6, publish_time, clock.slot, ctx.accounts.authority.key());
    emit!(PricePushed { asset, price_e6, publish_time, slot: clock.slot, authority: ctx.accounts.authority.key() });
    Ok(())
}
