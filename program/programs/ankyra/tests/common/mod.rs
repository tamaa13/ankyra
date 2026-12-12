//! LiteSVM harness for end-to-end tests: real program .so, SPL token, and the push oracle: each asset's
//! PriceOracle PDA written directly per test (set_price records a push in it, as push_price would, without the guards;
//! tests/oracle.rs exercises push_price and its guards through the real instruction).
#![allow(dead_code)]

use {
    ankyra::{args::*, state::*},
    anchor_lang::{
        prelude::Pubkey, solana_program::instruction::{AccountMeta, Instruction}, AnchorDeserialize, Discriminator,
        InstructionData, ToAccountMetas,
    },
    base64::Engine,
    litesvm::{
        types::{FailedTransactionMetadata, TransactionMetadata},
        LiteSVM,
    },
    solana_account::Account,
    solana_clock::Clock,
    solana_compute_budget_interface::ComputeBudgetInstruction,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
    std::str::FromStr,
};

pub const SYSTEM: Pubkey = anchor_lang::solana_program::system_program::ID;
pub fn token_program() -> Pubkey {
    anchor_spl::token::ID
}
pub fn ata_program() -> Pubkey {
    anchor_spl::associated_token::ID
}
/// A foreign owner for "not our account" tests: any program other than this one.
pub fn foreign_owner() -> Pubkey {
    Pubkey::new_from_array([7u8; 32])
}
pub fn oracle_pda(asset: u8) -> Pubkey {
    pda(&[b"oracle", &[asset]])
}

pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &ankyra::ID).0
}
pub fn config_pda() -> Pubkey {
    pda(&[b"config"])
}
pub fn mint_pda() -> Pubkey {
    pda(&[b"usdc_mint"])
}
pub fn vault_pda() -> Pubkey {
    pda(&[b"vault"])
}
pub fn insurance_pda() -> Pubkey {
    pda(&[b"insurance"])
}
pub fn user_pda(owner: &Pubkey, sub: u16) -> Pubkey {
    pda(&[b"user", owner.as_ref(), &sub.to_le_bytes()])
}
pub fn market_pda(asset: u8, side: u8, strike: u64, expiry: i64) -> Pubkey {
    pda(&[b"market", &[asset], &[side], &strike.to_le_bytes(), &expiry.to_le_bytes()])
}
pub fn ata(owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[owner.as_ref(), token_program().as_ref(), mint_pda().as_ref()], &ata_program()).0
}

pub fn err_code(e: ankyra::error::AnkyraError) -> u32 {
    e as u32 + anchor_lang::error::ERROR_CODE_OFFSET
}

pub struct Fixture {
    pub key: Pubkey,
    pub data: Vec<u8>,
    pub lamports: u64,
}

pub fn load_fixture(name: &str) -> Fixture {
    let path = format!("{}/tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    Fixture {
        key: Pubkey::from_str(v["pubkey"].as_str().unwrap()).unwrap(),
        data: base64::engine::general_purpose::STANDARD.decode(v["data_base64"].as_str().unwrap()).unwrap(),
        lamports: v["lamports"].as_u64().unwrap(),
    }
}

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub keeper: Keypair,
    /// Fee payer / relayer (separate from every owner).
    pub payer: Keypair,
    pub sol_oracle: Pubkey,
    pub btc_oracle: Pubkey,
    sol_fixture: Vec<u8>,
    btc_fixture: Vec<u8>,
    pub now: i64,
    pub last_logs: Vec<String>,
    pub last_cu: u64,
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/ankyra.so"));
        svm.add_program(ankyra::ID, bytes).unwrap();
        let admin = Keypair::new();
        let keeper = Keypair::new();
        let payer = Keypair::new();
        for k in [&admin, &keeper, &payer] {
            svm.airdrop(&k.pubkey(), 100_000_000_000).unwrap();
        }
        let mut e = Env {
            svm,
            admin,
            keeper,
            payer,
            sol_oracle: oracle_pda(0),
            btc_oracle: oracle_pda(1),
            sol_fixture: vec![],
            btc_fixture: vec![],
            now: 1_796_300_000,
            last_logs: vec![],
            last_cu: 0,
        };
        e.set_time(e.now);
        e.set_price(0, 7_200_000_000, e.now); // $72.00 (expo -8)
        e.set_price(1, 60_000_000_000_000 / 10, e.now); // $60,000
        e
    }

    pub fn set_time(&mut self, t: i64) {
        self.now = t;
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = t;
        c.slot += 1;
        self.svm.set_sysvar(&c);
    }

    /// Record a price (raw, 8 decimals, as the tests write it) at publish_time in asset 0's (SOL) or 1's (BTC)
    /// PriceOracle, as one push: the latest fields and the ring. No guards (push_price has them; tests/oracle.rs).
    pub fn set_price(&mut self, asset: u8, raw_e8: i64, publish_time: i64) {
        let key = oracle_pda(asset);
        let price_e6 = (raw_e8 / 100) as u64;
        let mut o: PriceOracle = match self.svm.get_account(&key) {
            Some(a) if a.owner == ankyra::ID && a.data.len() >= 8 + std::mem::size_of::<PriceOracle>() => {
                *bytemuck::from_bytes::<PriceOracle>(&a.data[8..8 + std::mem::size_of::<PriceOracle>()])
            }
            _ => {
                let mut z: PriceOracle = bytemuck::Zeroable::zeroed();
                z.asset = asset;
                z.bump = Pubkey::find_program_address(&[b"oracle", &[asset]], &ankyra::ID).1;
                z
            }
        };
        let slot = self.svm.get_sysvar::<Clock>().slot;
        o.record(price_e6, publish_time, slot, self.admin.pubkey());
        self.write_oracle(asset, &o);
    }

    /// Write an asset's PriceOracle account as given.
    pub fn write_oracle(&mut self, asset: u8, o: &PriceOracle) {
        let mut data = PriceOracle::DISCRIMINATOR.to_vec();
        data.extend_from_slice(bytemuck::bytes_of(o));
        self.svm
            .set_account(oracle_pda(asset), Account { lamports: 10_000_000, data, owner: ankyra::ID, executable: false, rent_epoch: 0 })
            .unwrap();
    }

    pub fn oracle(&self, asset: u8) -> PriceOracle {
        let a = self.svm.get_account(&oracle_pda(asset)).unwrap();
        *bytemuck::from_bytes::<PriceOracle>(&a.data[8..8 + std::mem::size_of::<PriceOracle>()])
    }

    pub fn push_price_ix(&self, authority: &Pubkey, asset: u8, price_e6: u64, publish_time: i64) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::PushPrice { asset, price_e6, publish_time }.data(),
            ankyra::accounts::PushPrice { authority: *authority, config: config_pda(), oracle: oracle_pda(asset) }.to_account_metas(None),
        )
    }

    pub fn set_oracle_params_ix(&self, admin: &Pubkey, authority: Pubkey, max_jump_bps: u16, skew: u16) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::SetOracleParams { authority, max_jump_bps, max_future_skew_sec: skew }.data(),
            ankyra::accounts::SetOracleParams { admin: *admin, config: config_pda() }.to_account_metas(None),
        )
    }

    pub fn set_asset_ix(&self, asset: u8, lots: u64, tick: u64, sigma: u32) -> Instruction {
        let (oracle, feed, range, buf, age) = if asset == 0 { (self.sol_oracle, ankyra::SOL_SOURCE_LABEL, 750, 250, 90) } else { (self.btc_oracle, ankyra::BTC_SOURCE_LABEL, 375, 125, 120) };
        let params = AssetParams {
            oracle, feed_id: feed, lots_per_unit: lots, tick_e6: tick, sigma_bps: sigma, range_bps: range, buffer_bps: buf, floor_bps: buf,
            haircut_bps: 1000, strike_eps_bps: 5, max_oracle_age_sec: age, funding_cap_ppm: 500, grid_n: 13,
        };
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::SetAsset { asset_id: asset, params }.data(),
            ankyra::accounts::SetAsset { admin: self.admin.pubkey(), config: config_pda(), oracle }.to_account_metas(None),
        )
    }

    #[allow(clippy::result_large_err)] // LiteSVM's own error type, returned as it is
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let mut all = vec![ComputeBudgetInstruction::set_compute_unit_limit(1_400_000)];
        all.extend_from_slice(ixs);
        let fee_payer = signers[0].pubkey();
        let msg = Message::new_with_blockhash(&all, Some(&fee_payer), &self.svm.latest_blockhash());
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
        let r = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        match &r {
            Ok(m) => {
                self.last_logs = m.logs.clone();
                self.last_cu = m.compute_units_consumed;
            }
            Err(f) => self.last_logs = f.meta.logs.clone(),
        }
        r
    }

    pub fn ok(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TransactionMetadata {
        match self.send(ixs, signers) {
            Ok(m) => m,
            Err(f) => panic!("tx failed: {:?}\n{}", f.err, f.meta.logs.join("\n")),
        }
    }

    /// Expect failure with a specific Anchor error.
    pub fn fails_with(&mut self, ixs: &[Instruction], signers: &[&Keypair], e: ankyra::error::AnkyraError) {
        match self.send(ixs, signers) {
            Ok(m) => panic!("expected {:?}, tx succeeded\n{}", e, m.logs.join("\n")),
            Err(f) => {
                let s = format!("{:?}", f.err);
                let want = format!("Custom({})", err_code(e));
                assert!(s.contains(&want), "expected {:?} ({want}), got {s}\n{}", e, f.meta.logs.join("\n"));
            }
        }
    }

    // ---------- account readers ----------
    pub fn user(&self, key: &Pubkey) -> UserAccount {
        let a = self.svm.get_account(key).expect("user account");
        assert_eq!(&a.data[..8], UserAccount::DISCRIMINATOR);
        bytemuck::pod_read_unaligned::<UserAccount>(&a.data[8..8 + core::mem::size_of::<UserAccount>()])
    }
    pub fn market(&self, key: &Pubkey) -> Market {
        let a = self.svm.get_account(key).expect("market account");
        bytemuck::pod_read_unaligned::<Market>(&a.data[8..8 + core::mem::size_of::<Market>()])
    }
    pub fn config(&self) -> Config {
        let a = self.svm.get_account(&config_pda()).unwrap();
        bytemuck::pod_read_unaligned::<Config>(&a.data[8..8 + core::mem::size_of::<Config>()])
    }
    pub fn token_balance(&self, key: &Pubkey) -> u64 {
        let a = self.svm.get_account(key).unwrap();
        u64::from_le_bytes(a.data[64..72].try_into().unwrap())
    }

    /// Decode Anchor events of type T from the last transaction's logs.
    pub fn events<T: AnchorDeserialize + Discriminator>(&self) -> Vec<T> {
        self.last_logs
            .iter()
            .filter_map(|l| l.strip_prefix("Program data: "))
            .filter_map(|b| base64::engine::general_purpose::STANDARD.decode(b).ok())
            .filter(|d| d.len() >= 8 && &d[..8] == T::DISCRIMINATOR)
            .filter_map(|d| T::try_from_slice(&d[8..]).ok())
            .collect()
    }

    // ---------- setup ----------
    pub fn init_protocol(&mut self) {
        let ix = Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::InitConfig { args: InitConfigArgs { keeper: self.keeper.pubkey(), taker_fee_bps: 5, liq_fee_bps: 100 } }.data(),
            ankyra::accounts::InitConfig {
                admin: self.admin.pubkey(),
                payer: self.payer.pubkey(),
                config: config_pda(),
                usdc_mint: mint_pda(),
                vault: vault_pda(),
                insurance: insurance_pda(),
                token_program: token_program(),
                system_program: SYSTEM,
            }
            .to_account_metas(None),
        );
        let (p, a) = (self.payer.insecure_clone(), self.admin.insecure_clone());
        self.ok(&[ix], &[&p, &a]);
        for (asset, oracle, feed, lots, tick, sigma, range, buf, age) in [
            (0u8, self.sol_oracle, ankyra::SOL_SOURCE_LABEL, 1_000u64, 1_000u64, 6000u32, 750u32, 250u32, 90u32),
            (1u8, self.btc_oracle, ankyra::BTC_SOURCE_LABEL, 10_000, 100_000, 4000, 375, 125, 120),
        ] {
            let params = AssetParams {
                oracle,
                feed_id: feed,
                lots_per_unit: lots,
                tick_e6: tick,
                sigma_bps: sigma,
                range_bps: range,
                buffer_bps: buf,
                floor_bps: buf,
                haircut_bps: 1000,
                strike_eps_bps: 5,
                max_oracle_age_sec: age,
                funding_cap_ppm: 500,
                grid_n: 13,
            };
            let ix = Instruction::new_with_bytes(
                ankyra::ID,
                &ankyra::instruction::SetAsset { asset_id: asset, params }.data(),
                ankyra::accounts::SetAsset { admin: self.admin.pubkey(), config: config_pda(), oracle }.to_account_metas(None),
            );
            self.ok(&[ix], &[&a]);
            self.init_market(asset, 0, 0, 0, 0);
        }
    }

    pub fn init_market(&mut self, asset: u8, side: u8, strike: u64, expiry: i64, series: u8) -> Pubkey {
        let key = market_pda(asset, side, strike, expiry);
        let ix = Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::InitMarket { args: InitMarketArgs { asset, side, strike_e6: strike, expiry_ts: expiry, series, sigma_override_bps: 0 } }.data(),
            ankyra::accounts::InitMarket { keeper: self.keeper.pubkey(), payer: self.payer.pubkey(), config: config_pda(), market: key, system_program: SYSTEM }
                .to_account_metas(None),
        );
        let (p, k) = (self.payer.insecure_clone(), self.keeper.insecure_clone());
        self.ok(&[ix], &[&p, &k]);
        key
    }

    /// New owner with sub-account 0, faucet + deposit `deposit_e6`.
    pub fn new_user(&mut self, deposit_e6: u64) -> (Keypair, Pubkey) {
        let owner = Keypair::new();
        let user = user_pda(&owner.pubkey(), 0);
        let p = self.payer.insecure_clone();
        let init = Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::InitUser { sub_id: 0 }.data(),
            ankyra::accounts::InitUser { owner: owner.pubkey(), payer: p.pubkey(), user, system_program: SYSTEM }.to_account_metas(None),
        );
        let n_faucet = (deposit_e6.div_ceil(10_000_000_000)).max(1);
        let faucet = Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::Faucet { amount_e6: 10_000_000_000 }.data(),
            ankyra::accounts::Faucet {
                owner: owner.pubkey(),
                payer: p.pubkey(),
                config: config_pda(),
                usdc_mint: mint_pda(),
                owner_usdc: ata(&owner.pubkey()),
                token_program: token_program(),
                associated_token_program: ata_program(),
                system_program: SYSTEM,
            }
            .to_account_metas(None),
        );
        // payer signs first (fee payer); the owner holds 0 SOL
        self.ok(&[init, faucet.clone()], &[&p, &owner]);
        for _ in 1..n_faucet {
            self.ok(std::slice::from_ref(&faucet), &[&p, &owner]);
        }
        if deposit_e6 > 0 {
            let d = self.deposit_ix(&owner, deposit_e6);
            self.ok(&[d], &[&p, &owner]);
        }
        (owner, user)
    }

    pub fn deposit_ix(&self, owner: &Keypair, amount_e6: u64) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::Deposit { amount_e6 }.data(),
            ankyra::accounts::Deposit {
                owner: owner.pubkey(),
                config: config_pda(),
                user: user_pda(&owner.pubkey(), 0),
                owner_usdc: ata(&owner.pubkey()),
                vault: vault_pda(),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn withdraw_ix(&self, owner: &Keypair, amount_e6: u64, remaining: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::Withdraw {
            owner: owner.pubkey(),
            config: config_pda(),
            user: user_pda(&owner.pubkey(), 0),
            owner_usdc: ata(&owner.pubkey()),
            vault: vault_pda(),
            token_program: token_program(),
        }
        .to_account_metas(None);
        metas.extend(remaining.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::Withdraw { amount_e6 }.data(), metas)
    }

    /// place_order; `ctx` = read-only margin context (markets/oracles), `makers` = writable UserAccounts.
    pub fn order_ix(&self, owner: &Keypair, market: Pubkey, args: OrderArgs, ctx: &[Pubkey], makers: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PlaceOrder { owner: owner.pubkey(), config: config_pda(), user: user_pda(&owner.pubkey(), 0), market }
            .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        metas.extend(makers.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PlaceOrder { args }.data(), metas)
    }

    pub fn orders_ix(&self, owner: &Keypair, market: Pubkey, orders: Vec<OrderArgs>, ctx: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PlaceOrder { owner: owner.pubkey(), config: config_pda(), user: user_pda(&owner.pubkey(), 0), market }
            .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PlaceOrders { orders }.data(), metas)
    }

    /// v0.5: place_orders_with_expiry (makers passed writable, like order_ix).
    pub fn orders_exp_ix(&self, owner: &Keypair, market: Pubkey, orders: Vec<OrderArgs>, expires_at: i64, ctx: &[Pubkey], makers: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PlaceOrder { owner: owner.pubkey(), config: config_pda(), user: user_pda(&owner.pubkey(), 0), market }
            .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        metas.extend(makers.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PlaceOrdersWithExpiry { orders, expires_at }.data(), metas)
    }

    /// v0.5: permissionless prune of expired orders whose owners are passed.
    pub fn prune_ix(&self, market: Pubkey, owners: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PruneExpired { market }.to_account_metas(None);
        metas.extend(owners.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PruneExpired {}.data(), metas)
    }

    pub fn cancel_all_ix(&self, owner: &Keypair, market: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::CancelAll {}.data(),
            ankyra::accounts::CancelOrder { owner: owner.pubkey(), user: user_pda(&owner.pubkey(), 0), market }.to_account_metas(None),
        )
    }

    pub fn protected_ix(&self, owner: &Keypair, perp: Pubkey, outcome: Pubkey, p: OrderArgs, o: OrderArgs, ctx: &[Pubkey], makers: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PlaceProtected {
            owner: owner.pubkey(),
            config: config_pda(),
            user: user_pda(&owner.pubkey(), 0),
            perp_market: perp,
            outcome_market: outcome,
        }
        .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        metas.extend(makers.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PlaceProtected { perp: p, outcome: o }.data(), metas)
    }

    /// place_protected_with_expiry: the same accounts as place_protected, plus expires_at.
    pub fn protected_expiry_ix(&self, owner: &Keypair, perp: Pubkey, outcome: Pubkey, p: OrderArgs, o: OrderArgs, expires_at: i64, ctx: &[Pubkey], makers: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::PlaceProtected {
            owner: owner.pubkey(),
            config: config_pda(),
            user: user_pda(&owner.pubkey(), 0),
            perp_market: perp,
            outcome_market: outcome,
        }
        .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        metas.extend(makers.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::PlaceProtectedWithExpiry { perp: p, outcome: o, expires_at }.data(), metas)
    }

    pub fn settle_ix(&self, market: Pubkey, oracle: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::SettleOutcome {}.data(),
            ankyra::accounts::SettleOutcome { config: config_pda(), market, oracle }.to_account_metas(None),
        )
    }

    pub fn claim_ix(&self, market: Pubkey, user: Pubkey) -> Instruction {
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::Claim {}.data(), ankyra::accounts::Claim { market, user }.to_account_metas(None))
    }

    pub fn funding_ix(&self, market: Pubkey, oracle: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::CrankFunding {}.data(),
            ankyra::accounts::CrankFunding { config: config_pda(), market, oracle }.to_account_metas(None),
        )
    }

    pub fn liquidate_ix(&self, liq_owner: &Keypair, target: Pubkey, perp: Pubkey, max_lots: u64, ctx: &[Pubkey]) -> Instruction {
        self.liquidate_ix_w(liq_owner, target, perp, max_lots, ctx, &[])
    }

    /// liquidate with extra WRITABLE accounts (the other perp market when the target rests orders there).
    pub fn liquidate_ix_w(&self, liq_owner: &Keypair, target: Pubkey, perp: Pubkey, max_lots: u64, ctx: &[Pubkey], writable: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::Liquidate {
            liquidator_owner: liq_owner.pubkey(),
            config: config_pda(),
            liquidator: user_pda(&liq_owner.pubkey(), 0),
            target,
            perp_market: perp,
        }
        .to_account_metas(None);
        metas.extend(writable.iter().map(|k| AccountMeta::new(*k, false)));
        metas.extend(ctx.iter().filter(|k| !writable.contains(k)).map(|k| AccountMeta::new_readonly(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::Liquidate { max_lots }.data(), metas)
    }

    pub fn resolve_ix(&self, target: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::ResolveBankruptcy {}.data(),
            ankyra::accounts::ResolveBankruptcy {
                config: config_pda(),
                target,
                sol_perp_market: market_pda(0, 0, 0, 0),
                btc_perp_market: market_pda(1, 0, 0, 0),
                vault: vault_pda(),
                insurance: insurance_pda(),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn cancel_unbacked_ix(&self, target: Pubkey, market: Pubkey, ctx: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::CancelUnbacked { config: config_pda(), target, market }.to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::CancelUnbacked {}.data(), metas)
    }

    /// Stricter solvency (SECURITY.md R5): what positive balances could withdraw at these prices
    /// (e6 per asset) must not exceed the vault. Negative balances are NOT netted against them.
    pub fn check_no_shortfall(&self, users: &[Pubkey], markets: &[Pubkey], px_e6: [u64; 2]) -> i128 {
        let cfg = self.config();
        let pms: Vec<Market> = (0..2).map(|a| self.market(&cfg.assets[a].perp_market)).collect();
        let mut positive: i128 = 0;
        for u in users {
            let a = self.user(u);
            let mut v = a.collateral_e6 as i128;
            for (i, p) in a.perps.iter().enumerate() {
                v += (p.base_lots as i128 * px_e6[i] as i128).div_euclid(cfg.assets[i].lots_per_unit as i128) + p.quote_e6 as i128;
                v -= (p.base_lots as i128 * (pms[i].cum_funding as i128 - p.funding_snapshot as i128)) / 1_000_000;
                v -= ankyra::engine::risk::loss_owed_e12(&a, i, pms[i].cum_loss_long, pms[i].cum_loss_short) / 1_000_000;
            }
            positive += v.max(0);
        }
        for m in markets {
            let mk = self.market(m);
            positive += (mk.escrow_e6 + mk.fees_e6) as i128;
        }
        let vault = self.token_balance(&vault_pda()) as i128;
        assert!(positive <= vault + users.len() as i128, "HIDDEN SHORTFALL: positive claims {positive} > vault {vault}");
        vault - positive
    }


    pub fn close_market_ix(&self, keeper: &Keypair, market: Pubkey, rent_receiver: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::CloseMarket {}.data(),
            ankyra::accounts::CloseMarket { keeper: keeper.pubkey(), config: config_pda(), market, rent_receiver }.to_account_metas(None),
        )
    }

    pub fn auto_roll_ix(&self, owner: &Keypair, market: Pubkey, max_premium_e6: u64) -> Instruction {
        Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::SetAutoRoll { max_premium_e6 }.data(),
            ankyra::accounts::SetAutoRoll { owner: owner.pubkey(), user: user_pda(&owner.pubkey(), 0), market }.to_account_metas(None),
        )
    }

    pub fn roll_ix(&self, keeper: &Keypair, user: Pubkey, old: Pubkey, new: Pubkey, args: RollArgs, ctx: &[Pubkey], makers: &[Pubkey]) -> Instruction {
        let mut metas = ankyra::accounts::RollProtection { keeper: keeper.pubkey(), config: config_pda(), user, old_market: old, new_market: new }
            .to_account_metas(None);
        metas.extend(ctx.iter().map(|k| AccountMeta::new_readonly(*k, false)));
        metas.extend(makers.iter().map(|k| AccountMeta::new(*k, false)));
        Instruction::new_with_bytes(ankyra::ID, &ankyra::instruction::RollProtection { args }.data(), metas)
    }

    pub fn fund_insurance(&mut self, funder: &Keypair, amount_e6: u64) {
        let ix = Instruction::new_with_bytes(
            ankyra::ID,
            &ankyra::instruction::FundInsurance { amount_e6 }.data(),
            ankyra::accounts::FundInsurance {
                funder: funder.pubkey(),
                config: config_pda(),
                funder_usdc: ata(&funder.pubkey()),
                insurance: insurance_pda(),
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        let p = self.payer.insecure_clone();
        self.ok(&[ix], &[&p, funder]);
    }

    /// Conservation check: the vault holds at least everything owed, with only rounding dust over.
    /// owed = Σ collateral + Σ perp quote (Σ base = 0, so Σ uPnL = Σ quote exactly)
    ///      - Σ unsettled funding + Σ escrow + Σ fees. Computed exactly in 1e-12 USDC.
    pub fn check_conservation(&self, users: &[Pubkey], markets: &[Pubkey]) -> i128 {
        let cfg = self.config();
        let pms: Vec<Market> = (0..2).map(|a| self.market(&cfg.assets[a].perp_market)).collect();
        let cums: Vec<i64> = pms.iter().map(|m| m.cum_funding).collect();
        let mut owed_pico: i128 = 0;
        let mut base_sum = [0i128; 2];
        for u in users {
            let a = self.user(u);
            owed_pico += a.collateral_e6 as i128 * 1_000_000;
            for (i, p) in a.perps.iter().enumerate() {
                owed_pico += p.quote_e6 as i128 * 1_000_000;
                owed_pico -= p.base_lots as i128 * (cums[i] as i128 - p.funding_snapshot as i128);
                // unsettled socialized loss is owed BY the account (a receivable of the vault)
                owed_pico -= ankyra::engine::risk::loss_owed_e12(&a, i, pms[i].cum_loss_long, pms[i].cum_loss_short);
                base_sum[i] += p.base_lots as i128;
            }
        }
        for m in markets {
            let mk = self.market(m);
            owed_pico += (mk.escrow_e6 as i128 + mk.fees_e6 as i128) * 1_000_000;
        }
        assert_eq!(base_sum, [0, 0], "perp positions must net to zero");
        let vault_pico = self.token_balance(&vault_pda()) as i128 * 1_000_000;
        let dust = vault_pico - owed_pico;
        assert!(dust >= 0, "VALUE CREATED: vault {vault_pico} < owed {owed_pico} (pico-USDC)");
        dust
    }
}

pub fn order(side: u8, price_ticks: u64, qty_lots: u64, order_type: u8) -> OrderArgs {
    OrderArgs { side, price_ticks, qty_lots, order_type, client_order_id: 0, reduce_only: false }
}
