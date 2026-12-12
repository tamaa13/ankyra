//! Fixed-point primitives for the margin engine.
//!
//! Formats:
//! - `*_q32`: signed or unsigned Q32.32 (value = raw / 2^32).
//! - `*_e9`: unsigned, value = raw / 1e9 (used for per-contract outcome value, 0..=1e9).
//! - `*_e6`: prices in micro-USD and amounts in micro-USDC.
//!
//! Everything is integer math: deterministic, no soft-float on SBF.

use super::ncdf_table::{NCDF, NCDF_LEN, NCDF_STEP_BITS};

pub const Q: u32 = 32;
pub const ONE_Q32: i64 = 1 << Q;
pub const E9: u64 = 1_000_000_000;

/// ln(2) in Q2.62, exact to the last bit (computed with 60-digit decimal arithmetic).
const LN2_Q62: u128 = 3_196_577_161_300_663_915;
/// 2^52 / (1e4 * sqrt(365 * 86400)). Converts sigma (bps, annualised) * sqrt(seconds) * 2^20 into Q32.
const C_SST: u128 = 80_196_695;
/// tau is clamped to 2^23 s (~97 days) so `tau << 40` fits in u64.
pub const MAX_TAU_SEC: u64 = 1 << 23;
/// Max |d| covered by the CDF table (beyond it N(d) is 0 or 1 at 1e-9 precision).
const D_MAX_Q32: u64 = 8 << Q;

/// Upper bound on |N_table(x) - N(x)| plus the ln/sqrt error carried into it, in 1e-9 units.
/// Linear interpolation error <= (1/64)^2/8 * max|N''| = 7.4e-6; table rounding 5e-10.
/// The engine applies this against the user (see margin.rs).
pub const NCDF_ERR_E9: u64 = 10_000;

/// Natural log of a positive integer, in Q32.32. |error| < 2^-31.
///
/// Range reduction x = m * 2^e with m in [1, 2), then
/// ln m = 2 * atanh(z), z = (m - 1)/(m + 1) in [0, 1/3), series to z^21.
pub fn ln_q32(x: u64) -> i64 {
    debug_assert!(x > 0, "ln of zero");
    let x = x.max(1);
    let e = 63 - x.leading_zeros(); // floor(log2 x)
    // mantissa in Q62, value in [2^62, 2^63)
    let m: u64 = if e <= 62 { x << (62 - e) } else { x >> 1 };
    let one: u64 = 1 << 62;
    let num = (m - one) as u128;
    let den = (m + one) as u128;
    let z = ((num << 62) / den) as u64;
    let z2 = ((z as u128 * z as u128) >> 62) as u64;
    let mut term = z;
    let mut sum = z as u128;
    let mut k = 3u64;
    while k <= 21 {
        term = ((term as u128 * z2 as u128) >> 62) as u64;
        sum += (term / k) as u128;
        k += 2;
    }
    let e_eff = if e <= 62 { e as u128 } else { 63 };
    let total_q62 = e_eff * LN2_Q62 + 2 * sum;
    // round to nearest Q32
    ((total_q62 + (1 << 29)) >> 30) as i64
}

/// sigma * sqrt(tau) in Q32, with sigma in basis points (annualised) and tau in seconds.
pub fn sigma_sqrt_tau_q32(sigma_bps: u32, tau_sec: u64) -> u64 {
    let t = tau_sec.min(MAX_TAU_SEC);
    let s_q20 = (t << 40).isqrt(); // sqrt(t) * 2^20
    ((sigma_bps as u128 * s_q20 as u128 * C_SST) >> 40) as u64
}

/// Standard normal CDF N(d) for d in Q32, returned in 1e-9 units, via the
/// generated table with linear interpolation. Monotone non-decreasing in d.
pub fn ncdf_e9(d_q32: i64) -> u64 {
    let a = d_q32.unsigned_abs();
    let v = if a >= D_MAX_Q32 {
        E9
    } else {
        let shift = Q - NCDF_STEP_BITS;
        let idx = (a >> shift) as usize;
        let frac = a & ((1u64 << shift) - 1);
        debug_assert!(idx + 1 < NCDF_LEN);
        let lo = NCDF[idx] as u64;
        let hi = NCDF[idx + 1] as u64;
        lo + (((hi - lo) * frac) >> shift)
    };
    if d_q32 >= 0 {
        v
    } else {
        E9 - v
    }
}

/// Same as `ncdf_e9` but d in Q20 (cheaper: lets the caller stay in i64).
#[inline(always)]
pub fn ncdf_q20_e9(d_q20: i64) -> u64 {
    const SHIFT: u32 = 20 - NCDF_STEP_BITS;
    let a = d_q20.unsigned_abs();
    let v = if a >= (8u64 << 20) {
        E9
    } else {
        let idx = (a >> SHIFT) as usize;
        let frac = a & ((1u64 << SHIFT) - 1);
        let lo = NCDF[idx] as u64;
        let hi = NCDF[idx + 1] as u64;
        // (hi - lo) < 2^23, frac < 2^14: no overflow
        lo + ((hi - lo).wrapping_mul(frac) >> SHIFT)
    };
    if d_q20 >= 0 {
        v
    } else {
        E9 - v
    }
}

/// Per-leg constants for evaluating P(S_T > K) = N(d), d = (ln(S/K) - sst^2/2) / sst.
#[derive(Clone, Copy, Default, Debug)]
pub struct Digital {
    pub sst_q32: u64,
    pub half_var_q32: i64,
    /// 8 * sst: beyond this |num| the CDF saturates.
    pub sat_q32: i64,
    /// 2^52 / sst = (1/sst) in Q20.
    pub inv_q20: u64,
}

impl Digital {
    pub fn new(sst_q32: u64) -> Self {
        if sst_q32 == 0 {
            return Digital::default();
        }
        Digital {
            sst_q32,
            half_var_q32: ((sst_q32 as u128 * sst_q32 as u128) >> (Q + 1)) as i64,
            sat_q32: (sst_q32 as i64).saturating_mul(8),
            inv_q20: (1u64 << 52) / sst_q32,
        }
    }

    /// P(S_T > K) in 1e-9 units given ln(S/K) (Q32) and the spot/strike for the intrinsic
    /// case (sst == 0: 1 iff S > K). Monotone non-decreasing in S.
    #[inline(always)]
    pub fn p_above_e9(&self, ln_s_over_k_q32: i64, s_e6: u64, k_e6: u64) -> u64 {
        if self.sst_q32 == 0 {
            return if s_e6 > k_e6 { E9 } else { 0 };
        }
        let num = ln_s_over_k_q32 - self.half_var_q32;
        if num >= self.sat_q32 {
            return E9;
        }
        if num <= -self.sat_q32 {
            return 0;
        }
        // |num| < 8 sst  =>  |num * inv| < 8 * 2^52, fits i64 (hot path: unchecked mul)
        debug_assert!((num as i128 * self.inv_q20 as i128).unsigned_abs() < 1u128 << 56);
        ncdf_q20_e9(num.wrapping_mul(self.inv_q20 as i64) >> Q)
    }
}

/// Model value (1e-9 units) of one YES contract "S_T > K": N(d). Intrinsic when sst == 0.
pub fn yes_value_e9(ln_s_over_k_q32: i64, sst_q32: u64, s_gt_k: bool) -> u64 {
    let (s, k) = if s_gt_k { (2, 1) } else { (1, 1) };
    Digital::new(sst_q32).p_above_e9(ln_s_over_k_q32, s, k)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n_ref(x: f64) -> f64 {
        0.5 * libm::erfc(-x / core::f64::consts::SQRT_2)
    }

    #[test]
    fn ln_matches_f64() {
        let xs = [
            1u64, 2, 3, 7, 10, 999, 1_000_000, 72_369_600, 59_836_985_189, 123_456_789_012_345,
            u64::MAX / 3, u64::MAX,
        ];
        for &x in &xs {
            let got = ln_q32(x) as f64 / ONE_Q32 as f64;
            let want = (x as f64).ln();
            assert!((got - want).abs() < 1e-9, "ln({x}): got {got} want {want}");
        }
        // dense sweep around typical prices
        let mut x = 1_000_000u64;
        while x < 200_000_000_000 {
            let got = ln_q32(x) as f64 / ONE_Q32 as f64;
            assert!((got - (x as f64).ln()).abs() < 1e-9);
            x = x * 1013 / 1000 + 7;
        }
    }

    #[test]
    fn ncdf_within_bound_and_monotone() {
        let mut prev = 0u64;
        let mut maxerr = 0f64;
        let mut i = -9 * 4096i64;
        while i <= 9 * 4096 {
            let d_q32 = i * (ONE_Q32 / 4096);
            let got = ncdf_e9(d_q32);
            let want = n_ref(i as f64 / 4096.0) * 1e9;
            let err = (got as f64 - want).abs();
            if err > maxerr {
                maxerr = err;
            }
            assert!(got >= prev, "not monotone at {i}");
            prev = got;
            i += 1;
        }
        assert!(maxerr < NCDF_ERR_E9 as f64, "max err {maxerr}");
        assert!(maxerr < 7_500.0, "interp error larger than theory: {maxerr}");
    }

    #[test]
    fn sst_matches_f64() {
        for &(sig, tau) in &[(6000u32, 600u64), (6000, 3600), (4000, 86_400), (8000, 7 * 86_400), (1, 1)] {
            let got = sigma_sqrt_tau_q32(sig, tau) as f64 / ONE_Q32 as f64;
            let want = sig as f64 / 1e4 * (tau as f64 / 31_536_000.0).sqrt();
            assert!((got - want).abs() < 1e-8 + want * 1e-7, "sig {sig} tau {tau}: {got} vs {want}");
        }
    }

    #[test]
    fn yes_value_matches_black_scholes_digital() {
        let s = 72_369_600u64; // $72.3696
        for &k in &[60_000_000u64, 68_000_000, 72_000_000, 72_369_600, 75_000_000, 90_000_000] {
            for &(sig, tau) in &[(6000u32, 600u64), (6000, 3600), (6000, 86_400), (6000, 604_800)] {
                let sst = sigma_sqrt_tau_q32(sig, tau);
                let got = yes_value_e9(ln_q32(s) - ln_q32(k), sst, s >= k) as f64 / 1e9;
                let sstf = sig as f64 / 1e4 * (tau as f64 / 31_536_000.0).sqrt();
                let d = ((s as f64 / k as f64).ln() - sstf * sstf / 2.0) / sstf;
                let want = n_ref(d);
                assert!((got - want).abs() < 1e-5, "k {k} sig {sig} tau {tau}: {got} vs {want}");
            }
        }
        // expiry: intrinsic
        assert_eq!(yes_value_e9(0, 0, true), E9);
        assert_eq!(yes_value_e9(-5, 0, false), 0);
    }
}
