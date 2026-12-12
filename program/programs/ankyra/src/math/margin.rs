//! Scenario-based portfolio margin for one underlying (DESIGN.md §4, §12).
//!
//! Components of an account on one asset: the perp, and each outcome leg (≤ MAX_LEGS).
//! Every component's value is monotone in the underlying price S (perp: linear; outcome:
//! digital, model value N(±d) or intrinsic at expiry). Scenario points are a symmetric
//! grid (SOL ±7.5%, BTC ±3.75%) plus K(1-δ), K(1+δ) for each leg strike inside the grid.
//! Points are sorted by price, and for every interval between adjacent points each
//! component contributes its WORSE endpoint:
//!     worst = min over intervals [P_i, P_i+1] of
//!             min(perp_i, perp_i+1) + (1-h) Σ_legs min(leg_i, leg_i+1)
//! Because each component is monotone, this is a lower bound on ΔE over the whole range
//! (no outcome struck between grid points can buy unearned credit). The strike points
//! keep the bound tight around each payoff step.
//!
//!   IM = buffer + max(worst_loss, floor)   (bps of perp notional)
//!   MM = ceil(IM / 2)
//! SOL: buffer 250, floor 250, range 750 → unprotected IM 10% (10x), min IM 5% (20x).
//! BTC: buffer 125, floor 125, range 375 → 20x / 40x.
//! Outcome legs are fully paid, so an asset with no perp has IM = 0.
//!
//! Rounding is always against the account: losses rounded down (more negative), credits
//! rounded down, model values widened by NCDF_ERR_E9 in the unfavourable direction.

use super::fixed::{ln_q32, Digital, E9, NCDF_ERR_E9};

pub const MAX_LEGS: usize = 8;
pub const MAX_GRID: usize = 25;
pub const MAX_STRIKE_PTS: usize = 2 * MAX_LEGS;
pub const BPS: u64 = 10_000;
/// Max contracts per leg (keeps every per-leg product inside i64).
pub const MAX_LEG_QTY: u64 = u32::MAX as u64;
/// Max |perp lots| per account per market (keeps scenario sums inside i128).
pub const MAX_PERP_LOTS: i64 = 1 << 36;

/// Risk parameters for one underlying (stored on the perp Market).
#[derive(Clone, Copy)]
pub struct RiskParams<'a> {
    /// Price multipliers in 1e9 units, ascending, odd count, middle = 1e9.
    pub grid_mult_e9: &'a [u64],
    /// ln(multiplier) in Q32, same order.
    pub grid_ln_q32: &'a [i64],
    /// Strike-adjacent offset δ in bps, with ln(1+δ) and ln(1-δ) in Q32.
    pub strike_eps_bps: u64,
    pub strike_eps_up_ln_q32: i64,
    pub strike_eps_dn_ln_q32: i64,
    pub buffer_bps: u64,
    pub floor_bps: u64,
    pub haircut_bps: u64,
    /// Base lots per whole unit (1000 → 1 lot = 0.001 SOL).
    pub lots_per_unit: u64,
}

/// One outcome position on this underlying.
/// Market "above K": YES pays 1 USDC iff S_T > K. Market "below K": YES iff S_T < K.
/// At S_T == K both YES pay 0 (both NO pay 1).
#[derive(Clone, Copy, Default, Debug)]
pub struct Leg {
    /// Contracts held: > 0 YES, < 0 NO. |qty| <= MAX_LEG_QTY.
    pub qty: i64,
    pub is_above: bool,
    pub strike_e6: u64,
    pub ln_k_q32: i64,
    /// sigma * sqrt(time to expiry), Q32. 0 at/after expiry (intrinsic value).
    pub sst_q32: u64,
    /// Cap per contract for the credit of the held side (1e9 units). Initial checks: best bid
    /// for that side (0 if none). Maintenance: 1e9 (model value only).
    pub book_cap_e9: u64,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct AssetRisk {
    pub notional_e6: u64,
    pub worst_loss_e6: u64,
    pub im_e6: u64,
    pub mm_e6: u64,
    /// Outcome credit counted in equity now: Σ |q| min(book, model) (1 - h), micro-USDC.
    pub legs_credit_e6: u64,
    pub scenarios: u8,
}

#[derive(Clone, Copy, Default)]
struct LegPre {
    abs_qty: i64,
    is_yes: bool,
    is_above: bool,
    strike_e6: u64,
    ln_s0k: i64,
    dig: Digital,
    v0_hi: i64,
}

impl LegPre {
    /// Held-side value per contract (1e9 units) at price S (in 1e-15 USD, exact) with
    /// x = ln(S/S0) in Q32. Both arguments describe the same S.
    #[inline(always)]
    fn held_value(&self, x: i64, s_e15: u128) -> u64 {
        let ln_sk = self.ln_s0k + x;
        let yes = if self.dig.sst_q32 == 0 {
            // intrinsic with the tie convention: both YES pay 0 at S == K
            let k_e15 = self.strike_e6 as u128 * E9 as u128;
            let pays = if self.is_above { s_e15 > k_e15 } else { s_e15 < k_e15 };
            if pays {
                E9
            } else {
                0
            }
        } else {
            let p_above = self.dig.p_above_e9(ln_sk, 0, 0);
            if self.is_above {
                p_above
            } else {
                E9 - p_above
            }
        };
        if self.is_yes {
            yes
        } else {
            E9 - yes
        }
    }
}

#[inline(always)]
fn mul_div_ceil(a: u64, b: u64, d: u64) -> u64 {
    ((a as u128 * b as u128 + (d as u128 - 1)) / d as u128) as u64
}

/// Risk of one underlying for one account.
pub fn asset_risk(s0_e6: u64, ln_s0_q32: i64, perp_lots: i64, legs: &[Leg], p: &RiskParams) -> AssetRisk {
    debug_assert!(p.grid_mult_e9.len() == p.grid_ln_q32.len() && p.grid_ln_q32.len() >= 3);
    let keep = (BPS - p.haircut_bps) as i128;

    // --- per-leg precompute + current credit ---
    let mut pre = [LegPre::default(); MAX_LEGS];
    let mut n = 0usize;
    let mut credit_num: u128 = 0; // contracts * 1e9-units
    for leg in legs.iter().filter(|l| l.qty != 0).take(MAX_LEGS) {
        let abs_qty = leg.qty.unsigned_abs().min(MAX_LEG_QTY);
        let lp = LegPre {
            abs_qty: abs_qty as i64,
            is_yes: leg.qty > 0,
            is_above: leg.is_above,
            strike_e6: leg.strike_e6,
            ln_s0k: ln_s0_q32 - leg.ln_k_q32,
            dig: Digital::new(leg.sst_q32),
            v0_hi: 0,
        };
        let v0 = lp.held_value(0, s0_e6 as u128 * E9 as u128);
        pre[n] = LegPre { v0_hi: (v0 + NCDF_ERR_E9).min(E9) as i64, ..lp };
        let v0_lo = v0.saturating_sub(NCDF_ERR_E9);
        credit_num += abs_qty as u128 * v0_lo.min(leg.book_cap_e9) as u128;
        n += 1;
    }
    let legs_credit_e6 = (credit_num * keep as u128 / (BPS as u128 * 1000)) as u64;

    if perp_lots == 0 {
        return AssetRisk { legs_credit_e6, ..Default::default() };
    }

    // --- strike points strictly inside the grid range, sorted by x ---
    let g = p.grid_ln_q32.len();
    let (x_lo, x_hi) = (p.grid_ln_q32[0], p.grid_ln_q32[g - 1]);
    let mut sx = [0i64; MAX_STRIKE_PTS];
    let mut spx = [0u128; MAX_STRIKE_PTS]; // exact price, 1e-15 USD
    let mut ns = 0usize;
    for lp in pre.iter().take(n) {
        let base = -lp.ln_s0k; // ln(K/S0)
        for (eps_ln, px) in [
            (p.strike_eps_dn_ln_q32, lp.strike_e6 as u128 * (BPS - p.strike_eps_bps) as u128 * 100_000),
            (p.strike_eps_up_ln_q32, lp.strike_e6 as u128 * (BPS + p.strike_eps_bps) as u128 * 100_000),
        ] {
            let x = base + eps_ln;
            if x > x_lo && x < x_hi {
                // insertion sort
                let mut j = ns;
                while j > 0 && sx[j - 1] > x {
                    sx[j] = sx[j - 1];
                    spx[j] = spx[j - 1];
                    j -= 1;
                }
                sx[j] = x;
                spx[j] = px;
                ns += 1;
            }
        }
    }

    // --- stream the merged, sorted points; keep previous point's components ---
    // Every component is evaluated at the same exact price S (no rounding of S), and all
    // sums are kept exactly in one scaled unit (no per-point division):
    //   ΔE * D, D = 1e9 * lots_per_unit * BPS
    //   perp:  q * (S_e15 - S0_e15) * BPS
    //   legs:  keep * Σ |q| (v_lo - v0_hi) * 1e6 * lots_per_unit      (v in 1e-9 units)
    // Bounds (|q_perp| <= MAX_PERP_LOTS, |q_leg| <= MAX_LEG_QTY) keep this inside i128.
    let s0_e15 = s0_e6 as i128 * E9 as i128;
    let q_perp = perp_lots.clamp(-MAX_PERP_LOTS, MAX_PERP_LOTS) as i128;
    let leg_scale = keep * 1_000_000 * p.lots_per_unit as i128;
    let mut prev_perp = 0i128;
    let mut prev_legs = [0i64; MAX_LEGS];
    let mut cur_legs = [0i64; MAX_LEGS];
    let mut worst: i128 = 0;
    let (mut gi, mut si, mut k) = (0usize, 0usize, 0usize);
    while gi < g || si < ns {
        let take_grid = si >= ns || (gi < g && p.grid_ln_q32[gi] <= sx[si]);
        let (x, px) = if take_grid {
            let m = p.grid_mult_e9[gi];
            gi += 1;
            (p.grid_ln_q32[gi - 1], s0_e6 as u128 * m as u128)
        } else {
            si += 1;
            (sx[si - 1], spx[si - 1])
        };
        // |q| <= 2^36, |ΔS_e15| < 2^77, BPS < 2^14  =>  < 2^127 (hot path: unchecked mul)
        let perp = q_perp.wrapping_mul((px as i128 - s0_e15).wrapping_mul(BPS as i128));
        for (c, lp) in cur_legs.iter_mut().zip(pre.iter()).take(n) {
            let v_lo = lp.held_value(x, px).saturating_sub(NCDF_ERR_E9) as i64;
            // |abs_qty * dv| <= 2^32 * 1e9 < 2^62 (hot path: unchecked mul)
            *c = lp.abs_qty.wrapping_mul(v_lo - lp.v0_hi);
        }
        if k > 0 {
            let mut legs_sum = 0i128;
            for j in 0..n {
                legs_sum += prev_legs[j].min(cur_legs[j]) as i128;
            }
            // |legs_sum| < 8 * 2^62, leg_scale < 2^14 * 1e6 * lots (< 2^54)  =>  < 2^119
            let de = prev_perp.min(perp) + legs_sum.wrapping_mul(leg_scale);
            if de < worst {
                worst = de;
            }
        }
        prev_perp = perp;
        prev_legs = cur_legs;
        k += 1;
    }
    let d = E9 as i128 * p.lots_per_unit as i128 * BPS as i128;
    let worst_loss_e6 = ((-worst + d - 1) / d) as u64; // ceil: against the account

    let notional_e6 = mul_div_ceil(perp_lots.unsigned_abs(), s0_e6, p.lots_per_unit);
    let buffer = mul_div_ceil(notional_e6, p.buffer_bps, BPS);
    let floor = mul_div_ceil(notional_e6, p.floor_bps, BPS);
    let im_e6 = buffer + worst_loss_e6.max(floor);
    let mm_e6 = im_e6.div_ceil(2);
    AssetRisk { notional_e6, worst_loss_e6, im_e6, mm_e6, legs_credit_e6, scenarios: k as u8 }
}

/// Build a symmetric grid of `n` (odd, 3..=MAX_GRID) price multipliers over ±range_bps,
/// with their ln in Q32. Done once at market init.
pub fn build_grid(range_bps: u64, n: usize) -> ([u64; MAX_GRID], [i64; MAX_GRID]) {
    assert!(n % 2 == 1 && (3..=MAX_GRID).contains(&n) && range_bps < BPS);
    let half = (n / 2) as i64;
    let ln_one = ln_q32(E9);
    let mut mult = [0u64; MAX_GRID];
    let mut ln = [0i64; MAX_GRID];
    for k in 0..n {
        let step = k as i64 - half; // -half..=half
        let m = (E9 as i64 + step * (range_bps as i64) * (E9 as i64 / BPS as i64) / half) as u64;
        mult[k] = m;
        ln[k] = ln_q32(m) - ln_one;
    }
    (mult, ln)
}

/// ln(1 ± δ) in Q32 for the strike-adjacent scenarios.
pub fn strike_eps_ln(eps_bps: u64) -> (i64, i64) {
    let ln_one = ln_q32(E9);
    let up = ln_q32(E9 + eps_bps * (E9 / BPS)) - ln_one;
    let dn = ln_q32(E9 - eps_bps * (E9 / BPS)) - ln_one;
    (up, dn)
}

#[cfg(test)]
mod tests {
    use super::super::fixed::sigma_sqrt_tau_q32;
    use super::*;

    pub(crate) struct Owned {
        mult: [u64; MAX_GRID],
        ln: [i64; MAX_GRID],
        n: usize,
        eps: u64,
        up: i64,
        dn: i64,
        buffer: u64,
        floor: u64,
        haircut: u64,
        lots: u64,
    }
    impl Owned {
        fn new(range_bps: u64, n: usize, buffer: u64, floor: u64, lots: u64) -> Self {
            let (mult, ln) = build_grid(range_bps, n);
            let (up, dn) = strike_eps_ln(5);
            Owned { mult, ln, n, eps: 5, up, dn, buffer, floor, haircut: 1000, lots }
        }
        fn p(&self) -> RiskParams<'_> {
            RiskParams {
                grid_mult_e9: &self.mult[..self.n],
                grid_ln_q32: &self.ln[..self.n],
                strike_eps_bps: self.eps,
                strike_eps_up_ln_q32: self.up,
                strike_eps_dn_ln_q32: self.dn,
                buffer_bps: self.buffer,
                floor_bps: self.floor,
                haircut_bps: self.haircut,
                lots_per_unit: self.lots,
            }
        }
    }
    fn sol() -> Owned {
        Owned::new(750, 7, 250, 250, 1000)
    }
    fn btc() -> Owned {
        Owned::new(375, 7, 125, 125, 10_000)
    }
    fn leg(qty: i64, above: bool, k: u64, sst: u64) -> Leg {
        Leg { qty, is_above: above, strike_e6: k, ln_k_q32: ln_q32(k), sst_q32: sst, book_cap_e9: E9 }
    }

    #[test]
    fn unprotected_is_exactly_10x_sol_20x_btc() {
        let s0 = 200_000_000; // $200
        for lots in [1000i64, -1000, 12_345, -7] {
            let r = asset_risk(s0, ln_q32(s0), lots, &[], &sol().p());
            let notional = (lots.unsigned_abs() * s0).div_ceil(1000);
            let want = notional / 10;
            assert!(r.im_e6 >= want && r.im_e6 <= want + 3, "lots {lots}: im {} want {want}", r.im_e6);
        }
        let s0 = 60_000_000_000; // $60k, 0.1 BTC = 1000 lots of 0.0001
        let r = asset_risk(s0, ln_q32(s0), 1000, &[], &btc().p());
        assert!(r.im_e6 >= 300_000_000 && r.im_e6 <= 300_000_003, "btc im {}", r.im_e6);
    }

    #[test]
    fn protection_lowers_im_but_not_below_floor() {
        let s0 = 200_000_000u64;
        let p = sol();
        let k = 190_000_000u64;
        let sst = sigma_sqrt_tau_q32(6000, 86_400);
        let base = asset_risk(s0, ln_q32(s0), 1000, &[], &p.p()); // long 1 SOL
        let mut prev = base.im_e6;
        // "below 190" YES, growing size
        for q in [5i64, 10, 20, 40, 80] {
            let r = asset_risk(s0, ln_q32(s0), 1000, &[leg(q, false, k, sst)], &p.p());
            // past the floor, only the ±1e-5/contract error widening can add (tiny) IM
            assert!(r.im_e6 <= prev + 20 * q as u64, "q {q}: im {} > prev {prev}", r.im_e6);
            assert!(r.im_e6 >= 10_000_000, "below 20x floor: {}", r.im_e6);
            prev = r.im_e6;
        }
        assert!(prev < base.im_e6 * 7 / 10, "protection barely helps: {prev} vs {}", base.im_e6);
        // a 40x over-hedge is penalised by the interval bound, but never below the floor
        let over = asset_risk(s0, ln_q32(s0), 1000, &[leg(400, false, k, sst)], &p.p());
        assert!(over.im_e6 >= 10_000_000);
        // equivalently "above 190" NO gives the same cover (ties aside)
        let r2 = asset_risk(s0, ln_q32(s0), 1000, &[leg(-80, true, k, sst)], &p.p());
        assert!(r2.im_e6.abs_diff(prev) <= 2_000, "{} vs {prev}", r2.im_e6);
    }

    #[test]
    fn expired_protection_uses_intrinsic_and_strike_points() {
        // tau = 0: "below 190" pays nothing at/above 190, so the perp loss down to ~190 counts.
        let s0 = 200_000_000u64;
        let k = 190_000_000u64;
        let r = asset_risk(s0, ln_q32(s0), 1000, &[leg(1_000, false, k, 0)], &sol().p());
        assert!(r.worst_loss_e6 >= 9_990_000, "missed the strike gap: {}", r.worst_loss_e6);
    }

    #[test]
    fn grid_gaming_is_blocked() {
        // regression: a strike just inside a grid point. Long 10 SOL @72.37, 60x "below 67" 1d.
        let s0 = 72_370_000u64;
        let k = 67_000_000u64;
        let sst = sigma_sqrt_tau_q32(6000, 86_400);
        let r = asset_risk(s0, ln_q32(s0), 10_000, &[leg(60, false, k, sst)], &sol().p());
        let lev = r.notional_e6 as f64 / r.im_e6 as f64;
        assert!(lev < 12.5, "gamed leverage {lev}");
    }

    #[test]
    fn credit_uses_min_of_book_and_model_with_haircut() {
        let s0 = 200_000_000u64;
        let sst = sigma_sqrt_tau_q32(6000, 86_400);
        let p = sol();
        let mk = |cap| Leg { book_cap_e9: cap, ..leg(100, true, s0, sst) };
        let model = asset_risk(s0, ln_q32(s0), 0, &[mk(E9)], &p.p()).legs_credit_e6;
        let capped = asset_risk(s0, ln_q32(s0), 0, &[mk(300_000_000)], &p.p()).legs_credit_e6;
        assert!(model > 44_000_000 && model < 45_000_000, "model credit {model}");
        assert_eq!(capped, 27_000_000); // 100 * 0.30 * 0.9
        assert_eq!(asset_risk(s0, ln_q32(s0), 0, &[mk(0)], &p.p()).legs_credit_e6, 0);
    }

    /// Brute force ΔE over a dense price sweep with the SAME component valuations.
    fn brute_worst(s0: u64, perp: i64, legs: &[Leg], p: &RiskParams, steps: i64) -> i128 {
        let ln_s0 = ln_q32(s0);
        let lo = p.grid_mult_e9[0] as i128;
        let hi = p.grid_mult_e9[p.grid_mult_e9.len() - 1] as i128;
        let keep = (BPS - p.haircut_bps) as i128;
        let pre: Vec<(LegPre, i64)> = legs
            .iter()
            .map(|l| {
                let lp = LegPre {
                    abs_qty: l.qty.unsigned_abs() as i64,
                    is_yes: l.qty > 0,
                    is_above: l.is_above,
                    strike_e6: l.strike_e6,
                    ln_s0k: ln_s0 - l.ln_k_q32,
                    dig: Digital::new(l.sst_q32),
                    v0_hi: 0,
                };
                let v0 = lp.held_value(0, s0 as u128 * E9 as u128);
                (lp, (v0 + NCDF_ERR_E9).min(E9) as i64)
            })
            .collect();
        let mut worst = 0i128;
        let ln_one = ln_q32(E9);
        // (x, exact price in 1e-15 USD): uniform multipliers over the grid range ...
        let mut pts: Vec<(i64, u128)> = (0..=steps)
            .map(|i| {
                let m = (lo + (hi - lo) * i as i128 / steps as i128) as u64;
                (ln_q32(m) - ln_one, s0 as u128 * m as u128)
            })
            .collect();
        // ... plus integer prices right at each strike
        let (s_lo, s_hi) = (pts[0].1, pts[pts.len() - 1].1);
        for l in legs {
            for d in [-1i64, 0, 1] {
                let px = (l.strike_e6 as i64 + d) as u64;
                let e15 = px as u128 * E9 as u128;
                if e15 >= s_lo && e15 <= s_hi {
                    pts.push((ln_q32(px) - ln_s0, e15));
                }
            }
        }
        for (x, s_e15) in pts {
            let perp_pnl = (perp as i128 * (s_e15 as i128 - s0 as i128 * E9 as i128)).div_euclid(E9 as i128 * p.lots_per_unit as i128);
            let mut legs_sum = 0i128;
            for (lp, v0_hi) in &pre {
                let v = lp.held_value(x, s_e15).saturating_sub(NCDF_ERR_E9) as i128;
                legs_sum += (lp.abs_qty as i128 * (v - *v0_hi as i128)).div_euclid(1000);
            }
            let de = perp_pnl + (legs_sum * keep).div_euclid(BPS as i128);
            worst = worst.min(de);
        }
        worst
    }

    #[test]
    fn interval_bound_is_never_below_brute_force() {
        let mut seed = 0x9E3779B97F4A7C15u64;
        let mut rnd = |m: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % m
        };
        let mut max_slack = 0f64;
        for case in 0..400 {
            let is_sol = case % 2 == 0;
            let o = if is_sol { sol() } else { btc() };
            let p = o.p();
            let s0 = if is_sol { 50_000_000 + rnd(150_000_000) } else { 30_000_000_000 + rnd(90_000_000_000) };
            let range = if is_sol { 900 } else { 450 }; // strikes a bit beyond the grid too
            let perp = rnd(40_000) as i64 - 20_000;
            let nl = rnd(MAX_LEGS as u64 + 1) as usize;
            let mut legs = Vec::new();
            for _ in 0..nl {
                let k = s0 * (BPS - range + rnd(2 * range)) / BPS;
                let tau = [0u64, 60, 600, 3_600, 86_400, 604_800][rnd(6) as usize];
                let qty = rnd(2_000) as i64 - 1_000;
                legs.push(leg(qty, rnd(2) == 0, k, sigma_sqrt_tau_q32(4000 + rnd(6000) as u32, tau)));
            }
            let r = asset_risk(s0, ln_q32(s0), perp, &legs, &p);
            if perp == 0 {
                continue;
            }
            let brute = brute_worst(s0, perp, &legs, &p, 2000);
            let engine_worst = -(r.worst_loss_e6 as i128);
            // brute force uses integer prices + ln_q32 per point: allow its own ~1e-9 noise
            let tol = 2 + legs.iter().map(|l| l.qty.unsigned_abs() as i128).sum::<i128>() / 500;
            assert!(engine_worst <= brute + tol, "case {case}: engine {engine_worst} > brute {brute} (less conservative)");
            let slack = (brute - engine_worst) as f64 / r.notional_e6.max(1) as f64;
            if slack > max_slack {
                max_slack = slack;
            }
        }
        println!("max over-conservatism vs brute force: {:.4}% of notional", max_slack * 100.0);
    }
}

#[cfg(test)]
mod report {
    use super::super::fixed::sigma_sqrt_tau_q32;
    use super::*;

    /// Not an assertion test: prints achievable leverage for realistic hedges (cargo test -- --nocapture report).
    #[test]
    fn report_hedge_leverage() {
        for &(asset, s0, lots, lpu, range, buf, sig) in &[
            ("SOL", 72_370_000u64, 10_000i64, 1000u64, 750u64, 250u64, 6000u32),
            ("BTC", 59_837_000_000, 1_000, 10_000, 375, 125, 4000),
        ] {
            for &grid_n in &[7usize, 13] {
                let (mult, ln) = build_grid(range, grid_n);
                let (up, dn) = strike_eps_ln(5);
                let p = RiskParams {
                    grid_mult_e9: &mult[..grid_n],
                    grid_ln_q32: &ln[..grid_n],
                    strike_eps_bps: 5,
                    strike_eps_up_ln_q32: up,
                    strike_eps_dn_ln_q32: dn,
                    buffer_bps: buf,
                    floor_bps: buf,
                    haircut_bps: 1000,
                    lots_per_unit: lpu,
                };
                let units = lots as f64 / lpu as f64;
                let base = asset_risk(s0, ln_q32(s0), lots, &[], &p);
                print!("{asset} grid {grid_n:>2}: unprotected {:.2}x |", base.notional_e6 as f64 / base.im_e6 as f64);
                for &(k_pct, tau, label) in &[(97u64, 86_400u64, "K-3% 1d"), (95, 86_400, "K-5% 1d"), (95, 604_800, "K-5% 1w"), (98, 600, "K-2% 10m")] {
                    let k = s0 * k_pct / 100;
                    // size to cover the loss from K down to the bottom of the range
                    let cover = (units * (k as f64 / 1e6) * (range as f64 / 1e4 + (1.0 - k_pct as f64 / 100.0)) / 0.9).ceil() as i64;
                    let l = Leg { qty: cover, is_above: false, strike_e6: k, ln_k_q32: ln_q32(k), sst_q32: sigma_sqrt_tau_q32(sig, tau), book_cap_e9: E9 };
                    let r = asset_risk(s0, ln_q32(s0), lots, &[l], &p);
                    print!(" {label} q{cover}: {:.2}x |", r.notional_e6 as f64 / r.im_e6 as f64);
                }
                println!();
            }
        }
    }
}
