//! The soft clip of the master: the last stage of the chain in place of the limiter where it is chosen (its mode,
//! `Chain::set_clipping`), a curve with no state and no latency. Under the knee a sample is what it is, to the bit;
//! over it the knee plus the room up to the ceiling times the tanh of how far over it is in that room (`tanh4` of
//! dsp-core): its slope 1 and its curvature 0 at the knee (C2), no sample over the ceiling (a last clamp). A value
//! that is not finite is 0. No oversampling: a loud high note aliases as a hard clip of it would (the specs hold
//! what it does, `clipper-dsp.spec.ts`).
//!
//! In f32 lanes, each channel apart; a group of four under the knee is copied as it is (the curve gives it those
//! bits too: the gate changes no sample, the cargo test of the gate)

use dsp_core::consts::CEILING;
use dsp_core::simd::{F32x4, U32x4};
use dsp_core::tanh::tanh4;

/// the knee, 10 ** (-3 / 20) in f32 (-3 dBFS). Of the clips of the factory presets the limiter leaves alone at
/// Master 0 it touches 7 % (-6 dBFS: 34 %), their peaks 0.33 dB lower at most; at -1.5 dBFS it would be nearly a
/// hard clip (a sine of 1 kHz at +3 dBFS 13 dB more aliased)
pub const KNEE: f32 = f32::from_bits(0x3f35_3bef);
/// the ceiling of the limiter in f32 (it rounds under it)
pub const CEIL: f32 = CEILING as f32;
// the room over the knee and its inverse
const WIDTH: f32 = CEIL - KNEE;
const SCALE: f32 = 1.0 / WIDTH;
const SIGN: u32 = 0x8000_0000;

// the curve of four samples
#[inline(always)]
fn curve(x: F32x4) -> F32x4 {
    let a = x.abs();
    let knee = F32x4::splat(KNEE);
    let bent = (knee + F32x4::splat(WIDTH) * tanh4((a - knee) * F32x4::splat(SCALE))).min(F32x4::splat(CEIL));
    let signed = F32x4::from_bits(bent.bits().or(x.bits().and(U32x4::splat(SIGN))));
    let y = signed.or_else(a.over(knee), x);
    // (a NaN and ±Inf are under no finite value)
    y.or_else(F32x4::splat(f32::INFINITY).over(a), F32x4::splat(0.0))
}

// a channel through the curve; four samples under the knee as they are. Its last samples short of four through the
// same loop, padded (one copy of the curve in the module: its rational tanh is a kilobyte)
#[inline(never)]
fn channel(input: &[f32], out: &mut [f32]) {
    let knee = F32x4::splat(KNEE);
    let mut sources = input.chunks_exact(4);
    let mut targets = out.chunks_exact_mut(4);
    for (source, target) in (&mut sources).zip(&mut targets) {
        let x = F32x4::load(source);
        if knee.over(x.abs()).all() {
            x.store(target);
        } else {
            curve(x).store(target);
        }
    }
    let rest = sources.remainder();
    if !rest.is_empty() {
        let mut padded = [0.0f32; 4];
        padded[..rest.len()].copy_from_slice(rest);
        let mut bent = [0.0f32; 4];
        channel(&padded, &mut bent);
        targets.into_remainder().copy_from_slice(&bent[..rest.len()]);
    }
}

/// a block through the curve: `in_l` into `out_l`, `in_r` into `out_r` (as long)
#[inline]
pub fn process(in_l: &[f32], in_r: &[f32], out_l: &mut [f32], out_r: &mut [f32]) {
    channel(in_l, out_l);
    channel(in_r, out_r);
}

#[cfg(test)]
mod tests {
    use super::*;

    // one sample through the curve
    fn clip(x: f32) -> f32 {
        curve(F32x4::splat(x)).lanes()[0]
    }

    // the curve in doubles (jsmath's tanh)
    fn ideal(x: f64) -> f64 {
        let (knee, ceil) = (KNEE as f64, CEIL as f64);
        let a = x.abs();
        if a <= knee {
            return x;
        }
        let y = jsmath::min(
            ceil,
            knee + (ceil - knee) * jsmath::tanh((a - knee) / (ceil - knee)),
        );
        if x < 0.0 {
            -y
        } else {
            y
        }
    }

    #[test]
    fn its_knee_is_minus_3_dbfs_and_its_ceiling_that_of_the_limiter() {
        assert_eq!(KNEE, jsmath::pow(10.0, -3.0 / 20.0) as f32);
        assert_eq!(CEIL, CEILING as f32);
        assert!((CEIL as f64) <= CEILING);
    }

    #[test]
    fn under_the_knee_a_sample_is_as_it_is_to_the_bit() {
        let mut x = 0.0f32;
        while x <= KNEE {
            assert_eq!(clip(x).to_bits(), x.to_bits(), "{x}");
            assert_eq!(clip(-x).to_bits(), (-x).to_bits(), "{x}");
            x = f32::from_bits(x.to_bits() + 997);
        }
        for x in [KNEE, -KNEE, 0.0, -0.0, f32::MIN_POSITIVE, 1e-40] {
            assert_eq!(clip(x).to_bits(), x.to_bits(), "{x}");
        }
    }

    #[test]
    fn over_the_knee_it_bends_up_to_the_ceiling_never_over_it() {
        let mut before = KNEE;
        let mut x = KNEE;
        while x < 64.0 {
            let y = clip(x);
            // (monotonic within the rounding of the rational tanh near its top: an ulp or two)
            assert!(y >= before - 2e-7, "not monotonic at {x}: {y} < {before}");
            assert!(y <= CEIL && y <= x, "{x}: {y}");
            assert!(
                (y as f64 - ideal(x as f64)).abs() < 2e-7,
                "{x}: {y} against {}",
                ideal(x as f64)
            );
            // odd, to the bit
            assert_eq!(clip(-x).to_bits(), (-y).to_bits(), "{x}");
            before = y;
            x = f32::from_bits(x.to_bits() + 4093);
        }
        for x in [1e6f32, f32::MAX] {
            assert_eq!(clip(x), CEIL);
            assert_eq!(clip(-x), -CEIL);
        }
    }

    #[test]
    fn it_is_smooth_at_the_knee() {
        // the slope 1 on both sides, the curvature 0: the second difference over the knee as under it
        let (knee, h) = (KNEE as f64, 1e-3);
        let slope = (ideal(knee + h) - ideal(knee)) / h;
        assert!((slope - 1.0).abs() < 1e-3, "{slope}");
        let bend = (ideal(knee + 2.0 * h) - 2.0 * ideal(knee + h) + ideal(knee)) / (h * h);
        assert!(bend.abs() < 0.1 / (CEIL - KNEE) as f64, "{bend}");
        // in f32 too: a step over the knee goes on as the line under it
        let step = 1e-3f32;
        let (under, over) = (clip(KNEE) - clip(KNEE - step), clip(KNEE + step) - clip(KNEE));
        assert!((over / under - 1.0).abs() < 2e-3, "{under} {over}");
    }

    #[test]
    fn a_value_that_is_not_finite_is_0() {
        for x in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -f32::NAN] {
            assert_eq!(clip(x).to_bits(), 0, "{x}");
        }
    }

    #[test]
    fn a_block_is_the_curve_of_each_sample_the_gate_changes_no_bit() {
        // samples around the knee, under it, over it, not finite, in every place of a group of four
        let values = [
            0.1,
            KNEE,
            f32::from_bits(KNEE.to_bits() + 1),
            f32::from_bits(KNEE.to_bits() - 1),
            -KNEE,
            -0.9,
            2.0,
            -0.0,
            f32::NAN,
            0.5,
            -3.0,
            f32::INFINITY,
            0.7,
            0.70794576,
            -0.70794576,
            0.0,
            1e-30,
        ];
        let input: Vec<f32> = (0..values.len() * 7)
            .map(|i| values[(i * 5) % values.len()])
            .collect();
        let reversed: Vec<f32> = input.iter().rev().copied().collect();
        let mut out_l = vec![0.0; input.len()];
        let mut out_r = vec![0.0; input.len()];
        process(&input, &reversed, &mut out_l, &mut out_r);
        for (i, (&x, &y)) in input.iter().zip(&out_l).enumerate() {
            assert_eq!(y.to_bits(), clip(x).to_bits(), "{i}: {x}");
        }
        for (i, (&x, &y)) in reversed.iter().zip(&out_r).enumerate() {
            assert_eq!(y.to_bits(), clip(x).to_bits(), "{i}: {x}");
        }
        // a group under the knee as it is, one with a sample over it through the curve: the same bits
        for group in input.chunks_exact(4) {
            let x = F32x4::load(group);
            if F32x4::splat(KNEE).over(x.abs()).all() {
                let bits: Vec<u32> = curve(x).lanes().iter().map(|y| y.to_bits()).collect();
                let kept: Vec<u32> = group.iter().map(|y| y.to_bits()).collect();
                assert_eq!(bits, kept);
            }
        }
    }
}
