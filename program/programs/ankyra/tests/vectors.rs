//! Cross-check against @ankyra/shared reference vectors (the bots' f64 implementation, exact CDF).
//! Source: bots/shared/vectors/ankyra-math.json in this repository, copied to
//! tests/fixtures/ankyra-math.json so these tests run without the bots' tree.
//! The program must match within its documented error and always be the more conservative side.
use ankyra::math::{
    fixed::{ln_q32, sigma_sqrt_tau_q32, Digital, E9},
    margin::{asset_risk, build_grid, strike_eps_ln, Leg, RiskParams},
};
use serde_json::Value;

fn e6(x: f64) -> u64 {
    (x * 1e6).round() as u64
}

fn vectors() -> Value {
    let p = format!("{}/tests/fixtures/ankyra-math.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn yes_value(spot: f64, strike: f64, sigma: f64, tau: u64, above: bool) -> f64 {
    let (s, k) = (e6(spot), e6(strike));
    let sst = if tau == 0 { 0 } else { sigma_sqrt_tau_q32((sigma * 1e4).round() as u32, tau) };
    let v = if sst == 0 {
        let pays = if above { s > k } else { s < k };
        if pays {
            E9
        } else {
            0
        }
    } else {
        let p = Digital::new(sst).p_above_e9(ln_q32(s) - ln_q32(k), s, k);
        if above {
            p
        } else {
            E9 - p
        }
    };
    v as f64 / 1e9
}

#[test]
fn fair_value_vectors() {
    let v = vectors();
    let cases = v["fairValue"].as_array().unwrap();
    let mut max_err = 0f64;
    for c in cases {
        let got = yes_value(
            c["spot"].as_f64().unwrap(),
            c["strike"].as_f64().unwrap(),
            c["sigma"].as_f64().unwrap(),
            c["tauSeconds"].as_u64().unwrap(),
            c["side"].as_str().unwrap() == "above",
        );
        let want = c["yes"].as_f64().unwrap();
        let err = (got - want).abs();
        max_err = max_err.max(err);
        assert!(err <= 1e-5, "fair value mismatch {c}: program {got} vs ts {want}");
    }
    println!("fairValue: {} cases, max |Δ| = {:.2e} (bound 1e-5)", cases.len(), max_err);
}

#[test]
fn margin_vectors() {
    let v = vectors();
    for c in v["margin"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let p = &c["params"];
        if p["scenarioMode"].as_str().unwrap() != "interval" {
            println!("skip (contrast case): {name}");
            continue;
        }
        let is_sol = c["asset"].as_str().unwrap() == "SOL";
        let lpu: u64 = if is_sol { 1_000 } else { 10_000 };
        let range_bps = (p["scenarioRange"].as_f64().unwrap() * 1e4).round() as u64;
        let n = p["scenarioCount"].as_u64().unwrap() as usize;
        let eps_bps = (p["strikeEps"].as_f64().unwrap() * 1e4).round() as u64;
        let (mult, ln) = build_grid(range_bps, n);
        let (up, dn) = strike_eps_ln(eps_bps);
        let params = RiskParams {
            grid_mult_e9: &mult[..n],
            grid_ln_q32: &ln[..n],
            strike_eps_bps: eps_bps,
            strike_eps_up_ln_q32: up,
            strike_eps_dn_ln_q32: dn,
            buffer_bps: (p["bufferFrac"].as_f64().unwrap() * 1e4).round() as u64,
            floor_bps: (p["floorFrac"].as_f64().unwrap() * 1e4).round() as u64,
            haircut_bps: (p["haircut"].as_f64().unwrap() * 1e4).round() as u64,
            lots_per_unit: lpu,
        };
        let spot = c["spot"].as_f64().unwrap();
        let pf = &c["portfolio"];
        let size = pf["perpSize"].as_f64().unwrap();
        let lots = (size * lpu as f64).round() as i64;
        let mut legs = vec![];
        let mut contracts = 0f64;
        for o in pf["outcomes"].as_array().unwrap() {
            let qty = (o["yes"].as_f64().unwrap() - o["no"].as_f64().unwrap()).round() as i64;
            contracts += qty.unsigned_abs() as f64;
            let k = e6(o["strike"].as_f64().unwrap());
            let tau = o["tauSeconds"].as_u64().unwrap();
            let cap = match o.get("top") {
                Some(t) if qty > 0 => e6(t["bestYesBid"].as_f64().unwrap()) * 1000,
                Some(t) => E9 - e6(t["bestYesAsk"].as_f64().unwrap()) * 1000,
                None => E9,
            };
            legs.push(Leg {
                qty,
                is_above: o["side"].as_str().unwrap() == "above",
                strike_e6: k,
                ln_k_q32: ln_q32(k),
                sst_q32: if tau == 0 { 0 } else { sigma_sqrt_tau_q32((o["sigma"].as_f64().unwrap() * 1e4).round() as u32, tau) },
                book_cap_e9: cap,
            });
        }
        let s0 = e6(spot);
        let r = asset_risk(s0, ln_q32(s0), lots, &legs, &params);
        let entry = pf["perpEntry"].as_f64().unwrap();
        let funding = pf.get("fundingOwed").and_then(|x| x.as_f64()).unwrap_or(0.0);
        let equity = pf["collateral"].as_f64().unwrap() + size * (spot - entry) - funding + r.legs_credit_e6 as f64 / 1e6;
        let ex = &c["expect"];
        let (want_e, want_im, want_mm) = (ex["equity"].as_f64().unwrap(), ex["initialMargin"].as_f64().unwrap(), ex["maintenanceMargin"].as_f64().unwrap());
        let im = r.im_e6 as f64 / 1e6;
        let mm = r.mm_e6 as f64 / 1e6;
        // tolerance: 2e-5 per contract (CDF table + widening) + a few micro-USDC of ceil/floor
        let tol = contracts * 2e-5 + 5e-6;
        println!("{name}: E {equity:.6} vs {want_e:.6} | IM {im:.6} vs {want_im:.6} | MM {mm:.6} vs {want_mm:.6}");
        assert!((equity - want_e).abs() <= tol + 1e-9, "{name}: equity");
        // the reference subtracts the 1e-5 widening from an EXACT value; the program subtracts it
        // from a table value. The guarantee is: never above the exact (unwidened) model equity.
        let haircut = p["haircut"].as_f64().unwrap();
        let exact_model_e = want_e + contracts * 1e-5 * (1.0 - haircut);
        assert!(equity <= exact_model_e + 1e-6, "{name}: program equity above the exact model value");
        assert!((im - want_im).abs() <= tol + 1e-6, "{name}: IM");
        assert!(im >= want_im - 1e-6, "{name}: program IM must be >= reference (conservative)");
        assert!((mm - want_mm).abs() <= tol + 1e-6, "{name}: MM");
        // maintenance: model-only credit (no book cap)
        let uncapped: Vec<Leg> = legs.iter().map(|l| Leg { book_cap_e9: E9, ..*l }).collect();
        let rm = asset_risk(s0, ln_q32(s0), lots, &uncapped, &params);
        let m_equity = pf["collateral"].as_f64().unwrap() + size * (spot - entry) - funding + rm.legs_credit_e6 as f64 / 1e6;
        let want_me = ex["maintenanceEquity"].as_f64().unwrap();
        println!("    maintenance E {m_equity:.6} vs {want_me:.6}");
        assert!((m_equity - want_me).abs() <= tol + 1e-9, "{name}: maintenance equity");
        assert!(m_equity <= want_me + contracts * 1e-5 * (1.0 - haircut) + 1e-6, "{name}: maintenance equity above exact model");
        assert_eq!(rm.mm_e6, r.mm_e6, "{name}: MM does not depend on the credit rule");
        let liq = m_equity < mm;
        assert_eq!(liq, ex["liquidatable"].as_bool().unwrap(), "{name}: liquidatable (maintenance equity < MM)");
    }
}
