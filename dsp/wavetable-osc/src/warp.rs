//! The warp of an oscillator (Warp of the Audio Unit, dsp/measurements/warp.json): a map of the phase each sample
//! reads its frame at, by the mode and the knob (0..1). The phase a voice keeps between spans is never warped: the
//! samples of a span are read through it (`warp_phases`: their phases in 0.32 into a buffer, the read loops of
//! voice.rs take them from it). The maps, as the renders give them to 1e-5 of a cycle:
//! - the bends, of d = 2φ - 1: w = 1/2 + (1 + a)/2 · d / ((1 - a) + 2a|d|), a Möbius map of each half (the inverse of
//!   the one of -a): Bend + a = 0.8k (the middle of the frame squeezed, its ends stretched), Bend - a = -0.8k,
//!   Bend +/- a = 0.8(1 - 2k) (as Bend + under 0.5, as Bend - over it, the frame as it is at 0.5)
//! - PWM: w = φ / (1 - k) until it reaches 1, then 0: the frame squeezed to the left, its sample 0 held over the rest
//!   (a cosine's mean is k, as the Audio Unit's: it keeps the offset), at 1 all the cycle: no tone, that sample of the
//!   level read held (silent of a frame that starts at 0)
//! - Quantize: w = round(φN)/N, the phase in N steps a cycle, each read at its middle (the last one, past N, wraps),
//!   N = 2 + 1022 (1 - k)⁵ (not a whole number between), off at 0: a sample and hold of the frame, its levels those of
//!   the pitch (a step reads none of its slope). Its param is the share of a step, 1/N (0 at 0: no steps). A voice
//!   smooths the jump of each step between two of its samples (`quantize_phases`, `smooth_steps`; voice.rs
//!   `render_quantized`)
//! - Sync: a slave that reads the frame k times as fast as the voice, restarted at every cycle of the voice:
//!   w = frac(kφ) while the knob holds, k = 1 + 15x³ at the knob x (1..16, measured `syncRatio`); its levels those of
//!   k·f (`wrap_levels`: up 3·log2 k, past the top level that sounds into the silent one, as the reference goes silent
//!   once k·f leaves its levels). It runs at the ratio of each sample, no one-pole (the reference under an automation
//!   and its LFO, `syncMoving`, `syncLfo`: their fit doesn't tell the k of a sample from the k of the one before), so a
//!   knob that moves bends its phase, never jumps it: each sample steps it by k of the sample before times the step of
//!   the voice, w = frac(kφ - drift), the drift of a voice what k moved since the reset times the phase of each sample
//!   it moved at (`sync_phases`: a sum over the lanes since a wrap of the voice)
//!
//! - PD (`PD_OSC`): no map of the phase alone, the signal of the other oscillator moves it (voice.rs
//!   `render_voices_pd`): w = φ + D·(1 + PD_GAIN·m), m the sample of the voice of the other oscillator (its voice v mod
//!   its count: each voice of this one at the whole depth, `pdUnison`), as it plays before its level, its pan and its
//!   blend (after its own warp, at its pitch: `pdSignal`), D = 8k⁴ cycles at the knob k (`pdLaw`: the depth of a sine
//!   at full scale 8k⁴·1.00312, its offset 8k⁴); each sample read on the levels of its frequency (`pd_phases`)
//!
//! The knob the maps read is the knob with its routes through a one-pole of SMOOTHING (as the Audio Unit follows its
//! knob and its modulation: `smooth`), worked out at the points of a block, a line between them; of Sync the knob
//! and its routes as they are (`smoothed`); of PD the depth of the knob through a one-pole of PD_SMOOTHING (`pdMoving`,
//! `pdLfo`: the reference smooths the depth, not the knob).
//!
//! In lanes of f32: a division a sample (no pow or log), the same operations in the same order in the native variant
//! (`warp_sample` is a lane: the specs and the chart of the app, libs/math/src/oscillator/warp.ts, hold it bit for bit).
//! Over a segment the param of a map is a line between its points (`line_param`): a of a bend (linear in the knob),
//! the edge 1 - k of PWM (its slope 1/(1 - k) is not: a line of it went off the map by -27 dB of the sound at an LFO
//! of 62.5 Hz), each sample φ / its edge; the ratio of Sync (k of each sample, its drift summed in the lanes)

use crate::voice::{lane_at, level_x, Phases, LEVEL_BAND, SPAN};
use dsp_core::simd::{F32x4, U32x4};
use jsmath::{ceil, floor, log2, max, min};

/// the modes (WARP_MODES of the preset schema: a new one goes last)
pub const OFF: u32 = 0;
pub const BEND_UP: u32 = 1;
pub const BEND_DOWN: u32 = 2;
pub const BEND_BOTH: u32 = 3;
pub const PWM: u32 = 4;
pub const QUANTIZE: u32 = 5;
pub const SYNC: u32 = 6;
pub const PD_OSC: u32 = 7;

/// the largest slope of PWM (its knob at 1 - 2^-24 and over: every sample reads phase 0)
const PWM_MAX: f64 = 16777216.0;
const HALF: u32 = 0x8000_0000;
// 2^-30: 2a / 2^31 of a bend
const BEND_SCALE: f32 = 1.0 / 1073741824.0;
// 2^24: the phase of a lane of PWM and Quantize in 2^-24 of a cycle (its top 24 bits)
pub(crate) const TOP: f32 = 16777216.0;
// the least share of a step of Quantize a line of it reads (2^24 steps: the phase as it is to the 24 bits of a lane;
// a line from or to off, a share of 0, goes through finer and finer steps)
const QUANTIZE_LEAST: f32 = 1.0 / 16777216.0;

/// seconds of the one-pole the knob of the warp goes through (its routes too; an LFO on it against the Audio Unit:
/// 11.3 ms, its knob automated: 10.5, dsp/measurements/warp.json); none of Sync (`smoothed`)
pub const SMOOTHING: f64 = 0.0113;

/// seconds of the one-pole the depth of PD goes through (its knob automated and an LFO on it, the reference:
/// 10.6 and 10.5 ms on the depth, dsp/measurements/warp.json `pdMoving`, `pdLfo`)
pub const PD_SMOOTHING: f64 = 0.0105;

/// the gain of the signal of the other oscillator on the depth of PD (`pdLaw`: 1.00311 to 1.00313 of a sine at full
/// scale at every knob)
pub const PD_GAIN: f32 = 1.003125;

/// whether the knob of `mode` goes through a one-pole: all but Sync (the reference follows its knob, its automation
/// and its LFO at once, `syncMoving`, `syncLfo`: a moving k bends the phase of its slave, which runs); PD its depth
pub fn smoothed(mode: u32) -> bool {
    mode != SYNC
}

/// the depth of PD at its knob (within 0..1): 8k⁴ cycles (`pdLaw`), 0 at 0
pub fn pd_depth(k: f64) -> f64 {
    let k2 = k * k;
    8.0 * (k2 * k2)
}

// the x PD reads its levels under those of the step of each sample by, at a depth of PD_LEAD_DEPTH and over (a sixth
// of an octave): its sidebands go past the step of a sample (by the other oscillator: at C7 at 0.25 with none it
// aliased 1.9 dB over the reference at 1×, `pdAliasing`, with it 0.7 under; a saw within 1.3 dB a third of an octave
// of what it played, `pdNotes`)
const PD_LEAD: f64 = 0.5;
const PD_LEAD_DEPTH: f64 = 1.0 / 32.0;

/// how much under the levels of the step of each sample PD reads at the depth d (x): PD_LEAD at the depth of the knob
/// at 0.25 and over, a share of it under (none at 0: the levels of no warp)
pub(crate) fn pd_lead(d: f64) -> f64 {
    PD_LEAD * min(1.0, d.abs() / PD_LEAD_DEPTH)
}

/// the ratio of Sync at its knob x (within 0..1): 1 + 15x³, 1 at 0 (the frame as it is) to 16 (dsp/measurements/
/// warp.json `syncRatio`)
pub fn sync_ratio(x: f64) -> f64 {
    1.0 + 15.0 * (x * x * x)
}

/// the knob as the maps take it: within 0..1 (one that isn't a number: 0)
pub fn knob_of(knob: f64) -> f64 {
    if knob > 0.0 {
        min(knob, 1.0)
    } else {
        0.0
    }
}

/// the one-pole the knob goes through over a line of it (the one of the lines of the chain)
pub use dsp_core::blocks::smooth;

/// whether `mode` is a bend (else PWM; Off is no map)
pub fn bends(mode: u32) -> bool {
    matches!(mode, BEND_UP | BEND_DOWN | BEND_BOTH)
}

/// the steps of Quantize a cycle at its knob k > 0 (at 0 it is off): 2 + 1022 (1 - k)⁵, 1024 at 0+ to 2 at 1
/// (dsp/measurements/warp.json `steps`)
pub fn quantize_steps(k: f64) -> f64 {
    let x = 1.0 - k;
    2.0 + 1022.0 * (x * x * x * x * x)
}

/// the param of the map of `mode` at the knob: a of a bend (-0.8..0.8), the slope of PWM (1..PWM_MAX), the share of
/// a step of Quantize (1/1024..1/2; 0 at 0, off), the ratio of Sync (1..16), the depth of PD (0..8), 0 of Off (a knob
/// that isn't a number: 0)
pub fn param(mode: u32, knob: f64) -> f64 {
    let k = knob_of(knob);
    match mode {
        BEND_UP => 0.8 * k,
        BEND_DOWN => -0.8 * k,
        BEND_BOTH => 0.8 * (1.0 - 2.0 * k),
        PWM => {
            if 1.0 - k <= 1.0 / PWM_MAX {
                PWM_MAX
            } else {
                1.0 / (1.0 - k)
            }
        }
        QUANTIZE if k > 0.0 => 1.0 / quantize_steps(k),
        SYNC => sync_ratio(k),
        PD_OSC => pd_depth(k),
        _ => 0.0,
    }
}

/// the param of the map of `mode` at the knob as a segment moves it in a line: a of a bend, the edge of PWM (1 - k,
/// 1/PWM_MAX at least: its slope 1/edge is `param`), the share of a step of Quantize, the ratio of Sync
pub fn line_param(mode: u32, knob: f64) -> f64 {
    if mode == PWM {
        let edge = 1.0 - knob_of(knob);
        if edge <= 1.0 / PWM_MAX {
            1.0 / PWM_MAX
        } else {
            edge
        }
    } else {
        param(mode, knob)
    }
}

/// the levels the pitch moves up by at the param of a line (`line_param`): `wrap_levels`
pub fn line_levels(mode: u32, line: f64) -> f64 {
    wrap_levels(mode, if mode == PWM { 1.0 / line } else { line })
}

/// whether the map of `mode` at `param` leaves the phase as it is: the frame read as without a warp (the loops of
/// no warp, the same bits; of PWM its slope or its edge at 1)
pub fn neutral(mode: u32, param: f64) -> bool {
    match mode {
        BEND_UP | BEND_DOWN | BEND_BOTH => param == 0.0,
        PWM | SYNC => param == 1.0,
        QUANTIZE | PD_OSC => param == 0.0,
        _ => true,
    }
}

/// the levels of a table (3 an octave) the pitch of a voice moves up by under the map: 3·log2 of its slope at the
/// wrap of the frame (φ = 0), where frames mostly change the fastest (a saw jumps there). A bend of a < 0 and PWM
/// squeeze it (their steepest, (1 - a)/(1 + a) and the slope), a bend of a > 0 stretches it: none (its steepest is
/// the middle; read a level up for it a saw at C0 would lose its harmonics over 18, the renders keep them all), nor
/// Quantize (a step holds a phase: no slope); Sync reads its frame k times as fast at every sample: those of k·f (a
/// saw of the reference at k·f over 12 kHz goes silent, a slave of its levels at the pitch of the note would play).
/// A voice reads them so of PWM and Sync; of a bend of a < 0 sample by sample (`local`)
pub fn wrap_levels(mode: u32, param: f64) -> f64 {
    let slope = match mode {
        BEND_UP | BEND_DOWN | BEND_BOTH if param < 0.0 => (1.0 - param) / (1.0 + param),
        PWM | SYNC => param,
        _ => 1.0,
    };
    if slope > 1.0 {
        3.0 * log2(slope)
    } else {
        0.0
    }
}

/// one phase (0.32) through the map of `mode`: a bend at a, PWM at its slope, Quantize at the share of a step, Sync at
/// its ratio while it holds (as f32: the operations of a lane; Off, a neutral param: none of a voice); PD none (the
/// other oscillator moves it: pd_phases)
pub fn warp_sample(mode: u32, param: f32, phase: u32) -> u32 {
    match mode {
        PD_OSC => phase,
        BEND_UP | BEND_DOWN | BEND_BOTH => {
            let (h, g0, g1) = (1.0 + param, 1.0 - param, param * BEND_SCALE);
            // the phase from 1/2 (d · 2^31), and 2^31 + (1 + a) · it over the denominator
            let d = (phase ^ HALF) as i32 as f32;
            let q = (d * h) / (g0 + g1 * d.abs());
            (q as i32 as u32) ^ HALF
        }
        QUANTIZE => {
            // the phase in steps (y = φN: 2^-24 of a cycle × N / 2^24), the middle of its step k = floor(y + 1/2), k / N
            // (× 2^24 / N) back in 2^-24 of a cycle: past N, the last step, it wraps
            let r = param * TOP;
            let c = 1.0 / r;
            let y = (phase >> 8) as f32 * c;
            let k = floor((y + 0.5) as f64) as f32;
            ((k * r) as i32 as u32) << 8
        }
        // the phase in 2^-24 of a cycle × the ratio, its whole cycles dropped (frac: the shift out of 32 bits)
        SYNC => (((phase >> 8) as f32 * param) as i32 as u32) << 8,
        _ => {
            // the phase in 2^-24 of a cycle × the slope, phase 0 from 1 on
            let y = (phase >> 8) as f32 * param;
            if TOP > y {
                (y as i32 as u32) << 8
            } else {
                0
            }
        }
    }
}

// The levels of a bend of a < 0 sample by sample (the reference, dsp/measurements/warp.json `notes`: the wrap of a
// frame squeezed reads few harmonics, its middle stretched many, a jump there as bright as unwarped): x of the pitch
// plus 3·log2 of the slope of the map at the sample, (1 + a)(1 - a) / den², down by LOCAL_DOWN at most (where it
// stretches the frame) and over a floor that rises to the levels of the wrap as the pitch has few harmonics (from 64
// to 24 at the nyquist: a level a sample of so few harmonics aliased 12 dB over the reference at C7, a level of the
// wrap over the cycle does as it does). Two levels a segment, lo and hi (the least and the most it reads), each sample
// between them at the share its x is at (`local_phases`: into a buffer of shares, the read loops of voice.rs)

// log2(1 + t) over t in [0, 1): a cubic of t (exact at both ends, within 1.1e-3 between)
const LOG2_C1: f32 = 1.420_864_5;
const LOG2_C2: f32 = -0.577_250_66;
const LOG2_C3: f32 = 0.156_386_1;

/// the levels under its pitch a stretched sample reads at most
pub const LOCAL_DOWN: f64 = 3.5;
// log2 of the harmonics of a pitch at the nyquist where the floor of a sample starts to rise (64), and where it is the
// levels of the wrap (24)
const LOCAL_FROM: f64 = 6.0;
const LOCAL_TO: f64 = 4.584962500721156;

/// whether a bend at a (`param`) reads its levels sample by sample
pub fn local(mode: u32, param: f64) -> bool {
    bends(mode) && param < 0.0
}

/// the most levels a bend at a moves the pitch of a sample by (at the wrap, its steepest; the middle, its least,
/// as many down): none at a >= 0
pub fn local_most(a: f64) -> f64 {
    if a < 0.0 {
        3.0 * log2((1.0 - a) / (1.0 + a))
    } else {
        0.0
    }
}

/// the floor of the levels of a sample of a bend whose most is `most` (local_most), a pitch of 2^harmonics harmonics
/// at the nyquist: -LOCAL_DOWN, up to the levels of the wrap as it has fewer
pub fn local_floor(most: f64, harmonics: f64) -> f64 {
    let rise = min(1.0, max(0.0, (LOCAL_FROM - harmonics) / (LOCAL_FROM - LOCAL_TO)));
    -LOCAL_DOWN + rise * (most + LOCAL_DOWN)
}

/// the levels of a segment read sample by sample: the x of its pitch unwarped (a line from x0 by dx a sample), the
/// floor of its levels (a line from f0 by df), the top level that sounds, the two levels read (lo < hi: a sample at
/// the share of hi its x is at)
pub(crate) struct LocalLevels {
    pub x0: f64,
    pub dx: f64,
    pub f0: f64,
    pub df: f64,
    pub top: f64,
    pub lo: f64,
    pub hi: f64,
}

/// a segment of a bend of a < 0 at an end: the most levels the slope of the map moves a sample by at its ends
/// (`local_most` of a there: worked out once a point of the oscillator, not once a voice and segment), the x of its
/// pitch unwarped there, log2 of the harmonics of its pitch at the nyquist there, the top level that sounds, its length
pub(crate) struct LocalLine {
    pub most: (f64, f64),
    pub x: (f64, f64),
    pub harmonics: (f64, f64),
    pub top: f64,
    pub length: f64,
}

/// the levels of a segment (`LocalLine`): the lines of its pitch and of its floor, lo the least x its samples read
/// (the least slope, the floor, the lower pitch), hi the most (the steepest, the higher pitch), under the top (inlined
/// into a segment of the voice read directly: a call of its own there cost a voice moved by an LFO 2 %)
#[inline(always)]
pub(crate) fn local_levels(line: &LocalLine) -> LocalLevels {
    let ((most0, most1), (x0, x1), (h0, h1)) = (line.most, line.x, line.harmonics);
    let (f0, f1) = (local_floor(most0, h0), local_floor(most1, h1));
    let low = max(0.0, min(x0, x1) + max(-max(most0, most1), min(f0, f1)));
    let high = min(line.top, max(x0, x1) + max(most0, most1));
    LocalLevels {
        x0,
        dx: (x1 - x0) / line.length,
        f0,
        df: (f1 - f0) / line.length,
        top: line.top,
        lo: floor(level_x(min(low, line.top))),
        hi: ceil(level_x(max(high, 0.0))),
    }
}

/// warp_phases of a bend of a < 0 (`local`), the share of the level hi of each sample into shares[s0..] (as the
/// phases: whole groups of 4)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn local_phases(
    p0: f64,
    dp: f64,
    levels: &LocalLevels,
    ph: f64,
    inc: f64,
    d_inc: f64,
    buf: &mut [u32],
    shares: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if s1 > s0 + SPAN {
        let (mid, n) = (s0 + SPAN, SPAN as f64);
        let ph = local_phases(p0, dp, levels, ph, inc, d_inc, buf, shares, s0, mid);
        let rest = LocalLevels {
            x0: levels.x0 + levels.dx * n,
            f0: levels.f0 + levels.df * n,
            ..*levels
        };
        return local_phases(
            p0 + dp * n,
            dp,
            &rest,
            ph,
            inc + d_inc * n,
            d_inc,
            buf,
            shares,
            mid,
            s1,
        );
    }
    let mut phases = Phases::new(ph, inc, d_inc);
    if dp == 0.0 {
        local_pass::<false>(&mut phases, p0, dp, levels, buf, shares, s0, s1);
    } else {
        local_pass::<true>(&mut phases, p0, dp, levels, buf, shares, s0, s1);
    }
    phases.end(inc, d_inc, s1.saturating_sub(s0))
}

// (the phases as bend_pass maps them, the same bits; of a still a its 3·log2((1 + a)(1 - a)) once)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn local_pass<const MOVING: bool>(
    phases: &mut Phases,
    p0: f64,
    dp: f64,
    levels: &LocalLevels,
    buf: &mut [u32],
    shares: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let (mut a, step) = param_lanes(p0, dp);
    let (mut x, x_step) = param_lanes(levels.x0, levels.dx);
    let (mut floor, floor_step) = param_lanes(levels.f0, levels.df);
    let (one, zero, scale, half) = (
        F32x4::splat(1.0),
        F32x4::splat(0.0),
        F32x4::splat(BEND_SCALE),
        U32x4::splat(HALF),
    );
    let (three, six) = (F32x4::splat(3.0), F32x4::splat(6.0));
    let share = ShareLanes::new(levels);
    let (mut h, mut g0, mut g1) = (one + a, one - a, a * scale);
    let (mut lead, mut bent) = (three * log2_coarse(h * g0), zero.over(a));
    let mut s = s0;
    while s < s1 {
        let d = phases.group().xor(half).to_f32();
        let den = g0 + g1 * d.abs();
        let q = (d * h) / den;
        q.to_int().xor(half).store(&mut buf[s..s + 4]);
        // the levels of its slope (1 + a)(1 - a) / den² (none at a >= 0), over the floor, under the top
        let up = (lead - six * log2_coarse(den)).or_else(bent, zero);
        share.of(x, up, floor).store(&mut shares[s..s + 4]);
        if MOVING {
            a = a + step;
            (h, g0, g1) = (one + a, one - a, a * scale);
            (lead, bent) = (three * log2_coarse(h * g0), zero.over(a));
        }
        x = x + x_step;
        floor = floor + floor_step;
        phases.next();
        s += 4;
    }
}

// the share of the level hi of a sample from the levels of its slope (`up`), the x of its pitch and its floor: over
// the floor, under the top, the x of its level (level_x: the last LEVEL_BAND of a level a crossfade to the next)
struct ShareLanes {
    top: F32x4,
    band: F32x4,
    band_scale: F32x4,
    lo: F32x4,
    span: F32x4,
}

impl ShareLanes {
    #[inline(always)]
    fn new(levels: &LocalLevels) -> ShareLanes {
        ShareLanes {
            top: F32x4::splat(levels.top as f32),
            band: F32x4::splat((1.0 - LEVEL_BAND) as f32),
            band_scale: F32x4::splat((1.0 / LEVEL_BAND) as f32),
            lo: F32x4::splat(levels.lo as f32),
            span: F32x4::splat((1.0 / (levels.hi - levels.lo)) as f32),
        }
    }

    // of the levels under `top` alone, those read between not known yet (lo and span 0: `at`, not `share`: pd_phases)
    #[inline(always)]
    fn under(top: f64) -> ShareLanes {
        ShareLanes {
            top: F32x4::splat(top as f32),
            band: F32x4::splat((1.0 - LEVEL_BAND) as f32),
            band_scale: F32x4::splat((1.0 / LEVEL_BAND) as f32),
            lo: F32x4::splat(0.0),
            span: F32x4::splat(0.0),
        }
    }

    #[inline(always)]
    fn of(&self, x: F32x4, up: F32x4, floor: F32x4) -> F32x4 {
        self.share(self.at(x + up.max(floor)))
    }

    // the x of the level read at `level` (under the top, not under 0) between the levels (level_x)
    #[inline(always)]
    fn at(&self, level: F32x4) -> F32x4 {
        let (one, zero) = (F32x4::splat(1.0), F32x4::splat(0.0));
        let level = level.min(self.top).max(zero);
        let whole = level.floor();
        whole + ((level - whole - self.band) * self.band_scale).max(zero).min(one)
    }

    // the share of hi at that x
    #[inline(always)]
    fn share(&self, at: F32x4) -> F32x4 {
        let (one, zero) = (F32x4::splat(1.0), F32x4::splat(0.0));
        ((at - self.lo) * self.span).max(zero).min(one)
    }
}

/// local_phases of a still a in two: the phases, and the levels of the slope of each sample into ups[s0..] (`up` of
/// local_pass: of a and the phase alone, whatever the pitch of the voice; whole groups of 4), the shares of them by
/// `local_shares` (the cycle of a warped mix: the voices of a unison share the first, voice.rs WarpedCycle)
#[inline(never)]
pub(crate) fn local_ups(
    a: f64,
    ph: f64,
    inc: f64,
    buf: &mut [u32],
    ups: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if s1 > s0 + SPAN {
        let mid = s0 + SPAN;
        let ph = local_ups(a, ph, inc, buf, ups, s0, mid);
        return local_ups(a, ph, inc, buf, ups, mid, s1);
    }
    let mut phases = Phases::new(ph, inc, 0.0);
    let (a, _) = param_lanes(a, 0.0);
    let (one, zero, scale, half) = (
        F32x4::splat(1.0),
        F32x4::splat(0.0),
        F32x4::splat(BEND_SCALE),
        U32x4::splat(HALF),
    );
    let (three, six) = (F32x4::splat(3.0), F32x4::splat(6.0));
    let (h, g0, g1) = (one + a, one - a, a * scale);
    let (lead, bent) = (three * log2_coarse(h * g0), zero.over(a));
    let mut s = s0;
    while s < s1 {
        let d = phases.group().xor(half).to_f32();
        let den = g0 + g1 * d.abs();
        let q = (d * h) / den;
        q.to_int().xor(half).store(&mut buf[s..s + 4]);
        (lead - six * log2_coarse(den))
            .or_else(bent, zero)
            .store(&mut ups[s..s + 4]);
        phases.next();
        s += 4;
    }
    phases.end(inc, 0.0, s1.saturating_sub(s0))
}

/// the shares local_phases gives the samples s0..s1 of a still a whose `up` are ups[s0..] (local_ups), into
/// shares[s0..] (whole groups of 4; the pitch and the floor as its lanes step them)
#[inline(never)]
pub(crate) fn local_shares(levels: &LocalLevels, ups: &[f32], shares: &mut [f32], s0: usize, s1: usize) {
    if s1 > s0 + SPAN {
        let (mid, n) = (s0 + SPAN, SPAN as f64);
        local_shares(levels, ups, shares, s0, mid);
        let rest = LocalLevels {
            x0: levels.x0 + levels.dx * n,
            f0: levels.f0 + levels.df * n,
            ..*levels
        };
        return local_shares(&rest, ups, shares, mid, s1);
    }
    let (mut x, x_step) = param_lanes(levels.x0, levels.dx);
    let (mut floor, floor_step) = param_lanes(levels.f0, levels.df);
    let share = ShareLanes::new(levels);
    let mut s = s0;
    while s < s1 {
        let up = F32x4::load(&ups[s..s + 4]);
        share.of(x, up, floor).store(&mut shares[s..s + 4]);
        x = x + x_step;
        floor = floor + floor_step;
        s += 4;
    }
}

// log2 of lanes over 0 within 1.1e-3 (a level of a sample within 1e-2 of its slope's): the exponent of their bits and
// a cubic of the mantissa, no division
#[inline(always)]
fn log2_coarse(x: F32x4) -> F32x4 {
    let bits = x.bits();
    let exponent = bits.shifted(23).to_f32() - F32x4::splat(127.0);
    let mantissa = F32x4::from_bits(bits.and(U32x4::splat(0x007f_ffff)).or(U32x4::splat(0x3f80_0000)));
    let t = mantissa - F32x4::splat(1.0);
    exponent + t * (F32x4::splat(LOG2_C1) + t * (F32x4::splat(LOG2_C2) + t * F32x4::splat(LOG2_C3)))
}

// PD (voice.rs render_voices_pd): the phase of each sample moved by y = d·(1 + PD_GAIN·m) cycles, m the signal of the
// other oscillator there, d the depth (a line over a segment); each sample read on the levels of its frequency, the
// step of its phase |inc + y - y before| (the reference at its default quality is the ideal PD of a saw within 3 dB a
// third of an octave to 10 kHz: `pdNotes`): x = lead + 3·log2 of it (lead: the x of a step of a cycle a sample, and
// `pd_lead` of its depth: the sidebands past the step of a sample), never
// more than LOCAL_DOWN under the x of the pitch (a phase that stands still or turns back reads the levels of its pitch
// stretched: as a bend of a < 0), under the top level that sounds. Two levels a segment, lo and hi (the least and the
// most it reads), each sample between them at the share its x is at, as a bend of a < 0 reads them; the levels of a
// whole sample of the reference are its own, its aliasing at 1× over ours (`pdAliasing`; at C7 at 0.25 by `pd_lead`)

/// a segment of a voice under PD: its depth (cycles) from d0 by dd a sample, the lead of its levels (lead + 3·log2 of
/// the step of a sample is its x: offset + 3·log2 of the rate, a glide of its levels on it) from l0 by dl, the x of
/// its pitch from x0 by dx (the floor of a sample LOCAL_DOWN under it), the top level that sounds, and y of the sample
/// before it (NaN: none, the first sample steps as its pitch)
pub(crate) struct PdLine {
    pub d: (f64, f64),
    pub lead: (f64, f64),
    pub x: (f64, f64),
    pub top: f64,
    pub last: f32,
}

/// the phases of the samples s0..s1 (whole groups of 4) of a voice under PD (`line`; m of each sample in taps[s0..]),
/// into buf[s0..], and the share of the level hi of each into shares[s0..] (none while lo = hi); the phase after them,
/// lo, hi and y of the sample s1 - 1 (not inlined: once a segment of a voice under PD)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn pd_phases(
    line: &PdLine,
    ph: f64,
    inc: f64,
    d_inc: f64,
    taps: &[f32],
    buf: &mut [u32],
    shares: &mut [f32],
    s0: usize,
    s1: usize,
) -> (f64, usize, usize, f32) {
    let mut phases = Phases::new(ph, inc, d_inc);
    let (mut d, d_step) = param_lanes(line.d.0, line.d.1);
    let (mut lead, lead_step) = param_lanes(line.lead.0, line.lead.1);
    let (mut least_x, least_step) = param_lanes(line.x.0 - LOCAL_DOWN, line.x.1);
    let (mut step, step_step) = param_lanes(inc, d_inc);
    let (one, three, gain, top) = (
        F32x4::splat(1.0),
        F32x4::splat(3.0),
        F32x4::splat(PD_GAIN),
        F32x4::splat(TOP),
    );
    let levels = ShareLanes::under(line.top);
    let (mut least, mut most) = (F32x4::splat(f32::INFINITY), F32x4::splat(f32::NEG_INFINITY));
    // (y of the sample before the first: none, its own, a step of the pitch alone)
    let first = d.lanes()[0] * (1.0 + PD_GAIN * taps[s0]);
    let mut before = F32x4::splat(if line.last.is_nan() { first } else { line.last });
    let mut s = s0;
    while s < s1 {
        let y = d * (one + gain * F32x4::load(&taps[s..s + 4]));
        // (y in 2^-24 of a cycle, its whole cycles dropped by the shift: under 2^7 of them, as a lane of i32)
        phases
            .group()
            .plus((y * top).to_int().shifted_left(8))
            .store(&mut buf[s..s + 4]);
        let moved = step + (y - before.pick::<3, 4, 5, 6>(y));
        let at = levels.at((lead + three * log2_coarse(moved.abs())).max(least_x));
        at.store(&mut shares[s..s + 4]);
        // (the least and the most of the samples of the segment: not those past its end)
        let (low, high) = if s + 4 <= s1 {
            (at, at)
        } else {
            let past = U32x4::new(0, 1, 2, 3).not_above(U32x4::splat((s1 - s - 1) as u32));
            (
                at.or_else(past, F32x4::splat(f32::INFINITY)),
                at.or_else(past, F32x4::splat(f32::NEG_INFINITY)),
            )
        };
        least = least.min(low);
        most = most.max(high);
        before = y;
        d = d + d_step;
        lead = lead + lead_step;
        least_x = least_x + least_step;
        step = step + step_step;
        phases.next();
        s += 4;
    }
    // (the least and the most of the lanes into all four)
    let least = least.min(least.pick::<2, 3, 0, 1>(least));
    let most = most.max(most.pick::<2, 3, 0, 1>(most));
    let lo = floor(least.min(least.pick::<1, 0, 3, 2>(least)).lanes()[0] as f64) as usize;
    let hi = ceil(most.max(most.pick::<1, 0, 3, 2>(most)).lanes()[0] as f64) as usize;
    if hi > lo {
        let shares_of = ShareLanes {
            lo: F32x4::splat(lo as f32),
            span: F32x4::splat((1.0 / (hi - lo) as f64) as f32),
            ..levels
        };
        let mut s = s0;
        while s < s1 {
            shares_of
                .share(F32x4::load(&shares[s..s + 4]))
                .store(&mut shares[s..s + 4]);
            s += 4;
        }
    }
    let last = before.lanes()[(s1 - 1 - (s - 4)) & 3];
    (phases.end(inc, d_inc, s1 - s0), lo, hi, last)
}

/// the phases of the samples s0..s1 of a voice (its phase ph, its step inc moving by d_inc a sample, as the read loops
/// step them) through the map of a bend (`bend`) or PWM, the param of its line (`line_param`) from p0 moving by dp a
/// sample, into buf[s0..] (whole groups of 4: up to 3 past s1); the phase after them, as a read loop returns it (not
/// inlined: once a span of a warped voice, out of render_voices)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn warp_phases(
    bend: bool,
    p0: f64,
    dp: f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    buf: &mut [u32],
    s0: usize,
    s1: usize,
) -> f64 {
    if s1 > s0 + SPAN {
        let (mid, n) = (s0 + SPAN, SPAN as f64);
        let ph = warp_phases(bend, p0, dp, ph, inc, d_inc, buf, s0, mid);
        return warp_phases(bend, p0 + dp * n, dp, ph, inc + d_inc * n, d_inc, buf, mid, s1);
    }
    let mut phases = Phases::new(ph, inc, d_inc);
    match (bend, dp == 0.0) {
        (true, true) => bend_pass::<false>(&mut phases, p0, dp, buf, s0, s1),
        (true, false) => bend_pass::<true>(&mut phases, p0, dp, buf, s0, s1),
        // (a still edge: its slope, the bits of warp_sample)
        (false, true) => pwm_pass(&mut phases, 1.0 / p0, TOP, buf, s0, s1),
        (false, false) => pwm_line_pass(&mut phases, p0, dp, buf, s0, s1),
    }
    phases.end(inc, d_inc, s1.saturating_sub(s0))
}

// the param at the four samples of a group and its step to the next group
#[inline(always)]
fn param_lanes(p0: f64, dp: f64) -> (F32x4, F32x4) {
    (
        F32x4::new(
            p0 as f32,
            (p0 + dp) as f32,
            (p0 + 2.0 * dp) as f32,
            (p0 + 3.0 * dp) as f32,
        ),
        F32x4::splat((4.0 * dp) as f32),
    )
}

// the phases of a group through a bend: h = 1 + a, g0 = 1 - a, g1 = a · BEND_SCALE, `half` HALF in its lanes (the
// passes and the loop of a table under a still map, voice.rs render11_mapped: the same operations)
#[inline(always)]
pub(crate) fn bend_lanes(phases: U32x4, h: F32x4, g0: F32x4, g1: F32x4, half: U32x4) -> U32x4 {
    let d = phases.xor(half).to_f32();
    let q = (d * h) / (g0 + g1 * d.abs());
    q.to_int().xor(half)
}

// the phases of a group through PWM at its slope, `top` 2^24 in its lanes
#[inline(always)]
pub(crate) fn pwm_lanes(phases: U32x4, slope: F32x4, top: F32x4) -> U32x4 {
    let y = phases.shifted(8).to_f32() * slope;
    y.to_int().shifted_left(8).and(top.over(y))
}

// what bend_lanes takes of a still a: h, g0, g1 and HALF (pwm_lanes the slope and its top: 2^24 of PWM; Sync at a
// still ratio k with no drift the lanes of PWM at k with no edge, every y under the infinity: none cut to 0, the bits
// of warp_sample)
#[inline(always)]
pub(crate) fn bend_consts(a: f64) -> (F32x4, F32x4, F32x4, U32x4) {
    let (a, one) = (F32x4::splat(a as f32), F32x4::splat(1.0));
    (one + a, one - a, a * F32x4::splat(BEND_SCALE), U32x4::splat(HALF))
}

// (loops of their own, not inlined: called once a span of a warped voice)
#[inline(never)]
fn bend_pass<const MOVING: bool>(
    phases: &mut Phases,
    p0: f64,
    dp: f64,
    buf: &mut [u32],
    s0: usize,
    s1: usize,
) {
    let (mut a, step) = param_lanes(p0, dp);
    let (one, scale, half) = (F32x4::splat(1.0), F32x4::splat(BEND_SCALE), U32x4::splat(HALF));
    let (mut h, mut g0, mut g1) = (one + a, one - a, a * scale);
    let mut s = s0;
    while s < s1 {
        bend_lanes(phases.group(), h, g0, g1, half).store(&mut buf[s..s + 4]);
        if MOVING {
            a = a + step;
            (h, g0, g1) = (one + a, one - a, a * scale);
        }
        phases.next();
        s += 4;
    }
}

// (`top`: 2^24 of PWM, the infinity of Sync: no edge)
#[inline(never)]
fn pwm_pass(phases: &mut Phases, slope: f64, top: f32, buf: &mut [u32], s0: usize, s1: usize) {
    let (slope, top) = (F32x4::splat(slope as f32), F32x4::splat(top));
    let mut s = s0;
    while s < s1 {
        pwm_lanes(phases.group(), slope, top).store(&mut buf[s..s + 4]);
        phases.next();
        s += 4;
    }
}

// PWM whose edge moves: its edge a line from e0 by de a sample (lanes of f32 added up: never under 1/PWM_MAX), each
// phase over it (a division a group)
#[inline(never)]
fn pwm_line_pass(phases: &mut Phases, e0: f64, de: f64, buf: &mut [u32], s0: usize, s1: usize) {
    let (mut edge, step) = param_lanes(e0, de);
    let (least, top) = (F32x4::splat((1.0 / PWM_MAX) as f32), F32x4::splat(16777216.0));
    let mut s = s0;
    while s < s1 {
        let y = phases.group().shifted(8).to_f32() / edge.max(least);
        y.to_int()
            .shifted_left(8)
            .and(top.over(y))
            .store(&mut buf[s..s + 4]);
        edge = edge + step;
        phases.next();
        s += 4;
    }
}

/// the line of the ratio of Sync over a segment: k at its first sample, its step a sample, the step of k into its first
/// sample from the sample before it (the last of the segment before, of the block before; 0 at a note), and the phase
/// (0.32) of the voice at that sample as its lanes played it (`before`, voice::lane_at: whether the first sample wraps,
/// its phase under that one. Stepped back by the step of its own segment it was wrong where the pitch steps at the
/// edge of a block; from the phase of the doubles the segment starts at, off the lanes of a moving pitch by a few
/// hundred 2^-32: a wrap just there missed, the drift on for a cycle)
#[derive(Clone, Copy)]
pub(crate) struct SyncLine {
    pub(crate) k: f64,
    pub(crate) dk: f64,
    pub(crate) step: f64,
    pub(crate) before: u32,
}

impl SyncLine {
    /// whether it moves the drift of a voice at `drift`: k moves, or a drift goes on to the next wrap (else the
    /// phases are the map of k as it holds: w = frac(kφ), a warped mix of it plays)
    pub(crate) fn drifts(&self, drift: f64) -> bool {
        drift != 0.0 || self.dk != 0.0 || self.step != 0.0
    }
}

/// the phases of the samples s0..s1 of a voice (its phase ph, its step inc moving by d_inc a sample, as the read loops
/// step them) through Sync as it runs: w = frac(kφ - drift) of each sample, k on its `line`, the drift (2^-24 of a
/// cycle) the one of the sample before plus the step of k into it times its phase, 0 at a wrap of the voice (its phase
/// under the one before: the slave restarts at kφ there), `drift` the one of the sample before s0; so each sample
/// steps the slave by the k of the one before times its step (the reference runs at the ratio of each sample; its
/// renders don't tell which of the two). Into buf[s0..] (whole groups of
/// 4: up to 3 past s1); the phase after them and the drift at s1 - 1. A drift of 0 and a still k: the map of k, the
/// bits of warp_sample (not inlined: once a span of a voice of Sync, apart from warp_phases, which the other modes
/// call as they did)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn sync_phases(
    line: SyncLine,
    drift: f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    buf: &mut [u32],
    s0: usize,
    s1: usize,
) -> (f64, f64) {
    if s1 > s0 + SPAN {
        let (mid, n) = (s0 + SPAN, SPAN as f64);
        let (ph, drift) = sync_phases(line, drift, ph, inc, d_inc, buf, s0, mid);
        let rest = SyncLine {
            k: line.k + line.dk * n,
            dk: line.dk,
            step: line.dk,
            before: lane_at(ph, inc, d_inc, SPAN as u32 - 1),
        };
        return sync_phases(rest, drift, ph, inc + d_inc * n, d_inc, buf, mid, s1);
    }
    let mut phases = Phases::new(ph, inc, d_inc);
    let drift = if line.drifts(drift) {
        sync_pass(&mut phases, line.before, line, drift, buf, s0, s1)
    } else {
        // (a still ratio and no drift: the lanes of PWM at k with no edge, the bits of warp_sample)
        pwm_pass(&mut phases, line.k, f32::INFINITY, buf, s0, s1);
        0.0
    };
    (phases.end(inc, d_inc, s1.saturating_sub(s0)), drift)
}

// the lanes of x where those of `kept` are set, else +0
#[inline(always)]
fn kept_lanes(x: F32x4, kept: U32x4) -> F32x4 {
    F32x4::from_bits(x.bits().and(kept))
}

// Sync with a drift: per group of 4 the drift of each sample, d = kept · (d before + step of k · φ) (kept: no wrap into
// it), as a sum over the lanes (two steps of the pairs (x, kept): x + kept · x of the lane 1 then 2 before, the
// masks anded alike) plus the drift of the group before where no lane since wrapped; then w = φk - d. The drift of
// the last group goes on in all four lanes (the next sum adds it where it is kept). k of each sample k0 + dk·i (not
// stepped a group at a time: the f32 of its steps added up would bend the slave against the drift, which steps by dk
// exactly, a few millionths of a cycle a segment, a stair of its edges)
#[inline(never)]
fn sync_pass(
    phases: &mut Phases,
    before: u32,
    line: SyncLine,
    drift: f64,
    buf: &mut [u32],
    s0: usize,
    s1: usize,
) -> f64 {
    if s1 <= s0 {
        return drift;
    }
    let (k0, dk) = (F32x4::splat(line.k as f32), F32x4::splat(line.dk as f32));
    let (mut index, four) = (F32x4::new(0.0, 1.0, 2.0, 3.0), F32x4::splat(4.0));
    let (zero, all) = (F32x4::splat(0.0), U32x4::splat(u32::MAX));
    // the step of k into each sample: into s0 from the sample before it, then the step of the line
    let mut steps = F32x4::new(line.step as f32, line.dk as f32, line.dk as f32, line.dk as f32);
    let mut carry = F32x4::splat(drift as f32);
    let mut last = U32x4::splat(before);
    let mut drifts = carry;
    let mut s = s0;
    while s < s1 {
        let now = phases.group();
        let kept = last.pick::<3, 4, 5, 6>(now).not_above(now);
        let at = now.shifted(8).to_f32();
        let x = kept_lanes(steps * at, kept);
        let x = x + kept_lanes(zero.pick::<0, 4, 5, 6>(x), kept);
        let kept = kept.and(all.pick::<0, 4, 5, 6>(kept));
        let x = x + kept_lanes(zero.pick::<0, 1, 4, 5>(x), kept);
        let kept = kept.and(all.pick::<0, 1, 4, 5>(kept));
        drifts = x + kept_lanes(carry, kept);
        (at * (k0 + dk * index) - drifts)
            .to_int()
            .shifted_left(8)
            .store(&mut buf[s..s + 4]);
        carry = drifts.pick::<3, 3, 3, 3>(drifts);
        last = now;
        index = index + four;
        steps = dk;
        phases.next();
        s += 4;
    }
    // (the drift of s1 - 1: a lane of the last group, which starts at s - 4)
    drifts.lanes()[s1 + 3 - s] as f64
}

// Quantize between two samples. A step that jumps between two samples of a voice jumps there at once in the read of
// its phase: the jump aliases (the renders at 1x, an oversampled staircase, 6 to 17 dB under that at C6 and C7). The
// jump between samples n and n + 1 is taken as one at the centroid of the edges of the phase between them (an edge of
// a step 1, the wrap of the cycle N - K, K the last step: where many fall between two samples, of their sum) and
// smoothed as a band-limited step of two samples there (a polyBLEP of the samples either side: no read more, the
// values of the samples read through the map), then the three taps of SHARPEN on what it changed (-c, 1 + 2c, -c: a
// polyBLEP of two samples is the triangle under its jump, 3 dB under at 15 kHz; with them 1 to 2), faded out from
// FADE_FROM to FADE_TO edges a sample either way (|d|: many steps a sample are the frame as it is, a sum of them
// smoothed so only lost its highs; a knob from 0, 2^24 steps a sample at once, plays as off, and so does the phase in
// steps that falls by hundreds a sample as its N comes down from there, as one that rises). A saw at C6 and C7
// aliases up to 10 dB under the reference at the knobs of its renders, at worst as it does
// (dsp/measurements/warp.json `aliasing`: 0.2 dB under it at C6 at 0.4, 0.3 dB over it at C7 at 0.5); over 15 kHz its
// notes lose up to 1.2 dB more than the naive steps (`notes`). A sample with no jump within two of it is the read as
// it is (the bits of the map alone): a span with none, or of a still share whose jumps all fade out, is read as the
// other maps read it (no work of the smoothing: the smoothing of a voice cost one and a half times the rest of it).
// The passes of a span (voice.rs render_quantized): quantize_phases (its phases from EXT samples before it to EXT
// after it, buffer index s + EXT), the reads into a buffer of their values at those samples, then smooth_steps into
// the output; a still share whose edges are few (WINDOWS) in windows around them, the values of the samples between
// added into the output as they are (smooth_windows: the same bits)

/// the samples a span of Quantize reads before and after it (two either side of a sample a jump smooths)
pub(crate) const EXT: usize = 2;
const SHARPEN: f32 = 0.1;
const FADE_FROM: f32 = 3.0;
const FADE_TO: f32 = 6.0;
// a margin over FADE_TO steps a sample of a still share that leaves its span unsmoothed (quantize_phases)
const FADED: f64 = 1.02;
// the edges a sample of a still share under which smooth_steps skips a group with none (the same bits: its time
// alone; under a moving share the groups with and without one alternate as no branch foresees: 3 to 7 % slower)
const SPARSE: f64 = 0.2;
// the edges a sample of a still share under which a span is smoothed in windows around them (smooth_windows: `voice
// u8 warp quantize k0.9`, 0.014 edges a sample, 10 to 15 % faster, `scope chord warp quantize` 3 %; at 0.1 and over
// the chord slower, at 0.2 `k0.5` 10 %: a window costs about what it spares of a few groups), and the groups of 4 its
// scan of the edges skips at once where none is
const WINDOWS: f64 = 0.05;
const RUN: usize = 4;

// the phases of a group through Quantize at the lanes of its step r = 2^24 / N and c = 1 / r: the phases, the
// phase in steps y = φN and its step k = floor(y + 1/2)
#[inline(always)]
fn quantize_lanes(phases: U32x4, r: F32x4, c: F32x4, half: F32x4) -> (U32x4, F32x4, F32x4) {
    let y = phases.shifted(8).to_f32() * c;
    let k = (y + half).floor();
    ((k * r).to_int().shifted_left(8), y, k)
}

// the lanes of r and c at the shares of a step `s` (a line from or to 0 in steps of QUANTIZE_LEAST at least)
#[inline(always)]
fn quantize_consts(s: F32x4) -> (F32x4, F32x4) {
    let r = s.max(F32x4::splat(QUANTIZE_LEAST)) * F32x4::splat(TOP);
    (r, F32x4::splat(1.0) / r)
}

/// the phases of the samples s0 - EXT..s1 + EXT of a voice (its phase ph at s0, its step inc moving by d_inc a
/// sample, as the read loops step them) through Quantize, the share of a step a line from p0 at s0 by dp a sample:
/// into phases[s0..s1 + 2 EXT] (sample s at s + EXT; whole groups of 4: up to 3 past it), their phases in steps
/// into ys alike; whether a step jumps between two of them where smooth_steps would not fade it out (none: no
/// smoothing, it would change no bit). The first segment of a note (`onset`): nothing sounded before it, its samples
/// before it hold its first one (stepped back from a phase of 0 they were in the last step of a cycle: a wrap smoothed
/// into the first sample, a click of half its jump the steps never play). Not inlined: once a span of a voice under
/// Quantize
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn quantize_phases(
    p0: f64,
    dp: f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    onset: bool,
    phases: &mut [u32],
    ys: &mut [f32],
    s0: usize,
    s1: usize,
) -> bool {
    let before = if onset { 0 } else { EXT };
    let jumps = quantize_span(p0, dp, ph, inc, d_inc, phases, ys, (s0, s1), (before, EXT));
    if onset {
        let first = s0 + EXT;
        let (phase, y) = (phases[first], ys[first]);
        phases[s0..first].fill(phase);
        ys[s0..first].fill(y);
    }
    // (a still share whose steps go by FADE_TO a sample or more at every sample, by FADED more than that: under the
    // rounding of the phases in steps, every jump faded out; a moving share moves the phase in steps of a sample
    // by the change of N too)
    let slowest = min(inc - d_inc * EXT as f64, inc + d_inc * (s1 - s0 + EXT) as f64);
    jumps && !(dp == 0.0 && slowest >= FADE_TO as f64 * FADED * max(p0, QUANTIZE_LEAST as f64))
}

// the samples s0 - before..s1 + after (a span from the phase ph at s0) at buffer index s + EXT, SPAN samples at most
// a pass (the lanes of a still phase add up its low bits over SPAN): longer, in two from the phase the first ends at
#[allow(clippy::too_many_arguments)]
fn quantize_span(
    p0: f64,
    dp: f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    phases: &mut [u32],
    ys: &mut [f32],
    (s0, s1): (usize, usize),
    (before, after): (usize, usize),
) -> bool {
    if s1 + after > s0 + SPAN - before {
        let mid = s0 + SPAN - before;
        let n = (mid - s0) as f64;
        let first = quantize_span(p0, dp, ph, inc, d_inc, phases, ys, (s0, mid), (before, 0));
        let ph = crate::voice::fixed_end(ph, inc, d_inc, s0, mid);
        let (p, inc) = (p0 + dp * n, inc + d_inc * n);
        let second = quantize_span(p, dp, ph, inc, d_inc, phases, ys, (mid, s1), (0, after));
        // (the samples either side of the cut: a step between them too)
        let step = |y: f32| floor((y + 0.5) as f64);
        return first || second || step(ys[mid + EXT - 1]) != step(ys[mid + EXT]);
    }
    let mut lanes = Phases::before(ph, inc, d_inc, before as u32);
    let (i0, i1) = (s0 + EXT - before, s1 + EXT + after);
    let p = p0 - dp * before as f64;
    if dp == 0.0 {
        quantize_pass::<false>(&mut lanes, p, dp, phases, ys, i0, i1)
    } else {
        quantize_pass::<true>(&mut lanes, p, dp, phases, ys, i0, i1)
    }
}

// (MOVING: the share of a step a line, r and c a division a group)
#[inline(never)]
fn quantize_pass<const MOVING: bool>(
    phases: &mut Phases,
    p0: f64,
    dp: f64,
    buf: &mut [u32],
    ys: &mut [f32],
    i0: usize,
    i1: usize,
) -> bool {
    let half = F32x4::splat(0.5);
    let (mut s, step) = param_lanes(p0, dp);
    // (still: the bits of warp_sample, its share as f32: 1/1024 at least, over QUANTIZE_LEAST)
    let (mut r, mut c) = quantize_consts(s);
    // the steps of the samples before those of a group (the first sample: its own), the lanes where they are the same
    let (_, _, first) = quantize_lanes(phases.group(), r, c, half);
    let mut before = first.pick::<0, 0, 0, 0>(first);
    let mut same = U32x4::splat(u32::MAX);
    let mut i = i0;
    while i < i1 {
        let (mapped, y, k) = quantize_lanes(phases.group(), r, c, half);
        mapped.store(&mut buf[i..i + 4]);
        y.store(&mut ys[i..i + 4]);
        same = same.and(k.equal(before.pick::<3, 4, 5, 6>(k)));
        before = k;
        if MOVING {
            s = s + step;
            (r, c) = quantize_consts(s);
        }
        phases.next();
        i += 4;
    }
    !same.all()
}

/// the values the reads of a span of Quantize left at its samples s0 - EXT..s1 + EXT (`values`, at s + EXT as
/// quantize_phases left their phases in steps in ys, the share of a step there a line from p0 at s0 by dp) added
/// into out[s0..s1], each jump between two samples smoothed. ys and `jumps` are its work (the length of values:
/// s1 + 2 EXT and a group past it); inc the step of the phase a sample at s0 (a group with no edge is skipped where
/// a still share has few). Not inlined: once a span of a voice under Quantize whose steps jump
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn smooth_steps(
    p0: f64,
    dp: f64,
    inc: f64,
    values: &[f32],
    ys: &mut [f32],
    jumps: &mut [f32],
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    smooth_span(&Share::new(p0, dp, inc), values, ys, jumps, out, s0, s1);
}

// N, the last step K (of the last phase of the cycle: 1 / the step of a cycle) and the wrap of the cycle in steps,
// N - K, at the lanes of the share of a step s
#[inline(always)]
fn share_consts(s: F32x4) -> (F32x4, F32x4, F32x4) {
    let (top, last, half) = (F32x4::splat(TOP), F32x4::splat(TOP - 1.0), F32x4::splat(0.5));
    let (_, c) = quantize_consts(s);
    let (n, k_last) = (c * top, (last * c + half).floor());
    (n, k_last, n - k_last)
}

// the share of a step of a span of smooth_steps at the pairs of its first group (s0 - EXT on: a line from p0 at s0 by
// dp a sample) and its move a group, share_consts of a still one once (a moving one: at each group that has an
// edge), and whether a group with no edge is skipped (a still share whose edges are under SPARSE a sample; else, and
// under a moving one, its edges irregular, a branch no group takes)
struct Share {
    s: F32x4,
    step: F32x4,
    still: (F32x4, F32x4, F32x4),
    moving: bool,
    sparse: bool,
}

impl Share {
    fn new(p0: f64, dp: f64, inc: f64) -> Self {
        let (s, step) = param_lanes(p0 - dp * EXT as f64, dp);
        let (moving, sparse) = (dp != 0.0, dp == 0.0 && inc < SPARSE * p0);
        Share {
            s,
            step,
            still: share_consts(s),
            moving,
            sparse,
        }
    }
}

// smooth_steps of s0..s1 by its Share (a still one from any sample: smooth_windows; inlined into both)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn smooth_span(
    share: &Share,
    values: &[f32],
    ys: &mut [f32],
    jumps: &mut [f32],
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let (zero, one, half) = (F32x4::splat(0.0), F32x4::splat(1.0), F32x4::splat(0.5));
    let (fade_to, fade_scale) = (F32x4::splat(FADE_TO), F32x4::splat(1.0 / (FADE_TO - FADE_FROM)));
    let (mut s, step, still, sparse) = (share.s, share.step, share.still, share.sparse);
    // the jump between samples j and j + 1 (buffer index j: from s0 - EXT, as far as the samples after s1 read
    // them): `jumps` the jump (0 where none); the share of it the sample before takes ((1 - p)² / 2, p where the jump
    // is between them) less the one the sample takes back of the jump before it (p² / 2): in ys, in place of the ys
    // they read (`behind`: those of a group, its last for the next one)
    let mut behind = zero;
    let mut j = s0;
    while j < s1 + 2 * EXT - 1 {
        let (y0, y1) = (F32x4::load(&ys[j..j + 4]), F32x4::load(&ys[j + 1..j + 5]));
        let (k0, k1) = ((y0 + half).floor(), (y1 + half).floor());
        // (no edge between the samples of a group: no jump, nothing to take; the same step either side is no wrap,
        // which takes a phase in steps down by over N/2, a step at least)
        let (ahead, back, jump) = if sparse && k0.equal(k1).all() {
            (zero, zero, zero)
        } else {
            let (n, k_last, omega) = if share.moving { share_consts(s) } else { still };
            // (the cycle wrapped between them: a phase in steps down by over N/2, a moving N never moves it so far)
            let wrapped = (y0 - y1).over(n * half);
            let k_end = k_last.or_else(wrapped, k1);
            let wrap = omega.or_else(wrapped, zero);
            let next = k1.or_else(wrapped, zero);
            let n_wrap = n.or_else(wrapped, zero);
            let d = (y1 + n_wrap) - y0;
            // the edges: those of the cycle of y0 (k_end - k0, their middle (k0 + k_end) / 2), the wrap, those of
            // the next cycle (k1, their middle N + k1 / 2): their sum and their moment from y0
            let count = k_end - k0;
            let sum = (count + wrap) + next;
            let none = sum.equal(zero);
            let moment =
                count * ((k0 + k_end) * half - y0) + wrap * (n - y0) + next * ((n_wrap + k1 * half) - y0);
            let p = (moment / (one.or_else(none, sum) * d)).max(zero).min(one);
            let p = zero.or_else(none, p);
            let weight = ((fade_to - d.abs()) * fade_scale).max(zero).min(one);
            let jump = zero.or_else(
                none,
                (F32x4::load(&values[j + 1..j + 5]) - F32x4::load(&values[j..j + 4])) * weight,
            );
            let q = one - p;
            (jump * (q * q * half), jump * (p * p * half), jump)
        };
        (ahead - behind.pick::<3, 4, 5, 6>(back)).store(&mut ys[j..j + 4]);
        jump.store(&mut jumps[j..j + 4]);
        behind = back;
        s = s + step;
        j += 4;
    }
    // sample s at b = s + EXT: its value, its blep (e: in ys), and the taps of SHARPEN on e and on the jumps either
    // side, -c e(b - 1) + (1 + 2c) e(b) - c e(b + 1) + c (jump(b - 1) - jump(b)); a group with no jump within two of
    // its samples (jump(b - 2..b + 4)) its values as they are
    let (c, middle) = (F32x4::splat(SHARPEN), F32x4::splat(1.0 + 2.0 * SHARPEN));
    let at = |buffer: &[f32], b: usize| F32x4::load(&buffer[b..b + 4]);
    let mut i = s0;
    while i < s1 {
        let b = i + EXT;
        let e = at(ys, b);
        let around = at(ys, b - 1) + at(ys, b + 1);
        let edges = at(jumps, b - 1) - at(jumps, b);
        crate::voice::add4(
            out,
            i,
            s1,
            at(values, b) + ((e * middle - around * c) + edges * c),
        );
        i += 4;
    }
}

/// whether a span of Quantize is smoothed in windows around its edges (smooth_windows): a still share (dp 0) whose
/// phase in steps goes by under WINDOWS edges a sample (inc, the step of its phase a sample, by N = 1 / p0)
pub(crate) fn few_edges(p0: f64, dp: f64, inc: f64) -> bool {
    dp == 0.0 && inc < WINDOWS * p0
}

/// smooth_steps of a span s0..s1 of a still share of a step p0 (few_edges; its phase stepped by inc, moving by d_inc
/// a sample), in windows around the edges of its phases in steps (ys as quantize_phases left them: two samples in two
/// steps): the samples their jumps smooth (from two before the pair to two after it, in whole groups of 4 from s0;
/// the windows within a group of each other one) smoothed as a span of their own, the values of those between added
/// into out as they are. The bits of smooth_steps over the span: a jump is the same in a pass from anywhere (the share
/// still), the next window starts a group or more past the phases in steps the one before wrote over, and a sample
/// with no jump within two of it adds its value as the span adds it (out + v, out + (v + 0): v the read of a buffer
/// of 0, never -0). Not inlined: once a span of a voice under Quantize (its windows the passes of smooth_span, the
/// share made once)
#[inline(never)]
pub(crate) fn smooth_windows(
    (p0, inc, d_inc): (f64, f64, f64),
    (values, ys, jumps): (&[f32], &mut [f32], &mut [f32]),
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let length = s1 - s0;
    let half = F32x4::splat(0.5);
    // whether a pair of the group m (samples j and j + 1 at buffer index j = s0 + 4m..s0 + 4m + 4, as smooth_steps
    // takes them) is in two steps: its jumps smooth the samples 4m - 3..4m + 3 from s0, the groups m - 1 and m
    let edge = |ys: &[f32], m: usize| {
        let j = s0 + 4 * m;
        let (y0, y1) = (F32x4::load(&ys[j..j + 4]), F32x4::load(&ys[j + 1..j + 5]));
        !(y0 + half).floor().equal((y1 + half).floor()).all()
    };
    let count = (length + 2 * EXT - 1).div_ceil(4);
    // RUN groups from m with no edge: the phases in steps at their ends in one step, the one at the end not under the
    // one at the start (half a cycle a run at most: no wrap between them), every one between in that step (y rises
    // with the phase, k with y). Where the step of the phase allows it. The end of the last runs is the last sample
    // quantize_phases wrote, s1 + EXT - 1 (`last`): past it, in the group a pair of the last group reads, is what a
    // span before left there (a pair over it smooths no sample of the span; `edge` of it a window more, the same
    // bits)
    let incs = (inc - d_inc * EXT as f64, inc + d_inc * (length + EXT) as f64);
    let runs = min(incs.0, incs.1) > 0.0 && max(incs.0, incs.1) * (4 * RUN) as f64 <= 0.5;
    let step = |y: f32| floor((y + 0.5) as f64);
    let last = s0 + length + 2 * EXT - 1;
    let clear = |ys: &[f32], m: usize| {
        let (a, b) = (ys[s0 + 4 * m], ys[(s0 + 4 * (m + RUN)).min(last)]);
        b >= a && step(a) == step(b)
    };
    // the values of the samples from..to (from s0) into out as they are
    let add = |out: &mut [f32], from: usize, to: usize| {
        let mut i = s0 + from;
        while i < s0 + to {
            crate::voice::add4(out, i, s0 + to, F32x4::load(&values[i + EXT..i + EXT + 4]));
            i += 4;
        }
    };
    // (the share of each window: a still one, the same from any sample)
    let share = Share::new(p0, 0.0, inc);
    let (mut m, mut done) = (0, 0);
    while m < count {
        if runs && m + RUN <= count && clear(ys, m) {
            m += RUN;
            continue;
        }
        if !edge(ys, m) {
            m += 1;
            continue;
        }
        // the groups of a window: those of its edges, and of the next while they start at its end or before
        let (first, mut end) = (m.saturating_sub(1), m + 1);
        m += 1;
        while m < count && m <= end + 1 {
            if edge(ys, m) {
                end = m + 1;
            }
            m += 1;
        }
        let (x0, x1) = (4 * first, (4 * end).min(length));
        if x0 >= x1 {
            break;
        }
        add(out, done, x0);
        smooth_span(&share, values, ys, jumps, out, s0 + x0, s0 + x1);
        done = x1;
    }
    add(out, done, length);
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsmath::{exp, round};

    const MODES: [u32; 4] = [BEND_UP, BEND_DOWN, BEND_BOTH, PWM];
    const CYCLE: f64 = 4294967296.0;

    // the map of the renders in doubles (dsp/measurements/warp.json)
    fn measured(mode: u32, k: f64, phi: f64) -> f64 {
        if mode == PWM {
            return if phi < 1.0 - k { phi / (1.0 - k) } else { 0.0 };
        }
        let a = param(mode, k);
        let d = 2.0 * phi - 1.0;
        0.5 + 0.5 * (1.0 + a) * d / ((1.0 - a) + 2.0 * a * d.abs())
    }

    #[test]
    fn a_lane_is_the_map_of_the_renders() {
        for mode in MODES {
            for k in [0.0, 0.1, 0.35, 0.5, 0.8, 0.95] {
                let p = param(mode, k) as f32;
                for j in 0..4096u32 {
                    let phase = j.wrapping_mul(1048573).wrapping_add(12345);
                    let phi = phase as f64 / CYCLE;
                    let w = warp_sample(mode, p, phase) as f64 / CYCLE;
                    let expected = measured(mode, k, phi);
                    // (PWM at its edge: a sample either side; the wrap of a bend: either end of the cycle)
                    let error = min((w - expected).abs(), 1.0 - (w - expected).abs());
                    let edge = mode == PWM && (phi - (1.0 - k)).abs() < 1e-6;
                    assert!(
                        edge || error < 2e-6,
                        "mode {mode} knob {k} φ {phi}: {w}, not {expected}"
                    );
                }
            }
        }
    }

    #[test]
    fn the_map_moves_with_the_knob_without_a_step() {
        // a knob a little further moves every phase as the map of the renders moves it (continuous in the knob: no
        // step of the lanes of their own)
        for mode in MODES {
            for i in 0..100 {
                let (k, next) = (i as f64 / 100.0, (i as f64 + 0.01) / 100.0);
                let (p, q) = (param(mode, k) as f32, param(mode, next) as f32);
                for j in 0..512u32 {
                    let phase = j << 23 | 0x5555;
                    let (a, b) = (warp_sample(mode, p, phase), warp_sample(mode, q, phase));
                    let moved = (b.wrapping_sub(a) as i32) as f64 / CYCLE;
                    let phi = phase as f64 / CYCLE;
                    let exact = measured(mode, next, phi) - measured(mode, k, phi);
                    // (PWM: a phase that crosses its edge goes to 0)
                    let crossed = mode == PWM && (a == 0) != (b == 0);
                    assert!(
                        crossed || (moved - exact).abs() < 4e-6,
                        "mode {mode} knob {k} φ {phi}: {moved}"
                    );
                }
            }
        }
    }

    #[test]
    fn the_smoothing_is_the_one_pole_of_a_line() {
        // against the one-pole stepped in a million little steps over a line of its input, and over a block cut in
        // segments of other lengths (the same, a pole worked out or given)
        let tau = SMOOTHING * 48000.0;
        for (y, x0, x1, length) in [
            (0.2, 0.8, 0.8, 32.0),
            (0.0, 0.1, 0.9, 32.0),
            (0.7, 0.3, 0.2, 17.0),
        ] {
            let mut fine = y;
            let steps = 1_000_000;
            let dt = length / steps as f64;
            for i in 0..steps {
                let x = x0 + (x1 - x0) * (i as f64 + 0.5) / steps as f64;
                fine += (x - fine) * (1.0 - exp(-dt / tau));
            }
            let exact = smooth(y, x0, x1, length, tau, None);
            assert!((exact - fine).abs() < 1e-9, "{exact} {fine}");
            assert_eq!(smooth(y, x0, x1, length, tau, Some(exp(-length / tau))), exact);
        }
        // a still input: toward it by exp(-length / tau), there at once when it is there
        assert_eq!(smooth(0.5, 0.5, 0.5, 32.0, tau, None), 0.5);
        let step = smooth(0.0, 1.0, 1.0, tau, tau, None);
        assert!((step - (1.0 - exp(-1.0))).abs() < 1e-15);
    }

    #[test]
    fn the_knob_is_taken_within_its_range() {
        for knob in [
            -0.5,
            0.0,
            0.3,
            1.0,
            1.7,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ] {
            for mode in MODES {
                assert_eq!(param(mode, knob_of(knob)), param(mode, knob), "{mode} {knob}");
            }
        }
    }

    #[test]
    fn a_moving_edge_of_pwm_is_the_map_at_the_knob_of_each_sample() {
        // the knob a line over a segment (an LFO of 100 Hz moves it by 0.4 over 120 samples): each sample the map of
        // the renders at the knob there, within the f32 of a lane (a phase at its edge either way)
        for (k0, k1) in [(0.1, 0.5), (0.9, 0.3), (0.95, 1.0), (0.0, 0.999)] {
            let n = 117;
            let (e0, e1) = (line_param(PWM, k0), line_param(PWM, k1));
            let (buf, _) = pass(false, e0, (e1 - e0) / n as f64, 0.0137, 0.0, 3, 3 + n);
            for (s, (w, phase)) in buf.iter().zip(unwarped(0.3, 0.0137, 0.0, n)).enumerate() {
                let k = k0 + (k1 - k0) * s as f64 / n as f64;
                let phi = phase as f64 / CYCLE;
                let expected = measured(PWM, k, phi);
                let error = (*w as f64 / CYCLE - expected).abs();
                let edge = (phi - (1.0 - k)).abs() < 1e-5;
                // (the edge in f32 lanes added up: a few 1e-8, against the edge itself)
                let tolerance = 1e-6 + 2e-7 / (1.0 - k);
                assert!(
                    edge || error < tolerance,
                    "{k0}..{k1} sample {s} φ {phi}: {w} not {expected}"
                );
            }
        }
        // the edge at its least: every phase 0
        let (buf, _) = pass(false, 0.3, (1.0 / PWM_MAX - 0.3) / 64.0, 0.0137, 0.0, 0, 96);
        assert!(buf[64..96].iter().all(|w| *w == 0));
    }

    #[test]
    fn a_bend_under_0_maps_as_the_bends_and_reads_the_levels_of_each_slope() {
        // the phases of bend_pass, bit for bit; the share of hi of each sample the one of its x in doubles (the
        // levels of its slope over the floor under the top, level_x), within the f32 of a lane
        let level_x = |x: f64| {
            let whole = jsmath::floor(x);
            whole + min(1.0, max(0.0, (x - whole - (1.0 - LEVEL_BAND)) / LEVEL_BAND))
        };
        for (a0, da, x0, dx, f0) in [
            (-0.72, 0.0, 8.3, 0.0, -3.5),
            (-0.3, 0.004, 12.1, 0.01, -1.0),
            (0.2, -0.01, 15.6, -0.02, 0.4),
            (-0.8, 0.0, 26.0, 0.0, 9.5),
        ] {
            let (n, s0) = (117, 3);
            let most = local_most(min(a0, a0 + da * n as f64));
            let least = -most;
            let top = 27.0;
            let lo = jsmath::floor(level_x(max(0.0, min(x0, x0 + dx * n as f64) + max(least, f0))));
            let hi = jsmath::ceil(level_x(min(top, max(x0, x0 + dx * n as f64) + most)));
            let hi = max(hi, lo + 1.0);
            let levels = LocalLevels {
                x0,
                dx,
                f0,
                df: 0.0,
                top,
                lo,
                hi,
            };
            let (mut buf, mut shares, mut bent) = (vec![0; 140], vec![0.0; 140], vec![0; 140]);
            let (ph, inc, s1) = (0.3, 0.0137, s0 + n);
            let end = local_phases(a0, da, &levels, ph, inc, 0.0, &mut buf, &mut shares, s0, s1);
            assert_eq!(end, warp_phases(true, a0, da, ph, inc, 0.0, &mut bent, s0, s1));
            assert_eq!(buf[s0..s0 + n], bent[s0..s0 + n]);
            // the same bits of a still a in two (local_ups, local_shares)
            let bits = |shares: &[f32]| shares[s0..s1].iter().map(|v| v.to_bits()).collect::<Vec<_>>();
            if da == 0.0 && dx == 0.0 {
                let (mut again, mut ups, mut second) = (vec![0; 140], vec![0.0; 140], vec![0.0; 140]);
                assert_eq!(local_ups(a0, ph, inc, &mut again, &mut ups, s0, s1), end);
                local_shares(&levels, &ups, &mut second, s0, s1);
                assert_eq!(again[s0..s1], buf[s0..s1]);
                assert_eq!(bits(&second), bits(&shares));
            }
            for (j, phase) in unwarped(0.3, 0.0137, 0.0, n).into_iter().enumerate() {
                let a = a0 + da * j as f64;
                let d = 2.0 * (phase as f64 / CYCLE) - 1.0;
                let den = (1.0 - a) + 2.0 * a * d.abs();
                let up = if a < 0.0 {
                    3.0 * log2((1.0 + a) * (1.0 - a) / (den * den))
                } else {
                    0.0
                };
                let x = max(0.0, min(top, x0 + dx * j as f64 + max(up, f0)));
                let share = min(1.0, max(0.0, (level_x(x) - lo) / (hi - lo)));
                let got = shares[s0 + j] as f64;
                // (log2_coarse: an x within 1e-2, five times that over the crossfade of a level, LEVEL_BAND)
                assert!(
                    (got - share).abs() < 5e-2 / (hi - lo),
                    "{a0} sample {j}: {got} not {share}"
                );
            }
        }
    }

    #[test]
    fn pd_moves_each_sample_by_the_other_oscillator_as_the_plain_order_does() {
        // the phases, the shares, lo, hi and the last y of pd_phases, bit for bit those of each sample alone in the
        // same operations: y = d (1 + PD_GAIN m) (d a line in the f32 of its lanes), the phase moved by y (in 2^-24 of a
        // cycle), the x of its levels lead + 3 log2 |step + y - y before| over the x of its pitch less LOCAL_DOWN
        let taps: Vec<f32> = (0..140)
            .map(|i| (0.9 * jsmath::sin(0.37 * i as f64) + 0.1 * jsmath::sin(2.9 * i as f64)) as f32)
            .collect();
        let lane = |p0: f64, dp: f64, j: usize| {
            let (start, step) = param_lanes(p0, dp);
            let mut value = start.lanes()[j % 4];
            for _ in 0..j / 4 {
                value += step.lanes()[0];
            }
            value
        };
        let one = |f: fn(F32x4) -> F32x4, v: f32| f(F32x4::splat(v)).lanes()[0];
        for (d0, dd, last, n) in [
            (0.5, 0.0, f32::NAN, 117),
            (0.0, 0.004, 0.1, 32),
            (3.2, -0.01, -1.5, 30),
            (8.0, 0.0, f32::NAN, 5),
            (0.0, 0.0, 0.0, 64),
        ] {
            let s0 = 3;
            let line = PdLine {
                d: (d0, dd),
                lead: (20.0, 0.001),
                x: (12.0, 0.003),
                top: 27.0,
                last,
            };
            let (mut buf, mut shares) = (vec![0; 140], vec![0.0; 140]);
            let (ph, inc, d_inc) = (0.3, 0.0137, 2e-6);
            let (end, lo, hi, y_last) =
                pd_phases(&line, ph, inc, d_inc, &taps, &mut buf, &mut shares, s0, s0 + n);
            assert_eq!(end, Phases::new(ph, inc, d_inc).end(inc, d_inc, n));
            let share_lanes = ShareLanes::under(27.0);
            let (mut ys, mut ats) = (Vec::new(), Vec::new());
            for (j, phase) in unwarped(ph, inc, d_inc, n).into_iter().enumerate() {
                let m = taps[s0 + j];
                let y = lane(d0, dd, j) * (1.0 + PD_GAIN * m);
                let moved = (y * TOP) as i32 as u32;
                assert_eq!(buf[s0 + j], phase.wrapping_add(moved << 8), "{d0} sample {j}");
                let before = match j {
                    0 if last.is_nan() => y,
                    0 => last,
                    _ => ys[j - 1],
                };
                let step = lane(inc, d_inc, j) + (y - before);
                let x = lane(20.0, 0.001, j) + 3.0 * one(log2_coarse, step.abs());
                let x = x.max(lane(12.0 - LOCAL_DOWN, 0.003, j));
                ats.push(share_lanes.at(F32x4::splat(x)).lanes()[0]);
                ys.push(y);
            }
            assert_eq!(y_last.to_bits(), ys[n - 1].to_bits());
            let least = ats.iter().fold(f32::INFINITY, |a, b| a.min(*b));
            let most = ats.iter().fold(f32::NEG_INFINITY, |a, b| a.max(*b));
            assert_eq!(
                (lo, hi),
                (floor(least as f64) as usize, ceil(most as f64) as usize)
            );
            if hi > lo {
                let span = (1.0 / (hi - lo) as f64) as f32;
                for (j, at) in ats.iter().enumerate() {
                    let share = one(
                        |x| x.max(F32x4::splat(0.0)).min(F32x4::splat(1.0)),
                        (at - lo as f32) * span,
                    );
                    assert_eq!(shares[s0 + j].to_bits(), share.to_bits(), "{d0} share {j}");
                }
            }
            // (a depth of 0: the phases as they are, the levels of the pitch's step)
            if d0 == 0.0 && dd == 0.0 {
                assert_eq!(buf[s0..s0 + n], unwarped(ph, inc, d_inc, n)[..]);
            }
        }
    }

    #[test]
    fn the_coarse_log2_is_within_a_thousandth() {
        let mut x = 0.01f32;
        while x < 100.0 {
            let got = log2_coarse(F32x4::new(x, x * 1.1, x * 1.3, x * 1.7)).lanes();
            for (lane, factor) in [1.0f32, 1.1, 1.3, 1.7].into_iter().enumerate() {
                let exact = log2((x * factor) as f64);
                assert!(
                    (got[lane] as f64 - exact).abs() < 1.1e-3,
                    "{x}: {} not {exact}",
                    got[lane]
                );
            }
            x *= 1.013;
        }
        assert_eq!(
            log2_coarse(F32x4::new(1.0, 2.0, 0.5, 8.0)).lanes(),
            [0.0, 1.0, -1.0, 3.0]
        );
    }

    #[test]
    fn the_floor_of_a_sample_rises_to_the_levels_of_the_wrap_as_its_pitch_has_few_harmonics() {
        let most = local_most(-0.6);
        assert!((most - 3.0 * log2(1.6 / 0.4)).abs() < 1e-12);
        assert_eq!(local_most(0.3), 0.0);
        // 64 harmonics and more: LOCAL_DOWN under the pitch; 24 and fewer: the levels of the wrap
        assert_eq!(local_floor(most, 10.0), -LOCAL_DOWN);
        assert_eq!(local_floor(most, 6.0), -LOCAL_DOWN);
        assert!((local_floor(most, log2(24.0)) - most).abs() < 1e-12);
        assert_eq!(local_floor(most, 2.0), most);
        let between = local_floor(most, 5.3);
        assert!(between > -LOCAL_DOWN && between < most);
        // a >= 0: never over the pitch
        assert!(local_floor(local_most(0.4), 2.0) <= 0.0);
        assert!(local(BEND_DOWN, param(BEND_DOWN, 0.3)));
        assert!(local(BEND_BOTH, param(BEND_BOTH, 0.8)) && !local(BEND_BOTH, param(BEND_BOTH, 0.2)));
        assert!(!local(BEND_UP, param(BEND_UP, 0.7)) && !local(PWM, param(PWM, 0.7)));
    }

    #[test]
    fn the_line_of_pwm_is_its_edge_whose_slope_is_its_param() {
        for knob in [0.0, 0.25, 0.5, 0.9, 1.0 - 1e-9, 1.0, 1.5, f64::NAN] {
            let line = line_param(PWM, knob);
            assert_eq!(1.0 / line, param(PWM, knob), "{knob}");
            assert_eq!(line_levels(PWM, line), wrap_levels(PWM, param(PWM, knob)));
            assert_eq!(neutral(PWM, line), neutral(PWM, param(PWM, knob)));
        }
        for mode in [BEND_UP, BEND_DOWN, BEND_BOTH] {
            assert_eq!(line_param(mode, 0.7), param(mode, 0.7));
        }
    }

    #[test]
    fn the_neutral_knobs_leave_the_phase() {
        assert!(neutral(BEND_UP, param(BEND_UP, 0.0)));
        assert!(neutral(BEND_DOWN, param(BEND_DOWN, 0.0)));
        assert!(neutral(BEND_BOTH, param(BEND_BOTH, 0.5)));
        assert!(neutral(PWM, param(PWM, 0.0)));
        assert!(neutral(OFF, param(OFF, 0.7)));
        assert!(!neutral(BEND_BOTH, param(BEND_BOTH, 0.0)));
        assert!(!neutral(PWM, param(PWM, 0.01)));
        // a knob that isn't a number: neutral
        assert!(neutral(BEND_UP, param(BEND_UP, f64::NAN)));
    }

    #[test]
    fn the_levels_follow_the_slope_at_the_wrap() {
        assert_eq!(wrap_levels(BEND_UP, param(BEND_UP, 1.0)), 0.0);
        assert!((wrap_levels(BEND_DOWN, param(BEND_DOWN, 1.0)) - 3.0 * log2(9.0)).abs() < 1e-12);
        assert!((wrap_levels(BEND_BOTH, param(BEND_BOTH, 1.0)) - 3.0 * log2(9.0)).abs() < 1e-12);
        assert_eq!(wrap_levels(BEND_BOTH, param(BEND_BOTH, 0.0)), 0.0);
        assert!((wrap_levels(PWM, param(PWM, 0.75)) - 6.0).abs() < 1e-12);
        assert_eq!(wrap_levels(PWM, param(PWM, 1.0)), 3.0 * log2(PWM_MAX));
        assert_eq!(wrap_levels(OFF, 0.0), 0.0);
    }

    // the passes of a span from sample 3 (a group out of step with the block), the param still and moving
    fn pass(bend: bool, p0: f64, dp: f64, inc: f64, d_inc: f64, s0: usize, s1: usize) -> (Vec<u32>, f64) {
        let mut buf = vec![0; 140];
        let end = warp_phases(bend, p0, dp, 0.3, inc, d_inc, &mut buf, s0, s1);
        (buf[s0..s1].to_vec(), end)
    }

    // the first n phases of the lanes of `phases`, a group after the other
    fn lanes_of(mut phases: Phases, n: usize) -> Vec<u32> {
        let mut out = Vec::new();
        while out.len() < n {
            out.extend(phases.group().lanes());
            phases.next();
        }
        out.truncate(n);
        out
    }

    // the phases the read loops step over s0..s1 (Phases, as render11 reads them)
    fn unwarped(ph: f64, inc: f64, d_inc: f64, n: usize) -> Vec<u32> {
        lanes_of(Phases::new(ph, inc, d_inc), n)
    }

    #[test]
    fn the_pass_is_the_lanes_of_the_map() {
        // (PWM by its edge: the lanes of its slope)
        for (bend, p) in [
            (true, 0.56),
            (true, -0.72),
            (false, 1.0 / 1.8),
            (false, 1.0 / PWM_MAX),
        ] {
            let lane = if bend { p } else { 1.0 / p } as f32;
            for d_inc in [0.0, 3e-6] {
                let (buf, end) = pass(bend, p, 0.0, 0.0137, d_inc, 3, 120);
                for (s, (w, phase)) in buf.iter().zip(unwarped(0.3, 0.0137, d_inc, 117)).enumerate() {
                    let mode = if bend { BEND_UP } else { PWM };
                    assert_eq!(*w, warp_sample(mode, lane, phase), "sample {s}");
                }
                // the phase after it is the one of the read loops (never warped)
                assert_eq!(end, Phases::new(0.3, 0.0137, d_inc).end(0.0137, d_inc, 117));
            }
        }
    }

    #[test]
    fn a_span_cut_elsewhere_warps_the_same_phases() {
        // a still step and param: the same bits however the block is cut (a span from the phase the one before
        // ends at)
        for (bend, p0) in [(true, -0.5), (false, 0.8), (true, 0.3)] {
            let (whole, end) = pass(bend, p0, 0.0, 0.021, 0.0, 0, 96);
            let (first, mid) = pass(bend, p0, 0.0, 0.021, 0.0, 0, 32);
            let mut buf = vec![0; 140];
            let end2 = warp_phases(bend, p0, 0.0, mid, 0.021, 0.0, &mut buf, 32, 96);
            assert_eq!(end, end2);
            assert_eq!(&whole[..32], &first[..]);
            assert_eq!(&whole[32..], &buf[32..96]);
        }
        // a moving param: its lanes in f32 from another start, a phase within a few thousandths of a sample of a
        // table of 4096
        for (bend, p0, dp) in [(true, -0.5, 0.004), (false, 0.8, -0.002)] {
            let (whole, _) = pass(bend, p0, dp, 0.021, 0.0, 0, 96);
            let (_, mid) = pass(bend, p0, dp, 0.021, 0.0, 0, 32);
            let mut buf = vec![0; 140];
            warp_phases(bend, p0 + dp * 32.0, dp, mid, 0.021, 0.0, &mut buf, 32, 96);
            for s in 32..96 {
                let (a, b) = (whole[s], buf[s]);
                assert!(
                    (a.wrapping_sub(b) as i32).unsigned_abs() < 1 << 12,
                    "sample {s}: {a} {b}"
                );
            }
        }
    }

    #[test]
    fn sync_is_the_ratio_of_the_renders() {
        // k = 1 + 15x³ (dsp/measurements/warp.json `syncRatio`), the frame read k times a cycle from each restart:
        // w = frac(kφ), within the f32 of a lane; its levels those of k·f, 1 at 0 neutral, the knob as it is
        for (x, k) in [
            (0.0, 1.0),
            (0.25, 1.234375),
            (0.5, 2.875),
            (0.75, 7.328125),
            (1.0, 16.0),
        ] {
            assert_eq!(param(SYNC, x), k);
            assert_eq!(line_param(SYNC, x), k);
            assert!((wrap_levels(SYNC, k) - 3.0 * log2(k)).abs() < 1e-12);
            assert_eq!(line_levels(SYNC, k), wrap_levels(SYNC, k));
            assert_eq!(neutral(SYNC, k), x == 0.0);
            for j in 0..4096u32 {
                let phase = j.wrapping_mul(1048573).wrapping_add(12345);
                let phi = phase as f64 / CYCLE;
                let w = warp_sample(SYNC, k as f32, phase) as f64 / CYCLE;
                let exact = k * phi - floor(k * phi);
                let error = min((w - exact).abs(), 1.0 - (w - exact).abs());
                assert!(error < 1e-6, "knob {x} φ {phi}: {w}, not {exact}");
            }
        }
        assert!(!super::smoothed(SYNC) && super::smoothed(PWM) && super::smoothed(QUANTIZE));
        assert!(super::smoothed(BEND_UP));
        assert_eq!(param(SYNC, f64::NAN), 1.0);
        assert_eq!(param(SYNC, 2.0), 16.0);
    }

    // the phase of the sample before a span from ph (the voice stepped into the span as in it)
    fn lane_before(ph: f64, inc: f64, d_inc: f64) -> u32 {
        Phases::before(ph, inc, d_inc, 1).group().lanes()[0]
    }

    // the passes of Sync over s0..s1 of a buffer from phase 0.3 (`drift` before s0; the voice stepped into s0 as in
    // the span), and the phase and drift after them
    fn sync_pass_of(
        line: SyncLine,
        drift: f64,
        inc: f64,
        d_inc: f64,
        s0: usize,
        s1: usize,
    ) -> (Vec<u32>, f64, f64) {
        let mut buf = vec![0; s1 + 8];
        let line = SyncLine {
            before: lane_before(0.3, inc, d_inc),
            ..line
        };
        let (end, drift) = sync_phases(line, drift, 0.3, inc, d_inc, &mut buf, s0, s1);
        (buf[s0..s1].to_vec(), end, drift)
    }

    // the line of Sync from k, its step dk a sample, the step of k into its first sample (the phase of the voice
    // before it: sync_pass_of's)
    fn sync_line(k: f64, dk: f64, step: f64) -> SyncLine {
        SyncLine {
            k,
            dk,
            step,
            before: 0,
        }
    }

    #[test]
    fn a_still_ratio_with_no_drift_is_the_lanes_of_its_map() {
        for k in [1.0, 2.875, 16.0] {
            for d_inc in [0.0, 3e-6] {
                let (buf, end, drift) = sync_pass_of(sync_line(k, 0.0, 0.0), 0.0, 0.0137, d_inc, 3, 120);
                for (s, (w, phase)) in buf.iter().zip(unwarped(0.3, 0.0137, d_inc, 117)).enumerate() {
                    assert_eq!(*w, warp_sample(SYNC, k as f32, phase), "sample {s}");
                }
                assert_eq!(end, Phases::new(0.3, 0.0137, d_inc).end(0.0137, d_inc, 117));
                assert_eq!(drift, 0.0);
            }
        }
    }

    // Sync sample by sample in doubles (a slave running as the reference's, stepped by k of the sample before times the
    // step of the voice, at kφ where the voice wraps): the phases of the slave over n samples from the voice at
    // `phases`, its ratio at each sample `ks`, the slave before the first sample at `w`
    fn running(phases: &[u32], ks: &[f64], before: (u32, f64, f64)) -> Vec<f64> {
        let (mut last, mut k_last, mut w) = before;
        let mut out = Vec::new();
        for (phase, k) in phases.iter().zip(ks) {
            let phi = *phase as f64 / CYCLE;
            w = if *phase < last {
                k * phi
            } else {
                w + k_last * (phase.wrapping_sub(last) as f64 / CYCLE)
            };
            w -= floor(w);
            out.push(w);
            (last, k_last) = (*phase, *k);
        }
        out
    }

    #[test]
    fn a_moving_ratio_runs_its_slave_as_the_reference_does() {
        // a knob that moves over a few cycles of the voice (an LFO, a jump into the span, a pitch that moves; a span
        // longer than SPAN): each sample the slave of the recurrence in doubles, within the f32 of the lanes (kφ of
        // up to 16 · 2^24, a sum over a cycle of up to 1/inc samples: 1e-5 of a cycle over one of 900)
        let cases = [
            (sync_line(1.0, 0.01, 0.0), 0.0137, 0.0, 300, 3e-6),
            (sync_line(16.0, -0.02, 0.3), 0.0071, 2e-7, 600, 3e-6),
            (sync_line(4.0, 0.0, -2.5), 0.021, 0.0, 200, 3e-6),
            (sync_line(3.0, 1e-4, 0.0), 0.0011, 0.0, SPAN + 900, 1e-5),
        ];
        for (line, inc, d_inc, n, within) in cases {
            let s0 = 5;
            let (buf, _, _) = sync_pass_of(line, 0.0, inc, d_inc, s0, s0 + n);
            let phases = unwarped(0.3, inc, d_inc, n);
            let ks: Vec<f64> = (0..n).map(|i| line.k + line.dk * i as f64).collect();
            // the sample before the span: its phase as the loops step it, k less the step into the span, the slave at
            // its map (no drift)
            let last = lane_before(0.3, inc, d_inc);
            let k_last = line.k - line.step;
            let w = k_last * last as f64 / CYCLE;
            let expected = running(&phases, &ks, (last, k_last, w - floor(w)));
            for (s, (w, exact)) in buf.iter().zip(&expected).enumerate() {
                let w = *w as f64 / CYCLE;
                let error = min((w - exact).abs(), 1.0 - (w - exact).abs());
                assert!(error < within, "{s}: {w}, not {exact}");
            }
        }
    }

    #[test]
    fn a_drift_ends_at_the_wrap_of_the_voice() {
        // a knob that moved and holds: its drift goes on to the next wrap of the voice, then the map of k, its bits
        let line = sync_line(5.0, 0.0, 0.0);
        assert!(line.drifts(1234.0) && !line.drifts(0.0) && !line.drifts(-0.0));
        let (inc, n) = (0.0137, 117);
        let (buf, _, drift) = sync_pass_of(line, 1.0e6, inc, 0.0, 3, 3 + n);
        assert_eq!(drift, 0.0);
        let phases = unwarped(0.3, inc, 0.0, n);
        // (0.3 + 0.0137 s wraps at s = 52)
        let wrap = phases.windows(2).position(|pair| pair[1] < pair[0]).unwrap() + 1;
        assert_eq!(wrap, 52);
        for (s, (w, phase)) in buf.iter().zip(&phases).enumerate() {
            let map = warp_sample(SYNC, 5.0, *phase);
            assert_eq!(*w == map, s >= wrap, "sample {s}");
        }
    }

    #[test]
    fn a_running_span_cut_elsewhere_goes_on_as_one() {
        // the same line and drift cut at 32 (the segments of a block) and at 61 (a group out of step): within the
        // f32 of the lanes of the whole (the phases of the voice from another start, its d_inc rounded, times k: a
        // few millionths of a cycle), its drift at the end as near
        let line = sync_line(2.0, 0.004, 0.1);
        let (inc, d_inc, n) = (0.0093, 1e-7, 150);
        let (whole, end, drift) = sync_pass_of(line, 0.0, inc, d_inc, 0, n);
        for cut in [32, 61] {
            let mut buf = vec![0; n + 8];
            let first = SyncLine {
                before: lane_before(0.3, inc, d_inc),
                ..line
            };
            let (mid, d) = sync_phases(first, 0.0, 0.3, inc, d_inc, &mut buf, 0, cut);
            let rest = SyncLine {
                before: lane_at(0.3, inc, d_inc, cut as u32 - 1),
                ..sync_line(line.k + line.dk * cut as f64, line.dk, line.dk)
            };
            let (end2, drift2) = sync_phases(rest, d, mid, inc + d_inc * cut as f64, d_inc, &mut buf, cut, n);
            assert!((end2 - end).abs() < 1e-12, "{end2} {end}");
            // (16 of 2^-24 of a cycle: as near as the phases)
            assert!((drift2 - drift).abs() < 16.0, "{drift2} {drift}");
            for s in 0..n {
                let (a, b) = (whole[s], buf[s]);
                assert!(
                    (a.wrapping_sub(b) as i32).unsigned_abs() < 1 << 14,
                    "cut {cut}, sample {s}: {a} {b}"
                );
            }
        }
    }

    #[test]
    fn the_phase_of_a_sample_is_the_lane_that_plays_it() {
        // lane_at (the sample before a segment of Sync) against the lanes of Phases over SPAN samples: a still pitch, a
        // moving one whose steps round off their doubles by most (half of 2^-32 a sample a sample), up and down
        let cases = [
            (0.3, 0.0137, 0.0),
            (0.6, 1e-5, 0.0),
            (0.999, 0.0093, 1000.49 / CYCLE),
            (0.1, 0.25, -3e-7),
        ];
        for (ph, inc, d_inc) in cases {
            for (k, lane) in unwarped(ph, inc, d_inc, SPAN).iter().enumerate() {
                assert_eq!(
                    lane_at(ph, inc, d_inc, k as u32),
                    *lane,
                    "{ph} {inc} {d_inc}: sample {k}"
                );
            }
        }
    }

    #[test]
    fn a_wrap_at_the_edge_of_a_segment_of_a_moving_pitch_ends_the_drift() {
        // a pitch that moves (a vibrato): the lanes of a segment add up its steps rounded to 2^-32, the next segment
        // starts at the phase of the doubles, here 224 of 2^-32 past them. A voice whose last lane is under the wrap
        // and the first one of the next segment over it wraps there: the drift of the slave ends, the map of k from
        // there (stepped back from that first sample by its step, the sample before was past the wrap too: no wrap,
        // the drift on for a cycle of the voice)
        let (inc, d_inc, n) = (0.0093, 1000.49 / CYCLE, 32);
        let inc2 = inc + d_inc * n as f64;
        let into = round((inc + d_inc * (n - 1) as f64) * CYCLE) as u32;
        let reach = inc * (n - 1) as f64 + d_inc * ((n - 1) * (n - 2) / 2) as f64;
        // (a phase whose lanes wrap between the segments, the step into the second under its first lane)
        let ph = (0..1024)
            .map(|j| 1.0 - reach + j as f64 / CYCLE)
            .find(|ph| {
                let lanes = unwarped(*ph, inc, d_inc, n);
                let mid = Phases::new(*ph, inc, d_inc).end(inc, d_inc, n);
                let next = unwarped(mid, inc2, d_inc, 1)[0];
                lanes[n - 2] < lanes[n - 1] && next < lanes[n - 1] && next >= into
            })
            .unwrap();
        let mut buf = vec![0; 2 * n + 8];
        let first = SyncLine {
            before: lane_before(ph, inc, d_inc),
            ..sync_line(3.0, 1e-3, 0.0)
        };
        let (mid, drift) = sync_phases(first, 0.0, ph, inc, d_inc, &mut buf, 0, n);
        assert!(drift != 0.0);
        let k = first.k + first.dk * (n - 1) as f64;
        let second = SyncLine {
            before: lane_at(ph, inc, d_inc, n as u32 - 1),
            ..sync_line(k, 0.0, 0.0)
        };
        let (_, drift) = sync_phases(second, drift, mid, inc2, d_inc, &mut buf, n, 2 * n);
        assert_eq!(drift, 0.0);
        for (s, phase) in unwarped(mid, inc2, d_inc, n).iter().enumerate() {
            assert_eq!(buf[n + s], warp_sample(SYNC, k as f32, *phase), "sample {s}");
        }
    }

    #[test]
    fn a_step_of_the_pitch_into_a_segment_runs_its_slave_as_the_reference_does() {
        // the voice an octave up or down from the first sample of a segment (a pitch that steps at the start of a
        // block) under a drift: whether that sample wraps is of the step into it from the last sample of the segment
        // before, not of the step of its own segment. Up: the voice wrapped at that last sample, k moving and stepping
        // into the segment (by the step of its own segment its first sample wrapped again: the drift lost); down: it
        // wraps there, the drift of a step of k before it (by the step of its own segment it didn't: the drift on)
        let (inc, n) = (0.0079, 32);
        // (the phase of the first segment, its line, the step of the voice in the second, its dk and step of k)
        let up = (
            1.0 - 30.5 * inc,
            sync_line(3.0, 1e-3, 0.0),
            2.0 * inc,
            (1e-3, 2.0),
        );
        let down = (1.0 - 31.25 * inc, sync_line(3.0, 0.0, 2.0), 0.5 * inc, (0.0, 0.0));
        for (ph, first, inc2, (dk, step)) in [up, down] {
            let mut buf = vec![0; 2 * n + 8];
            let first = SyncLine {
                before: lane_before(ph, inc, 0.0),
                ..first
            };
            let (mid, drift) = sync_phases(first, 0.0, ph, inc, 0.0, &mut buf, 0, n);
            let k = first.k + first.dk * (n - 1) as f64 + step;
            let second = SyncLine {
                before: lane_at(ph, inc, 0.0, n as u32 - 1),
                ..sync_line(k, dk, step)
            };
            sync_phases(second, drift, mid, inc2, 0.0, &mut buf, n, 2 * n);
            let phases = [unwarped(ph, inc, 0.0, n), unwarped(mid, inc2, 0.0, n)].concat();
            // (up: a wrap at the last sample of the first segment, none into the second; down: one into it, its phase
            // over the step of its segment)
            let wraps = |s: usize| phases[s] < phases[s - 1];
            if inc2 > inc {
                assert!(wraps(n - 1) && !wraps(n));
            } else {
                assert!(wraps(n) && phases[n] as f64 > inc2 * CYCLE);
            }
            let ks: Vec<f64> = (0..2 * n)
                .map(|i| {
                    if i < n {
                        first.k + first.dk * i as f64
                    } else {
                        k + dk * (i - n) as f64
                    }
                })
                .collect();
            let last = lane_before(ph, inc, 0.0);
            let k_last = first.k - first.step;
            let w = k_last * last as f64 / CYCLE;
            let expected = running(&phases, &ks, (last, k_last, w - floor(w)));
            for (s, (w, exact)) in buf.iter().zip(&expected).enumerate() {
                let w = *w as f64 / CYCLE;
                let error = min((w - exact).abs(), 1.0 - (w - exact).abs());
                assert!(
                    error < 3e-6,
                    "pitch × {}, sample {s}: {w}, not {exact}",
                    inc2 / inc
                );
            }
        }
    }

    // Quantize of the renders in doubles: the phase in N steps, each read at its middle, the last one wrapping
    fn steps_of(k: f64, phi: f64) -> f64 {
        let n = quantize_steps(k);
        let w = floor(phi * n + 0.5) / n;
        w - floor(w)
    }

    // whether φ is within `near` steps of an edge of a step of Quantize at k
    fn near_an_edge(k: f64, phi: f64, near: f64) -> bool {
        let y = phi * quantize_steps(k);
        (y - floor(y) - 0.5).abs() < near
    }

    #[test]
    fn quantize_is_the_steps_of_the_renders() {
        // N = 2 + 1022 (1 - k)⁵ steps a cycle (dsp/measurements/warp.json `steps`), not a whole number between, each
        // read at its middle; off at 0
        assert_eq!((quantize_steps(1e-300), quantize_steps(1.0)), (1024.0, 2.0));
        assert_eq!(param(QUANTIZE, 0.0), 0.0);
        assert!(neutral(QUANTIZE, param(QUANTIZE, 0.0)) && !neutral(QUANTIZE, param(QUANTIZE, 0.01)));
        for k in [0.02, 0.1, 0.35, 0.5, 0.7, 0.85, 0.95, 1.0] {
            let p = param(QUANTIZE, k);
            assert!((1.0 / p - quantize_steps(k)).abs() < 1e-9);
            assert_eq!(line_param(QUANTIZE, k), p);
            // (a step holds a phase: no levels of a slope)
            assert_eq!(wrap_levels(QUANTIZE, p), 0.0);
            assert!(!local(QUANTIZE, p));
            for j in 0..4096u32 {
                let phase = j.wrapping_mul(1048573).wrapping_add(12345);
                let phi = phase as f64 / CYCLE;
                let w = warp_sample(QUANTIZE, p as f32, phase) as f64 / CYCLE;
                let expected = steps_of(k, phi);
                let error = min((w - expected).abs(), 1.0 - (w - expected).abs());
                // (a phase within 1e-4 of a step of an edge: either step)
                assert!(
                    near_an_edge(k, phi, 1e-4) || error < 2e-6,
                    "knob {k} φ {phi}: {w}, not {expected}"
                );
            }
        }
    }

    // quantize_phases over s0..s1 from the phase 0.3: its phases and its phases in steps at s0 - EXT..s1 + EXT
    // (whole groups of 4 past them), whether a step jumps
    fn quantized(p0: f64, dp: f64, inc: f64, d_inc: f64, s0: usize, s1: usize) -> (Vec<u32>, Vec<f32>, bool) {
        let (mut buf, mut ys) = (vec![0; s1 + 12], vec![0.0; s1 + 12]);
        let edges = quantize_phases(p0, dp, 0.3, inc, d_inc, false, &mut buf, &mut ys, s0, s1);
        (
            buf[s0..s1 + 2 * EXT].to_vec(),
            ys[s0..s1 + 2 * EXT].to_vec(),
            edges,
        )
    }

    #[test]
    fn the_phases_before_a_span_go_on_into_it() {
        // the samples before it: of a still step those of a span from its phase less theirs (in 2^-52 of a cycle);
        // of a moving one its line further back, each step d a sample less (a sample after the other)
        let (ph, inc) = (0.25, 0.01171875);
        let before = lanes_of(Phases::before(ph, inc, 0.0, 2), 64);
        assert_eq!(before, unwarped(ph - 2.0 * inc, inc, 0.0, 64));
        for d_inc in [3e-6, -2e-6] {
            let before = lanes_of(Phases::before(0.3, 0.0137, d_inc, 2), 68);
            assert_eq!(before[2..66], unwarped(0.3, 0.0137, d_inc, 64)[..]);
            let steps: Vec<u32> = before.windows(2).map(|w| w[1].wrapping_sub(w[0])).collect();
            let d = jsmath::round(d_inc * 4294967296.0) as i64 as u32;
            assert!(steps.windows(2).all(|s| s[1].wrapping_sub(s[0]) == d));
        }
    }

    #[test]
    fn the_pass_of_quantize_is_the_lanes_of_its_map() {
        // still: each sample from EXT before the span to EXT after it warp_sample of its phase, its phase in steps
        // the one the lane read; the phase after it the one of the read loops
        for (k, inc, d_inc) in [(0.7, 0.0137, 0.0), (0.3, 0.0021, 3e-7), (1.0, 0.0371, 0.0)] {
            let p = param(QUANTIZE, k);
            let (s0, s1) = (3, 120);
            let (buf, ys, edges) = quantized(p, 0.0, inc, d_inc, s0, s1);
            assert!(edges);
            let unwarped = lanes_of(Phases::before(0.3, inc, d_inc, EXT as u32), s1 - s0 + 2 * EXT);
            let c = 1.0 / (p as f32 * TOP);
            for (s, (w, y)) in buf.iter().zip(&ys).enumerate() {
                assert_eq!(*w, warp_sample(QUANTIZE, p as f32, unwarped[s]), "{k} sample {s}");
                assert_eq!(*y, (unwarped[s] >> 8) as f32 * c);
            }
        }
        // a span with no step that jumps (two steps a cycle, a low pitch): none
        let (_, ys, edges) = quantized(param(QUANTIZE, 1.0), 0.0, 0.0005, 0.0, 0, 64);
        assert!(!edges && ys.iter().all(|y| floor((*y + 0.5) as f64) == 1.0));
        // longer than SPAN: in two (the second from the phase the first ends at), the same phases as a span from
        // there (a still step: the samples before it too)
        let p = param(QUANTIZE, 0.6);
        let s1 = SPAN + 139;
        let (whole, _, _) = quantized(p, 0.0, 0.0137, 0.0, 0, s1);
        let phases = lanes_of(Phases::before(0.3, 0.0137, 0.0, EXT as u32), SPAN - 8);
        for (s, (w, phase)) in whole.iter().zip(phases).enumerate() {
            assert_eq!(*w, warp_sample(QUANTIZE, p as f32, phase), "sample {s}");
        }
        let mid = SPAN - EXT;
        let ph = crate::voice::fixed_end(0.3, 0.0137, 0.0, 0, mid);
        let (mut buf, mut ys) = (vec![0; s1], vec![0.0; s1]);
        quantize_phases(p, 0.0, ph, 0.0137, 0.0, false, &mut buf, &mut ys, 0, s1 - mid);
        assert_eq!(whole[mid..], buf[..s1 - mid + 2 * EXT]);
    }

    #[test]
    fn a_moving_share_of_quantize_is_the_map_at_the_knob_of_each_sample() {
        // the knob a line (an LFO over the steep part of its law), from 0 too (finer and finer steps): each sample the
        // steps of the renders at the knob there, but within a few 1e-4 steps of an edge
        for (k0, k1) in [(0.3, 0.5), (0.9, 0.6), (0.0, 0.2)] {
            let n = 117;
            let (p0, p1) = (line_param(QUANTIZE, k0), line_param(QUANTIZE, k1));
            let dp = (p1 - p0) / n as f64;
            let (buf, _, _) = quantized(p0, dp, 0.0137, 0.0, 3, 3 + n);
            let unwarped = unwarped(0.3, 0.0137, 0.0, n);
            for (s, phase) in unwarped.iter().enumerate() {
                // (the share of a step a line: the knob of each sample by it)
                let share = p0 + dp * s as f64;
                let w = buf[s + EXT] as f64 / CYCLE;
                let phi = *phase as f64 / CYCLE;
                if share <= 0.0 {
                    // (the share at 0: steps of 2^-24, the phase as it is)
                    assert!((w - phi).abs() < 1e-7, "{k0}..{k1} sample {s}");
                    continue;
                }
                let steps = 1.0 / share;
                let y = phi * steps;
                let expected = floor(y + 0.5) / steps;
                let expected = expected - floor(expected);
                let error = min((w - expected).abs(), 1.0 - (w - expected).abs());
                let edge = (y - floor(y) - 0.5).abs() < 1e-3;
                assert!(edge || error < 1e-5, "{k0}..{k1} sample {s}: {w} not {expected}");
            }
        }
    }

    #[test]
    fn a_quantize_span_cut_elsewhere_reads_the_same_phases() {
        // a still step and knob: the samples either side of the cut too
        let p = param(QUANTIZE, 0.65);
        let (whole, ys, _) = quantized(p, 0.0, 0.021, 0.0, 0, 96);
        let mid = crate::voice::fixed_end(0.3, 0.021, 0.0, 0, 32);
        let (mut buf, mut second) = (vec![0; 140], vec![0.0; 140]);
        quantize_phases(p, 0.0, mid, 0.021, 0.0, false, &mut buf, &mut second, 32, 96);
        assert_eq!(whole[32..96 + 2 * EXT], buf[32..96 + 2 * EXT]);
        assert_eq!(ys[32..96 + 2 * EXT], second[32..96 + 2 * EXT]);
    }

    #[test]
    fn the_first_segment_of_a_note_has_no_jump_before_it() {
        // 2.5 steps a cycle from the phase 0, none in the span: stepped back, the samples before it are in the last
        // step (y over 1.5): the wrap a jump into the first sample; at the onset they hold the first one, no jump
        let (p, inc, s0, s1) = (0.4, 0.001, 3, 67);
        let run = |onset: bool| {
            let (mut buf, mut ys) = (vec![0; s1 + 12], vec![0.0; s1 + 12]);
            let jumps = quantize_phases(p, 0.0, 0.0, inc, 0.0, onset, &mut buf, &mut ys, s0, s1);
            (buf, ys, jumps)
        };
        let ((before, y_before, wrapped), (held, y_held, none)) = (run(false), run(true));
        assert!(wrapped && !none);
        assert!(y_before[s0..s0 + EXT].iter().all(|y| *y > 1.5));
        let first = s0 + EXT;
        assert!(held[s0..first].iter().all(|w| *w == held[first]));
        assert!(y_held[s0..first].iter().all(|y| *y == y_held[first]));
        // (the samples of the span and after it as they are)
        assert_eq!(held[first..s1 + 2 * EXT], before[first..s1 + 2 * EXT]);
        assert_eq!(y_held[first..s1 + 2 * EXT], y_before[first..s1 + 2 * EXT]);
    }

    #[test]
    fn a_still_share_whose_steps_all_fade_out_has_no_jump_to_smooth() {
        // its steps 6.2 a sample (over FADE_TO by more than FADED): no jump, and smooth_steps on them would change
        // no bit; at 6.05, or gliding down under FADE_TO * FADED by the end of the span: jumps to smooth
        let p = param(QUANTIZE, 0.3);
        let steps = 1.0 / p;
        let (n, s0) = (64, 3);
        for (rate, glide, faded) in [(6.2, 0.0, true), (6.05, 0.0, false), (6.2, -0.002, false)] {
            let (inc, d_inc) = (rate / steps, glide / steps);
            let (mut buf, mut ys) = (vec![0; n + s0 + 16], vec![0.0; n + s0 + 16]);
            let jumps = quantize_phases(p, 0.0, 0.3, inc, d_inc, false, &mut buf, &mut ys, s0, s0 + n);
            assert_eq!(jumps, !faded, "{rate} {glide}");
            if faded {
                let values: Vec<f32> = (0..n + s0 + 16)
                    .map(|i| jsmath::sin(0.37 * i as f64) as f32 + 0.5)
                    .collect();
                let (mut jumps, mut out) = (vec![0.0; n + s0 + 16], vec![0.0; n + s0 + 16]);
                smooth_steps(p, 0.0, inc, &values, &mut ys, &mut jumps, &mut out, s0, s0 + n);
                for s in s0..s0 + n {
                    assert_eq!(out[s].to_bits(), values[s + EXT].to_bits(), "{rate}: sample {s}");
                }
            }
        }
    }

    #[test]
    fn a_share_from_0_smooths_none_of_the_steps_its_phase_falls_by() {
        // a knob from 0 (2^24 steps a cycle, then 1 / the share: fewer and fewer): the phase in steps falls by hundreds
        // and thousands a sample, as many edges back as a sample of steps that rise over them; faded out alike, the
        // reads as they are (from the phases 0.3 and 0.6: its wrap in the span)
        let (s0, s1, inc) = (3, 35, 0.0137);
        let dp = line_param(QUANTIZE, 0.2) / 117.0;
        let values: Vec<f32> = (0..s1 + 16)
            .map(|i| jsmath::sin(0.37 * i as f64) as f32 + 1.5)
            .collect();
        for ph in [0.3, 0.6] {
            let (mut buf, mut ys) = (vec![0; s1 + 16], vec![0.0; s1 + 16]);
            let edges = quantize_phases(0.0, dp, ph, inc, 0.0, false, &mut buf, &mut ys, s0, s1);
            let (mut jumps, mut out) = (vec![0.0; s1 + 16], vec![0.0; s1 + 16]);
            smooth_steps(0.0, dp, inc, &values, &mut ys, &mut jumps, &mut out, s0, s1);
            assert!(
                edges && jumps[s0..s1 + 2 * EXT - 1].iter().all(|j| *j == 0.0),
                "{ph}"
            );
            for s in s0..s1 {
                assert_eq!(out[s].to_bits(), values[s + EXT].to_bits(), "{ph}: sample {s}");
            }
        }
    }

    #[test]
    fn a_span_in_windows_around_its_edges_is_the_bits_of_it_smoothed_whole() {
        // smooth_windows against smooth_steps over the span, of the phases quantize_phases leaves: knobs of few steps a
        // cycle at the pitches of a chord (one gliding up, one of edges a group or two apart), from phases that put its
        // edges anywhere (at the first or the last sample, two in a group, in groups next to each other), the first
        // segment of a note, spans from any sample, of lengths no group of 4 ends and longer than SPAN, values that
        // differ at every sample (not those of a step: a jump of them between any two), over an output that has a
        // sound already
        let spans = [(0, 128), (5, 101), (32, 64), (3, 6), (3, SPAN + 139)];
        for (knob, inc, d_inc) in [
            (0.6, 0.0057, 0.0),
            (0.6, 0.0072, 0.0),
            (0.6, 0.0122, 0.0),
            (0.7, 0.0091, 0.0),
            (0.9, 0.005, 0.0),
            (0.9, 0.005, 2e-5),
            (0.9, 0.0302, 0.0),
        ] {
            let p = param(QUANTIZE, knob);
            for (s0, s1) in spans {
                let size = s1 + 16;
                let values: Vec<f32> = (0..size).map(|i| jsmath::sin(0.37 * i as f64) as f32).collect();
                let sound: Vec<f32> = (0..size)
                    .map(|s| 0.3 * jsmath::sin(0.05 * s as f64) as f32)
                    .collect();
                for i in 0..16 {
                    let ph = (i as f64 + 0.37) / 16.0;
                    for onset in [false, true] {
                        // (ys past the phases in steps quantize_phases writes: what a span before left there, in
                        // the step of the start of the last run of groups smooth_windows may skip at once)
                        let (mut buf, mut ys) = (vec![0; size], vec![f32::NAN; size]);
                        quantize_phases(p, 0.0, ph, inc, d_inc, onset, &mut buf, &mut ys, s0, s1);
                        let count = (s1 - s0 + 2 * EXT - 1).div_ceil(4);
                        let stale = ys[s0 + 4 * count.saturating_sub(RUN)];
                        ys.iter_mut().filter(|y| y.is_nan()).for_each(|y| *y = stale);
                        let [whole, windowed] = [false, true].map(|windows| {
                            let (mut ys, mut jumps, mut out) = (ys.clone(), vec![0.0; size], sound.clone());
                            if windows {
                                let work = (&values[..], &mut ys[..], &mut jumps[..]);
                                smooth_windows((p, inc, d_inc), work, &mut out, s0, s1);
                            } else {
                                smooth_steps(p, 0.0, inc, &values, &mut ys, &mut jumps, &mut out, s0, s1);
                            }
                            out.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
                        });
                        assert!(
                            windowed == whole,
                            "{knob} {inc} {d_inc} {s0}..{s1} phase {i} {onset}"
                        );
                    }
                }
            }
        }
    }

    // smooth_steps of a span 0..n under Quantize of N steps: its values and phases in steps at -EXT..n + EXT (the
    // groups with no edge skipped or not, in windows around its edges or over the span: the same bits; the windows
    // by the step of its phase `inc`, its runs of no edge skipped at once where it rises)
    fn smoothed(steps: f64, inc: f64, values: &[f32], ys: &[f32]) -> Vec<f32> {
        let n = values.len() - 2 * EXT;
        let room = |x: &[f32]| {
            let mut buffer = vec![0.0; n + 2 * EXT + 8];
            buffer[..x.len()].copy_from_slice(x);
            buffer
        };
        let values = room(values);
        let [sparse, dense] = [0.0, 1.0].map(|inc| {
            let (mut ys, mut jumps, mut out) = (room(ys), room(&[]), vec![0.0; n + 4]);
            smooth_steps(
                1.0 / steps,
                0.0,
                inc,
                &values,
                &mut ys,
                &mut jumps,
                &mut out,
                0,
                n,
            );
            out.truncate(n);
            out
        });
        let windows = {
            let (mut ys, mut jumps, mut out) = (room(ys), room(&[]), vec![0.0; n + 4]);
            let work = (&values[..], &mut ys[..], &mut jumps[..]);
            smooth_windows((1.0 / steps, inc, 0.0), work, &mut out, 0, n);
            out.truncate(n);
            out
        };
        let bits = |x: &[f32]| x.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
        assert_eq!(bits(&sparse), bits(&dense));
        assert_eq!(bits(&windows), bits(&dense));
        sparse
    }

    // the same in doubles: each jump between two samples (the edges between their phases in steps, one by one) at
    // the centroid of their edges, its four taps, faded out by the edges a sample either way
    fn smoothed_exactly(steps: f64, values: &[f32], ys: &[f32]) -> Vec<f64> {
        let n = values.len() - 2 * EXT;
        let c = SHARPEN as f64;
        let last = ceil(steps + 0.5) - 1.0;
        let mut out: Vec<f64> = values[EXT..EXT + n].iter().map(|v| *v as f64).collect();
        for j in 0..values.len() - 1 {
            let (y0, mut y1) = (ys[j] as f64, ys[j + 1] as f64);
            let wrapped = y0 - y1 > steps / 2.0;
            let (mut sum, mut moment) = (0.0, 0.0);
            let mut edge = floor(y0 + 0.5) + 0.5;
            let top = if wrapped { last - 0.5 } else { y1 };
            while edge <= top {
                (sum, moment) = (sum + 1.0, moment + edge - y0);
                edge += 1.0;
            }
            // (a phase in steps that falls: its edges back, each -1)
            let mut edge = floor(y1 + 0.5) + 0.5;
            while !wrapped && edge < floor(y0 + 0.5) {
                (sum, moment) = (sum - 1.0, moment - (edge - y0));
                edge += 1.0;
            }
            if wrapped {
                let wrap = steps - last;
                (sum, moment) = (sum + wrap, moment + wrap * (steps - y0));
                let mut edge = 0.5;
                while edge <= y1 {
                    (sum, moment) = (sum + 1.0, moment + steps + edge - y0);
                    edge += 1.0;
                }
                y1 += steps;
            }
            if sum == 0.0 {
                continue;
            }
            let d = y1 - y0;
            let p = min(1.0, max(0.0, moment / (sum * d)));
            let weight = min(
                1.0,
                max(0.0, (FADE_TO as f64 - d.abs()) / (FADE_TO - FADE_FROM) as f64),
            );
            let jump = (values[j + 1] as f64 - values[j] as f64) * weight;
            let (a, b) = ((1.0 - p) * (1.0 - p) / 2.0, p * p / 2.0);
            // (sample s at buffer index s + EXT: the taps at j - 1..j + 2)
            let taps = [
                -c * a,
                (1.0 + 2.0 * c) * a + c * b - c,
                c - c * a - (1.0 + 2.0 * c) * b,
                c * b,
            ];
            for (t, tap) in taps.iter().enumerate() {
                let b = j + t;
                if (EXT + 1..EXT + n + 1).contains(&b) {
                    out[b - EXT - 1] += jump * tap;
                }
            }
        }
        out
    }

    #[test]
    fn a_jump_between_two_samples_is_smoothed_at_the_centroid_of_its_edges() {
        // a staircase of 4 steps (one jump in a pair), of 2.5 (the wrap of the cycle half a step; at 0.02 steps a sample
        // the wrap alone, groups of no edge before and after it), of 12 and 6 at 0.12 and 0.17 steps a sample (edges a
        // group or two apart: one window), of 40 (two to three jumps in a pair:
        // their centroid), of 1024 at 7 steps a sample (none: faded out) and at 4.5 (half of it); one that falls (a
        // moving share: N down faster than the phase goes on) as one that rises, 0.7 and 7 steps a sample
        let table = |k: f64| jsmath::sin(1.0 + 2.1 * k) as f32;
        for (steps, y0, d) in [
            (4.0, 0.3, 0.07),
            (2.5, 2.2, 0.25),
            (2.5, 1.6, 0.02),
            (12.0, 0.4, 0.12),
            (6.0, 5.6, 0.17),
            (40.0, 3.1, 2.3),
            (1024.0, 5.0, 7.0),
            (1024.0, 9.0, 4.5),
            (1024.0, 300.0, -0.7),
            (1024.0, 900.0, -7.0),
        ] {
            let n = 61;
            let ys: Vec<f32> = (0..n + 2 * EXT)
                .map(|i| {
                    let y = y0 + d * i as f64;
                    (y - steps * floor(y / steps)) as f32
                })
                .collect();
            let values: Vec<f32> = ys.iter().map(|y| table(floor(*y as f64 + 0.5))).collect();
            let got = smoothed(steps, d / steps, &values, &ys);
            let expected = smoothed_exactly(steps, &values, &ys);
            for s in 0..n {
                assert!(
                    (got[s] as f64 - expected[s]).abs() < 2e-6,
                    "{steps} sample {s}: {} not {}",
                    got[s],
                    expected[s]
                );
            }
            // where no jump is within two samples, the value as it is (the bits of a span with none); faded out, all
            if d.abs() >= FADE_TO as f64 {
                assert_eq!(got, values[EXT..EXT + n]);
            }
            let k = |s: usize| floor(ys[s] as f64 + 0.5);
            for s in 0..n {
                if (s..s + 4).all(|b| k(b) == k(b + 1)) {
                    assert_eq!(got[s], values[s + EXT], "{steps} sample {s}");
                }
            }
            assert!(d.abs() >= FADE_TO as f64 || got != values[EXT..EXT + n]);
        }
    }
}
