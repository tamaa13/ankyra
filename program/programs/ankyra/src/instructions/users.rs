//! Sub-accounts, mock-USDC faucet (devnet), deposit, withdraw, auto-roll opt-in.
use crate::{constants::*, engine::{ctx::MarginCtx, risk::require_initial}, error::AnkyraError, events::*, instructions::trade::settle_funding, state::*};
use anchor_lang::prelude::*;
#[cfg(feature = "devnet")]
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{mint_to, MintTo},
};
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

#[derive(Accounts)]
#[instruction(sub_id: u16)]
pub struct InitUser<'info> {
    pub owner: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init,
        payer = payer,
        space = 8 + core::mem::size_of::<UserAccount>(),
        seeds = [USER_SEED, owner.key().as_ref(), &sub_id.to_le_bytes()],
        bump
    )]
    pub user: AccountLoader<'info, UserAccount>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_user(ctx: Context<InitUser>, sub_id: u16) -> Result<()> {
    let mut u = ctx.accounts.user.load_init()?;
    u.owner = ctx.accounts.owner.key();
    u.sub_id = sub_id;
    u.bump = ctx.bumps.user;
    Ok(())
}

#[cfg(feature = "devnet")]
#[derive(Accounts)]
pub struct Faucet<'info> {
    pub owner: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, seeds = [USDC_MINT_SEED], bump)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(init_if_needed, payer = payer, associated_token::mint = usdc_mint, associated_token::authority = owner)]
    pub owner_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// DEVNET ONLY: mint mock USDC to the owner's ATA (≤ 10_000 USDC per call).
#[cfg(feature = "devnet")]
pub fn handle_faucet(ctx: Context<Faucet>, amount_e6: u64) -> Result<()> {
    require!(amount_e6 > 0 && amount_e6 <= FAUCET_MAX_E6, AnkyraError::FaucetLimit);
    let bump = ctx.accounts.config.load()?.bump;
    let seeds: &[&[u8]] = &[CONFIG_SEED, &[bump]];
    mint_to(
        CpiContext::new_with_signer(
            token::ID,
            MintTo {
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.owner_usdc.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ),
        amount_e6,
    )
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut, token::mint = config.load()?.usdc_mint, token::authority = owner)]
    pub owner_usdc: Account<'info, TokenAccount>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_deposit(ctx: Context<Deposit>, amount_e6: u64) -> Result<()> {
    require!(amount_e6 > 0 && amount_e6 <= i64::MAX as u64 / 4, AnkyraError::BadQty);
    token::transfer(
        CpiContext::new(
            token::ID,
            Transfer {
                from: ctx.accounts.owner_usdc.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        amount_e6,
    )?;
    let mut u = ctx.accounts.user.load_mut()?;
    u.collateral_e6 = u.collateral_e6.checked_add(amount_e6 as i64).ok_or(AnkyraError::MathOverflow)?;
    u.total_deposited_e6 = u.total_deposited_e6.saturating_add(amount_e6);
    emit!(Deposited { user: ctx.accounts.user.key(), amount_e6, collateral_e6: u.collateral_e6 });
    Ok(())
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: AccountLoader<'info, Config>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    #[account(mut, token::mint = config.load()?.usdc_mint)]
    pub owner_usdc: Account<'info, TokenAccount>,
    #[account(mut, seeds = [VAULT_SEED], bump)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    // remaining_accounts: margin context (oracles + Markets of every position)
}

pub fn handle_withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount_e6: u64) -> Result<()> {
    require!(amount_e6 > 0 && amount_e6 <= i64::MAX as u64 / 4, AnkyraError::BadQty);
    let clock_now = Clock::get()?.unix_timestamp;
    let bump = {
        let cfg = ctx.accounts.config.load()?;
        let mut mctx = MarginCtx::default();
        mctx.load_remaining(ctx.remaining_accounts, &cfg, clock_now, &[])?;
        let mut u = ctx.accounts.user.load_mut()?;
        for a in 0..MAX_ASSETS {
            if u.perps[a].base_lots != 0 {
                let mp = mctx.market(&cfg.assets[a].perp_market).ok_or(AnkyraError::MissingMarginAccount)?;
                settle_funding(&mut u, a, mp.cum_funding, mp.cum_loss_long, mp.cum_loss_short);
            }
        }
        u.collateral_e6 -= amount_e6 as i64;
        require_initial(&u, &cfg, &mctx)?;
        u.total_withdrawn_e6 = u.total_withdrawn_e6.saturating_add(amount_e6);
        emit!(Withdrawn { user: ctx.accounts.user.key(), amount_e6, collateral_e6: u.collateral_e6 });
        cfg.bump
    };
    let seeds: &[&[u8]] = &[CONFIG_SEED, &[bump]];
    token::transfer(
        CpiContext::new_with_signer(
            token::ID,
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.owner_usdc.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ),
        amount_e6,
    )
}

#[derive(Accounts)]
pub struct SetAutoRoll<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ AnkyraError::Unauthorized)]
    pub user: AccountLoader<'info, UserAccount>,
    /// The outcome market of the leg to auto-roll.
    pub market: AccountLoader<'info, Market>,
}

/// Opt a held protection leg in (max net premium per roll, micro-USDC) or out (0).
pub fn handle_set_auto_roll(ctx: Context<SetAutoRoll>, max_premium_e6: u64) -> Result<()> {
    let mk = ctx.accounts.market.key();
    let mut u = ctx.accounts.user.load_mut()?;
    let leg = u.legs.iter_mut().find(|l| l.market == mk && l.qty != 0).ok_or(AnkyraError::RollNotAllowed)?;
    leg.roll_max_premium_e6 = max_premium_e6;
    Ok(())
}
