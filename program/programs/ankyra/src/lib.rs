//! Ankyra: perps and outcome contracts in one margin account.
//! Interface: see program/INTERFACE.md. Margin engine: src/math/margin.rs.
#![allow(clippy::result_large_err)]

pub mod args;
pub mod constants;
pub mod engine;
pub mod error;
pub mod events;
pub mod instructions;
pub mod math;
pub mod state;

use anchor_lang::prelude::*;

pub use args::*;
pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF");

#[program]
pub mod ankyra {
    use super::*;

    // ---------- admin / keeper ----------

    /// Create Config, the mock USDC mint (devnet), the vault and the insurance fund.
    pub fn init_config(ctx: Context<InitConfig>, args: InitConfigArgs) -> Result<()> {
        instructions::admin::handle_init_config(ctx, args)
    }

    /// Configure an asset (oracle, risk params). Builds the scenario grid on-chain.
    pub fn set_asset<'info>(ctx: Context<'info, SetAsset<'info>>, asset_id: u8, params: AssetParams) -> Result<()> {
        instructions::admin::handle_set_asset(ctx, asset_id, params)
    }

    /// Admin: rotate the keeper (market lifecycle + vol authority).
    pub fn set_keeper(ctx: Context<SetKeeper>, keeper: Pubkey) -> Result<()> {
        instructions::admin::handle_set_keeper(ctx, keeper)
    }

    /// Keeper: update an asset's σ (annualised, bps).
    pub fn set_sigma(ctx: Context<SetSigma>, asset_id: u8, sigma_bps: u32) -> Result<()> {
        instructions::admin::handle_set_sigma(ctx, asset_id, sigma_bps)
    }

    /// Admin: pause a market, only if its oracle has been stale > 30 min.
    pub fn pause_market<'info>(ctx: Context<'info, SetMarketStatus<'info>>) -> Result<()> {
        instructions::admin::handle_pause_market(ctx)
    }

    pub fn resume_market<'info>(ctx: Context<'info, SetMarketStatus<'info>>) -> Result<()> {
        instructions::admin::handle_resume_market(ctx)
    }

    /// Permissionless: move taker fees from the vault to the insurance fund.
    pub fn sweep_fees(ctx: Context<SweepFees>) -> Result<()> {
        instructions::admin::handle_sweep_fees(ctx)
    }

    /// Anyone: add USDC to the insurance fund.
    pub fn fund_insurance(ctx: Context<FundInsurance>, amount_e6: u64) -> Result<()> {
        instructions::admin::handle_fund_insurance(ctx, amount_e6)
    }

    /// Keeper: create a perp (side 0) or outcome (side 1 above / 2 below) market.
    pub fn init_market(ctx: Context<InitMarket>, args: InitMarketArgs) -> Result<()> {
        instructions::markets::handle_init_market(ctx, args)
    }

    /// Keeper: close a settled outcome market with no holders; rent to `rent_receiver`.
    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        instructions::markets::handle_close_market(ctx)
    }

    // ---------- users ----------

    pub fn init_user(ctx: Context<InitUser>, sub_id: u16) -> Result<()> {
        instructions::users::handle_init_user(ctx, sub_id)
    }

    /// DEVNET ONLY: mint mock USDC (≤ 10_000 per call) to the owner's ATA.
    #[cfg(feature = "devnet")]
    pub fn faucet(ctx: Context<Faucet>, amount_e6: u64) -> Result<()> {
        instructions::users::handle_faucet(ctx, amount_e6)
    }

    pub fn deposit(ctx: Context<Deposit>, amount_e6: u64) -> Result<()> {
        instructions::users::handle_deposit(ctx, amount_e6)
    }

    pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount_e6: u64) -> Result<()> {
        instructions::users::handle_withdraw(ctx, amount_e6)
    }

    pub fn set_auto_roll(ctx: Context<SetAutoRoll>, max_premium_e6: u64) -> Result<()> {
        instructions::users::handle_set_auto_roll(ctx, max_premium_e6)
    }

    // ---------- trading ----------

    pub fn place_order<'info>(ctx: Context<'info, PlaceOrder<'info>>, args: OrderArgs) -> Result<()> {
        instructions::trade::handle_place_order(ctx, args)
    }

    pub fn place_orders<'info>(ctx: Context<'info, PlaceOrder<'info>>, orders: Vec<OrderArgs>) -> Result<()> {
        instructions::trade::handle_place_orders(ctx, orders)
    }

    /// v0.5: like place_orders, with a time in force for the whole batch (see trade.rs).
    pub fn place_orders_with_expiry<'info>(ctx: Context<'info, PlaceOrder<'info>>, orders: Vec<OrderArgs>, expires_at: i64) -> Result<()> {
        instructions::trade::handle_place_orders_with_expiry(ctx, orders, expires_at)
    }

    /// v0.5, permissionless: cancel expired orders whose owners are passed in remaining_accounts.
    pub fn prune_expired<'info>(ctx: Context<'info, PruneExpired<'info>>) -> Result<()> {
        instructions::trade::handle_prune_expired(ctx)
    }

    pub fn cancel_order(ctx: Context<CancelOrder>, order_id: u64, client_order_id: u64) -> Result<()> {
        instructions::trade::handle_cancel_order(ctx, order_id, client_order_id)
    }

    pub fn cancel_all(ctx: Context<CancelOrder>) -> Result<()> {
        instructions::trade::handle_cancel_all(ctx)
    }

    /// Atomic perp + protection in one instruction and one margin check.
    pub fn place_protected<'info>(
        ctx: Context<'info, PlaceProtected<'info>>,
        perp: OrderArgs,
        outcome: OrderArgs,
    ) -> Result<()> {
        instructions::trade::handle_place_protected(ctx, perp, outcome)
    }

    /// As place_protected, both orders refused if the transaction lands at or after `expires_at` (the protection is
    /// still fill-or-kill).
    pub fn place_protected_with_expiry<'info>(
        ctx: Context<'info, PlaceProtected<'info>>,
        perp: OrderArgs,
        outcome: OrderArgs,
        expires_at: i64,
    ) -> Result<()> {
        instructions::trade::handle_place_protected_with_expiry(ctx, perp, outcome, expires_at)
    }

    // ---------- perp cranks ----------

    pub fn crank_funding<'info>(ctx: Context<'info, CrankFunding<'info>>) -> Result<()> {
        instructions::perp::handle_crank_funding(ctx)
    }

    pub fn liquidate<'info>(ctx: Context<'info, Liquidate<'info>>, max_lots: u64) -> Result<()> {
        instructions::perp::handle_liquidate(ctx, max_lots)
    }

    /// Permissionless bad-debt waterfall for a flat, cash-short account.
    pub fn resolve_bankruptcy(ctx: Context<ResolveBankruptcy>) -> Result<()> {
        instructions::perp::handle_resolve_bankruptcy(ctx)
    }

    /// Permissionless: cancel the resting orders (on one market) of an account that fails the
    /// initial check with its orders counted.
    pub fn cancel_unbacked<'info>(ctx: Context<'info, CancelUnbacked<'info>>) -> Result<()> {
        instructions::perp::handle_cancel_unbacked(ctx)
    }

    // ---------- outcomes ----------

    /// Permissionless: settle from the asset's oracle with the first push whose publish_time >= T (from its ring).
    pub fn settle_outcome(ctx: Context<SettleOutcome>) -> Result<()> {
        instructions::outcome::handle_settle_outcome(ctx)
    }

    /// Permissionless crank: pay out a settled leg.
    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        instructions::outcome::handle_claim(ctx)
    }

    /// Keeper: roll expiring protection for opted-in legs (within the user's max premium).
    pub fn roll_protection<'info>(ctx: Context<'info, RollProtection<'info>>, args: RollArgs) -> Result<()> {
        instructions::roll::handle_roll_protection(ctx, args)
    }

    // ---------- push oracle (CoinGecko prices written by the oracle authority) ----------

    /// Admin: create an asset's PriceOracle PDA with its first price.
    pub fn init_oracle(ctx: Context<InitOracle>, asset: u8, price_e6: u64, publish_time: i64) -> Result<()> {
        instructions::oracle::handle_init_oracle(ctx, asset, price_e6, publish_time)
    }

    /// Admin: the oracle authority, the per-push jump cap and the allowed clock skew.
    pub fn set_oracle_params(ctx: Context<SetOracleParams>, authority: Pubkey, max_jump_bps: u16, max_future_skew_sec: u16) -> Result<()> {
        instructions::oracle::handle_set_oracle_params(ctx, authority, max_jump_bps, max_future_skew_sec)
    }

    /// Oracle authority: push a price (guards: monotonic time, not in the future, positive, bounded jump).
    pub fn push_price(ctx: Context<PushPrice>, asset: u8, price_e6: u64, publish_time: i64) -> Result<()> {
        instructions::oracle::handle_push_price(ctx, asset, price_e6, publish_time)
    }
}
