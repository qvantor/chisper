//! createVoiceDsp of apps/chisper/src/app/synth/common/wavetable/wavetable-osc-dsp.ts: a voice of a note, its
//! sources (both oscillators with their unison voices, its noise: source.rs) into its bus, then its filter and ENV 1
//! into one stereo output (ported from the TS; the loops that read the tables are in fixed point and f32 lanes)

use crate::envelope::{EnvelopeBlock, EnvelopeParams};
use crate::filter::{self, Designs, FilterOptions, VoiceFilter};
use crate::glided::{glide_length, Glided};
use crate::lfo::{lfo_stream, next_seed, LfoBlock, LfoGlobal, DELAY, KNOBS, LFOS, RATE, RISE, SMOOTH};
use crate::macros::MACROS;
use crate::modulation::{is_lfo, lfo_target, BaseOf, Modulation, Sources, VoiceRoute, LFO, MACRO, NOTE};
use crate::noise::{pan_gains, Noise, NoiseOptions, PAN_CURVE};
use crate::note::{NoteLevel, VoiceNote};
use crate::shared::{
    Bus, CycleKey, Scratch, Shared, Steps, WarpedCycle, DIRECT_SAMPLES, MIX_SAMPLES, PARAMS, UNISON, VOICES,
};
use crate::source::{base_of, each_source, RenderCx, Slots, Source, StartCx, ZERO};
use crate::store::{EntryRef, Levels, Store, FRAME_GUARD};
use crate::sub::{Sub, SubOptions};
use crate::targets::{
    self, mask, BLEND, CUTOFF, DRIVE, FILTER, FILTER_EXTRA, FILTER_GAIN, FINE, GAIN, LFO_KNOBS, OSC, OSC_PAN,
    PAN_KNOB, PITCH, POSITION, RESONANCE, SPREAD, VARIATION, WARP, WARP_KNOB,
};
use crate::velocity::{PendingVelocities, Velocity, VoiceVelocity, Volume};
use crate::warp;
use alloc::{boxed::Box, vec, vec::Vec};
use dsp_core::filter_model::Layout;
use dsp_core::simd::{F32x4, F64x2, U32x4};
use jsmath::{ceil, cos, exp, floor, log2, max, min, pow, round, sin, PI};

pub const MAX_UNISON: usize = 8;
const SEGMENT: usize = 32;
const BLOCK: usize = 128;
// how near its still knob the one-pole of the warp is there (the knob itself from the next block on)
const WARP_THERE: f64 = 1e-7;
const FADE_IN: f64 = 0.0015;
const KILL_FADE: f64 = 0.02;
const CROSSFADE: f64 = 0.01;
// a change of frame fades in over a period of the voice, at most this (dsp/measurements/frame-fades.json), as a
// change of the mix a voice plays glides the levels it reads (SourceFade)
const FRAME_FADE: f64 = 0.005;
// the position spread moves unison voice v (from the lowest of the detune) by this share of the table × the spread,
// whatever the count, the detune mode or a stack: the lowest stays, the next one goes half the table the other way,
// then each pair a quarter, an eighth… either way (dsp/measurements/spread.json)
const SPREAD_OFFSETS: [f64; MAX_UNISON] = [0.0, -0.5, 0.25, -0.25, 0.125, -0.125, 0.0625, -0.0625];
// the level of a voice of a unison of n voices against one alone (dsp/measurements/blend.json, as the renders): of 2
// (no blend), of 3..8 one hard left or right of the centre at the blend 0 (the others and the blends: blend_gains;
// unison-levels.ts of the app has them too, for the voices it draws)
const UNISON_LEVELS: [f64; MAX_UNISON] = [1.0, 0.8077, 1.1041, 1.0738, 1.0416, 1.0126, 0.98410, 0.95426];
// the middle voice of an odd count of 3 or more in each channel against one hard left or right (-8.02 dB: the renders
// play a voice in the middle so, at Width 0 too)
const CENTRE_PAN: f64 = 0.39718;
// the top of the third of an octave of a level its pitches crossfade it into the next one over (a share of it): below
// it a pitch reads its level alone, every harmonic of which is below the nyquist over the whole third of an octave
// (the "+1" of the grid: its top from nyquist · 2^(-1/3) up), no mix to build; the crossfade only keeps the harmonics
// the next level drops (above nyquist · 2^(-2/3)) from stepping out. Wider bands sound the same below 12 kHz (a glide
// of a saw from C3 to C6 in 0.3 s off the one over the whole third of an octave: −85.5 dB at 0.2, −86.5 at 0.33)
// and cost more (a voice reads two levels more often: a moving position at 0.33 as over the whole third of an octave)
pub(crate) const LEVEL_BAND: f64 = 0.2;
// a mix plays the pitches within this many levels (x of `segment`, a level a third of an octave) of the one it was
// built at: the gain of every harmonic within as much of the one it has directly (each moves at most 1 a level)
const MIX_REACH: f64 = 0.25;
// the pitches a level read alone plays while the pitch moves: half a level each way, the next one alone from the
// middle of a crossfade on (no build: a vibrato over a crossfade read two levels directly most of the time), the gain
// of the harmonics one has and the other lacks (0.76..1 × the nyquist) within 0.5 of the one they have directly; a
// still pitch builds its own mix (MIX_REACH)
const LEVEL_REACH: f64 = 0.5;
// the band of pitches a moving pitch holds to get a mix (PitchBand): the reach (and the rounding of the log2s of a
// swing of exactly the reach, ±10 cents over a crossfade)
const MIX_BAND: f64 = MIX_REACH + 1e-9;
// the samples of a voice played directly that cost as much as a multiply-add of a mix build (Node: a multiply-add
// 0.16–0.22 ns, a sample from a mix 0.5–0.9 ns less than directly, the more the wider the pitch moves): a moving
// pitch builds a mix only where it is likely to play it as long × its multiply-adds
const MIX_PAYBACK: f64 = 0.3;
// the multiply-adds of a mix build (the budget's, MIX_BUDGET_WASM) a sample of a warped mix costs (build_warped_mix:
// the pass of its phases and of the shares of its two levels, the loop that reads them; Node: 4096 samples of two
// levels 6.6 µs, 7.7 multiply-adds of a mix of two levels a sample, of one 3.4): a unison of 8 on mixes of 2048 builds
// them at once (131072), on mixes of 4096 or two oscillators of 8 too (262144). Measured with the passes over the
// whole cycle: over half of it now (render_warped_cycle) a build costs less, one of a cycle kept (WarpedCycle: the
// voices of a unison after the first, a note struck again) a few times less, the budget is kept (another cost moves
// the block a voice takes its mix in: other bits)
const WARPED_COST: f64 = 8.0;
// the same of a mix whose cycle is kept (WarpedCycle: the voices of a unison after the first, a note struck again):
// the shares of its pitch over half the cycle and the mix of them, no pass of the phases and no read of the levels
// (the chord of 12 × 2 × u8 bent in Node: a tenth to a fifth of the time of a build that fills its cycle). At the
// cost of a fill the voices of a unison waited for the budget reading directly, the dearest way to play them
const KEPT_COST: f64 = 1.5;
// the pitches past the reach of the levels a voice read that it still glides from (SourceFade): as far as a pitch
// moves in a sample (the last block held the reach, the next one starts a sample on; a fall of 36 semitones in 80
// ms moves 0.003 a sample at 48 kHz), a pitch that stepped further reads its own at once
const SOURCE_SLACK: f64 = 0.01;
pub const UPSAMPLER_TAPS: usize = 6;
const HELD_GATE: f64 = 1.0;
const RELEASE_GATE: f64 = 2.0;
const RELEASE_LEAD: f64 = 0.05;

// the params of a block in the order of VOICE_PARAMETERS: frequency, gate, then position, detune, spread, gain,
// blend of each oscillator
pub(crate) const FREQUENCY: usize = 0;
const GATE: usize = 1;
// the params of the oscillators, OSC_PARAMS each, from OSC_PARAMS_AT
const OSC_PARAMS_AT: usize = GATE + 1;
const OSC_PARAMS: usize = 5;
const OSC_PARAM_POSITION: usize = 0;
const OSC_PARAM_DETUNE: usize = 1;
const OSC_PARAM_SPREAD: usize = 2;
const OSC_PARAM_GAIN: usize = 3;
const OSC_PARAM_BLEND: usize = 4;
/// the detune of each oscillator among the params of a block (detune1, detune2)
pub const DETUNES: [usize; 2] = [
    OSC_PARAMS_AT + OSC_PARAM_DETUNE,
    OSC_PARAMS_AT + OSC_PARAMS + OSC_PARAM_DETUNE,
];

pub type Params<'a> = [&'a [f32]; PARAMS];

// the param of a block a route of an oscillator moves (its knobs POSITION, SPREAD, GAIN, BLEND: OSC_PARAM_POSITION…),
// none for the offsets of its pitch (PITCH, FINE: of base 0, added to its detune)
fn base_param(knob: usize) -> Option<usize> {
    match knob {
        POSITION => Some(OSC_PARAM_POSITION),
        SPREAD => Some(OSC_PARAM_SPREAD),
        GAIN => Some(OSC_PARAM_GAIN),
        BLEND => Some(OSC_PARAM_BLEND),
        _ => None,
    }
}

// the detune of an oscillator (with the pitch bend on it) plus the offsets of its pitch the routes give (Semi,
// Fine), worked out only where it is read: its first sample and the points of the pitch (without an offset the
// detune as it is)
struct Detune<'a> {
    values: &'a [f32],
    offsets: [Option<&'a [f32]>; 2],
}

impl Detune<'_> {
    fn moved(&self) -> bool {
        self.offsets.iter().any(Option::is_some)
    }

    // the cents at sample i: the sum in f64, rounded to f32 once
    #[inline]
    fn at(&self, i: usize) -> f32 {
        if !self.moved() {
            return read(self.values, i);
        }
        let mut cents = read(self.values, i) as f64;
        for offset in self.offsets.iter().flatten() {
            cents += read(offset, i) as f64;
        }
        cents as f32
    }

    // one value in the block (is_constant of the sum of every sample): a sum at a point of the routes (from a every
    // SEGMENT samples, then the last) other than the first is enough, else every sample is compared
    fn constant(&self, a: usize, b: usize) -> bool {
        if !self.moved() {
            return is_constant(self.values);
        }
        let length = self
            .offsets
            .iter()
            .flatten()
            .fold(self.values.len(), |length, offset| length.max(offset.len()));
        if length == 1 {
            return true;
        }
        let first = self.at(0);
        let mut s = a;
        loop {
            if self.at(s) != first {
                return false;
            }
            if s == b - 1 {
                break;
            }
            s = (s + SEGMENT).min(b - 1);
        }
        (1..length).all(|i| self.at(i) == first)
    }
}

/// an oscillator of a voice (VoiceOscOptions) with the random shares of its unison voices
#[derive(Clone, Copy, Debug)]
pub struct OscOptions {
    pub table: u32,
    pub unison: f64,
    pub phase: f64,
    pub phase_rand: f64,
    /// the start phase of unison voice v is phase + random[v] · phase_rand, but for v 0 of the second oscillator
    /// on: its lowest voice starts at random[0] of the first one, the share of the note (both in phase)
    pub random: [f64; MAX_UNISON],
    pub shape: UnisonShape,
    /// its warp (warp.rs): the mode, the knob (0..1) at the start
    pub warp_mode: u32,
    pub warp: f64,
    /// its pan at the start, -1 (left)..1 (right): the gains of noise::pan_gains on its channels, after the width (a
    /// balance: dsp/measurements/osc-pan.json)
    pub pan: f64,
}

/// the stacks of a unison (UNISON_STACKS): 12 (1x, 2x, 3x), 12+7 (1x, 2x, 3x), the centre -12 and -24
pub const STACK_OFF: u32 = 0;
const STACK_OCTAVES: u32 = 1;
const STACK_FIFTHS: u32 = 4;
const STACK_CENTER_DOWN: u32 = 7;
const STACK_CENTER_DOWN_2: u32 = 8;

/// the detunes of a unison (UNISON_DETUNES)
const DETUNE_SUPER: u32 = 1;
const DETUNE_EXP: u32 = 2;
const DETUNE_INV: u32 = 3;
const DETUNE_RANDOM: u32 = 4;

/// how the unison voices of an oscillator sound (UnisonShape): the defaults (width 1, no stack, linear, no
/// position spread) play as the voice did before them, bit for bit (the blend is a param of the oscillator)
#[derive(Clone, Copy, Debug)]
pub struct UnisonShape {
    // the stereo of the side voices: 1 hard left and right, 0 mono (equal power)
    pub width: f64,
    pub stack: u32,
    // how the voices share the spread: linear, super, exp, inv or at random (drawn per note)
    pub detune: u32,
    pub detune_random: [f64; MAX_UNISON],
    // the position spread, -1..1 (A Uni WT Pos of the Audio Unit, -100..+100%): each voice moves by its
    // SPREAD_OFFSETS × it
    pub position_spread: f64,
}

impl Default for UnisonShape {
    fn default() -> UnisonShape {
        UnisonShape {
            width: 1.0,
            stack: STACK_OFF,
            detune: 0,
            detune_random: [0.0; MAX_UNISON],
            position_spread: 0.0,
        }
    }
}

// the pair of voice v of n from the centre: 0 the middle one (odd n) or two (even n), then 1, 2… outwards
fn pair_of_voice(v: usize, n: usize) -> usize {
    floor((v as f64 - (n as f64 - 1.0) / 2.0).abs()) as usize
}

// the semitones a stack moves voice v of n by (dsp/measurements/unison.json: stacks of 1..16 voices): at
// d = v - floor(n / 2) from the middle, the centre (d 0, and -1 of an even count: pair 0) only by the centre
// stacks, a single voice too; the others by a = |d|: 12 (kx) 12·(a mod (k + 1)), 12+7 (kx) 7 at a mod 4 = 2 and
// 12 ((k - 1)x). Of an even count a voice and its mirror differ (d and -d - 1)
fn stack_semitones(stack: u32, v: usize, n: usize) -> f64 {
    let d = v as i64 - (n / 2) as i64;
    if d == 0 || (n.is_multiple_of(2) && d == -1) {
        return match stack {
            STACK_CENTER_DOWN => -12.0,
            STACK_CENTER_DOWN_2 => -24.0,
            _ => 0.0,
        };
    }
    let a = d.unsigned_abs();
    let octaves = |k: u64| 12.0 * (a % (k + 1)) as f64;
    let fifth = if a % 4 == 2 { 7.0 } else { 0.0 };
    match stack {
        STACK_OCTAVES..=3 => octaves((stack - STACK_OCTAVES + 1) as u64),
        STACK_FIFTHS => fifth,
        5 | 6 => fifth + octaves((stack - STACK_FIFTHS) as u64),
        _ => 0.0,
    }
}

// the share of the spread of voice v of n (-0.5..0.5) by the detune (dsp/measurements, 3..16 voices
// at Detune 1): of x = 2v / (n - 1) - 1, x (linear: as before them, to the bit), tan(x) / tan(1) (super), x·|x|
// (exp), sin(x·π/2) (inv), each half. Out of line: Osc::start without the cut of its unison had its loop over the
// voices unrolled, its sines in each (1.8 KB)
#[inline(never)]
fn detune_share(detune: u32, v: usize, n: usize) -> f64 {
    let x = 2.0 * v as f64 / (n as f64 - 1.0) - 1.0;
    match detune {
        DETUNE_SUPER => sin(x) / cos(x) / (sin(1.0) / cos(1.0)) / 2.0,
        DETUNE_EXP => x * x.abs() / 2.0,
        DETUNE_INV => sin(x * PI / 2.0) / 2.0,
        _ => v as f64 / (n as f64 - 1.0) - 0.5,
    }
}

/// VoiceOptions
pub struct VoiceOptions {
    pub osc: [Option<OscOptions>; 2],
    pub noise: Option<NoiseOptions>,
    pub sub: Option<SubOptions>,
    pub start: f64,
    pub envelopes: Vec<EnvelopeParams>,
    pub env_start: f64,
    pub phrase: f64,
    /// the seed of its LFOs (S&H: the stream of each, `lfo_stream`; a flip of its gate the next one, `next_seed`)
    pub seed: u32,
    pub routes: Vec<VoiceRoute>,
    pub filter: Option<FilterOptions>,
    pub velocity: VoiceVelocity,
    pub note: VoiceNote,
}

fn release_start(seen: f64, held: f64, lead: f64) -> f64 {
    min(seen + lead, max(seen, held))
}

// levelBase: the power of two above the harmonics
pub(crate) fn level_base(harmonics: i32) -> f64 {
    pow(2.0, ceil(log2(harmonics as f64 + 1.0)))
}

// a param of the block: one value or all equal (Firefox gives a param without automation as 128 equal values,
// Chromium and WebKit as one)
pub(crate) fn is_constant(values: &[f32]) -> bool {
    let first = values[0];
    values[1..].iter().all(|value| *value == first)
}

// one value over a..b at the points a knob of the warp is read at (from a every SEGMENT samples, then b - 1: its
// routes are worked out there alone, `sparse`)
fn constant_at_points(values: &[f32], a: usize, b: usize) -> bool {
    if values.len() == 1 {
        return true;
    }
    let first = values[a];
    let mut s = a;
    loop {
        if values[s] != first {
            return false;
        }
        if s + 1 >= b {
            return true;
        }
        s = (s + SEGMENT).min(b - 1);
    }
}

#[inline(always)]
pub(crate) fn read(values: &[f32], s: usize) -> f32 {
    if values.len() > 1 {
        values[s]
    } else {
        values[0]
    }
}

// a knob of the warp at sample s of a..b (its routes worked out at the points alone, `sparse`): at a point as it is,
// between two of them a line, as the routes of a knob not sparse fill theirs (the grid of PD, on the frames of the
// node, reads between them; not inlined: PD alone calls it)
#[inline(never)]
fn read_sparse(values: &[f32], a: usize, b: usize, s: usize) -> f32 {
    if values.len() > 1 && !(s - a).is_multiple_of(SEGMENT) && s + 1 < b {
        let from = a + (s - a) / SEGMENT * SEGMENT;
        let to = (from + SEGMENT).min(b - 1);
        let start = values[from] as f64;
        let slope = (values[to] as f64 - start) / (to - from) as f64;
        (start + slope * (s - from) as f64) as f32
    } else {
        read(values, s)
    }
}

// the render loops: one voice over the samples s0..s1, × g added to out; they return the phase.
// A frame is read through its window: the frame at `o` (its sample 0) with its guard samples, [o - 1, o + len + 2),
// bounds checked once per span. Inside it the integer part of ph · len is clamped to [-1, len - 1]: the phase
// stays in [0, 1) (its step is at most 0.5, its start is a fraction), so the clamp changes no index (a NaN phase
// reads sample 0, as `NaN | 0` does), it only lets the loop read without a check per sample
// the samples s0..s1 of a render loop: `body` renders sample i at the phase ph, then the phase steps (the step
// itself by d_inc); a phase that reaches 1 wraps (ph - 1, as the TS does after each step) in a cold call: a branch
// the CPU predicts (a wrap every few hundred samples). Without it LLVM makes the wrap a select on the chain of the
// phase, whose latency bounds the loop (a third slower than V8's code of the TS)
macro_rules! phase_loop {
    ($ph:ident, $inc:ident, $d_inc:expr, $s0:expr, $s1:expr, |$i:ident| $body:block $(, $step:expr)*) => {{
        for $i in $s0..$s1 {
            $body
            $($step;)*
            $ph += $inc;
            if $ph >= 1.0 {
                $ph = wrap($ph);
            }
            $inc += $d_inc;
        }
    }};
}

#[cold]
#[inline(never)]
pub(crate) fn wrap(ph: f64) -> f64 {
    ph - 1.0
}

// the phase after `length` silent samples from step inc0 on, the step moving by d_inc a sample
#[inline(always)]
pub(crate) fn advance(ph: f64, inc0: f64, d_inc: f64, length: f64) -> f64 {
    let ph = ph + (inc0 * length + (d_inc * length * (length - 1.0)) / 2.0);
    ph - floor(ph)
}

// sample 0 of frame `frame` of `level` in the data of the levels, after the sample before the cycle (frameStart
// of wavetable-levels.ts + 1)
#[inline(always)]
pub(crate) fn frame_start(levels: &Levels, level: usize, frame: usize) -> usize {
    levels.offsets[level] as usize + frame * (levels.lengths[level] as usize + FRAME_GUARD) + 1
}

#[inline(always)]
pub(crate) fn window(t: &[f32], o: usize, len: usize) -> &[f32] {
    &t[o - 1..o + len + 2]
}

#[inline(always)]
pub(crate) fn split(x: f64, last: i32) -> (usize, f64) {
    let xi = (x as i32).clamp(-1, last);
    ((xi + 1) as usize, x - xi as f64)
}

#[inline(always)]
pub(crate) fn lerp(w: &[f32], i: usize, f: f64) -> f64 {
    // SAFETY: i = xi + 1 with xi in [-1, len - 1] and w of len + 3 samples: i + 1 < w.len()
    let (a, b) = unsafe { (*w.get_unchecked(i) as f64, *w.get_unchecked(i + 1) as f64) };
    a + (b - a) * f
}

// The loops of a table whose length is a power of two (every level and mix): the phase in fixed point, so the
// phases of four samples in a row are four lanes with no chain between them: their samples read as pairs (the
// sample and the next one), the lerp, the gain and the sum into `out` in f32x4. No wrap to test, no index to clamp.
// A phase is a whole number of 2^-52 of a cycle (a double holds it as it is), a still step is rounded to that too
// (1e-13 of the pitch at 20 Hz) and the lanes add it up exactly: the top 32 bits of the phase in a lane (the sample
// its top bits, the share to the next one the rest), the 20 bits under them in another, their carry added when
// read. So a voice plays the same samples however its block is cut into spans, and two voices of one pitch stay
// in step. A step that moves (d_inc) moves by a share rounded to 2^-32 a sample over the span, the phase after the
// span is the one the doubles give (the rounding of a span doesn't add up over the spans)
const CYCLE: f64 = 4503599627370496.0;
const LOW_BITS: u32 = 20;
const LOW: u64 = (1 << LOW_BITS) - 1;
const CYCLE_MASK: u64 = (1 << 52) - 1;
// the samples the low bits of a still phase add up over without their carry leaving a lane (2^32 / 2^20)
pub(crate) const SPAN: usize = 4000;

// a table of this length is read in fixed point (else, a length no table has, by the loops in doubles)
#[inline(always)]
fn fixed(len: f64) -> bool {
    let length = len as usize;
    (2..=1 << 16).contains(&length) && length.is_power_of_two()
}

// a number of cycles in 2^-52 of a cycle, modulo a cycle
#[inline(always)]
fn cycles(x: f64) -> u64 {
    (round(x * CYCLE) as i64 as u64) & CYCLE_MASK
}

// the phases of the four samples of a group, and what moves them to the next group
pub(crate) struct Phases {
    // the top 32 bits, and what is under them (as they add up: the carry is theirs over LOW_BITS)
    acc: U32x4,
    low: U32x4,
    step: U32x4,
    low_step: U32x4,
    d_step: U32x4,
    // the phase and the still step of the first sample
    first: u64,
    by: u64,
}

impl Phases {
    #[inline(always)]
    pub(crate) fn new(ph: f64, inc: f64, d_inc: f64) -> Phases {
        Phases::before(ph, inc, d_inc, 0)
    }

    // the phases from `back` samples before the span (warp.rs, Quantize: the samples either side of its first one);
    // `end` is still the one after the span
    #[inline(always)]
    pub(crate) fn before(ph: f64, inc: f64, d_inc: f64, back: u32) -> Phases {
        let (first, by) = (cycles(ph), cycles(inc));
        let top = |x: u64| (x >> LOW_BITS) as u32;
        if d_inc == 0.0 {
            // sample k of the span: first + k·by, its two parts added up apart
            let start = first.wrapping_sub(by.wrapping_mul(back as u64)) & CYCLE_MASK;
            let a = top(start);
            let (s, low, low_by) = (top(by), (start & LOW) as u32, (by & LOW) as u32);
            let lanes = |a: u32, s: u32| {
                U32x4::new(
                    a,
                    a.wrapping_add(s),
                    a.wrapping_add(s.wrapping_mul(2)),
                    a.wrapping_add(s.wrapping_mul(3)),
                )
            };
            return Phases {
                acc: lanes(a, s),
                low: lanes(low, low_by),
                step: U32x4::splat(s.wrapping_mul(4)),
                low_step: U32x4::splat(low_by.wrapping_mul(4)),
                d_step: U32x4::splat(0),
                first,
                by,
            };
        }
        // sample k of the span: a + k·s + d·k(k - 1) / 2, so from a group to the next 4s + d(4k + 6) + 16d·group
        // (from `back` before it: a - back·s + d·back(back + 1) / 2, its step s - back·d)
        let rounded = |x: f64| round(x * 4294967296.0) as i64 as u32;
        let (s, d) = (rounded(inc), rounded(d_inc));
        let a = top(first)
            .wrapping_sub(s.wrapping_mul(back))
            .wrapping_add(d.wrapping_mul(back * (back + 1) / 2));
        let s = s.wrapping_sub(d.wrapping_mul(back));
        let at = |k: u32, tri: u32| {
            a.wrapping_add(s.wrapping_mul(k))
                .wrapping_add(d.wrapping_mul(tri))
        };
        let moves = |k: u32| s.wrapping_mul(4).wrapping_add(d.wrapping_mul(4 * k + 6));
        Phases {
            acc: U32x4::new(a, at(1, 0), at(2, 1), at(3, 3)),
            low: U32x4::splat(0),
            step: U32x4::new(moves(0), moves(1), moves(2), moves(3)),
            low_step: U32x4::splat(0),
            d_step: U32x4::splat(d.wrapping_mul(16)),
            first,
            by,
        }
    }

    // the phases of the group in 0.32
    #[inline(always)]
    pub(crate) fn group(&self) -> U32x4 {
        self.acc.plus(self.low.shifted(LOW_BITS))
    }

    #[inline(always)]
    pub(crate) fn next(&mut self) {
        self.acc = self.acc.plus(self.step);
        self.low = self.low.plus(self.low_step);
        self.step = self.step.plus(self.d_step);
    }

    // the phase after the `length` samples of the span: of a still step the one the lanes reach, of a moving one
    // the sum of its steps in doubles, rounded once
    #[inline(always)]
    pub(crate) fn end(&self, inc: f64, d_inc: f64, length: usize) -> f64 {
        phase_end(self.first, self.by, inc, d_inc, length)
    }
}

// Sync: the phase in 0.32 of sample k (under SPAN) of a span from the phase ph, its step inc moving by d_inc a sample:
// the lane of Phases that plays it. Of a moving step not the phase of the doubles the next span starts from (its
// steps rounded to 2^-32 added up: a few hundred 2^-32 off it at the end of a segment), so whether the first sample of
// the next span wraps is told by this one (warp::SyncLine::before), as the lanes of a span tell it of theirs
#[inline(always)]
pub(crate) fn lane_at(ph: f64, inc: f64, d_inc: f64, k: u32) -> u32 {
    let first = cycles(ph);
    if d_inc == 0.0 {
        return ((first.wrapping_add(cycles(inc).wrapping_mul(k as u64)) & CYCLE_MASK) >> LOW_BITS) as u32;
    }
    // (a + k·s + d·k(k - 1) / 2, as Phases::before adds them up)
    let rounded = |x: f64| round(x * 4294967296.0) as i64 as u32;
    let (s, d) = (rounded(inc), rounded(d_inc));
    ((first >> LOW_BITS) as u32)
        .wrapping_add(s.wrapping_mul(k))
        .wrapping_add(d.wrapping_mul(k * k.saturating_sub(1) / 2))
}

// Sync: the phase in 0.32 of the last sample of segment p of voice v of a block from the phase `ph` (lane_at; not
// inlined: a call of the loop of no warp under Sync alone)
#[inline(never)]
fn last_lane(osc: &Osc, points: &[i32], index: usize, p: usize, ph: f64) -> u32 {
    let length = (points[p + 1] - points[p]) as f64;
    let inc0 = osc.incs[index];
    let d_inc = (osc.incs[index + 1] - inc0) / length;
    lane_at(ph, inc0, d_inc, length as u32 - 1)
}

// Phases::end of a span from the phase `first` with the still step `by` (both in 2^-52 of a cycle)
#[inline(always)]
fn phase_end(first: u64, by: u64, inc: f64, d_inc: f64, length: usize) -> f64 {
    let moved = if d_inc == 0.0 {
        by.wrapping_mul(length as u64)
    } else {
        let n = length as f64;
        cycles(inc * n + (d_inc * n * (n - 1.0)) / 2.0)
    };
    (first.wrapping_add(moved) & CYCLE_MASK) as f64 / CYCLE
}

// The phase a loop leaves after s0..s1 without rendering it: a voice at a gain of 0 (a side of its pan, a gain of 0)
// adds nothing, its loop returns this at once, the phase it would step to. Of the loops in fixed point (render11,
// warp_phases…) SPAN samples at a time as they go, each to Phases::end (not inlined: the voices at a gain of 0 alone
// call it, a copy in each loop grew the core)
#[inline(never)]
pub(crate) fn fixed_end(mut ph: f64, mut inc: f64, d_inc: f64, s0: usize, s1: usize) -> f64 {
    let mut s = s0;
    while s1 > s + SPAN {
        ph = phase_end(cycles(ph), cycles(inc), inc, d_inc, SPAN);
        inc += d_inc * SPAN as f64;
        s += SPAN;
    }
    phase_end(cycles(ph), cycles(inc), inc, d_inc, s1.saturating_sub(s))
}

// the same of the loops in doubles (phase_loop!): their steps, a sample at a time
#[inline(never)]
fn stepped_end(mut ph: f64, mut inc: f64, d_inc: f64, s0: usize, s1: usize) -> f64 {
    phase_loop!(ph, inc, d_inc, s0, s1, |_s| {});
    ph
}

// a frame read in fixed point: its sample 0, the bits of a phase under the sample (the share to the next one)
#[derive(Clone, Copy)]
struct Reader {
    base: *const f32,
    shift: u32,
    mask: U32x4,
    scale: F32x4,
}

impl Reader {
    #[inline(always)]
    fn new(t: &[f32], o: usize, len: f64) -> Reader {
        let length = len as usize;
        // (sample `length` of the frame is its sample 0, in its guard; checked once)
        let frame = &t[o..o + length + 1];
        let shift = 32 - length.trailing_zeros();
        Reader {
            base: frame.as_ptr(),
            shift,
            mask: U32x4::splat((1u32 << shift) - 1),
            scale: F32x4::splat(1.0 / (1u64 << shift) as f32),
        }
    }

    // the samples of the frame at the phases, and their shares to the next ones
    #[inline(always)]
    fn at(&self, acc: U32x4) -> ([u32; 4], F32x4) {
        (
            acc.shifted(self.shift).lanes(),
            acc.and(self.mask).to_f32() * self.scale,
        )
    }

    // the frame (or another of its length: `base`) between the samples at `i` and the next ones
    #[inline(always)]
    fn lerp(base: *const f32, i: [u32; 4], f: F32x4) -> F32x4 {
        // SAFETY: i < the length of the frame (the top bits of a phase), base holds length + 1 samples
        let (now, next) = unsafe { F32x4::pairs_at(base, i) };
        now + (next - now) * f
    }
}

// a channel of the bus and its centre over a..b into an output × the volume (ENV 1 × the amp of the velocity), four
// samples in the lanes: (side + centre) × volume in f32, each sample the same operations wherever its group starts
fn mix_out(out: &mut [f32], side: &[f32], center: &[f32], a: usize, b: usize, volume: &Volume) {
    let (out, side, center) = (&mut out[..b], &side[..b], &center[..b]);
    if volume.constant() && volume.gain == 1.0 {
        // (× 1 changes no bit: the sum alone)
        for i in a..b {
            out[i] = side[i] + center[i];
        }
        return;
    }
    let mut s = a;
    while s + 4 <= b {
        let sum = F32x4::load(&side[s..s + 4]) + F32x4::load(&center[s..s + 4]);
        (sum * volume.lanes(s)).store(&mut out[s..s + 4]);
        s += 4;
    }
    for i in s..b {
        out[i] = (side[i] + center[i]) * volume.at32(i);
    }
}

// an output over a..b × the volume, as mix_out does
fn scale_out(out: &mut [f32], a: usize, b: usize, volume: &Volume) {
    if volume.constant() && volume.gain == 1.0 {
        return;
    }
    let out = &mut out[..b];
    let mut s = a;
    while s + 4 <= b {
        (F32x4::load(&out[s..s + 4]) * volume.lanes(s)).store(&mut out[s..s + 4]);
        s += 4;
    }
    for i in s..b {
        out[i] *= volume.at32(i);
    }
}

// the values of the group at sample s added to out: all four, or those before s1
#[inline(always)]
pub(crate) fn add4(out: &mut [f32], s: usize, s1: usize, values: F32x4) {
    if s + 4 <= s1 {
        let group = &mut out[s..s + 4];
        (F32x4::load(group) + values).store(group);
    } else {
        for (sample, value) in out[s..s1].iter_mut().zip(values.lanes()) {
            *sample += value;
        }
    }
}

// a share that moves by `dw` a sample, at the four samples of a group, and its move to the next group
#[inline(always)]
fn shares(w: f64, dw: f64) -> (F32x4, F32x4) {
    (
        F32x4::new(
            w as f32,
            (w + dw) as f32,
            (w + 2.0 * dw) as f32,
            (w + 3.0 * dw) as f32,
        ),
        F32x4::splat((4.0 * dw) as f32),
    )
}

// (not inlined: a loop of its own keeps its values in registers, inlined into render_voices they spilled)
#[inline(never)]
pub(crate) fn render11(
    t: &[f32],
    o: usize,
    len: f64,
    mut ph: f64,
    mut inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    // (a gain of 0: nothing to add, the phase it steps to: fixed_end)
    if g == 0.0 {
        return if fixed(len) {
            fixed_end(ph, inc, d_inc, s0, s1)
        } else {
            stepped_end(ph, inc, d_inc, s0, s1)
        };
    }
    if fixed(len) {
        if s1 > s0 + SPAN {
            let (mid, n) = (s0 + SPAN, SPAN as f64);
            let ph = render11(t, o, len, ph, inc, d_inc, g, out, s0, mid);
            return render11(t, o, len, ph, inc + d_inc * n, d_inc, g, out, mid, s1);
        }
        let reader = Reader::new(t, o, len);
        let mut phases = Phases::new(ph, inc, d_inc);
        let gain = F32x4::splat(g as f32);
        let out = &mut out[..s1];
        let mut s = s0;
        while s < s1 {
            let (i, f) = reader.at(phases.group());
            add4(out, s, s1, gain * Reader::lerp(reader.base, i, f));
            phases.next();
            s += 4;
        }
        return phases.end(inc, d_inc, s1.saturating_sub(s0));
    }
    let w = window(t, o, len as usize);
    let last = len as i32 - 1;
    let out = &mut out[..s1];
    phase_loop!(ph, inc, d_inc, s0, s1, |s| {
        let (i, f) = split(ph * len, last);
        let v = lerp(w, i, f);
        out[s] = (out[s] as f64 + g * v) as f32;
    });
    ph
}

// (not inlined: a loop of its own keeps its values in registers, inlined into render_voices they spilled)
// two windows of one length, the second at the share w: two levels of a frame, or two frames of a level (a fade)
#[inline(never)]
pub(crate) fn render21_same(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    mut w: f64,
    dw: f64,
    mut ph: f64,
    mut inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if g == 0.0 {
        return if fixed(len1) {
            fixed_end(ph, inc, d_inc, s0, s1)
        } else {
            stepped_end(ph, inc, d_inc, s0, s1)
        };
    }
    if fixed(len1) {
        if s1 > s0 + SPAN {
            let (mid, n) = (s0 + SPAN, SPAN as f64);
            let ph = render21_same(t, o1, len1, o2, w, dw, ph, inc, d_inc, g, out, s0, mid);
            let (w, inc) = (w + dw * n, inc + d_inc * n);
            return render21_same(t, o1, len1, o2, w, dw, ph, inc, d_inc, g, out, mid, s1);
        }
        let (first, second) = (Reader::new(t, o1, len1), Reader::new(t, o2, len1));
        let mut phases = Phases::new(ph, inc, d_inc);
        let gain = F32x4::splat(g as f32);
        let (mut share, by) = shares(w, dw);
        let out = &mut out[..s1];
        let mut s = s0;
        while s < s1 {
            let (i, f) = first.at(phases.group());
            let (v1, v2) = (Reader::lerp(first.base, i, f), Reader::lerp(second.base, i, f));
            add4(out, s, s1, gain * (v1 + (v2 - v1) * share));
            phases.next();
            share = share + by;
            s += 4;
        }
        return phases.end(inc, d_inc, s1.saturating_sub(s0));
    }
    let (w1, w2) = (window(t, o1, len1 as usize), window(t, o2, len1 as usize));
    let last = len1 as i32 - 1;
    let out = &mut out[..s1];
    phase_loop!(
        ph,
        inc,
        d_inc,
        s0,
        s1,
        |s| {
            let (i, f1) = split(ph * len1, last);
            let v1 = lerp(w1, i, f1);
            let v2 = lerp(w2, i, f1);
            out[s] = (out[s] as f64 + g * (v1 + (v2 - v1) * w)) as f32;
        },
        w += dw
    );
    ph
}

// two frames (from, to at m) of two levels of one length (at w): the four windows (`offsets`: from and to on the
// level, from and to on the next) in the lanes of an f32x4, each read at i and i + 1 at once (a load of 64 bits),
// one lerp for the four, their weights in lanes with the gain: g(1 - m)(1 - w), gm(1 - w), g(1 - m)w, gmw, stepped
// by a sum each sample (at a constant w: their product is linear) or as the product of the morph and the level
// lanes (w moves). In f32: 3.3× the loop of the four read one by one in f64
#[inline(never)]
fn render22_same(
    t: &[f32],
    offsets: [usize; 4],
    len1: f64,
    m: f64,
    dm: f64,
    w: f64,
    dw: f64,
    mut ph: f64,
    mut inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if g == 0.0 {
        return stepped_end(ph, inc, d_inc, s0, s1);
    }
    let len = len1 as usize;
    let windows = offsets.map(|o| window(t, o, len));
    let last = len1 as i32 - 1;
    let out = &mut out[..s1];
    let mut lanes = Lanes4::new(windows, m, dm, w, dw, g);
    if dw == 0.0 {
        phase_loop!(ph, inc, d_inc, s0, s1, |s| {
            let (i, f) = split(ph * len1, last);
            out[s] += lanes.sample_linear(i, f as f32);
        });
    } else {
        phase_loop!(ph, inc, d_inc, s0, s1, |s| {
            let (i, f) = split(ph * len1, last);
            out[s] += lanes.sample(i, f as f32);
        });
    }
    ph
}

// the four windows of render22_same and their weights (with the gain), in the lanes of wasm SIMD: `morph`
// (1 - m, m, 1 - m, m) and `level` g(1 - w, 1 - w, w, w), their product `weights` and its step at a constant w
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
struct Lanes4<'a> {
    windows: [&'a [f32]; 4],
    morph: core::arch::wasm32::v128,
    d_morph: core::arch::wasm32::v128,
    level: core::arch::wasm32::v128,
    d_level: core::arch::wasm32::v128,
    weights: core::arch::wasm32::v128,
    d_weights: core::arch::wasm32::v128,
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
impl<'a> Lanes4<'a> {
    #[inline(always)]
    fn new(windows: [&'a [f32]; 4], m: f64, dm: f64, w: f64, dw: f64, g: f64) -> Lanes4<'a> {
        use core::arch::wasm32::*;
        let (m, dm, w, dw, g) = (m as f32, dm as f32, w as f32, dw as f32, g as f32);
        let morph = f32x4(1.0 - m, m, 1.0 - m, m);
        let d_morph = f32x4(-dm, dm, -dm, dm);
        let level = f32x4(g * (1.0 - w), g * (1.0 - w), g * w, g * w);
        Lanes4 {
            windows,
            morph,
            d_morph,
            level,
            d_level: f32x4(-g * dw, -g * dw, g * dw, g * dw),
            weights: f32x4_mul(morph, level),
            d_weights: f32x4_mul(d_morph, level),
        }
    }

    // the four windows at i and f of the way to i + 1
    #[inline(always)]
    fn values(&self, i: usize, f: f32) -> core::arch::wasm32::v128 {
        use core::arch::wasm32::*;
        // SAFETY: i = xi + 1 with xi in [-1, len - 1], a window of len + 3 samples: i + 1 < its length
        let at = |k: usize| unsafe { self.windows[k].as_ptr().add(i) as *const u64 };
        let zero = f32x4_splat(0.0);
        // [x0[i], x0[i + 1], x1[i], x1[i + 1]] and of the windows 2 and 3
        let (first, second) = unsafe {
            (
                v128_load64_lane::<1>(v128_load64_lane::<0>(zero, at(0)), at(1)),
                v128_load64_lane::<1>(v128_load64_lane::<0>(zero, at(2)), at(3)),
            )
        };
        let now = i32x4_shuffle::<0, 2, 4, 6>(first, second);
        let next = i32x4_shuffle::<1, 3, 5, 7>(first, second);
        f32x4_add(now, f32x4_mul(f32x4_sub(next, now), f32x4_splat(f)))
    }

    // (p0 + p2) + (p1 + p3)
    #[inline(always)]
    fn sum(p: core::arch::wasm32::v128) -> f32 {
        use core::arch::wasm32::*;
        let halves = f32x4_add(p, i32x4_shuffle::<2, 3, 0, 1>(p, p));
        f32x4_extract_lane::<0>(halves) + f32x4_extract_lane::<1>(halves)
    }

    // the sample at a constant w (its weights linear), the weights step on
    #[inline(always)]
    fn sample_linear(&mut self, i: usize, f: f32) -> f32 {
        use core::arch::wasm32::*;
        let p = f32x4_mul(self.values(i, f), self.weights);
        self.weights = f32x4_add(self.weights, self.d_weights);
        Self::sum(p)
    }

    // the sample while w moves too, the morph and the level step on
    #[inline(always)]
    fn sample(&mut self, i: usize, f: f32) -> f32 {
        use core::arch::wasm32::*;
        let p = f32x4_mul(self.values(i, f), f32x4_mul(self.morph, self.level));
        self.morph = f32x4_add(self.morph, self.d_morph);
        self.level = f32x4_add(self.level, self.d_level);
        Self::sum(p)
    }
}

// the same lanes one by one, in the same order (the native build: cargo test)
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
struct Lanes4<'a> {
    windows: [&'a [f32]; 4],
    morph: [f32; 4],
    d_morph: [f32; 4],
    level: [f32; 4],
    d_level: [f32; 4],
    weights: [f32; 4],
    d_weights: [f32; 4],
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
impl<'a> Lanes4<'a> {
    fn new(windows: [&'a [f32]; 4], m: f64, dm: f64, w: f64, dw: f64, g: f64) -> Lanes4<'a> {
        let (m, dm, w, dw, g) = (m as f32, dm as f32, w as f32, dw as f32, g as f32);
        let morph = [1.0 - m, m, 1.0 - m, m];
        let d_morph = [-dm, dm, -dm, dm];
        let level = [g * (1.0 - w), g * (1.0 - w), g * w, g * w];
        Lanes4 {
            windows,
            morph,
            d_morph,
            level,
            d_level: [-g * dw, -g * dw, g * dw, g * dw],
            weights: core::array::from_fn(|k| morph[k] * level[k]),
            d_weights: core::array::from_fn(|k| d_morph[k] * level[k]),
        }
    }

    fn values(&self, i: usize, f: f32) -> [f32; 4] {
        core::array::from_fn(|k| {
            let (a, b) = (self.windows[k][i], self.windows[k][i + 1]);
            a + (b - a) * f
        })
    }

    fn sum(p: [f32; 4]) -> f32 {
        (p[0] + p[2]) + (p[1] + p[3])
    }

    fn sample_linear(&mut self, i: usize, f: f32) -> f32 {
        let values = self.values(i, f);
        let p = core::array::from_fn(|k| values[k] * self.weights[k]);
        for k in 0..4 {
            self.weights[k] += self.d_weights[k];
        }
        Self::sum(p)
    }

    fn sample(&mut self, i: usize, f: f32) -> f32 {
        let values = self.values(i, f);
        let p = core::array::from_fn(|k| values[k] * (self.morph[k] * self.level[k]));
        for k in 0..4 {
            self.morph[k] += self.d_morph[k];
            self.level[k] += self.d_level[k];
        }
        Self::sum(p)
    }
}

// (not inlined: a loop of its own keeps its values in registers, inlined into render_voices they spilled)
// two windows of other lengths, the second at the share w: two levels of a frame
#[inline(never)]
pub(crate) fn render21(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    len2: f64,
    mut w: f64,
    dw: f64,
    mut ph: f64,
    mut inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if g == 0.0 {
        return if fixed(len1) && fixed(len2) {
            fixed_end(ph, inc, d_inc, s0, s1)
        } else {
            stepped_end(ph, inc, d_inc, s0, s1)
        };
    }
    if fixed(len1) && fixed(len2) {
        if s1 > s0 + SPAN {
            let (mid, n) = (s0 + SPAN, SPAN as f64);
            let ph = render21(t, o1, len1, o2, len2, w, dw, ph, inc, d_inc, g, out, s0, mid);
            let (w, inc) = (w + dw * n, inc + d_inc * n);
            return render21(t, o1, len1, o2, len2, w, dw, ph, inc, d_inc, g, out, mid, s1);
        }
        let (first, second) = (Reader::new(t, o1, len1), Reader::new(t, o2, len2));
        let mut phases = Phases::new(ph, inc, d_inc);
        let gain = F32x4::splat(g as f32);
        let (mut share, by) = shares(w, dw);
        let out = &mut out[..s1];
        let mut s = s0;
        while s < s1 {
            let group = phases.group();
            let (i1, f1) = first.at(group);
            let (i2, f2) = second.at(group);
            let (v1, v2) = (
                Reader::lerp(first.base, i1, f1),
                Reader::lerp(second.base, i2, f2),
            );
            add4(out, s, s1, gain * (v1 + (v2 - v1) * share));
            phases.next();
            share = share + by;
            s += 4;
        }
        return phases.end(inc, d_inc, s1.saturating_sub(s0));
    }
    let (w1, w2) = (window(t, o1, len1 as usize), window(t, o2, len2 as usize));
    let (last1, last2) = (len1 as i32 - 1, len2 as i32 - 1);
    let out = &mut out[..s1];
    phase_loop!(
        ph,
        inc,
        d_inc,
        s0,
        s1,
        |s| {
            let (i1, f1) = split(ph * len1, last1);
            let (i2, f2) = split(ph * len2, last2);
            let v1 = lerp(w1, i1, f1);
            let v2 = lerp(w2, i2, f2);
            out[s] = (out[s] as f64 + g * (v1 + (v2 - v1) * w)) as f32;
        },
        w += dw
    );
    ph
}

// (not inlined: a loop of its own keeps its values in registers, inlined into render_voices they spilled)
// two frames (from, to at m) of two levels of other lengths (at w)
#[inline(never)]
fn render22(
    t: &[f32],
    from1: usize,
    to1: usize,
    len1: f64,
    from2: usize,
    to2: usize,
    len2: f64,
    mut m: f64,
    dm: f64,
    mut w: f64,
    dw: f64,
    mut ph: f64,
    mut inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if g == 0.0 {
        return stepped_end(ph, inc, d_inc, s0, s1);
    }
    let (a1w, b1w) = (window(t, from1, len1 as usize), window(t, to1, len1 as usize));
    let (a2w, b2w) = (window(t, from2, len2 as usize), window(t, to2, len2 as usize));
    let (last1, last2) = (len1 as i32 - 1, len2 as i32 - 1);
    let out = &mut out[..s1];
    phase_loop!(
        ph,
        inc,
        d_inc,
        s0,
        s1,
        |s| {
            let (i1, f1) = split(ph * len1, last1);
            let (i2, f2) = split(ph * len2, last2);
            let a1 = lerp(a1w, i1, f1);
            let b1 = lerp(b1w, i1, f1);
            let v1 = a1 + (b1 - a1) * m;
            let a2 = lerp(a2w, i2, f2);
            let b2 = lerp(b2w, i2, f2);
            let v2 = a2 + (b2 - a2) * m;
            out[s] = (out[s] as f64 + g * (v1 + (v2 - v1) * w)) as f32;
        },
        w += dw,
        m += dm
    );
    ph
}

// The loops of a warped voice (warp.rs): the phases of its samples from `phases` (warp_phases wrote them, in 0.32,
// whole groups of 4 from the start of its span; a group past s1 reads what is there: any phase is in the frame, add4
// leaves it out), the rest as the loops above in fixed point; no phase to step or return. A length that isn't a power
// of two (no table has one) is read by render_warped_any

#[inline(never)]
fn render11_warped(
    t: &[f32],
    o: usize,
    len: f64,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    if !fixed(len) {
        let none = (0.0, 0.0);
        return render_warped_any(t, [o; 4], [len; 4], 1, none, none, None, phases, g, out, s0, s1);
    }
    let reader = Reader::new(t, o, len);
    let gain = F32x4::splat(g as f32);
    let out = &mut out[..s1];
    let mut s = s0;
    while s < s1 {
        let (i, f) = reader.at(U32x4::load(&phases[s..s + 4]));
        add4(out, s, s1, gain * Reader::lerp(reader.base, i, f));
        s += 4;
    }
}

// render11 of a table under a still map (`BEND`: a bend at a = `param`, else PWM at the slope `param` and its edge
// `top`, Sync at its ratio `param` and no edge, an infinite top): the phases of a group through the map and the
// frame read at them in one loop, the bits of warp_phases (warp::sync_phases) then render11_warped (the lanes of
// warp.rs both run; two passes over the phases of a span cost a voice held on its table 10 to 20 % more); the phase
// after the span
#[inline(never)]
fn render11_mapped<const BEND: bool>(
    t: &[f32],
    o: usize,
    len: f64,
    (param, top): (f64, f32),
    ph: f64,
    inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if g == 0.0 {
        return fixed_end(ph, inc, d_inc, s0, s1);
    }
    if s1 > s0 + SPAN {
        let (mid, n) = (s0 + SPAN, SPAN as f64);
        let map = (param, top);
        let ph = render11_mapped::<BEND>(t, o, len, map, ph, inc, d_inc, g, out, s0, mid);
        return render11_mapped::<BEND>(t, o, len, map, ph, inc + d_inc * n, d_inc, g, out, mid, s1);
    }
    let reader = Reader::new(t, o, len);
    let mut phases = Phases::new(ph, inc, d_inc);
    let gain = F32x4::splat(g as f32);
    let out = &mut out[..s1];
    let (h, g0, g1, half) = warp::bend_consts(param);
    let (slope, top) = (F32x4::splat(param as f32), F32x4::splat(top));
    let mut s = s0;
    while s < s1 {
        let mapped = if BEND {
            warp::bend_lanes(phases.group(), h, g0, g1, half)
        } else {
            warp::pwm_lanes(phases.group(), slope, top)
        };
        let (i, f) = reader.at(mapped);
        add4(out, s, s1, gain * Reader::lerp(reader.base, i, f));
        phases.next();
        s += 4;
    }
    phases.end(inc, d_inc, s1.saturating_sub(s0))
}

// two windows of one length, the second at the share w (render21_same)
#[inline(never)]
fn render21_same_warped(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    w: f64,
    dw: f64,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    if !fixed(len1) {
        let lens = [len1; 4];
        return render_warped_any(
            t,
            [o1, o2, o1, o2],
            lens,
            2,
            (0.0, 0.0),
            (w, dw),
            None,
            phases,
            g,
            out,
            s0,
            s1,
        );
    }
    let (first, second) = (Reader::new(t, o1, len1), Reader::new(t, o2, len1));
    let gain = F32x4::splat(g as f32);
    let (mut share, by) = shares(w, dw);
    let out = &mut out[..s1];
    let mut s = s0;
    while s < s1 {
        let (i, f) = first.at(U32x4::load(&phases[s..s + 4]));
        let (v1, v2) = (Reader::lerp(first.base, i, f), Reader::lerp(second.base, i, f));
        add4(out, s, s1, gain * (v1 + (v2 - v1) * share));
        share = share + by;
        s += 4;
    }
}

// two windows of other lengths, the second at the share w (render21)
#[inline(never)]
fn render21_warped(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    len2: f64,
    w: f64,
    dw: f64,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    if !(fixed(len1) && fixed(len2)) {
        let lens = [len1, len2, len1, len2];
        return render_warped_any(
            t,
            [o1, o2, o1, o2],
            lens,
            2,
            (0.0, 0.0),
            (w, dw),
            None,
            phases,
            g,
            out,
            s0,
            s1,
        );
    }
    let (first, second) = (Reader::new(t, o1, len1), Reader::new(t, o2, len2));
    let gain = F32x4::splat(g as f32);
    let (mut share, by) = shares(w, dw);
    let out = &mut out[..s1];
    let mut s = s0;
    while s < s1 {
        let group = U32x4::load(&phases[s..s + 4]);
        let (i1, f1) = first.at(group);
        let (i2, f2) = second.at(group);
        let (v1, v2) = (
            Reader::lerp(first.base, i1, f1),
            Reader::lerp(second.base, i2, f2),
        );
        add4(out, s, s1, gain * (v1 + (v2 - v1) * share));
        share = share + by;
        s += 4;
    }
}

// two frames (from, to at m) of two levels (at w, or the share of each sample: `seconds`, the levels of a bend sample
// by sample): `offsets` from and to on the level, from and to on the next one (render22_same, render22; the fade of
// a frame over a crossfade of levels: rare, one loop for all)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render22_warped(
    t: &[f32],
    offsets: [usize; 4],
    len1: f64,
    len2: f64,
    (m, dm): (f64, f64),
    (w, dw): (f64, f64),
    seconds: Option<&[f32]>,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    if !(fixed(len1) && fixed(len2)) {
        let lens = [len1, len1, len2, len2];
        return render_warped_any(
            t,
            offsets,
            lens,
            4,
            (m, dm),
            (w, dw),
            seconds,
            phases,
            g,
            out,
            s0,
            s1,
        );
    }
    let readers = [
        (offsets[0], len1),
        (offsets[1], len1),
        (offsets[2], len2),
        (offsets[3], len2),
    ]
    .map(|(o, len)| Reader::new(t, o, len));
    let gain = F32x4::splat(g as f32);
    let ((mut morph, by_m), (mut share, by_w)) = (shares(m, dm), shares(w, dw));
    let out = &mut out[..s1];
    let mut s = s0;
    while s < s1 {
        let group = U32x4::load(&phases[s..s + 4]);
        let (i1, f1) = readers[0].at(group);
        let (i2, f2) = readers[2].at(group);
        let (a1, b1) = (
            Reader::lerp(readers[0].base, i1, f1),
            Reader::lerp(readers[1].base, i1, f1),
        );
        let (a2, b2) = (
            Reader::lerp(readers[2].base, i2, f2),
            Reader::lerp(readers[3].base, i2, f2),
        );
        let (v1, v2) = (a1 + (b1 - a1) * morph, a2 + (b2 - a2) * morph);
        let at = match seconds {
            Some(seconds) => F32x4::load(&seconds[s..s + 4]),
            None => share,
        };
        add4(out, s, s1, gain * (v1 + (v2 - v1) * at));
        morph = morph + by_m;
        share = share + by_w;
        s += 4;
    }
}

// two levels of other lengths, the second at the share of each sample (`seconds`: the levels of a bend sample by
// sample, warp::local_phases); inlined into read_local of a bend (a call of its own once PD read it too, it cost a bend
// of a < 0 under an LFO 1 to 2 %: binaryen had inlined it into its one caller), a call of PD (render21_shared_pd)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn render21_shared_warped(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    len2: f64,
    phases: &[u32],
    seconds: &[f32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    if !(fixed(len1) && fixed(len2)) {
        let (lens, none) = ([len1, len2, len1, len2], (0.0, 0.0));
        let offsets = [o1, o2, o1, o2];
        return render_warped_any(
            t,
            offsets,
            lens,
            2,
            none,
            none,
            Some(seconds),
            phases,
            g,
            out,
            s0,
            s1,
        );
    }
    let (first, second) = (Reader::new(t, o1, len1), Reader::new(t, o2, len2));
    let gain = F32x4::splat(g as f32);
    let out = &mut out[..s1];
    let mut s = s0;
    while s < s1 {
        let group = U32x4::load(&phases[s..s + 4]);
        let share = F32x4::load(&seconds[s..s + 4]);
        let (i1, f1) = first.at(group);
        let (i2, f2) = second.at(group);
        let (v1, v2) = (
            Reader::lerp(first.base, i1, f1),
            Reader::lerp(second.base, i2, f2),
        );
        add4(out, s, s1, gain * (v1 + (v2 - v1) * share));
        s += 4;
    }
}

// the loops above for lengths that aren't powers of two (no table has one), sample by sample in doubles: `count`
// windows of `offsets` (1: the first; 2: the second at the share w; 4: from and to at m of two levels at w), each at
// its weight, w of each sample from `shares` if any (one loop over them: the smallest code, it never plays)
#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_warped_any(
    t: &[f32],
    offsets: [usize; 4],
    lens: [f64; 4],
    count: usize,
    (mut m, dm): (f64, f64),
    (mut w, dw): (f64, f64),
    shares: Option<&[f32]>,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    for s in s0..s1 {
        let ph = phases[s] as f64 / 4294967296.0;
        if let Some(shares) = shares {
            w = shares[s] as f64;
        }
        let weights = match count {
            1 => [1.0, 0.0, 0.0, 0.0],
            2 => [1.0 - w, w, 0.0, 0.0],
            _ => [(1.0 - m) * (1.0 - w), m * (1.0 - w), (1.0 - m) * w, m * w],
        };
        let mut v = 0.0;
        for k in 0..count {
            let (i, f) = split(ph * lens[k], lens[k] as i32 - 1);
            v += weights[k] * lerp(window(t, offsets[k], lens[k] as usize), i, f);
        }
        out[s] = (out[s] as f64 + g * v) as f32;
        m += dm;
        w += dw;
    }
}

// the weights of the 6-point Lagrange interpolation at the shares q / ratio of a sample (a mix is as long as its first
// level, the next one as long or half as long: ratio 2)
fn upsampler(ratio: usize) -> Vec<f64> {
    let mut weights = vec![0.0; UPSAMPLER_TAPS * ratio];
    for q in 0..ratio {
        let t = q as f64 / ratio as f64;
        for a in 0..UPSAMPLER_TAPS {
            let mut weight = 1.0;
            for b in 0..UPSAMPLER_TAPS {
                if b != a {
                    weight *= (t - (b as f64 - 2.0)) / (a as f64 - b as f64);
                }
            }
            weights[UPSAMPLER_TAPS * q + a] = weight;
        }
    }
    weights
}

// the multiply-adds of adding a level of `own` samples to a mix of `length`
fn mix_cost(own: f64, length: f64) -> f64 {
    if own == length {
        length
    } else {
        UPSAMPLER_TAPS as f64 * length
    }
}

// adds weight × frame `index` of `level` to the mix of `length` samples
fn add_to_mix(
    mix: &mut [f32],
    length: usize,
    levels: &Levels,
    level: usize,
    index: usize,
    weight: f64,
    weights: &mut Vec<(usize, Vec<f64>)>,
) {
    // (the weights per ratio are worked out once per scope, as the TS caches them)
    let own = levels.lengths[level] as usize;
    let base = frame_start(levels, level, index);
    // the frame and the mix as slices checked once: the loops index nothing out of them (V8 compiled the TS
    // loops without checks, these were twice as slow with one per read)
    let frame = &levels.data[base..base + own];
    if own == length {
        for (out, x) in mix[1..1 + length].iter_mut().zip(frame) {
            *out = (*out as f64 + weight * *x as f64) as f32;
        }
        return;
    }
    let ratio = length / own;
    if !weights.iter().any(|(r, _)| *r == ratio) {
        weights.push((ratio, upsampler(ratio)));
    }
    let weights = &weights
        .iter()
        .find(|(r, _)| *r == ratio)
        .expect("the weights of the ratio")
        .1;
    // own is a power of 2: i & wrap is an index of the frame
    let wrap = own - 1;
    let read = |i: usize| frame[i & wrap] as f64;
    let out = &mut mix[1..1 + own * ratio];
    for (i, points) in out.chunks_exact_mut(ratio).enumerate() {
        // i - 2 as (i - 2) & wrap does in the TS: own + i - 2 is the same index
        let x0 = read(i + own - 2);
        let x1 = read(i + own - 1);
        let x2 = frame[i] as f64;
        let x3 = read(i + 1);
        let x4 = read(i + 2);
        let x5 = read(i + 3);
        for (point, c) in points.iter_mut().zip(weights.chunks_exact(UPSAMPLER_TAPS)) {
            *point = (*point as f64
                + weight * (c[0] * x0 + c[1] * x1 + c[2] * x2 + c[3] * x3 + c[4] * x4 + c[5] * x5))
                as f32;
        }
    }
}

// the length of a fade of a voice at its phase step inc: a period of it, at most `limit`
fn fade_length(inc: f64, limit: f64) -> f64 {
    if inc > 0.0 {
        min(1.0 / inc, limit)
    } else {
        limit
    }
}

// the frame a unison voice plays, and the fade it goes there in from the frame before (dsp/measurements/
// frame-fades.json): decided at the points of a block, linear over `length` samples from the frame `start` (a period
// of the voice there, at most FRAME_FADE), never cut short: a change meanwhile is seen at the first point after it
#[derive(Clone, Copy)]
struct FrameFade {
    // -1 until the first point of the voice: it starts on its frame
    frame: i32,
    from: i32,
    start: f64,
    length: f64,
}

impl FrameFade {
    const NONE: FrameFade = FrameFade {
        frame: -1,
        from: -1,
        start: 0.0,
        length: 0.0,
    };

    // at the frame t
    fn fading(&self, t: f64) -> bool {
        t - self.start < self.length
    }

    // the samples of the fade still to play from the frame t
    fn left(&self, t: f64) -> usize {
        ceil(self.length - (t - self.start)) as usize
    }

    // the fade from the frame t (render_fade): the frame it comes from, the share of the new one and its step
    fn span(&self, t: f64) -> Option<(usize, f64, f64)> {
        self.fading(t).then(|| {
            (
                self.from as usize,
                (t - self.start) / self.length,
                1.0 / self.length,
            )
        })
    }

    // at the point of the frame t: the frame the position plays there and the phase step of the voice
    fn at_point(&mut self, frame: usize, t: f64, inc: f64, limit: f64) {
        let frame = frame as i32;
        if self.frame < 0 {
            self.frame = frame;
        } else if frame != self.frame && !self.fading(t) {
            *self = FrameFade {
                frame,
                from: self.frame,
                start: t,
                length: fade_length(inc, limit),
            };
        }
    }
}

// the levels a unison voice reads (x of `segment`): those of its pitch, or of the x of the mix it plays (MixKey::x),
// and the glide it goes from one to the other in. A mix differs from the levels read at the pitch by up to MIX_REACH
// of the gains of the top third of an octave of the harmonics of a level (0.63..1 × the nyquist): a change of the
// mix a voice plays (one it leaves, one it takes, another one) would step them. Decided at the start of a block,
// linear over `length` samples from `start` (a period of the voice there, at most FRAME_FADE), worked out at the
// points of the block as the pitch is; meanwhile the voice reads its levels directly at the x of the glide
#[derive(Clone, Copy)]
struct SourceFade {
    // the x it glides from (None: its pitch, a voice that read it before)
    from: Option<f64>,
    // the x it reads (None: its pitch)
    to: Option<f64>,
    start: f64,
    length: f64,
    // the frame it ends at (start + length)
    end: f64,
}

impl SourceFade {
    const NONE: SourceFade = SourceFade {
        from: None,
        to: None,
        start: 0.0,
        length: 0.0,
        end: 0.0,
    };

    // at the frame t
    fn fading(&self, t: f64) -> bool {
        t < self.end
    }

    // the x it reads at the frame t, its pitch at x: never a level richer than the one of the pitch (floor(x): the
    // levels below it reach the nyquist; a mix the voice left before is done gliding there, the decisions of
    // render_voices)
    fn x_at(&self, t: f64, x: f64) -> f64 {
        let to = self.to.unwrap_or(x);
        if !self.fading(t) {
            return to;
        }
        let from = self.from.unwrap_or(x);
        max(from + (to - from) * ((t - self.start) / self.length), floor(x))
    }

    // the x it reads at the ends t0, t1 of a segment, its pitch at x0, x1 (a call of the voices that glide only:
    // inlined into the loops of render_voices it cost a voice held on its mix table)
    #[cold]
    #[inline(never)]
    fn segment_x(&self, t0: f64, t1: f64, x0: f64, x1: f64) -> (f64, f64) {
        (self.x_at(t0, x0), self.x_at(t1, x1))
    }

    // at the start of the block t, its pitch at x and its phase step inc: the voice reads another `to` from then on
    // (the x of its mix, None: its pitch). It glides there from what it reads at t (from the middle of a glide too),
    // but takes it at once where that reads the levels `to` does there (a mix of the pitch the voice played
    // directly: the sound of before, to the bit) or where its reach no longer holds the pitch (one that stepped: its
    // levels would sound duller, read up there they would alias; the reach of a level alone or of the middle of a
    // glide half a level: a pitch that moves takes the next level alone there). A pitch that moves `speed` (x a
    // sample) glides no slower than it moves the levels itself, as reading them directly does (a kick crosses a
    // crossfade in 2 ms, a glide of a period of it took 5). A call of the voices whose mix changes only (out of the
    // loops of render_voices)
    #[cold]
    #[inline(never)]
    fn at_block(&mut self, to: Option<f64>, x: f64, speed: f64, t: f64, inc: f64, limit: f64) {
        let now = self.x_at(t, x);
        // (the keys of any frame: the voice reads its own)
        let (key, next) = (MixKey::at(0, now), MixKey::at(0, to.unwrap_or(x)));
        let reach = if self.fading(t) {
            LEVEL_REACH
        } else {
            key.moving_reach()
        };
        let (low, high) = key.reach(reach);
        *self = if key != next && x >= low - SOURCE_SLACK && x <= high + SOURCE_SLACK {
            let mut length = fade_length(inc, limit);
            if speed > 0.0 {
                length = min(length, max(1.0, (to.unwrap_or(x) - now).abs() / speed));
            }
            SourceFade {
                from: if self.to.is_none() && !self.fading(t) {
                    None
                } else {
                    Some(now)
                },
                to,
                start: t,
                length,
                end: t + length,
            }
        } else {
            SourceFade {
                to,
                ..SourceFade::NONE
            }
        };
    }
}

// the x of `segment` of a pitch at x = 1 + 3·log2(base · f / nyquist) (a level a third of an octave from x = 1 + its
// index on: its top harmonic at the nyquist at x = its index + 1): its level up to the last LEVEL_BAND of the third of
// an octave, then up to the next one over it (continuous, monotonic, a whole number most of the way: a level alone);
// below level 0 level 0 (a pitch of 0 Hz too), NaN as it is
#[inline(always)]
pub(crate) fn level_x(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    if x <= 0.0 {
        return 0.0;
    }
    let level = floor(x);
    level + min(1.0, max(0.0, (x - level - (1.0 - LEVEL_BAND)) / LEVEL_BAND))
}

// the level the pitches x0..x1 (x of `segment`) read, the one of the lower, and the weight of the next at each
#[inline(always)]
pub(crate) fn level_weights(x0: f64, x1: f64) -> (f64, f64, f64) {
    let level = max(0.0, floor(min(x0, x1)));
    (
        level,
        min(1.0, max(0.0, x0 - level)),
        min(1.0, max(0.0, x1 - level)),
    )
}

// the run from sample a (< end) one crossfade holds, of the x of a segment at the edges of its samples (xs[i]: at
// sample i, xs[end] after the last): the longest a..b whose x stays within a level and the next, at least one sample
// (a jump within one is the crossfade at its ends, as `level_weights`); its level, its weights at a and at b
pub(crate) fn level_cut(xs: &[f64], a: usize, end: usize) -> (usize, f64, f64, f64) {
    let (mut lo, mut hi) = (min(xs[a], xs[a + 1]), max(xs[a], xs[a + 1]));
    let mut b = a + 1;
    while b < end {
        let (l, h) = (min(lo, xs[b + 1]), max(hi, xs[b + 1]));
        if h > max(0.0, floor(l)) + 1.0 {
            break;
        }
        (lo, hi, b) = (l, h, b + 1);
    }
    let level = max(0.0, floor(lo));
    (
        b,
        level,
        min(1.0, max(0.0, xs[a] - level)),
        min(1.0, max(0.0, xs[b] - level)),
    )
}

// what a voice reads from one table (render11, a pair in render11_pair): frame `frame` of `level` and of the next one
// at the weight w, below 1 (that of a constant pitch, level_weights), the mix of the voice; at w 0 the frame of the
// level itself, no mix (frame -1: none). A still bend of a < 0 reads a warped mix (build_warped_mix) of the level of
// its pitch, of w WARPED (no weight: the rest of its key in Osc.warps, out of the keys the blocks copy), of that key
// alone: no reach holds another pitch, a level alone or a mix of no warp
#[derive(Clone, Copy, PartialEq)]
struct MixKey {
    frame: i32,
    level: usize,
    w: f64,
}

// the w of the key of a warped mix
const WARPED: f64 = -1.0;

// what a warped mix was built of besides its MixKey: the mode, a of the bend and the x of the pitch of the voice
// unwarped (offset + 3·log2 of its frequency, the x of `segment` before level_x), its cycle a function of them alone
#[derive(Clone, Copy, PartialEq)]
struct WarpKey {
    mode: u32,
    a: f64,
    x: f64,
}

impl WarpKey {
    const NONE: WarpKey = WarpKey {
        mode: 0,
        a: 0.0,
        x: 0.0,
    };
}

impl MixKey {
    const NONE: MixKey = MixKey {
        frame: -1,
        level: 0,
        w: 0.0,
    };

    // the pitches it plays, as the x of `segment`: within `reach` of the x it was built at (MIX_REACH; a level alone
    // under a moving pitch LEVEL_REACH; under level 0 alone none is richer), below where the richest of its levels,
    // `level`, reaches the nyquist: the next one (it would alias; from there the next level alone, a whole x most of
    // its third of an octave: `holds` keeps below it)
    fn reach(&self, reach: f64) -> (f64, f64) {
        let x = self.level as f64 + self.w;
        let low = if x == 0.0 { f64::NEG_INFINITY } else { x - reach };
        (low, min(x + reach, self.level as f64 + 1.0))
    }

    // its reach under a moving pitch: a level alone LEVEL_REACH, a mix MIX_REACH
    fn moving_reach(&self) -> f64 {
        if self.w == 0.0 {
            LEVEL_REACH
        } else {
            MIX_REACH
        }
    }

    // the x of `segment` it was built at
    fn x(&self) -> f64 {
        self.level as f64 + self.w
    }

    // whether it plays frame `frame` at the pitches low..high (x of `segment`) within `reach` (a warped mix none: its
    // key alone)
    fn holds(&self, frame: i32, low: f64, high: f64, reach: f64) -> bool {
        let (from, to) = self.reach(reach);
        self.w != WARPED && self.frame == frame && low >= from && high <= to && high < self.level as f64 + 1.0
    }

    // the frame of a level a voice reads alone at the pitches low..high: of the level nearest to them, if its reach
    // holds them (None: none does, or the silent one)
    fn level_at(frame: i32, low: f64, high: f64, silent: usize, reach: f64) -> Option<MixKey> {
        let level = floor((low + high) / 2.0 + 0.5);
        let key = MixKey {
            frame,
            level: level as usize,
            w: 0.0,
        };
        (level >= 0.0 && level < silent as f64 && key.holds(frame, low, high, reach)).then_some(key)
    }

    // the mix of pitch x: its level and the weight of the next as `segment` reads them there
    fn at(frame: i32, x: f64) -> MixKey {
        let (level, w, _) = level_weights(x, x);
        MixKey {
            frame,
            level: level as usize,
            w,
        }
    }
}

// the pitches (x / LEVEL_BAND, render_voices) a moving pitch of a voice has held since `since`, in every block since
// (`until`: the end of the last one): a block it skipped (a steady one: nothing to build for; one played directly
// whatever: a moving position, a frame that fades) or a pitch out of MIX_BAND starts it again from that block
#[derive(Clone, Copy)]
struct PitchBand {
    low: f64,
    high: f64,
    since: f64,
    until: f64,
}

impl PitchBand {
    const NONE: PitchBand = PitchBand {
        low: f64::INFINITY,
        high: f64::NEG_INFINITY,
        since: f64::NAN,
        until: f64::NAN,
    };

    // the pitches low..high of the block t0..t1
    fn extend(&mut self, low: f64, high: f64, t0: f64, t1: f64) {
        let (wide_low, wide_high) = (min(self.low, low), max(self.high, high));
        *self = if self.until == t0 && wide_high - wide_low <= MIX_BAND {
            PitchBand {
                low: wide_low,
                high: wide_high,
                until: t1,
                ..*self
            }
        } else {
            PitchBand {
                low,
                high,
                since: t0,
                until: t1,
            }
        };
    }
}

pub(crate) struct Osc {
    table: u32,
    phase: f64,
    phase_rand: f64,
    voices: usize,
    level: f64,
    phases: [f64; MAX_UNISON],
    fades: [i32; MAX_UNISON],
    saved_phases: [f64; MAX_UNISON],
    saved_fades: [i32; MAX_UNISON],
    // the frames of the voices in each version (Channels::version): the one they play, the one a crossfade goes to
    frame_fades: [[FrameFade; MAX_UNISON]; 2],
    // the last block had a still position, every voice on its frame there, none fading past its end and none held
    // back: the frames stay while the position and the version do (render_osc)
    frames_settled: bool,
    random: [f64; MAX_UNISON],
    entry: EntryRef,
    next: Option<EntryRef>,
    crossfade: f64,
    incs: Vec<f64>,
    logs: Vec<f64>,
    // the factor of the step of each voice while the pitch moves, of the spread `factors_spread` (pitch_points)
    factors: [f64; MAX_UNISON],
    factors_spread: f64,
    cached: bool,
    last: [f64; 5],
    last_entry: Option<EntryRef>,
    // the mix table of each voice and what it was built of (kept while the voice reads a level alone: a pitch that
    // comes back takes it again), and the table it reads: its mix, or a level alone (a key of w 0)
    mixes: [Option<Vec<f32>>; MAX_UNISON],
    built: [MixKey; MAX_UNISON],
    // (the rest of the key of a warped mix it keeps: built of w WARPED)
    warps: [WarpKey; MAX_UNISON],
    mix_keys: [MixKey; MAX_UNISON],
    bands: [PitchBand; MAX_UNISON],
    // the levels each voice reads in the version it plays: of its pitch, of its mix, a glide between them
    sources: [SourceFade; MAX_UNISON],
    // the index of the oscillator in VoiceOptions.osc: its params
    index: usize,
    shape: UnisonShape,
    // per unison voice (set at the start): its share of the spread (-0.5..0.5), the cents of its stack; its gain
    // (of the blend `blend_at` × its pan; none yet, or its pan while the blend moves: mix_blend gives the gains of the
    // groups)
    shares: [f64; MAX_UNISON],
    stack_cents: [f64; MAX_UNISON],
    gains: [f64; MAX_UNISON],
    blend_at: Option<f64>,
    // a width below 1: each side channel takes the other one × sin, itself × cos (of the pan)
    width: Option<(f64, f64)>,
    // the position spread of its options within -1..1, read at the note on
    position_spread: f64,
    // its warp (warp.rs): the mode its voices play, the one a crossfade (`next`) goes to, one a `knobs` event asked
    // for (taken by the next block, once no crossfade goes on), its knob (the base of the routes: a `knobs` event sets
    // it at once) and the knob the voices read, the knob with its routes through the one-pole of warp::SMOOTHING at
    // the start of the next block (NaN: none yet, a note or a mode after Off starts at its knob), its time constant
    // in samples and its pole over a segment
    warp_mode: u32,
    next_mode: u32,
    asked_mode: Option<u32>,
    warp_one: [f32; 1],
    warp_smooth: f64,
    warp_tau: f64,
    warp_pole: f64,
    // Sync (warp::sync_phases): the drift of each voice (2^-24 of a cycle: what k moved since its last wrap times the
    // phases it moved at; 0 while k holds a cycle), the phase (0.32) of the last sample of each voice before the block as
    // its lanes played it (whether its first one wraps: lane_at; u32::MAX after a restart: as a wrap) and k at the last
    // sample of the block before
    // (NaN: none, a note or a mode into Sync starts with no step of k)
    drifts: [f64; MAX_UNISON],
    sync_lasts: [u32; MAX_UNISON],
    sync_k: f64,
    // PD (render_voices_pd): the depth through its one-pole at the start of the next block (warp::PD_SMOOTHING, its
    // time constant in samples and its pole over a segment), y of the last sample of each voice (warp::PdLine.last;
    // saved for the version a crossfade goes to) and the frame after the last block of PD: both go on from a block
    // that follows it (`pd_kept`), else they start again
    pd_smooth: f64,
    pd_tau: f64,
    pd_pole: f64,
    pd_last: [f32; MAX_UNISON],
    saved_pd: [f32; MAX_UNISON],
    pd_from: f64,
    pd_kept: bool,
    // its pan (the base of its routes): a `knobs` event glides it in ROUTE_GLIDE (`pan_glide` samples), one value
    // (`pan_one`) while it doesn't
    pan: Glided,
    pan_one: [f32; 1],
    pan_glide: f64,
}

impl Osc {
    fn new(index: usize, config: &OscOptions, sample_rate: f64) -> Osc {
        // (a unison that isn't a number is one voice: NaN passes min and max)
        let unison = (min(MAX_UNISON as f64, max(1.0, round(config.unison))) as usize).max(1);
        Osc {
            table: config.table,
            phase: config.phase,
            phase_rand: config.phase_rand,
            voices: unison,
            level: 1.0,
            phases: [0.0; MAX_UNISON],
            fades: [0; MAX_UNISON],
            saved_phases: [0.0; MAX_UNISON],
            saved_fades: [0; MAX_UNISON],
            frame_fades: [[FrameFade::NONE; MAX_UNISON]; 2],
            frames_settled: false,
            random: config.random,
            entry: EntryRef::Sine,
            next: None,
            crossfade: 0.0,
            incs: Vec::new(),
            logs: Vec::new(),
            factors: [1.0; MAX_UNISON],
            factors_spread: f64::NAN,
            cached: false,
            last: [f64::NAN; 5],
            last_entry: None,
            mixes: Default::default(),
            built: [MixKey::NONE; MAX_UNISON],
            warps: [WarpKey::NONE; MAX_UNISON],
            mix_keys: [MixKey::NONE; MAX_UNISON],
            bands: [PitchBand::NONE; MAX_UNISON],
            sources: [SourceFade::NONE; MAX_UNISON],
            index,
            shape: config.shape,
            shares: [0.0; MAX_UNISON],
            stack_cents: [0.0; MAX_UNISON],
            gains: [1.0; MAX_UNISON],
            blend_at: None,
            width: None,
            position_spread: position_spread_of(&config.shape),
            warp_mode: config.warp_mode,
            next_mode: config.warp_mode,
            asked_mode: None,
            warp_one: [config.warp as f32],
            warp_smooth: f64::NAN,
            warp_tau: warp::SMOOTHING * sample_rate,
            warp_pole: exp(-(SEGMENT as f64) / (warp::SMOOTHING * sample_rate)),
            drifts: [0.0; MAX_UNISON],
            sync_lasts: [u32::MAX; MAX_UNISON],
            sync_k: f64::NAN,
            pd_smooth: f64::NAN,
            pd_tau: warp::PD_SMOOTHING * sample_rate,
            pd_pole: exp(-(SEGMENT as f64) / (warp::PD_SMOOTHING * sample_rate)),
            pd_last: [f32::NAN; MAX_UNISON],
            saved_pd: [f32::NAN; MAX_UNISON],
            pd_from: f64::NAN,
            pd_kept: false,
            pan: Glided::new(pan_knob(config.pan)),
            pan_one: [pan_knob(config.pan) as f32],
            pan_glide: glide_length(sample_rate),
        }
    }

    fn param(&self, kind: usize) -> usize {
        OSC_PARAMS_AT + OSC_PARAMS * self.index + kind
    }
    // the param a route moves of this oscillator: its knob `knob` (POSITION…)
    fn target(&self, knob: usize) -> usize {
        targets::target(OSC, self.index, knob)
    }
    /// the base of the routes of its warp knob (one value: the knob, smoothed after the routes)
    pub(crate) fn warp_base(&self) -> &[f32] {
        &self.warp_one
    }
    /// the base of the routes of its pan in the block of `n` (one value while it doesn't glide)
    pub(crate) fn pan_base(&self, n: usize) -> &[f32] {
        base_of(&self.pan, &self.pan_one, n)
    }
    // a unison of 3 or more: centre voices and others (one of 1 or 2 is all centre)
    fn blends(&self) -> bool {
        self.voices > 2
    }
    // whether its unison at the start of a note (sample i of the block) is one voice: no spread, nothing that raises
    // it, no stack and no position spread (those sound at no detune too; the carrier of PD: cut_unisons). Out of line:
    // one for both oscillators
    #[inline(never)]
    fn collapses(&self, params: &Params, i: usize, modulation: &Modulation) -> bool {
        read(params[self.param(OSC_PARAM_SPREAD)], i) as f64 <= 0.0
            && !modulation.raises(self.target(SPREAD))
            && self.shape.stack == STACK_OFF
            && self.position_spread == 0.0
    }
    // Sync: its slaves restarted, no drift and no ratio of a sample before (a step of k into the next block)
    fn restart_sync(&mut self) {
        self.drifts = [0.0; MAX_UNISON];
        self.sync_lasts = [u32::MAX; MAX_UNISON];
        self.sync_k = f64::NAN;
    }
}

// the sources of a voice over a block under PD of the other oscillator (both on for the note), false where no
// oscillator carries one (the voice renders them as they are). The carrier, the one whose warp reads the other one: a
// PD whose other oscillator is off plays as Off; PD of each other, the second (the first renders before it: none to
// read for it, it plays as Off), but while the depth of the first still sounds (it carried the block before: the
// second just came to PD) the first, its depth to 0 through its one-pole (no jump of its phase, Pd::Fading); the one
// that reads PD and carries none at rest (pd_rest: it carries from 0 once it does, the second after the first, the
// first after the second left PD); a depth of 0 over the block, its knob still there and no crossfade, none (the bits
// of no warp: pd_rests). The other one first, its voices into the taps, then the carrier reading them; into the bus in
// the order of the sum of the voice (the sound of the other one after the carrier if it is the second: mix_taps)
fn render_pd(slots: &mut Slots, cx: &RenderCx, store: &mut Store, shared: &mut Shared) -> bool {
    let [Some(first), Some(second)] = &mut slots.oscs else {
        return false;
    };
    let asks = |osc: &Osc| {
        osc.warp_mode == warp::PD_OSC || osc.next_mode == warp::PD_OSC || osc.asked_mode == Some(warp::PD_OSC)
    };
    if !asks(first) && !asks(second) {
        return false;
    }
    take_version(first, store);
    take_version(second, store);
    let reads =
        |osc: &Osc| osc.warp_mode == warp::PD_OSC || (osc.next.is_some() && osc.next_mode == warp::PD_OSC);
    let (first_reads, second_reads) = (reads(first), reads(second));
    let fading = first_reads && second_reads && pd_sounds(first, cx);
    let (carrier, other) = if second_reads && !fading {
        (second, first)
    } else if first_reads {
        (first, second)
    } else {
        return false;
    };
    if reads(other) {
        pd_rest(other, cx);
    }
    if !fading && pd_rests(carrier, cx) {
        return false;
    }
    let second_carries = carrier.index == 1;
    shared.scratch.tap_voices = other.voices;
    render_osc(cx, other, store, shared, Pd::Taps);
    if second_carries {
        mix_taps(cx, other, shared);
    }
    let pd = if fading { Pd::Fading } else { Pd::Carrier };
    render_osc(cx, carrier, store, shared, pd);
    if !second_carries {
        mix_taps(cx, other, shared);
    }
    if let Some(noise) = slots.noise.as_mut() {
        noise.render(cx, store, shared);
    }
    if let Some(sub) = slots.sub.as_mut() {
        sub.render(cx, store, shared);
    }
    true
}

// the unison of each oscillator at the start of a note (sample i of the block), before its start: one voice where it
// collapses (Osc::collapses), but the carrier of PD (as render_pd tells it: the second where both ask for it; no
// crossfade yet) keeps its voices while the other one plays more than one: each of them is under the voice of the other
// of its index (`pdUnison`), no two alike (under one voice of the other they would all be one: the cut stays). At any
// knob, 0 too: the reference keeps a unison at no detune at every depth (as in Off, which ours cuts)
fn cut_unisons(slots: &mut Slots, params: &Params, i: usize, modulation: &Modulation) {
    let mut cuts = [false; 2];
    for (cut, osc) in cuts.iter_mut().zip(&slots.oscs) {
        *cut = osc
            .as_ref()
            .is_some_and(|osc| osc.collapses(params, i, modulation));
    }
    let asks = |osc: &Option<Box<Osc>>| {
        osc.as_ref()
            .is_some_and(|osc| osc.warp_mode == warp::PD_OSC || osc.asked_mode == Some(warp::PD_OSC))
    };
    let carrier = if asks(&slots.oscs[1]) { 1 } else { 0 };
    let other = 1 - carrier;
    if asks(&slots.oscs[carrier])
        && !cuts[other]
        && slots.oscs[other].as_ref().is_some_and(|osc| osc.voices > 1)
    {
        cuts[carrier] = false;
    }
    for (cut, osc) in cuts.iter().zip(&mut slots.oscs) {
        if let (true, Some(osc)) = (cut, osc) {
            osc.voices = 1;
        }
    }
}

// whether the depth of PD of an oscillator sounds at the start of the block (a of cx): its one-pole from the block
// before, not 0
fn pd_sounds(osc: &Osc, cx: &RenderCx) -> bool {
    osc.pd_from == cx.ctx.block_frame + cx.a as f64 && !osc.pd_smooth.is_nan() && osc.pd_smooth != 0.0
}

// PD of an oscillator at rest over the block (a..b of cx): its one-pole and the y of its voices kept at 0 (the next
// block of a depth goes on from there)
fn pd_rest(osc: &mut Osc, cx: &RenderCx) {
    osc.pd_smooth = 0.0;
    osc.pd_from = cx.ctx.block_frame + cx.b as f64;
    osc.pd_last = [0.0; MAX_UNISON];
}

// whether PD of an oscillator rests over the block (a..b of cx): no crossfade, its depth 0 at its start (its one-pole
// there, or from the knob at a: a block that follows none of PD), the knob with its routes still at 0 or under over
// the block; it then plays as Off (the other oscillator not into the taps: its own bits), at rest (pd_rest)
fn pd_rests(osc: &mut Osc, cx: &RenderCx) -> bool {
    if osc.next.is_some() {
        return false;
    }
    let knob = cx
        .modulation
        .moved(targets::target(WARP, osc.index, WARP_KNOB))
        .unwrap_or(&osc.warp_one);
    let rests = !pd_sounds(osc, cx)
        && constant_at_points(knob, cx.a, cx.b)
        && warp::knob_of(read(knob, cx.a) as f64) == 0.0;
    if rests {
        pd_rest(osc, cx);
    }
    rests
}

// the pan knob of an oscillator within -1..1, a NaN the centre
fn pan_knob(pan: f64) -> f64 {
    if pan.is_nan() {
        0.0
    } else {
        min(1.0, max(-1.0, pan))
    }
}

// the pan of an oscillator over a..b of a block (its knob with its routes, one value or one a sample): in the centre
// (still at 0: the paths of no pan, their bits), still elsewhere (the gains of its channels, pan_gains) or moving
#[derive(Clone, Copy)]
enum Pan {
    Centre,
    Still(f64, f64),
    Moving,
}

fn pan_of(pan: &[f32], a: usize, b: usize) -> Pan {
    let first = read(pan, a);
    if pan.len() > 1 && pan[a..b].iter().any(|value| value.to_bits() != first.to_bits()) {
        return Pan::Moving;
    }
    let (gl, gr) = pan_gains(first as f64);
    if gl == 1.0 && gr == 1.0 {
        Pan::Centre
    } else {
        Pan::Still(gl, gr)
    }
}

// the position spread of the options of an oscillator within -1..1, none for a NaN (a caller that left it out)
fn position_spread_of(shape: &UnisonShape) -> f64 {
    if shape.position_spread.is_nan() {
        0.0
    } else {
        min(1.0, max(-1.0, shape.position_spread))
    }
}

// the gains of the centre voices (pair 0: the middle one of an odd count, the middle two of an even one) and of the
// others at a blend b, against the centre at 0 (dsp/measurements/blend.json: the curves of the renders for 3..8
// voices, within 0.04 dB): the centre 1 - 0.5549·b², the others 0.04453 + 1.2887·b² - 0.74024·b⁴ (27 dB under it
// at 0, 8.6 dB at 0.5, as loud at 0.86, the loudest at 0.93); neither is ever silent, the level of the unison moves
// with them. A unison of 1 or 2 has none (all centre, at 1 whatever the blend)
#[inline(always)]
fn blend_gains(blend: f64) -> (f64, f64) {
    let b = min(1.0, max(0.0, blend));
    let b2 = b * b;
    (1.0 - 0.554903 * b2, 0.0445334 + b2 * (1.28871 - 0.740236 * b2))
}

// the pan of voice v of n in each of its channels: the middle one of an odd count of 3 or more at CENTRE_PAN
fn pan_of_voice(v: usize, n: usize) -> f64 {
    if n > 1 && n % 2 == 1 && pair_of_voice(v, n) == 0 {
        CENTRE_PAN
    } else {
        1.0
    }
}

// the gains of the voices of an oscillator at a blend (blend_gains), each × its pan
fn set_blend(osc: &mut Osc, blend: f64) {
    let n = osc.voices;
    let (center, side) = if osc.blends() {
        blend_gains(blend)
    } else {
        (1.0, 1.0)
    };
    for v in 0..n {
        osc.gains[v] = pan_of_voice(v, n) * if pair_of_voice(v, n) == 0 { center } else { side };
    }
    osc.blend_at = Some(blend);
}

// the voices of the unison of an oscillator at the start: their shares of the spread (by the detune mode from
// the lowest, or at random sorted from it), the cents of the stack and the pan of the width (render_osc sets the
// gains of the blend)
fn shape_unison(osc: &mut Osc) {
    let n = osc.voices;
    let shape = osc.shape;
    for v in 0..n {
        osc.shares[v] = if n == 1 {
            0.0
        } else if shape.detune == DETUNE_RANDOM {
            shape.detune_random[v] - 0.5
        } else {
            detune_share(shape.detune, v, n)
        };
    }
    if shape.detune == DETUNE_RANDOM {
        osc.shares[..n].sort_unstable_by(f64::total_cmp);
    }
    osc.blend_at = None;
    for v in 0..n {
        osc.stack_cents[v] = 100.0 * stack_semitones(shape.stack, v, n);
    }
    let width = min(1.0, max(0.0, shape.width));
    osc.width = (width < 1.0).then(|| {
        let pan = (1.0 - width) * PI / 4.0;
        (cos(pan), sin(pan))
    });
}

impl Source for Osc {
    fn targets(&self) -> u128 {
        mask(OSC, self.index) | mask(WARP, self.index) | mask(OSC_PAN, self.index)
    }

    /// the latest version of its table (the placeholder sine until one has arrived)
    fn attach(&mut self, store: &mut Store) {
        if let Some(latest) = store.latest(self.table) {
            self.entry = store.acquire(latest);
        }
    }

    /// the steps and logs of the pitch of its voices at the points of a block
    fn grow(&mut self, _length: usize, points: usize) {
        if self.incs.len() == MAX_UNISON * points {
            return;
        }
        self.incs = vec![0.0; MAX_UNISON * points];
        self.logs = vec![0.0; MAX_UNISON * points];
        self.cached = false;
    }

    /// its unison (one voice at no spread: cut_unisons, before it), their shapes, phases and fades
    fn start(&mut self, cx: &StartCx) -> usize {
        self.level = UNISON_LEVELS[self.voices - 1];
        self.restart_sync();
        shape_unison(self);
        for v in 0..self.voices {
            let share = if v == 0 { cx.note_share } else { self.random[v] };
            let phase = self.phase + share * self.phase_rand;
            self.phases[v] = phase - floor(phase);
            // a note at a random phase starts at once (its click on a fast attack is part of the sound; the TS core
            // faded it in); a note of a legato phrase fades in, it would step to the level of the phrase
            self.fades[v] = cx.fade;
        }
        self.voices
    }

    /// its pan over a..b of the block (nothing to do while it holds a value: pan_one is it)
    fn glide(&mut self, a: usize, b: usize) {
        if self.pan.constant && !self.pan.gliding() {
            return;
        }
        self.pan.render(a, b);
        if self.pan.constant {
            self.pan_one[0] = self.pan.values[a];
        }
    }

    /// its param of the block (the offsets of its pitch from 0)
    fn base<'a>(&'a self, knob: usize, params: &'a Params<'a>, _n: usize) -> &'a [f32] {
        base_param(knob).map_or(ZERO, |kind| params[self.param(kind)])
    }

    /// the warp of the oscillators (a `knobs` event of WARP: the mode and the knob of each, in their order): the
    /// knob is its value at once (the voices read it through the one-pole), a new mode crossfades from the next block
    /// on (render_osc); their pans (a `knobs` event of OSC_PAN: the pan of each, in their order) glide in
    /// ROUTE_GLIDE
    fn set_knobs(&mut self, module: usize, values: &[f64]) -> bool {
        match module {
            WARP => {
                let at = 2 * self.index;
                if values.len() < at + 2 {
                    return false;
                }
                let (mode, knob) = (values[at] as u32, values[at + 1]);
                self.warp_one[0] = knob as f32;
                self.asked_mode = (mode != self.warp_mode || self.next.is_some()).then_some(mode);
                true
            }
            OSC_PAN => match values.get(self.index) {
                Some(&pan) => {
                    self.pan.glide(pan_knob(pan), self.pan_glide);
                    true
                }
                None => false,
            },
            _ => false,
        }
    }

    fn render(&mut self, cx: &RenderCx, store: &mut Store, shared: &mut Shared) {
        render_osc(cx, self, store, shared, Pd::None);
    }

    /// its version and the one a crossfade goes to (nothing that allocates)
    fn release(&mut self, store: &mut Store) {
        if self.entry != EntryRef::Sine {
            store.release(self.entry);
        }
        if let Some(next) = self.next.take() {
            store.release(next);
        }
        self.entry = EntryRef::Sine;
    }

    /// its mix tables
    fn free(&mut self, shared: &mut Shared) {
        release_mixes(self, shared);
    }
}

// the bases of the knobs the routes of a voice move, by the module that has each: an oscillator its param of the block,
// the filter its knob, the noise its level and pan (the offsets of a pitch from 0)
struct VoiceBases<'a> {
    slots: &'a Slots,
    filter: &'a VoiceFilter,
    params: &'a Params<'a>,
    n: usize,
}

impl BaseOf for VoiceBases<'_> {
    fn base(&self, module: usize, instance: usize, knob: usize) -> &[f32] {
        if module == FILTER {
            return self.filter.base(knob);
        }
        if module == FILTER_EXTRA {
            // (after the knobs of FILTER)
            return self.filter.base(targets::MODULES[FILTER].1 + knob);
        }
        self.slots.base(module, instance, knob, self.params, self.n)
    }
}

// the bases of the knobs of the LFOs in a block (one value each; per sample while one changes in it), the LFOs (their
// modes) at the rate of the voice
struct LfoBases<'a> {
    one: &'a [f32],
    each: &'a [f32],
    changing: &'a [bool; LFOS * KNOBS],
    n: usize,
    lfos: &'a [LfoGlobal],
    rate: f64,
}

impl BaseOf for LfoBases<'_> {
    fn base(&self, module: usize, instance: usize, knob: usize) -> &[f32] {
        if module != LFO_KNOBS {
            return ZERO;
        }
        let j = instance * KNOBS + knob;
        if self.changing[j] {
            &self.each[j * self.n..(j + 1) * self.n]
        } else {
            &self.one[j..j + 1]
        }
    }

    fn phase_law(&self, instance: usize, f: f64) -> u8 {
        self.lfos[instance].phase_law(f / self.rate)
    }
}

pub struct Voice {
    sample_rate: f64,
    log2_nyquist: f64,
    nyquist_inc: f64,
    pub start_frame: f64,
    env_start_frame: f64,
    envelopes: Vec<EnvelopeBlock>,
    velocity: Velocity,
    // the velocities notes take the voice over with (mono), each from its frame: the notes of the track are sent
    // ahead of their times
    pending_velocities: PendingVelocities,
    // its NOTE (note.rs), with what notes that take it over wait to change it to
    note: NoteLevel,
    filter: VoiceFilter,
    stop_frame: f64,
    kill_from: f64,
    held_gate: f64,
    hold_from: f64,
    released: bool,
    // the frames of the fade of a stolen voice: the share of KILL_FADE its gate asks for (set as it is stolen)
    kill_length: f64,
    fade_length: i32,
    crossfade_length: f64,
    frame_fade_limit: f64,
    lead_length: f64,
    // the frames it lives on, silent, after the end of its release (a voice of mono: lead_length, else 0)
    linger: f64,
    in_phrase: bool,
    joined: bool,
    phrase: f64,
    // the seed of its LFOs (VoiceOptions), the next one at every flip of its gate (a retrigger)
    seed: u32,
    started: bool,
    pub ended: bool,
    // it traps as it finishes a block (set_trap: the specs of the perf build)
    trap: bool,
    block_frame: f64,
    pub started_at: f64,
    unison: f64,
    // its sources (source.rs): those off for the note have no slot
    slots: Slots,
    modulation: Modulation,
    points_length: usize,
    // its LFOs (run while a route of a param reads one; their levels allocated only then), the routes of their
    // knobs (of the envelopes and the velocity), the bases of those knobs in a block (one value each; per sample
    // while one changes: in the scratch of the shared) and the state of the LFOs of the shared it has seen
    lfos: [LfoBlock; LFOS],
    lfo_mod: Modulation,
    lfo_one: [f32; LFOS * KNOBS],
    lfo_epoch: u32,
    // the count of what the shared took of each macro that the voice saw
    macro_epochs: [u32; MACROS],
}

// the base of knob `knob` of an LFO at t: Rate its frequency, Phase as it glides
fn lfo_knob(lfo: &LfoGlobal, knob: usize, t: f64) -> f64 {
    let knobs = lfo.knobs(t);
    match knob {
        RATE => 1.0 / lfo.period(t),
        DELAY => knobs.delay,
        RISE => knobs.rise,
        SMOOTH => knobs.smooth,
        _ => knobs.phase(t),
    }
}

impl Voice {
    /// a voice of a note: only what it allocates (an allocation that fails traps), attach() then takes its versions
    /// and its phrase, so a trap here holds nothing of the store or the shared
    pub fn new(sample_rate: f64, options: VoiceOptions, shared: &mut Shared) -> Voice {
        let nyquist = sample_rate / 2.0;
        let start_frame = ceil(options.start * sample_rate - 1e-6);
        let env_start_frame = ceil(options.env_start * sample_rate - 1e-6);
        let envelopes: Vec<EnvelopeBlock> = options
            .envelopes
            .iter()
            .map(|params| EnvelopeBlock::new(*params, sample_rate, env_start_frame))
            .collect();
        let in_phrase = env_start_frame < start_frame;
        // (the room of its phrase, attach() joins it without allocating)
        shared.reserve_phrase();
        let mut slots = Slots {
            oscs: [None, None],
            noise: options.noise.map(|noise| Noise::new(sample_rate, noise)),
            sub: options.sub.map(|sub| Sub::new(sample_rate, sub)),
        };
        for (index, config) in options.osc.iter().enumerate() {
            if let Some(config) = config {
                slots.oscs[index] = Some(Box::new(Osc::new(index, config, sample_rate)));
            }
        }
        // the params the routes move: the knobs of the sources on, of the filter
        let mut accesses = mask(FILTER, 0) | mask(FILTER_EXTRA, 0);
        each_source!(slots, source => accesses |= source.targets());
        let modulation = Modulation::new(sample_rate, envelopes.len(), true, &options.routes, accesses);
        // the knobs of the LFOs: no LFO moves them
        let lfo_accesses = (0..LFOS).fold(0, |bits, lfo| bits | mask(LFO_KNOBS, lfo));
        let lfo_mod = Modulation::new(sample_rate, envelopes.len(), false, &options.routes, lfo_accesses);
        let mut lfos: [LfoBlock; LFOS] = core::array::from_fn(|lfo| {
            let mut block = LfoBlock::new(sample_rate, env_start_frame);
            block.seed(lfo_stream(options.seed, lfo));
            block
        });
        if modulation.uses_lfos() {
            lfos.iter_mut().for_each(LfoBlock::reserve);
        }
        let mut note = NoteLevel::new(sample_rate, options.note, options.start);
        if modulation.uses(NOTE) || lfo_mod.uses(NOTE) {
            note.reserve(BLOCK);
        }
        shared.grow(BLOCK);
        Voice {
            sample_rate,
            log2_nyquist: log2(nyquist),
            nyquist_inc: pow(2.0, log2(nyquist)) / sample_rate,
            start_frame,
            env_start_frame,
            envelopes,
            velocity: Velocity::new(sample_rate, options.velocity),
            pending_velocities: PendingVelocities::default(),
            note,
            filter: VoiceFilter::new(sample_rate, options.filter),
            stop_frame: f64::INFINITY,
            kill_from: f64::INFINITY,
            held_gate: HELD_GATE,
            hold_from: -1.0,
            released: false,
            kill_length: 0.0,
            fade_length: max(1.0, round(FADE_IN * sample_rate)) as i32,
            crossfade_length: max(1.0, round(CROSSFADE * sample_rate)),
            frame_fade_limit: FRAME_FADE * sample_rate,
            lead_length: round(RELEASE_LEAD * sample_rate),
            linger: 0.0,
            in_phrase,
            joined: false,
            phrase: options.phrase,
            seed: options.seed,
            started: false,
            ended: false,
            trap: false,
            block_frame: 0.0,
            started_at: -1.0,
            unison: 0.0,
            slots,
            modulation,
            points_length: 0,
            lfos,
            lfo_mod,
            lfo_one: [0.0; LFOS * KNOBS],
            lfo_epoch: shared.lfo_epoch,
            macro_epochs: shared.macro_epochs,
        }
    }

    /// the voice joins its phrase and every source holds the latest version it plays (the table of an oscillator,
    /// the placeholder sine until one has arrived; the sample of the noise, none: silent); nothing here allocates:
    /// once the voice is boxed, nothing of it traps before it can give them back (end)
    pub fn attach(&mut self, store: &mut Store, shared: &mut Shared) {
        self.joined = shared.join_phrase(self.phrase, !self.in_phrase);
        each_source!(self.slots, source => source.attach(store));
        if cfg!(feature = "perf") {
            shared.counts[VOICES] += 1.0;
        }
    }

    fn grow(&mut self, length: usize, shared: &mut Shared) {
        shared.grow(length);
        let points = shared.scratch.points.len();
        each_source!(self.slots, source => source.grow(length, points));
        self.points_length = points;
    }

    fn start(&mut self, params: &Params, i: usize, store: &Store, shared: &mut Shared) {
        self.started = true;
        self.started_at = self.block_frame + i as f64;
        self.hold_from = self.started_at;
        let env_frame = if self.in_phrase {
            shared.phrase_frame(self.phrase, self.env_start_frame, self.block_frame)
        } else {
            self.started_at
        };
        if env_frame > self.env_start_frame {
            for envelope in self.envelopes.iter_mut() {
                envelope.start_at(env_frame);
            }
            for lfo in self.lfos.iter_mut() {
                lfo.start_at(env_frame);
            }
        }
        if !self.in_phrase {
            shared.start_phrase(self.phrase, self.started_at);
        }
        cut_unisons(&mut self.slots, params, i, &self.modulation);
        let cx = StartCx {
            store,
            // the share of the note: the lowest voice of every oscillator starts at it (dsp/measurements/phases.json:
            // two oscillators on one pitch sound the same on every note)
            note_share: self
                .slots
                .oscs
                .iter()
                .flatten()
                .next()
                .map_or(0.0, |osc| osc.random[0]),
            fade: if self.in_phrase { self.fade_length } else { 0 },
            fade_length: self.fade_length,
            frame: self.started_at,
            shared,
        };
        each_source!(self.slots, source => self.unison += source.start(&cx) as f64);
        if cfg!(feature = "perf") {
            shared.counts[UNISON] += self.unison;
        }
    }

    // the voice ends (released to 0, stolen, or its processor threw): the versions and the mixes it holds go back
    pub fn end(&mut self, store: &mut Store, shared: &mut Shared) {
        if self.ended {
            return;
        }
        self.ended = true;
        if self.joined {
            shared.leave_phrase(self.phrase);
        }
        if cfg!(feature = "perf") {
            shared.counts[VOICES] -= 1.0;
            shared.counts[UNISON] -= self.unison;
        }
        // the versions of every source first: they release nothing that allocates, the mixes may
        each_source!(self.slots, source => source.release(store));
        each_source!(self.slots, source => source.free(shared));
    }

    /// the voice traps as it finishes its blocks from now on (the specs: a trap past its render)
    #[cfg(feature = "perf")]
    pub fn set_trap(&mut self) {
        self.trap = true;
    }

    pub fn sample_rate(&self) -> f64 {
        self.sample_rate
    }

    /// a voice of mono: it lives on RELEASE_LEAD after the end of its release (silent, its phases running), so a
    /// note the main thread sends it before that end takes it over: its gate comes at most RELEASE_LEAD late. A
    /// stolen one ends with its fade
    pub fn linger(&mut self) {
        self.linger = self.lead_length;
    }

    // the envelopes and the LFOs start again at `at` (a note that takes the voice over), on the next seed if the gate
    // `flipped` to its other value (not one held again at the same value after its release); false: a stolen voice,
    // it fades out
    fn retrigger(&mut self, at: f64, flipped: bool) -> bool {
        if self.kill_from != f64::INFINITY {
            return false;
        }
        for envelope in self.envelopes.iter_mut() {
            envelope.retrigger(at, self.block_frame);
        }
        // (the main thread takes the next seed as it flips the gate: the fx and the marks follow the same. A gate held
        // again at its value after a release it saw, the hold that cancels it come late, is no flip there)
        if flipped {
            self.seed = next_seed(self.seed);
        }
        for (lfo, block) in self.lfos.iter_mut().enumerate() {
            block.retrigger(at, lfo_stream(self.seed, lfo));
        }
        self.hold_from = at;
        self.released = false;
        self.stop_frame = f64::INFINITY;
        self.wake_routes();
        true
    }

    // the levels the routes read may move again (a release, a start again, another velocity, a state of the
    // LFOs, a level of a macro): the routes of the params and those of the knobs of the LFOs
    fn wake_routes(&mut self) {
        self.modulation.wake();
        self.lfo_mod.wake();
    }

    pub fn set_routes(&mut self, routes: &[VoiceRoute]) {
        // (the levels of the LFOs and of NOTE before the routes: an allocation that traps leaves the routes as they
        // were)
        if routes.iter().any(|route| is_lfo(route.source as usize)) {
            self.lfos.iter_mut().for_each(LfoBlock::reserve);
        }
        if routes.iter().any(|route| route.source == NOTE as f64) {
            self.note.reserve(BLOCK);
        }
        // (a change of type of the filter that waits for the end of a fade: its knobs keep the ranges of the type
        // that plays until it comes)
        if self.filter.waits() {
            self.modulation.set_holding(routes);
        } else {
            self.modulation.set(routes);
        }
        self.lfo_mod.set(routes);
        // a knob of an LFO a route moves now (its Delay: a flat LFO may end sooner)
        for lfo in self.lfos.iter_mut() {
            lfo.wake();
        }
    }

    // the LFOs the routes of the params read at the points of the block (from a to b of n at `frame`), their knobs
    // moved by their own routes; a new state of the LFOs of the shared wakes them and the routes. `restart`: the
    // sample of a retrigger, their levels at the points of the pass of the filter cut there too (their knobs worked
    // out at those points: a route of ENV 2 on a Phase reads it there, not on its line between the points of the block)
    fn render_lfos(
        &mut self,
        frame: f64,
        a: f64,
        b: f64,
        n: usize,
        restart: Option<f64>,
        shared: &mut Shared,
    ) {
        if shared.lfo_epoch != self.lfo_epoch {
            self.lfo_epoch = shared.lfo_epoch;
            self.wake_routes();
            for lfo in self.lfos.iter_mut() {
                lfo.wake();
            }
        }
        let rate = self.sample_rate;
        let mut changing = [false; LFOS * KNOBS];
        if self.lfo_mod.active {
            let (from, to) = ((frame + a) / rate, (frame + b - 1.0) / rate);
            // (grown with the buffers of the block: Shared::grow)
            let each = &mut shared.scratch.lfo_bases;
            for (i, global) in shared.lfos.iter().enumerate() {
                if !self.modulation.uses(LFO + i) {
                    continue;
                }
                for k in 0..KNOBS {
                    let j = i * KNOBS + k;
                    let first = lfo_knob(global, k, from) as f32;
                    self.lfo_one[j] = first;
                    changing[j] = lfo_knob(global, k, to) as f32 != first;
                    if !changing[j] {
                        continue;
                    }
                    for (s, value) in each[j * n..(j + 1) * n].iter_mut().enumerate() {
                        *value = lfo_knob(global, k, (frame + s as f64) / rate) as f32;
                    }
                }
            }
            let bases = LfoBases {
                one: &self.lfo_one,
                each: &shared.scratch.lfo_bases,
                changing: &changing,
                n,
                lfos: &shared.lfos,
                rate,
            };
            let sources = Sources {
                envelopes: &self.envelopes,
                velocity: &self.velocity.level,
                lfos: &[],
                macros: &shared.macros,
                note: &self.note,
            };
            self.lfo_mod.apply(&bases, &sources, frame, a, b, n, restart);
        }
        for (i, lfo) in self.lfos.iter_mut().enumerate() {
            if !self.modulation.uses(LFO + i) {
                continue;
            }
            let lfo_mod = &self.lfo_mod;
            let moved: [Option<&[f32]>; KNOBS] = core::array::from_fn(|k| lfo_mod.moved(lfo_target(i, k)));
            lfo.render(frame, a, b, n, &shared.lfos[i], &moved, restart);
        }
    }

    pub fn set_filter(&mut self, filter: Option<FilterOptions>) {
        self.filter.set(filter);
    }

    /// the sample of its last block a note took it over at (the line of its filter starts again there)
    #[cfg(test)]
    pub fn restarted(&self) -> Option<usize> {
        self.filter.restarted()
    }

    /// new knobs of `module` (a `knobs` event: the noise's level, pan and cents), for its sources that play it
    pub fn set_knobs(&mut self, module: usize, values: &[f64]) {
        let mut taken = false;
        each_source!(self.slots, source => taken |= source.set_knobs(module, values));
        if taken {
            self.wake_routes();
        }
    }

    /// a note took the voice over (mono): its VELO and its amp glide to the velocity of that note from the first
    /// block that starts at `time` (seconds of the context) or after it; one before the next block (0: now) glides
    /// from the next block. Several wait, each for its block (notes of the track sent ahead); one sent replaces those
    /// that wait from its time on
    pub fn set_velocity(&mut self, velocity: VoiceVelocity, time: f64) {
        self.pending_velocities
            .push(ceil(time * self.sample_rate - 1e-6), velocity);
    }

    /// a note takes the voice over: its NOTE goes to `note` from `time` (seconds of the context; one before the next
    /// block: from it), from its frame (inside a block too), in a line of ROUTE_GLIDE or a glide of x (its pitch
    /// glides). Several wait, each for its frame (notes of the track sent ahead); one sent replaces those that wait
    /// from its time on
    pub fn set_note(&mut self, note: VoiceNote, time: f64) {
        self.note.push(note, time);
    }

    // the last velocity whose frame the block starting at `frame` has reached
    fn take_velocity(&mut self, frame: f64) {
        if let Some(velocity) = self.pending_velocities.take(frame) {
            self.velocity.set(velocity);
            self.wake_routes();
        }
    }

    /// a block starting at `frame` into the outputs, `bend` the pitch bend of the node (cents: one value or one a
    /// sample; on the detunes already, the noise of Pitch Track reads it); false once the voice has ended
    #[allow(clippy::too_many_arguments)]
    pub fn process(
        &mut self,
        frame: f64,
        params: &Params,
        bend: &[f32],
        out_l: &mut [f32],
        out_r: &mut [f32],
        store: &mut Store,
        shared: &mut Shared,
    ) -> bool {
        let (playing, filtered) = self.render(frame, params, bend, out_l, out_r, store, shared);
        if let Some((a, b)) = filtered {
            self.finish(frame, a, b, out_l, out_r, None);
        }
        playing
    }

    /// The block of `process` up to the filter: whether the voice still plays and, with its filter on, the a..b
    /// its channels hold unfiltered (silence around them), for `finish` or `finish_group` to end the block. The
    /// voices of a node finish in pairs: the filters of two in the lanes of one
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        frame: f64,
        params: &Params,
        bend: &[f32],
        out_l: &mut [f32],
        out_r: &mut [f32],
        store: &mut Store,
        shared: &mut Shared,
    ) -> (bool, Option<(usize, usize)>) {
        let n = out_l.len();
        let nf = n as f64;
        if self.ended {
            out_l.fill(0.0);
            out_r.fill(0.0);
            return (false, None);
        }
        self.grow(n, shared);
        self.block_frame = frame;
        self.take_velocity(frame);
        // (a level or a piece of a macro taken: the routes that slept on it work it out; a voice whose routes read
        // none of those rests on)
        if shared.macro_epochs != self.macro_epochs {
            let read = (0..MACROS).any(|k| {
                shared.macro_epochs[k] != self.macro_epochs[k]
                    && (self.modulation.uses(MACRO + k) || self.lfo_mod.uses(MACRO + k))
            });
            self.macro_epochs = shared.macro_epochs;
            if read {
                self.wake_routes();
            }
        }
        let a = max(0.0, self.start_frame - frame);
        if a >= nf {
            out_l.fill(0.0);
            out_r.fill(0.0);
            return (true, None);
        }
        if !self.started {
            self.start(params, a as usize, store, shared);
        }
        let gate = params[GATE];
        // (a constant gate is seen at its first sample: the others change nothing)
        let end = if is_constant(gate) { a + 1.0 } else { nf };
        let mut i = a;
        // (the sample of the last retrigger of the block: the line of the knobs of the filter starts again there)
        let mut restart = None;
        while i < end && frame + i < self.stop_frame {
            let value = read(gate, i as usize) as f64;
            if value > 0.0 && value < RELEASE_GATE {
                if value != self.held_gate || self.released {
                    if self.retrigger(frame + i, value != self.held_gate) {
                        restart = Some(i as usize);
                    }
                    self.held_gate = value;
                }
                i += 1.0;
                continue;
            }
            if value >= 0.0 {
                if !self.released {
                    self.released = true;
                    let held = self.hold_from + round(max(0.0, value - RELEASE_GATE) * self.sample_rate);
                    let at = release_start(frame + i, held, self.lead_length);
                    for envelope in self.envelopes.iter_mut() {
                        envelope.release(at);
                    }
                    self.wake_routes();
                    self.stop_frame = min(self.stop_frame, self.envelopes[0].end_frame() + self.linger);
                }
                i += 1.0;
                continue;
            }
            // a gate below 0: stolen, it fades out over -gate of KILL_FADE (-1 and under: all of it; a quiet voice
            // under a note of a sharp attack over less, the main thread says: the splatter of a fade goes with
            // its level, a voice more for 20 ms at every note is what a short fade saves)
            if frame + i < self.kill_from {
                self.kill_from = frame + i;
                self.kill_length = max(1.0, round(KILL_FADE * self.sample_rate * min(1.0, -value)));
            }
            self.stop_frame = min(self.stop_frame, self.kill_from + self.kill_length);
            break;
        }
        let b = max(a, min(nf, self.stop_frame - frame));
        self.filter.restart(restart);
        self.envelopes[0].render(frame, a, b);
        // (the ranges of the routes of the knobs of the filter held for a change of its type: with it, before the
        // sources of the routes are asked for, which render those the routes held read, and the routes of the cutoff)
        self.filter.switch_type();
        if self.modulation.holds() && !self.filter.waits() {
            self.modulation.release();
        }
        // (the LFOs and the routes of their knobs only while a route of a param reads an LFO)
        let lfos = self.modulation.active && self.modulation.uses_lfos();
        if self.modulation.active {
            for k in 1..self.envelopes.len() {
                if self.modulation.renders(k, frame + b) || (lfos && self.lfo_mod.renders(k, frame + b)) {
                    self.envelopes[k].render(frame, a, b);
                }
            }
        }
        self.velocity.render(a as usize, b as usize);
        // (its levels only while a route reads it: its changes taken all the same)
        let reads =
            self.modulation.active && (self.modulation.uses(NOTE) || (lfos && self.lfo_mod.uses(NOTE)));
        let restarted = restart.map(|r| r as f64);
        if self
            .note
            .render(frame, a, b, n, restarted, &shared.note_curve, reads)
        {
            self.wake_routes();
        }
        if lfos {
            self.render_lfos(frame, a, b, n, restarted, shared);
        }
        if self.filter.on {
            // (the cutoff no route reads: the filter alone, at the points of its pass: the ends of its spans, the
            // start of the first span of a note, those of a retrigger: filter::point)
            let read = targets::target(FILTER, 0, CUTOFF);
            let alone = !(self.modulation.active && self.modulation.moves(read));
            self.filter.glide(n, alone.then_some((a as usize, b as usize)));
        }
        each_source!(self.slots, source => source.glide(a as usize, b as usize));
        if self.modulation.active {
            // (asked only for the params the routes move)
            let bases = VoiceBases {
                slots: &self.slots,
                filter: &self.filter,
                params,
                n,
            };
            let sources = Sources {
                envelopes: &self.envelopes,
                velocity: &self.velocity.level,
                lfos: &self.lfos,
                macros: &shared.macros,
                note: &self.note,
            };
            self.modulation.apply(&bases, &sources, frame, a, b, n, restarted);
        }
        let (a, b) = (a as usize, b as usize);
        shared.scratch.bus.clear(a, b);
        if b > a {
            let ctx = Ctx {
                points_length: self.points_length,
                log2_nyquist: self.log2_nyquist,
                nyquist_inc: self.nyquist_inc,
                sample_rate: self.sample_rate,
                block_frame: self.block_frame,
                fade_length: self.fade_length,
                crossfade_length: self.crossfade_length,
                frame_fade_limit: self.frame_fade_limit,
            };
            let cx = RenderCx {
                ctx: &ctx,
                params,
                bend,
                modulation: &self.modulation,
                a,
                b,
            };
            if !render_pd(&mut self.slots, &cx, store, shared) {
                each_source!(self.slots, source => source.render(&cx, store, shared));
            }
        }
        out_l.fill(0.0);
        out_r.fill(0.0);
        let s = &shared.scratch.bus;
        let filtered = self.filter.on.then_some((a, b));
        if filtered.is_some() {
            // the channels as they are: through the filter, then × the volume (finish)
            mix_out(out_l, &s.left, &s.center, a, b, &Volume::UNITY);
            mix_out(out_r, &s.right, &s.center, a, b, &Volume::UNITY);
        } else {
            // ENV 1 × the amp of the velocity, in the same pass (at an amp of 1: the output of ENV 1, to the bit)
            let volume = Volume::new(&self.envelopes[0], &self.velocity.amp, a);
            mix_out(out_l, &s.left, &s.center, a, b, &volume);
            mix_out(out_r, &s.right, &s.center, a, b, &volume);
            self.fade(frame, a, b, out_l, out_r);
        }
        if self.stop_frame - frame <= nf {
            self.end(store, shared);
            return (false, filtered);
        }
        (true, filtered)
    }

    /// the end of a block `render` left unfiltered over a..b: the filter (with the designs of its node), ENV 1 ×
    /// the amp of the velocity, the fade of a stolen voice
    pub fn finish(
        &mut self,
        frame: f64,
        a: usize,
        b: usize,
        out_l: &mut [f32],
        out_r: &mut [f32],
        designs: Option<&Designs>,
    ) {
        let pass = self.filter.pass(a, b, filter_moved(&self.modulation));
        let mut pass = match designs {
            Some(designs) => pass.shared(designs),
            None => pass,
        };
        filter::run(&mut pass, out_l, out_r);
        self.volume(frame, a, b, out_l, out_r);
    }

    /// the layout of its filter where, over the a..b `render` left of its block of n, it runs faster in a group of
    /// four voices of that layout than in a pair (filter::run_group); None: not there
    pub fn wide(&mut self, a: usize, b: usize, n: usize) -> Option<Layout> {
        let Voice {
            filter, modulation, ..
        } = self;
        filter.wide(a, b, n, || filter_moved(modulation))
    }

    /// `finish` of two to four voices (their a..b, their channels of n samples): two in the lanes of one filter, two
    /// pairs of filters in one loop where they are wide (filter::run_group), else in pairs, each voice the bits of its
    /// own `finish`
    pub fn finish_group<const N: usize>(
        mut voices: [&mut Voice; N],
        frame: f64,
        spans: [(usize, usize); N],
        mut outs: [[&mut [f32]; 2]; N],
        n: usize,
        designs: &Designs,
    ) {
        {
            let mut spans = spans.into_iter();
            let mut passes: [filter::Pass; N] = voices.each_mut().map(|voice| {
                let (a, b) = spans.next().unwrap_or_default();
                let Voice {
                    filter, modulation, ..
                } = &mut **voice;
                filter.pass(a, b, filter_moved(modulation)).shared(designs)
            });
            filter::run_group(&mut passes, &mut outs, n);
        }
        for ((voice, (a, b)), [left, right]) in voices.iter().zip(spans).zip(outs.iter_mut()) {
            voice.volume(frame, a, b, left, right);
        }
    }

    // the filtered channels × ENV 1 × the amp of the velocity, then the fade of a stolen voice
    fn volume(&self, frame: f64, a: usize, b: usize, out_l: &mut [f32], out_r: &mut [f32]) {
        if cfg!(feature = "perf") && self.trap {
            panic!();
        }
        let volume = Volume::new(&self.envelopes[0], &self.velocity.amp, a);
        scale_out(out_l, a, b, &volume);
        scale_out(out_r, a, b, &volume);
        self.fade(frame, a, b, out_l, out_r);
    }

    // the fade of a stolen voice: a raised cosine from 1 at killFrom to 0 at the stop
    fn fade(&self, frame: f64, a: usize, b: usize, out_l: &mut [f32], out_r: &mut [f32]) {
        if self.kill_from != f64::INFINITY {
            let from = max(a as f64, self.kill_from - frame);
            let mut i = from;
            while i < b as f64 {
                let gain = 0.5 + 0.5 * cos((PI * (frame + i - self.kill_from)) / self.kill_length);
                let k = i as usize;
                out_l[k] = (out_l[k] as f64 * gain) as f32;
                out_r[k] = (out_r[k] as f64 * gain) as f32;
                i += 1.0;
            }
        }
    }
}

// the knobs of the filter the routes move (cutoff, resonance, gain, drive, variation), None: its base
fn filter_moved(modulation: &Modulation) -> [Option<&[f32]>; filter::KNOBS] {
    [
        targets::target(FILTER, 0, CUTOFF),
        targets::target(FILTER, 0, RESONANCE),
        targets::target(FILTER, 0, FILTER_GAIN),
        targets::target(FILTER_EXTRA, 0, DRIVE),
        targets::target(FILTER_EXTRA, 0, VARIATION),
    ]
    .map(|id| modulation.moved(id))
}

// what the render functions of an oscillator read of its voice
pub(crate) struct Ctx {
    points_length: usize,
    pub(crate) log2_nyquist: f64,
    // the step of a voice at the nyquist (pow(2, log2_nyquist) / the rate: as a step of a pitch at it is worked out)
    pub(crate) nyquist_inc: f64,
    pub(crate) sample_rate: f64,
    pub(crate) block_frame: f64,
    fade_length: i32,
    crossfade_length: f64,
    frame_fade_limit: f64,
}

#[cfg(test)]
impl Ctx {
    /// the context of a block at `frame` of a voice at `sample_rate` (the specs of a source)
    pub(crate) fn at(sample_rate: f64, frame: f64) -> Ctx {
        let log2_nyquist = log2(sample_rate / 2.0);
        Ctx {
            points_length: 0,
            log2_nyquist,
            nyquist_inc: pow(2.0, log2_nyquist) / sample_rate,
            sample_rate,
            block_frame: frame,
            fade_length: max(1.0, round(FADE_IN * sample_rate)) as i32,
            crossfade_length: max(1.0, round(CROSSFADE * sample_rate)),
            frame_fade_limit: FRAME_FADE * sample_rate,
        }
    }
}

// the pitch at the points of the block for every voice: the phase step and log2 of the frequency. While it
// moves over a constant spread (`factored`) the step of a voice is the one of the oscillator × its factor (the
// share of the spread and the stack, worked out again when the spread changes): one pow a point, not one a voice
// (the steps of a pow a voice within 15 ulps, most within 2: the exponents are rounded apart, pow scales their
// error by the log2 of the pitch); a spread that moves in the block (a route of it): one pow a voice, as at rest
fn pitch_points(
    ctx: &Ctx,
    osc: &mut Osc,
    frequency: &[f32],
    detune: &Detune,
    spread: &[f32],
    count: usize,
    points: &[i32],
    factored: bool,
) {
    let voices = osc.voices;
    // the pitch of the point before (a position that moves alone keeps it: its log2 and pow are not worked out
    // again, the same values)
    let mut last = [f64::NAN; 3];
    for p in 0..count {
        let s = points[p] as usize;
        let f = read(frequency, s) as f64;
        let d = detune.at(s) as f64;
        let sp = max(0.0, read(spread, s) as f64);
        if p > 0 && last == [f, d, sp] {
            for v in 0..voices {
                let index = v * ctx.points_length + p;
                osc.logs[index] = osc.logs[index - 1];
                osc.incs[index] = osc.incs[index - 1];
            }
            continue;
        }
        last = [f, d, sp];
        let log2_f = if f > 0.0 { log2(f) } else { f64::NEG_INFINITY };
        if factored && sp != osc.factors_spread {
            osc.factors_spread = sp;
            for v in 0..voices {
                let mut cents = if voices > 1 { sp * osc.shares[v] } else { 0.0 };
                if osc.shape.stack != STACK_OFF {
                    cents += osc.stack_cents[v];
                }
                osc.factors[v] = pow(2.0, cents / 1200.0);
            }
        }
        let inc = if factored && f > 0.0 {
            pow(2.0, log2_f + d / 1200.0) / ctx.sample_rate
        } else {
            0.0
        };
        for v in 0..voices {
            let mut cents = d + (if voices > 1 { sp * osc.shares[v] } else { 0.0 });
            if osc.shape.stack != STACK_OFF {
                cents += osc.stack_cents[v];
            }
            let log = min(ctx.log2_nyquist, log2_f + cents / 1200.0);
            let index = v * ctx.points_length + p;
            osc.logs[index] = log;
            osc.incs[index] = if log == f64::NEG_INFINITY {
                0.0
            } else if !factored {
                pow(2.0, log) / ctx.sample_rate
            } else if log == ctx.log2_nyquist {
                ctx.nyquist_inc
            } else {
                inc * osc.factors[v]
            };
        }
    }
}

// the mix of a voice: as long as its level (the next one is as long or half: interpolated ×2 at most)
fn mix_length(levels: &Levels, level: usize) -> usize {
    levels.lengths[level] as usize
}

// the multiply-adds of a mix of `level` and the next at weight w (of one frame)
fn build_cost(levels: &Levels, level: usize, w: f64) -> f64 {
    let length = mix_length(levels, level) as f64;
    let silent = levels.lengths.len() - 1;
    let mut cost = length;
    if w < 1.0 && level < silent {
        cost += mix_cost(levels.lengths[level] as f64, length);
    }
    if w > 0.0 && level + 1 < silent {
        cost += mix_cost(levels.lengths[level + 1] as f64, length);
    }
    cost
}

// the mix of voice v for the constant pitch and position of the block
fn build_mix(osc: &mut Osc, v: usize, levels: &Levels, level: usize, w: f64, k: usize, shared: &mut Shared) {
    let length = mix_length(levels, level);
    // (the one it had back to the pool: the last one in, it is taken again, zeroed to this length)
    if let Some(mix) = osc.mixes[v].take() {
        shared.release_mix(mix);
    }
    // no memory for it: the voice plays directly (it has no mix, a later block tries again)
    let Some(mut mix) = shared.acquire_mix(length) else {
        return;
    };
    let silent = levels.lengths.len() - 1;
    let weights = &mut shared.upsamplers;
    if w < 1.0 && level < silent {
        add_to_mix(&mut mix, length, levels, level, k, 1.0 - w, weights);
    }
    if w > 0.0 && level + 1 < silent {
        add_to_mix(&mut mix, length, levels, level + 1, k, w, weights);
    }
    mix[0] = mix[length];
    mix[length + 1] = mix[1];
    mix[length + 2] = mix[2];
    let key = MixKey {
        frame: k as i32,
        level,
        w,
    };
    osc.mixes[v] = Some(mix);
    osc.built[v] = key;
    osc.mix_keys[v] = key;
}

// what a warped mix of a key is built of (build_warped_mix): the data of its levels, its length, the levels of its
// samples (lo, hi and the pitch: warp::LocalLevels), its frame on lo (its sample 0 and its length) and on hi if it is
// another, the key of its cycle (WarpedCycle)
struct WarpedPlan<'a> {
    data: &'a [f32],
    length: usize,
    local: warp::LocalLevels,
    first: (usize, f64),
    second: Option<(usize, f64)>,
    cycle: CycleKey,
}

// (the pitch of the voice unwarped at warp.x, of 2^`harmonics` harmonics at the nyquist, `top` the top level that
// sounds, `serial` of the version of the levels)
fn warped_plan<'a>(
    levels: &'a Levels,
    key: MixKey,
    warp: WarpKey,
    harmonics: f64,
    top: f64,
    serial: u64,
) -> WarpedPlan<'a> {
    let length = mix_length(levels, key.level);
    let most = warp::local_most(warp.a);
    let line = warp::LocalLine {
        most: (most, most),
        x: (warp.x, warp.x),
        harmonics: (harmonics, harmonics),
        top,
        length: length as f64,
    };
    let local = warp::local_levels(&line);
    let (lo, hi, k) = (local.lo as usize, local.hi as usize, key.frame as usize);
    let first = (frame_start(levels, lo, k), levels.lengths[lo] as f64);
    let second = (lo != hi).then(|| (frame_start(levels, hi, k), levels.lengths[hi] as f64));
    let cycle = CycleKey {
        serial,
        data: levels.data.as_ptr() as usize,
        a: warp.a.to_bits(),
        length,
        first: (first.0, first.1 as usize),
        second: second.map(|(o, len)| (o, len as usize)),
    };
    WarpedPlan {
        data: &levels.data,
        length,
        local,
        first,
        second,
        cycle,
    }
}

// the warped mix of voice v (`key` of w WARPED and `warp`: a still bend of a < 0, its pitch unwarped at x of log2
// `harmonics` of it at the nyquist, `top` the top level that sounds): its cycle as the voice reads it directly (render_local_warped: the
// levels of each sample, lo and hi) at the phases c / length of the table, unwarped, as long as the level of its pitch
// (`key.level`). Read linearly between those samples it is the voice read directly within 59 to 61 dB of its peak at
// the jump of a saw (a twice as long one: 65 to 70, at twice the cost of a build: a chord struck again every 107 ms
// paid for its builds 14 %, not 6 %), within 52 dB at the steepest wrap (Bend - at 1); of a pitch on a level of 4096
// samples (under 250 Hz of a table of 1023 harmonics) 44 to 59 dB at that jump, its cycle within 63 dB of its RMS: a
// droop over 15 kHz. Its cycle: render_warped_cycle (not inlined: a call of the builds only)
#[inline(never)]
fn build_warped_mix(
    osc: &mut Osc,
    v: usize,
    key: MixKey,
    warp: WarpKey,
    plan: &WarpedPlan,
    shared: &mut Shared,
) {
    let (data, length, local) = (plan.data, plan.length, &plan.local);
    let (first, second, cycle) = (plan.first, plan.second, plan.cycle);
    if let Some(mix) = osc.mixes[v].take() {
        shared.release_mix(mix);
    }
    let Some(mut mix) = shared.acquire_mix(length) else {
        return;
    };
    let kept = shared.cycle(cycle);
    let Shared { scratch, cycles, .. } = shared;
    let Scratch { phases, shares, .. } = scratch;
    match kept {
        Some((i, filled)) => {
            let kept = &mut cycles[i];
            if !filled {
                fill_warped_cycle(data, first, second, warp.a, length, phases, kept);
                kept.key = Some(cycle);
            }
            apply_warped_cycle(kept, second.map(|_| local), length, shares, &mut mix);
        }
        // (no memory for a cycle to keep: no mix, the voice reads directly)
        None => {
            shared.release_mix(mix);
            return;
        }
    }
    mix[0] = mix[length];
    mix[length + 1] = mix[1];
    mix[length + 2] = mix[2];
    osc.mixes[v] = Some(mix);
    osc.built[v] = key;
    osc.warps[v] = warp;
    osc.mix_keys[v] = key;
}

// the cycle of a warped mix into mix[1..=length] (build_warped_mix): its frame on the level lo (`first`: its sample
// 0 in `data` and its length) and on hi at the share of each sample (`second`; None: lo is hi, one level), read at the
// phases c / length through the bend at a, still (its levels `local`). In pieces of the room of a block (the phases
// and the shares of the scratch), each from its own phase: a step of 1 / length adds up exactly. The passes run over
// samples 0..=length / 2 only: the bend is symmetric about 1/2 to the bit (a lane maps d = the phase - 1/2 to q,
// -d to -q: f32 of an integer, products, a division and the cut of q toward 0 alike either sign) and the share of a
// sample is of |d|, so sample length - c is c mirrored: its phase 2^32 - that of c (c · 2^32 / length exactly, a
// length of a power of two as every table's), its share that of c, read by the same loops (the passes are three fifths
// of the work of a build). The mirror of sample 0 goes into mix[1 + length], the guard build_warped_mix sets after it.
// A build takes the cycle kept instead (fill_warped_cycle, apply_warped_cycle: what of this is of no pitch once for
// the voices of a unison); the specs hold it to the bits of this one
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn render_warped_cycle(
    data: &[f32],
    (o1, len1): (usize, f64),
    second: Option<(usize, f64)>,
    a: f64,
    local: &warp::LocalLevels,
    length: usize,
    phases: &mut [u32],
    shares: &mut [f32],
    mix: &mut [f32],
) {
    let read = |phases: &[u32], shares: &[f32], out: &mut [f32], n: usize| match second {
        None => render11_warped(data, o1, len1, phases, 1.0, out, 0, n),
        Some((o2, len2)) => render21_shared_warped(data, o1, len1, o2, len2, phases, shares, 1.0, out, 0, n),
    };
    // (the passes write whole groups of 4: up to 3 past a piece)
    let room = phases.len() - 4;
    let inc = 1.0 / length as f64;
    // (samples over `half` are the mirrors of 0..end)
    let (half, end) = (length / 2, length - length / 2);
    let mut c = 0;
    while c <= half {
        let n = room.min(half + 1 - c);
        let ph = c as f64 * inc;
        match second {
            None => warp::warp_phases(true, a, 0.0, ph, inc, 0.0, phases, 0, n),
            Some(_) => warp::local_phases(a, 0.0, local, ph, inc, 0.0, phases, shares, 0, n),
        };
        read(phases, shares, &mut mix[1 + c..1 + c + n], n);
        // the mirrors of c' in c..c + n within 0..end, from the last c' down: their samples length - c' in order
        let m = (c + n).min(end).saturating_sub(c);
        for k in 0..m / 2 {
            let (p, q) = (phases[k], phases[m - 1 - k]);
            (phases[k], phases[m - 1 - k]) = (0u32.wrapping_sub(q), 0u32.wrapping_sub(p));
            shares.swap(k, m - 1 - k);
        }
        if m % 2 == 1 {
            phases[m / 2] = 0u32.wrapping_sub(phases[m / 2]);
        }
        if m > 0 {
            let j = length + 1 - (c + m);
            read(phases, shares, &mut mix[1 + j..1 + j + m], m);
        }
        c += n;
    }
}

// the cycle of a warped mix to keep (WarpedCycle; render_warped_cycle less the shares): its frame on the level lo
// into `first`, on hi (if `second`) less it into `second`, each as the loops of a voice read it alone at a gain of 1
// (render11_warped over zeros: a sample of -0 is 0, as it is in the mix: a zero of either sign plus the rest is the
// same sum but for a zero, which the mix has as 0), the levels of the slopes of its first half into `ups`. The phases
// as render_warped_cycle has them: the passes over half the cycle, the rest their mirrors
#[inline(never)]
fn fill_warped_cycle(
    data: &[f32],
    (o1, len1): (usize, f64),
    second: Option<(usize, f64)>,
    a: f64,
    length: usize,
    phases: &mut [u32],
    cycle: &mut WarpedCycle,
) {
    let WarpedCycle {
        first,
        second: rest,
        ups,
        ..
    } = cycle;
    let (first, rest) = (&mut first[..=length], &mut rest[..=length]);
    first.fill(0.0);
    rest.fill(0.0);
    let mut read = |phases: &[u32], at: usize, n: usize| {
        render11_warped(data, o1, len1, phases, 1.0, &mut first[at..at + n], 0, n);
        if let Some((o2, len2)) = second {
            render11_warped(data, o2, len2, phases, 1.0, &mut rest[at..at + n], 0, n);
        }
    };
    let room = phases.len() - 4;
    let inc = 1.0 / length as f64;
    let (half, end) = (length / 2, length - length / 2);
    let mut c = 0;
    while c <= half {
        let n = room.min(half + 1 - c);
        let ph = c as f64 * inc;
        match second {
            None => warp::warp_phases(true, a, 0.0, ph, inc, 0.0, phases, 0, n),
            Some(_) => warp::local_ups(a, ph, inc, phases, &mut ups[c..], 0, n),
        };
        read(phases, c, n);
        let m = (c + n).min(end).saturating_sub(c);
        for k in 0..m / 2 {
            let (p, q) = (phases[k], phases[m - 1 - k]);
            (phases[k], phases[m - 1 - k]) = (0u32.wrapping_sub(q), 0u32.wrapping_sub(p));
        }
        if m % 2 == 1 {
            phases[m / 2] = 0u32.wrapping_sub(phases[m / 2]);
        }
        if m > 0 {
            read(phases, length + 1 - (c + m), m);
        }
        c += n;
    }
    if second.is_some() {
        for (hi, lo) in rest.iter_mut().zip(first.iter()) {
            *hi -= *lo;
        }
    }
}

// the cycle of a warped mix into mix[1..=length] of the one kept (fill_warped_cycle), the bits of
// render_warped_cycle: of one level (`local` None) its samples; of two the first plus what the second is over it at
// the share of each sample, which is of the levels of its slope kept and of the pitch of the voice
// (warp::local_shares, in the pieces render_warped_cycle passes: the lanes of the pitch start with each), a sample
// past the half at the share of its mirror. Its sample `length` is left to the guard build_warped_mix sets
#[inline(never)]
fn apply_warped_cycle(
    cycle: &WarpedCycle,
    local: Option<&warp::LocalLevels>,
    length: usize,
    shares: &mut [f32],
    mix: &mut [f32],
) {
    let (first, second) = (&cycle.first[..length], &cycle.second[..length]);
    let mix = &mut mix[1..=length];
    let Some(local) = local else {
        mix.copy_from_slice(first);
        return;
    };
    let room = shares.len() - 4;
    let (half, end) = (length / 2, length - length / 2);
    let mut c = 0;
    while c <= half {
        let n = room.min(half + 1 - c);
        warp::local_shares(local, &cycle.ups[c..], shares, 0, n);
        // (sample `length`, the mirror of 0, is none of the mix)
        let direct = n.min(length - c);
        let (out, v1, d) = (
            &mut mix[c..c + direct],
            &first[c..c + direct],
            &second[c..c + direct],
        );
        for (((out, v1), d), share) in out.iter_mut().zip(v1).zip(d).zip(&shares[..direct]) {
            *out = 0.0 + (*v1 + *d * *share);
        }
        // the mirrors of c' in max(c, 1)..min(c + n, end): samples length - c', at the shares of c'
        let (from, to) = (c.max(1), (c + n).min(end));
        if from < to {
            let (j, m) = (length - (to - 1), to - from);
            let (out, v1, d) = (&mut mix[j..j + m], &first[j..j + m], &second[j..j + m]);
            let mirrored = shares[from - c..to - c].iter().rev();
            for (((out, v1), d), share) in out.iter_mut().zip(v1).zip(d).zip(mirrored) {
                *out = 0.0 + (*v1 + *d * *share);
            }
        }
        c += n;
    }
}

// whether voice v plays its warped mix in a still block of a bend of a < 0 (Mixing::Warped, its version of `levels`
// in `mode`, on `frame`, offset the x of its pitch at 1 Hz): the one of its pitch and a, kept or built now if the budget
// allows, else it reads directly; no reach (a pitch above the nyquist of its fundamental, or one that isn't one, reads
// directly: silent, or as before; not inlined: a call of such blocks only, out of the loops of render_voices)
#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn warped_source(
    ctx: &Ctx,
    osc: &mut Osc,
    v: usize,
    levels: &Levels,
    mode: u32,
    frame: i32,
    offset: f64,
    serial: u64,
    shared: &mut Shared,
) -> bool {
    let silent = levels.lengths.len() - 1;
    let log = osc.logs[v * ctx.points_length];
    let x = offset + 3.0 * log;
    // (the level of `segment` at one pitch)
    let at = level_x(x);
    let (level, w, _) = level_weights(at, at);
    if !x.is_finite() || level + (if w == 1.0 { 1.0 } else { 0.0 }) >= silent as f64 {
        return false;
    }
    let level = level as usize;
    let key = MixKey {
        frame,
        level,
        w: WARPED,
    };
    let a = shared.scratch.warp_params[0];
    let warp = WarpKey { mode, a, x };
    let built = |osc: &Osc| kept(osc, v) == Some(key) && osc.warps[v] == warp;
    if !built(osc) {
        let top = (silent - 1) as f64;
        let plan = warped_plan(levels, key, warp, ctx.log2_nyquist - log, top, serial);
        // (of a cycle kept: the shares of its pitch and the mix of them)
        let cost = if shared.keeps(&plan.cycle) {
            KEPT_COST
        } else {
            WARPED_COST
        };
        if shared.take_build(ctx.block_frame, cost * plan.length as f64) {
            build_warped_mix(osc, v, key, warp, &plan, shared);
        }
    }
    let reads = built(osc);
    if reads {
        osc.mix_keys[v] = key;
    }
    reads
}

// the mix voice v keeps (what it was built of), whatever it reads
fn kept(osc: &Osc, v: usize) -> Option<MixKey> {
    osc.mixes[v].is_some().then_some(osc.built[v])
}

// whether voice v has a table of its key: its mix, or a level alone (a mix without memory for it has none)
fn has_source(osc: &Osc, v: usize) -> bool {
    let key = osc.mix_keys[v];
    key.frame >= 0 && (key.w == 0.0 || osc.mixes[v].is_some())
}

// the table voice v reads (has_source): its mix, or the data of the levels from the frame of its level; the sample
// 0 of the cycle in it and its length
fn source<'a>(osc: &'a Osc, levels: &'a Levels, v: usize) -> (&'a [f32], usize, f64) {
    let key = osc.mix_keys[v];
    match &osc.mixes[v] {
        Some(mix) if key.w != 0.0 => (mix, 1, (mix.len() - FRAME_GUARD) as f64),
        _ => (
            &levels.data,
            frame_start(levels, key.level, key.frame as usize),
            levels.lengths[key.level] as f64,
        ),
    }
}

// the level of a span: the one of w alone (w = 0), the next alone (w = 1, a constant w) or both (None)
#[inline(always)]
pub(crate) fn span_level(level: usize, w: f64, dw: f64) -> Option<usize> {
    if w == 0.0 && dw == 0.0 {
        Some(level)
    } else if w == 1.0 && dw == 0.0 {
        Some(level + 1)
    } else {
        None
    }
}

// a span s..e of a voice from one version: frame k of the level (w = 0) or the next (w = 1) or both; × g added to
// out, returns the phase
fn render_span(
    levels: &Levels,
    level: usize,
    w: f64,
    dw: f64,
    k: usize,
    ph: f64,
    inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s: usize,
    e: usize,
) -> f64 {
    let data = &levels.data;
    if let Some(level1) = span_level(level, w, dw) {
        let len1 = levels.lengths[level1] as f64;
        return render11(
            data,
            frame_start(levels, level1, k),
            len1,
            ph,
            inc,
            d_inc,
            g,
            out,
            s,
            e,
        );
    }
    let (len1, len2) = (levels.lengths[level] as usize, levels.lengths[level + 1] as usize);
    let (o1, o2) = (frame_start(levels, level, k), frame_start(levels, level + 1, k));
    if len1 == len2 {
        return render21_same(data, o1, len1 as f64, o2, w, dw, ph, inc, d_inc, g, out, s, e);
    }
    render21(
        data,
        o1,
        len1 as f64,
        o2,
        len2 as f64,
        w,
        dw,
        ph,
        inc,
        d_inc,
        g,
        out,
        s,
        e,
    )
}

// render_span of a voice that fades into frame k (`fade`: the frame it comes from, the share m of frame k and its
// step): both frames (not inlined: a call of the voices that fade only)
#[inline(never)]
fn render_fade(
    levels: &Levels,
    level: usize,
    w: f64,
    dw: f64,
    k: usize,
    (from, m, dm): (usize, f64, f64),
    ph: f64,
    inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s: usize,
    e: usize,
) -> f64 {
    let data = &levels.data;
    if let Some(level1) = span_level(level, w, dw) {
        let len1 = levels.lengths[level1] as f64;
        let at1 = |frame: usize| frame_start(levels, level1, frame);
        return render21_same(data, at1(from), len1, at1(k), m, dm, ph, inc, d_inc, g, out, s, e);
    }
    let (len1, len2) = (levels.lengths[level] as usize, levels.lengths[level + 1] as usize);
    let at1 = |frame: usize| frame_start(levels, level, frame);
    let at2 = |frame: usize| frame_start(levels, level + 1, frame);
    let (o1, o2) = (at1(k), at2(k));
    if len1 == len2 {
        return render22_same(
            data,
            [at1(from), o1, at2(from), o2],
            len1 as f64,
            m,
            dm,
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
            out,
            s,
            e,
        );
    }
    render22(
        data,
        at1(from),
        o1,
        len1 as f64,
        at2(from),
        o2,
        len2 as f64,
        m,
        dm,
        w,
        dw,
        ph,
        inc,
        d_inc,
        g,
        out,
        s,
        e,
    )
}

// the map of the warp of `mode` over segment p of `length` (of a block it moves a phase in): its param at the start
// and its step a sample (a line to the next point), none where it leaves the phases as they are at both points (not
// inlined: a call of the warped voices only)
#[inline(never)]
fn segment_warp(mode: u32, params: &[f64], p: usize, length: f64) -> Option<(f64, f64)> {
    let (from, to) = (params[p], params[p + 1]);
    (!(warp::neutral(mode, from) && warp::neutral(mode, to))).then_some((from, (to - from) / length))
}

// render_span of a warped voice: its phases from `phases` (warp_phases stepped its phase; not inlined: a call of the
// warped voices only)
#[inline(never)]
fn render_span_warped(
    levels: &Levels,
    level: usize,
    w: f64,
    dw: f64,
    k: usize,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s: usize,
    e: usize,
) {
    let data = &levels.data;
    if let Some(level1) = span_level(level, w, dw) {
        let len1 = levels.lengths[level1] as f64;
        return render11_warped(data, frame_start(levels, level1, k), len1, phases, g, out, s, e);
    }
    let (len1, len2) = (levels.lengths[level] as usize, levels.lengths[level + 1] as usize);
    let (o1, o2) = (frame_start(levels, level, k), frame_start(levels, level + 1, k));
    if len1 == len2 {
        return render21_same_warped(data, o1, len1 as f64, o2, w, dw, phases, g, out, s, e);
    }
    render21_warped(
        data,
        o1,
        len1 as f64,
        o2,
        len2 as f64,
        w,
        dw,
        phases,
        g,
        out,
        s,
        e,
    );
}

// the x of a pitch read through the warp: up by its levels, never past the top level that sounds (a pitch under it
// never goes silent) nor down
#[inline(always)]
fn warp_x(x: f64, up: f64, top: f64) -> f64 {
    if up > 0.0 && x < top {
        min(x + up, top)
    } else {
        x
    }
}

// the x of a warped segment of a voice at the edges of its samples (render_cuts_warped): its pitch (the logs at its
// points, a line between) up by the levels of the param of the map there (p0, dp a sample: segment_warp), its ends
// those of the points
struct WarpLine {
    mode: u32,
    p0: f64,
    dp: f64,
    offset: f64,
    logs: (f64, f64),
    top: f64,
    ends: (f64, f64),
}

// a warped segment s0..s1 whose levels jump over more than one (a knob of PWM or Bend - moving fast near its top):
// its samples cut where their x (`level_cut`) leaves the crossfade of a level and the next, each run a span (one
// crossfade over them read levels far richer than its pitch through the warp, then stepped; a run at or over `silent`
// reads nothing). A frame that fades in (`fade`: its span at s0, until the sample `until`) is cut alike, a run over
// the end of the fade there too (the weights of its run, as a line). A voice that glides from or to a table
// (`glide`: its SourceFade and the frame of s0) is cut at the x of its glide at each sample (SourceFade::x_at: one
// that left a mix as a knob of PWM came down from its top read levels far richer than its pitch over the segment);
// not inlined: a call of such segments only
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_cuts_warped(
    levels: &Levels,
    line: &WarpLine,
    glide: Option<(SourceFade, f64)>,
    silent: usize,
    k: usize,
    fade: Option<(usize, (usize, f64, f64))>,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let end = s1 - s0;
    let mut xs = [0.0; SEGMENT + 1];
    let (l0, l1) = line.logs;
    for (i, x) in xs.iter_mut().enumerate().take(end + 1) {
        let up = warp::line_levels(line.mode, line.p0 + line.dp * i as f64);
        let log = l0 + (l1 - l0) * (i as f64 / end as f64);
        *x = level_x(warp_x(line.offset + 3.0 * log, up, line.top));
        if let Some((glide, t0)) = glide {
            *x = glide.x_at(t0 + i as f64, *x);
        }
    }
    (xs[0], xs[end]) = line.ends;
    let xs = &xs[..=end];
    // (the samples of the segment that fade)
    let faded = fade.map_or(0, |(until, _)| until - s0);
    let mut a = 0;
    while a < end {
        let (b, level, w0, w1) = level_cut(xs, a, end);
        let dw = (w1 - w0) / (b - a) as f64;
        // (a run from the end of the fade on starts on the line of its own)
        let mut at = a;
        while at < b {
            let fading = at < faded;
            let to = if fading { b.min(faded) } else { b };
            // (the weights of a whole run are its own: the bits of a segment that fades nowhere)
            let v0 = if at == a { w0 } else { w0 + dw * (at - a) as f64 };
            let v1 = if to == b { w1 } else { w0 + dw * (to - a) as f64 };
            let full = v0 == 1.0 && v1 == 1.0;
            if (level as usize + full as usize) < silent {
                let level = level as usize;
                match fade {
                    Some((_, (from, m, dm))) if fading => {
                        let span = (from, m + dm * at as f64, dm);
                        render_fade_warped(levels, level, v0, dw, k, span, phases, g, out, s0 + at, s0 + to);
                    }
                    _ => render_span_warped(levels, level, v0, dw, k, phases, g, out, s0 + at, s0 + to),
                }
            }
            at = to;
        }
        a = b;
    }
}

// a segment s0..s1 of a bend of a < 0 (warp.rs, `local_phases`): frame k of two levels, lo and hi, each sample at
// its share of hi, the frame it fades from too until `fade` ends (one level if they are one); the phase after it
// (not inlined: a call of such voices only)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_local_warped(
    levels: &Levels,
    line: &warp::LocalLine,
    k: usize,
    fade: Option<(usize, (usize, f64, f64))>,
    (p0, dp, ph, inc, d_inc): (f64, f64, f64, f64, f64),
    phases: &mut [u32],
    seconds: &mut [f32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    // (warp_phases and local_phases step it as fixed_end does)
    if g == 0.0 {
        return fixed_end(ph, inc, d_inc, s0, s1);
    }
    let local = warp::local_levels(line);
    let (lo, hi) = (local.lo as usize, local.hi as usize);
    let end = if lo == hi {
        warp::warp_phases(true, p0, dp, ph, inc, d_inc, phases, s0, s1)
    } else {
        warp::local_phases(p0, dp, &local, ph, inc, d_inc, phases, seconds, s0, s1)
    };
    read_local::<false>(levels, (lo, hi), k, fade, phases, seconds, g, out, s0, s1);
    end
}

// a segment s0..s1 of a voice under PD (warp.rs, `pd_phases`; m of each sample in taps[s0..]), read as a bend of
// a < 0 reads its levels: the phase after it and y of its last sample (not inlined: a call of such voices only; a
// function of its own: the bend keeps render_local_warped as it was)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_pd_warped(
    levels: &Levels,
    line: &warp::PdLine,
    taps: &[f32],
    k: usize,
    fade: Option<(usize, (usize, f64, f64))>,
    (ph, inc, d_inc): (f64, f64, f64),
    phases: &mut [u32],
    seconds: &mut [f32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> (f64, f32) {
    // (pd_phases steps it as fixed_end does)
    if g == 0.0 {
        return (fixed_end(ph, inc, d_inc, s0, s1), f32::NAN);
    }
    let (end, lo, hi, y) = warp::pd_phases(line, ph, inc, d_inc, taps, phases, seconds, s0, s1);
    read_local::<true>(levels, (lo, hi), k, fade, phases, seconds, g, out, s0, s1);
    (end, y)
}

// render21_shared_warped of PD: a call (NO_INLINE of scripts/wasm.mjs too; inlined into render_pd_warped, a voice at a
// deep knob was 3 % slower)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render21_shared_pd(
    t: &[f32],
    o1: usize,
    len1: f64,
    o2: usize,
    len2: f64,
    phases: &[u32],
    seconds: &[f32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    render21_shared_warped(t, o1, len1, o2, len2, phases, seconds, g, out, s0, s1);
}

// the read of a segment of render_local_warped and render_pd_warped (PD): frame k of the levels lo and hi at the phases
// and the shares of hi of its samples, the frame it fades from too until `fade` ends (one level if they are one)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn read_local<const PD: bool>(
    levels: &Levels,
    (lo, hi): (usize, usize),
    k: usize,
    fade: Option<(usize, (usize, f64, f64))>,
    phases: &[u32],
    seconds: &[f32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let data = &levels.data;
    let (len1, len2) = (levels.lengths[lo] as f64, levels.lengths[hi] as f64);
    let at1 = |frame: usize| frame_start(levels, lo, frame);
    let at2 = |frame: usize| frame_start(levels, hi, frame);
    let mut sample = s0;
    if let Some((until, (from, m, dm))) = fade {
        sample = until;
        if lo == hi {
            render21_same_warped(data, at1(from), len1, at1(k), m, dm, phases, g, out, s0, sample);
        } else {
            let offsets = [at1(from), at1(k), at2(from), at2(k)];
            render22_warped(
                data,
                offsets,
                len1,
                len2,
                (m, dm),
                (0.0, 0.0),
                Some(seconds),
                phases,
                g,
                out,
                s0,
                sample,
            );
        }
    }
    if sample < s1 {
        if lo == hi {
            render11_warped(data, at1(k), len1, phases, g, out, sample, s1);
        } else {
            let read = if PD {
                render21_shared_pd
            } else {
                render21_shared_warped
            };
            read(
                data,
                at1(k),
                len1,
                at2(k),
                len2,
                phases,
                seconds,
                g,
                out,
                sample,
                s1,
            );
        }
    }
}

// render_fade of a warped voice (not inlined: a call of the voices that fade only)
#[inline(never)]
fn render_fade_warped(
    levels: &Levels,
    level: usize,
    w: f64,
    dw: f64,
    k: usize,
    (from, m, dm): (usize, f64, f64),
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s: usize,
    e: usize,
) {
    let data = &levels.data;
    if let Some(level1) = span_level(level, w, dw) {
        let len1 = levels.lengths[level1] as f64;
        let at1 = |frame: usize| frame_start(levels, level1, frame);
        return render21_same_warped(data, at1(from), len1, at1(k), m, dm, phases, g, out, s, e);
    }
    let (len1, len2) = (levels.lengths[level] as f64, levels.lengths[level + 1] as f64);
    let at1 = |frame: usize| frame_start(levels, level, frame);
    let at2 = |frame: usize| frame_start(levels, level + 1, frame);
    let offsets = [at1(from), at1(k), at2(from), at2(k)];
    render22_warped(
        data,
        offsets,
        len1,
        len2,
        (m, dm),
        (w, dw),
        None,
        phases,
        g,
        out,
        s,
        e,
    );
}

// the channels a render of an oscillator adds into: the bus of the voice, or those of the oscillator (a: its
// version, b: the version a crossfade goes to; the side a still pan at its end leaves silent, 0 left, 1 right: its
// voices at a gain of 0, they add nothing); Panned: the side voices into the bus × the gains of their side (the left,
// the right of a still pan), the centre ones into a_center (pan_centre puts it into both sides)
#[derive(Clone, Copy)]
enum Channels {
    Voice,
    A(Option<usize>),
    B(Option<usize>),
    Panned(f64, f64),
    // PD: each voice into its tap (scratch.taps) of the version (render_osc of Pd::Taps), at a gain of 1
    Tap(usize),
}

// (TAPS of the helpers below: they may be the taps; an instance of render_voices_warped that never renders into them
// has none of their arms)
impl Channels {
    // the version rendered into them: 0 the one the voices play, 1 the one a crossfade goes to (Osc.frame_fades)
    fn version<const TAPS: bool>(self) -> usize {
        match self {
            Channels::B(_) => 1,
            Channels::Tap(version) if TAPS => version,
            _ => 0,
        }
    }

    // the gain g of a voice of `channel` in them: × the gain of its side while panned, 0 on a silent side (its mid
    // channel too), g as it is otherwise (1 into a tap)
    #[inline(always)]
    fn gain<const TAPS: bool>(self, g: f64, channel: usize) -> f64 {
        match (self, channel) {
            (Channels::Tap(_), _) if TAPS => 1.0,
            (Channels::Panned(gl, _), 0) => g * gl,
            (Channels::Panned(_, gr), 1) => g * gr,
            (Channels::A(Some(side)) | Channels::B(Some(side)), _)
                if channel == side || channel == side + 3 =>
            {
                0.0
            }
            _ => g,
        }
    }
}

// channel 0 left, 1 right, 2 center of the channels (3 mid left, 4 mid right: of the oscillator only, while its
// blend moves; of the taps the voice), `fading`, the phases of a warped voice (warp_phases) and the shares of the
// level its samples read (local_phases), the work of Quantize; inlined: the buffers a caller leaves are none of its
// work (the taps an arm of its match: checked before it, every voice of no PD paid 1 to 2 % for them; none without
// TAPS: in the loop of the warped voices they cost Sync 2 %)
#[inline(always)]
#[allow(clippy::type_complexity)]
fn channel_of<const TAPS: bool>(
    s: &mut Scratch,
    channels: Channels,
    channel: usize,
) -> (&mut [f32], &mut [f32], &mut [u32], &mut [f32], &mut Steps) {
    let Scratch {
        bus: Bus { left, right, center },
        a_left,
        a_right,
        a_center,
        b_left,
        b_right,
        b_center,
        a_mid_left,
        a_mid_right,
        b_mid_left,
        b_mid_right,
        fading,
        phases,
        shares,
        steps,
        taps,
        tap_stride,
        ..
    } = s;
    let out: &mut [f32] = match (channels, channel) {
        (Channels::Voice | Channels::Panned(..), 0) => left,
        (Channels::Voice | Channels::Panned(..), 1) => right,
        (Channels::Voice, _) => center,
        (Channels::Panned(..), _) => a_center,
        (Channels::A(_), 0) => a_left,
        (Channels::A(_), 1) => a_right,
        (Channels::A(_), 3) => a_mid_left,
        (Channels::A(_), 4) => a_mid_right,
        (Channels::A(_), _) => a_center,
        (Channels::B(_), 0) => b_left,
        (Channels::B(_), 1) => b_right,
        (Channels::B(_), 3) => b_mid_left,
        (Channels::B(_), 4) => b_mid_right,
        (Channels::B(_), _) => b_center,
        (Channels::Tap(version), _) if TAPS => &mut taps[(version * MAX_UNISON + channel) * *tap_stride..],
        (Channels::Tap(_), _) => b_center,
    };
    (out, fading, phases, shares, steps)
}

// channel_of of a voice under PD (its channels are never the taps: of the carrier, mix_taps) and the taps it reads
#[inline(always)]
#[allow(clippy::type_complexity)]
fn channel_and_taps(
    s: &mut Scratch,
    channels: Channels,
    channel: usize,
) -> (&mut [f32], &mut [f32], &mut [u32], &mut [f32], &mut Steps, &[f32]) {
    let Scratch {
        bus: Bus { left, right, center },
        a_left,
        a_right,
        a_center,
        b_left,
        b_right,
        b_center,
        a_mid_left,
        a_mid_right,
        b_mid_left,
        b_mid_right,
        fading,
        phases,
        shares,
        steps,
        taps,
        ..
    } = s;
    let out = match (channels, channel) {
        (Channels::Voice | Channels::Panned(..), 0) => left,
        (Channels::Voice | Channels::Panned(..), 1) => right,
        (Channels::Voice, _) => center,
        (Channels::Panned(..), _) => a_center,
        (Channels::A(_), 0) => a_left,
        (Channels::A(_), 1) => a_right,
        (Channels::A(_), 3) => a_mid_left,
        (Channels::A(_), 4) => a_mid_right,
        (Channels::A(_), _) => a_center,
        (Channels::B(_), 0) => b_left,
        (Channels::B(_), 1) => b_right,
        (Channels::B(_), 3) => b_mid_left,
        (Channels::B(_), 4) => b_mid_right,
        (Channels::B(_) | Channels::Tap(_), _) => b_center,
    };
    (out, fading, phases, shares, steps, taps)
}

// whether the voices of an oscillator may play their mix tables in a block: not at all; the pitch, the position and
// the version of the last block (steady: the mixes of that pitch); the same of a bend of a < 0 at a still knob (its
// warped mixes, each of its key alone: build_warped_mix); another pitch or one that moves over a constant position
// and the same version (the mixes whose reach holds it; `build`: one is built for a pitch that moves)
#[derive(Clone, Copy, PartialEq)]
enum Mixing {
    Off,
    Steady,
    Warped,
    Reach { build: bool },
}

// what the loops of the voices of an oscillator over a block read of it and of its table (render_voices): the x of
// a pitch as offset + 3·log2 of it, the silent level and the top one that sounds, the frames and the position spread
// as q, the middle voice of an odd count (-1: an even one) and whether the middle two of an even one are apart
struct OscBlock {
    offset: f64,
    silent: usize,
    top: f64,
    frames_q: f64,
    spread_q: f64,
    middle: i64,
    mid_pair: bool,
    voices: usize,
    points_length: usize,
    // its voices into the taps (Channels::Tap: the channel of a voice is its index)
    taps: bool,
}

impl OscBlock {
    // the frame of voice v at a point (q: the position there)
    #[inline(always)]
    fn frame_at(&self, v: usize, q: f64) -> usize {
        let q = min(self.frames_q, max(0.0, q + self.spread_q * SPREAD_OFFSETS[v]));
        min(self.frames_q - 1.0, max(0.0, ceil(q) - 1.0)) as usize
    }

    // the channel of voice v: the middle voice of an odd count plays in both channels, the others take turns around
    // it from the lowest on the right (dsp/measurements/unison.json: the stacks of an even count move one side); a
    // blend that moves: the middle two of an even count in the mid channels, 3 left and 4 right, apart from the
    // others (the middle one of an odd count is apart in the centre channel)
    #[inline(always)]
    fn channel<const TAPS: bool>(&self, v: usize) -> usize {
        if TAPS && self.taps {
            v
        } else {
            voice_channel(v, self.middle, self.mid_pair, self.voices)
        }
    }

    // the x of a pitch moved up by `up` levels of the warp (warp_x)
    #[inline(always)]
    fn raw(&self, x: f64, up: f64) -> f64 {
        warp_x(x, up, self.top)
    }

    // the pitch of voice v at point p, as the x of the levels it reads
    #[inline(always)]
    fn pitch(&self, osc: &Osc, v: usize, p: usize) -> f64 {
        level_x(self.offset + 3.0 * osc.logs[v * self.points_length + p])
    }

    // the same, the warp moving it up by `up` (0: the same bits as `pitch`)
    #[inline(always)]
    fn pitch_warped(&self, osc: &Osc, v: usize, p: usize, up: f64) -> f64 {
        level_x(self.raw(self.offset + 3.0 * osc.logs[v * self.points_length + p], up))
    }

    // the level and the weights of a segment a voice reads at x0..x1 (None: above the fundamental's nyquist, silent)
    #[inline(always)]
    fn segment(&self, x0: f64, x1: f64, length: f64) -> Option<(usize, f64, f64)> {
        let (level_f, w0, w1) = level_weights(x0, x1);
        if (level_f + (if w0 == 1.0 && w1 == 1.0 { 1.0 } else { 0.0 })) >= self.silent as f64 {
            return None;
        }
        Some((level_f as usize, w0, (w1 - w0) / length))
    }
}

// the middle voice of `voices` (of an odd count; -1 of an even one: none)
#[inline(always)]
fn middle_of(voices: usize) -> i64 {
    if voices % 2 == 1 {
        ((voices - 1) / 2) as i64
    } else {
        -1
    }
}

// the channel of voice v of `voices` (OscBlock::channel; `middle` the middle one of an odd count, -1 of an even one)
#[inline(always)]
fn voice_channel(v: usize, middle: i64, mid_pair: bool, voices: usize) -> usize {
    let side = if middle >= 0 && v as i64 > middle {
        v - 1
    } else {
        v
    };
    let channel = if v as i64 == middle {
        2
    } else if side % 2 == 0 {
        1
    } else {
        0
    };
    if mid_pair && pair_of_voice(v, voices) == 0 {
        channel + 3
    } else {
        channel
    }
}

// a voice that fades in over a..b (fade_left: its samples to go): what it rendered into `fading` added to its channel,
// linear from 0 at the first sample of the fade; the samples it has left after b
#[inline(always)]
fn fade_in<const TAPS: bool>(
    ctx: &Ctx,
    s: &mut Scratch,
    channels: Channels,
    channel: usize,
    fade_left: i32,
    a: usize,
    b: usize,
) -> i32 {
    let mut remaining = fade_left;
    let (channel_out, fading, ..) = channel_of::<TAPS>(s, channels, channel);
    for i in a..b {
        let gain = if remaining > 0 {
            1.0 - remaining as f64 / ctx.fade_length as f64
        } else {
            1.0
        };
        channel_out[i] = (channel_out[i] as f64 + fading[i] as f64 * gain) as f32;
        if remaining > 0 {
            remaining -= 1;
        }
    }
    remaining
}

// the voices of an oscillator over a..b of the block from one version of its table, × g added to the channels;
// settled: the voices stay on their frames, none fades (render_osc); first: its first block (a voice takes the
// table it reads at once: it read nothing before); counted: its samples count; mode: its warp (the knob at each
// point in scratch.warp_knobs; mixing is Off unless the levels it moves the pitch by stay, Warped for a still bend
// of a < 0). A warp that moves a phase in the block renders its voices in render_voices_warped; the others in the
// loop of no warp, as without one
fn render_voices(
    ctx: &Ctx,
    osc: &mut Osc,
    entry: EntryRef,
    mode: u32,
    position: &[f32],
    constant_position: bool,
    settled: bool,
    first: bool,
    count: usize,
    a: usize,
    b: usize,
    channels: Channels,
    g: f64,
    mixing: Mixing,
    counted: bool,
    split: bool,
    store: &Store,
    shared: &mut Shared,
) {
    let levels = store.levels(entry);
    let silent = levels.lengths.len() - 1;
    let n = levels.frames as usize;
    let points_length = ctx.points_length;
    let (voices, slot) = (osc.voices, channels.version::<true>());
    // the position as q = its share × the frames at each point: frame ceil(q) - 1 plays, within the table (q in
    // (k, k + 1] is frame k); the position spread (-1..1) moves voice v by its SPREAD_OFFSETS × the spread, within
    // the table. A voice plays one frame, two only while it fades from one into another (FrameFade). (The offset and
    // the top level once the table sounds)
    let frames_q = n as f64;
    let middle = middle_of(voices);
    let mut layout = OscBlock {
        offset: 0.0,
        silent,
        top: 0.0,
        frames_q,
        spread_q: osc.position_spread * frames_q,
        middle,
        mid_pair: split && middle < 0,
        voices,
        points_length,
        taps: matches!(channels, Channels::Tap(_)),
    };
    let t = ctx.block_frame + a as f64;
    // the frame of each voice at point 0 and whether a fade holds a change to it back (a still position: the frame
    // at every point, the change comes at the first point after the fade)
    let mut targets = [0; MAX_UNISON];
    let mut held_back = [false; MAX_UNISON];
    if !settled {
        let Scratch {
            points, positions, ..
        } = &mut shared.scratch;
        // the points the frames are decided at: those of the segments (a still position: point 0)
        let decided_points = if constant_position { 1 } else { count - 1 };
        for p in 0..decided_points {
            let value = if position.len() > 1 {
                position[points[p] as usize]
            } else {
                position[0]
            };
            positions[p] = min(1.0, max(0.0, value as f64)) * frames_q;
        }
        // the frames at point 0 (of a silent table too: a version after it starts from them)
        let (q, end) = (positions[0], ctx.block_frame + b as f64);
        // (the frames of the version the voices play: those of a crossfade to the next one never settle)
        let mut still = constant_position && slot == 0;
        for v in 0..voices {
            let frame = layout.frame_at(v, q);
            let fade = &mut osc.frame_fades[slot][v];
            fade.at_point(frame, t, osc.incs[v * points_length], ctx.frame_fade_limit);
            targets[v] = frame;
            held_back[v] = fade.frame != frame as i32;
            still &= !held_back[v] && !fade.fading(end);
        }
        osc.frames_settled = still;
    }
    let sync_keeps = mode == warp::SYNC && sync_keeps(osc, slot, store);
    if levels.harmonics[0] == 0 {
        // a silent table: only the phases and the fades go on (Sync: its slaves restarted as at a note, no step of its
        // ratio into the next block: a version that sounds after it reads the map of its knob, not a ratio or a drift
        // of before the silence)
        if sync_keeps {
            osc.restart_sync();
        }
        for v in 0..voices {
            let mut phase = osc.phases[v] + osc.incs[v * points_length] * (b - a) as f64;
            phase -= floor(phase);
            osc.phases[v] = phase;
            osc.fades[v] = 0.max(osc.fades[v] - (b - a) as i32);
        }
        return;
    }
    // x = 1 + 3·log2(base · f / nyquist) = offset + 3·log2(f)
    let offset = 1.0 + 3.0 * (log2(level_base(levels.harmonics[0])) - ctx.log2_nyquist);
    layout.offset = offset;
    // (Sync: its levels those of k·f, past the top one that sounds into the silent one: no top)
    layout.top = if mode == warp::SYNC {
        f64::INFINITY
    } else {
        (silent - 1) as f64
    };
    let layout = &layout;
    // the warp: the param of its map at each point and the levels it moves the pitch up by (warp::wrap_levels), of a
    // bend the most levels its slope moves a sample by (warp::local_most: once a point, not once a voice and
    // segment); none (`warped` false) while it leaves every phase as it is over the block: the loop of no warp, its
    // bits
    let bend = warp::bends(mode);
    let warped = mode != warp::OFF && {
        let Scratch {
            warp_knobs,
            warp_params,
            warp_levels,
            warp_most,
            warp_depths,
            ..
        } = &mut shared.scratch;
        let mut moves = false;
        for p in 0..count {
            // (PD: its depth through its own one-pole)
            let param = if mode == warp::PD_OSC {
                warp_depths[p]
            } else {
                warp::line_param(mode, warp_knobs[p])
            };
            warp_params[p] = param;
            // (a bend reads its levels sample by sample: warp::local; none at a >= 0)
            warp_levels[p] = if bend { 0.0 } else { warp::line_levels(mode, param) };
            warp_most[p] = if bend { warp::local_most(param) } else { 0.0 };
            moves |= !warp::neutral(mode, param);
        }
        moves
    };
    // Sync: the ratio of the sample before the block, the one of its last sample for the next block (a line between
    // the points: k at the last sample of the last segment), and a map also at k = 1 while a slave drifts or k steps
    // into the block (warp::SyncLine::drifts; first: its ratio kept whether the map moves or not)
    let sync_before = osc.sync_k;
    let warped = (mode == warp::SYNC && sync_block(osc, &shared.scratch, count, sync_keeps)) || warped;
    // (the levels of the warp at point p: none without one)
    let levels_at = |shared: &Shared, p: usize| {
        if warped {
            shared.scratch.warp_levels[p]
        } else {
            0.0
        }
    };
    // (the levels of the warp over the block when mixing: Off while they move)
    let still_levels = levels_at(shared, 0);
    // the voices that play one table over the block (a mix, or the frame of a level alone: a key of w 0, no build),
    // decided first, in their order (the budget and the counters as the TS decides them voice by voice), so two
    // neighbours that both play theirs render in one loop (render11_pair). A voice keeps its mix while it reads a
    // level alone. A steady block (one segment): its level alone, or the mix of its pitch, the one it keeps (a pitch
    // that came back) or built now if the budget allows, else the table whose reach holds it until it is built (a
    // bend held still under a chord: the budget builds a few a block). Another pitch: the table whose reach holds the
    // pitch of the voice at every point: the one it reads, the mix it keeps (MIX_REACH), or for a pitch that moves a
    // level alone within half a level (LEVEL_REACH: the next one from the middle of a crossfade on); one that
    // crosses the middle of a crossfade builds a mix at the middle of the band it holds (PitchBand) once it has held
    // it as long as the build costs played directly (MIX_PAYBACK) and is as far from leaving the reach at the speed
    // it moved over the band, else it plays directly. A voice glides from the levels it read to those of the table it
    // plays now, or of its pitch (SourceFade), played directly, its table after it
    let t1 = ctx.block_frame + b as f64;
    let mut on_mix = [false; MAX_UNISON];
    if mixing != Mixing::Off {
        for v in 0..voices {
            // (a voice that fades plays both frames directly; none does in a settled block)
            if !settled && osc.frame_fades[slot][v].fading(t) {
                continue;
            }
            let frame = osc.frame_fades[slot][v].frame;
            if mixing == Mixing::Warped {
                on_mix[v] = warped_source(
                    ctx,
                    osc,
                    v,
                    levels,
                    mode,
                    frame,
                    offset,
                    store.serial(entry),
                    shared,
                );
                continue;
            }
            if mixing == Mixing::Steady {
                // (one pitch over the block)
                let length = (shared.scratch.points[1] - shared.scratch.points[0]) as f64;
                let x = layout.pitch_warped(osc, v, 0, still_levels);
                let Some((level, w0, _)) = layout.segment(x, x, length) else {
                    continue;
                };
                let key = MixKey { frame, level, w: w0 };
                if w0 == 0.0 {
                    if osc.mix_keys[v] != key {
                        osc.mix_keys[v] = key;
                    }
                    on_mix[v] = true;
                    continue;
                }
                if kept(osc, v) != Some(key)
                    && shared.take_build(ctx.block_frame, build_cost(levels, level, w0))
                {
                    build_mix(osc, v, levels, level, w0, frame as usize, shared);
                }
                // the mix of its pitch (kept, or built now), else the table it reads or the mix it keeps while its
                // reach holds the pitch
                if kept(osc, v) == Some(key) {
                    osc.mix_keys[v] = key;
                } else if !(has_source(osc, v) && osc.mix_keys[v].holds(frame, x, x, MIX_REACH)) {
                    if let Some(mix) = kept(osc, v).filter(|mix| mix.holds(frame, x, x, MIX_REACH)) {
                        osc.mix_keys[v] = mix;
                    }
                }
                on_mix[v] = has_source(osc, v)
                    && (osc.mix_keys[v] == key || osc.mix_keys[v].holds(frame, x, x, MIX_REACH));
                continue;
            }
            // the pitch of the voice over the block (x of `segment`), none above the nyquist of its fundamental (a
            // segment sounds while the lower of its ends is below the silent level: `segment` is None there)
            let xs = &osc.logs[v * points_length..v * points_length + count];
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            let mut sounds = true;
            let mut before = f64::NEG_INFINITY;
            for log in xs {
                let x = layout.raw(offset + 3.0 * log, still_levels);
                low = min(low, x);
                high = max(high, x);
                sounds &= min(before, x) < silent as f64;
                before = x;
            }
            if !sounds {
                continue;
            }
            // the pitch a table holds over the block, and as far on as the pitch rises in a glide from it to the
            // levels of the pitch: one leaving it is done gliding before the pitch passes where its richest level
            // reaches the nyquist (the rise of the pitch itself: over the flat of a level its x stands still, over the
            // crossfade it moves 1 / LEVEL_BAND times as fast)
            let rise = (high - layout.raw(offset + 3.0 * xs[0], still_levels)) / (b - a) as f64;
            let ahead = level_x(high + rise * fade_length(osc.incs[v * points_length], ctx.frame_fade_limit));
            // the band of pitches it held as x / LEVEL_BAND: as fast as the levels move over a crossfade, and over the
            // flat of a level as fast as they will over the crossfade it comes to (they stand still there)
            let band = &mut osc.bands[v];
            band.extend(low / LEVEL_BAND, high / LEVEL_BAND, t, t1);
            let band = *band;
            let low = level_x(low);
            let reads = osc.mix_keys[v];
            if has_source(osc, v) && reads.holds(frame, low, ahead, reads.moving_reach()) {
                on_mix[v] = true;
                continue;
            }
            // the mix it keeps (a pitch that came back), no build
            if let Some(mix) = kept(osc, v).filter(|mix| mix.holds(frame, low, ahead, MIX_REACH)) {
                osc.mix_keys[v] = mix;
                on_mix[v] = true;
                continue;
            }
            // a level alone, no build: a pitch that moves within half a level of one, a still one on its flat (it
            // builds its own mix in the next block: one read until then would glide into it)
            let moving = mixing == (Mixing::Reach { build: true });
            let level = if moving {
                MixKey::level_at(frame, low, ahead, silent, LEVEL_REACH)
            } else {
                MixKey::level_at(frame, low, ahead, silent, MIX_REACH)
                    .filter(|key| low == ahead && ahead == key.level as f64)
            };
            if let Some(key) = level {
                osc.mix_keys[v] = key;
                on_mix[v] = true;
                continue;
            }
            if !moving {
                continue;
            }
            // the samples it held the band, its width; a glide as fast leaves the reach of the middle after
            // (MIX_REACH - width / 2) × held / width. (Its level not below the one of the top of the band: the reach
            // of a level ends at the next)
            let (held, width) = (t1 - band.since, band.high - band.low);
            let middle = level_x(LEVEL_BAND * (band.low + band.high) / 2.0);
            let key = MixKey::at(
                frame,
                max(0.0, max(middle, floor(level_x(LEVEL_BAND * band.high)))),
            );
            let cost = build_cost(levels, key.level, key.w);
            let payback = MIX_PAYBACK * cost;
            if key.w > 0.0
                && key.level + 1 < silent
                && key.holds(frame, low, ahead, MIX_REACH)
                && held >= payback
                && (MIX_REACH - width / 2.0) * held >= payback * width
                && shared.take_build(ctx.block_frame, cost)
            {
                build_mix(osc, v, levels, key.level, key.w, frame as usize, shared);
                on_mix[v] = osc.mixes[v].is_some();
            }
        }
    }
    // (the version a crossfade goes to plays directly at the pitch)
    if slot == 0 {
        for v in 0..voices {
            // (a warped mix is of its pitch: the levels of before, from or to it at once)
            let to = (on_mix[v] && osc.mix_keys[v].w != WARPED).then(|| osc.mix_keys[v].x());
            if first {
                osc.sources[v] = SourceFade {
                    to,
                    ..SourceFade::NONE
                };
            } else if to != osc.sources[v].to {
                let x = layout.pitch_warped(osc, v, 0, still_levels);
                // (the x of its levels a sample over the block: 0 over the flat of a level)
                let last = layout.pitch_warped(osc, v, count - 1, levels_at(shared, count - 1));
                let speed = (last - x).abs() / (b - a) as f64;
                osc.sources[v].at_block(to, x, speed, t, osc.incs[v * points_length], ctx.frame_fade_limit);
            }
        }
    }
    if warped && mode == warp::PD_OSC {
        let decided = (&targets, &held_back);
        render_voices_pd(
            ctx,
            osc,
            layout,
            levels,
            decided,
            constant_position,
            count,
            a,
            b,
            channels,
            g,
            counted,
            shared,
        );
        return;
    }
    if warped {
        let decided = (&targets, &held_back, &on_mix);
        let sync = (mode, sync_before, sync_keeps);
        // (the instance of its kind: the taps of PD, Sync, the other modes)
        if layout.taps {
            render_voices_warped::<false, true>(
                ctx,
                osc,
                layout,
                levels,
                sync,
                decided,
                constant_position,
                first,
                count,
                a,
                b,
                channels,
                g,
                counted,
                shared,
            );
        } else if mode == warp::SYNC {
            render_voices_warped::<true, false>(
                ctx,
                osc,
                layout,
                levels,
                sync,
                decided,
                constant_position,
                first,
                count,
                a,
                b,
                channels,
                g,
                counted,
                shared,
            );
        } else {
            render_voices_warped::<false, false>(
                ctx,
                osc,
                layout,
                levels,
                sync,
                decided,
                constant_position,
                first,
                count,
                a,
                b,
                channels,
                g,
                counted,
                shared,
            );
        }
        return;
    }
    let mut v = 0;
    while v < voices {
        let fade_left = osc.fades[v];
        let channel = layout.channel::<true>(v);
        let g = channels.gain::<true>(g * osc.gains[v], channel);
        // (a gain of 0: its loops step its phase alone, nothing goes into `fading`)
        if fade_left > 0 && g != 0.0 {
            shared.scratch.fading[a..b].fill(0.0);
        }
        let mut ph = osc.phases[v];
        // (Sync: the phase the last segment starts from)
        let mut last_start = ph;
        // the end of the glide of its levels (none in the version a crossfade goes to)
        let glide_end = if slot == 0 { osc.sources[v].end } else { 0.0 };
        for p in 0..count - 1 {
            last_start = ph;
            let s0 = shared.scratch.points[p] as usize;
            let s1 = shared.scratch.points[p + 1] as usize;
            let index = v * points_length + p;
            let inc0 = osc.incs[index];
            let t0 = ctx.block_frame + s0 as f64;
            if p > 0 && (!constant_position || held_back[v]) {
                let frame = if constant_position {
                    targets[v]
                } else {
                    layout.frame_at(v, shared.scratch.positions[p])
                };
                osc.frame_fades[slot][v].at_point(frame, t0, inc0, ctx.frame_fade_limit);
            }
            let length = (s1 - s0) as f64;
            let d_inc = (osc.incs[index + 1] - inc0) / length;
            let gliding = t0 < glide_end;
            if on_mix[v] && !gliding {
                // its table (decided for the block: a voice on one sounds in every segment), the step of the phase
                // as directly
                let (table, o, len) = source(osc, levels, v);
                let (channel_out, fading, ..) = channel_of::<true>(&mut shared.scratch, channels, channel);
                let out = if fade_left > 0 { fading } else { channel_out };
                ph = render11(table, o, len, ph, inc0, d_inc, g, out, s0, s1);
                if cfg!(feature = "perf") && counted {
                    shared.counts[MIX_SAMPLES] += length;
                }
                continue;
            }
            // the levels of its pitch, or of the glide from or to a table while it goes on
            let (x0, x1) = (layout.pitch(osc, v, p), layout.pitch(osc, v, p + 1));
            let (x0, x1) = if gliding {
                osc.sources[v].segment_x(t0, ctx.block_frame + s1 as f64, x0, x1)
            } else {
                (x0, x1)
            };
            let Some((level, w0, dw)) = layout.segment(x0, x1, length) else {
                // above the fundamental's nyquist: silent, the phase goes on
                ph = advance(ph, inc0, d_inc, length);
                continue;
            };
            let k = osc.frame_fades[slot][v].frame as usize;
            if cfg!(feature = "perf") && counted {
                shared.counts[DIRECT_SAMPLES] += length;
            }
            let fade = osc.frame_fades[slot][v];
            let (channel_out, fading, ..) = channel_of::<true>(&mut shared.scratch, channels, channel);
            let out = if fade_left > 0 { fading } else { channel_out };
            // the frame of the voice, both while it fades into it (a fade starts only at a point): split where the
            // fade ends
            let mut sample = s0;
            if let Some(span) = fade.span(t0) {
                sample = (s0 + fade.left(t0)).min(s1);
                ph = render_fade(
                    levels, level, w0, dw, k, span, ph, inc0, d_inc, g, out, s0, sample,
                );
            }
            if sample < s1 {
                let offset = (sample - s0) as f64;
                ph = render_span(
                    levels,
                    level,
                    w0 + dw * offset,
                    dw,
                    k,
                    ph,
                    inc0 + d_inc * offset,
                    d_inc,
                    g,
                    out,
                    sample,
                    s1,
                );
            }
        }
        osc.phases[v] = ph;
        // (Sync at k = 1, no slave drifting: the phase of its last sample, for a step of k into the next block)
        if sync_keeps {
            let (index, p) = (v * points_length + count - 2, count - 2);
            osc.sync_lasts[v] = last_lane(osc, &shared.scratch.points, index, p, last_start);
        }
        if fade_left > 0 {
            osc.fades[v] = if g == 0.0 {
                0.max(fade_left - (b - a) as i32)
            } else {
                fade_in::<true>(ctx, &mut shared.scratch, channels, channel, fade_left, a, b)
            };
        }
        v += 1;
    }
}

// a segment s0..s1 of a voice under Quantize (warp.rs): the phases of its samples and of EXT either side through the
// map; where no step jumps between two of them `read` into out from the phases of the samples s0 on, as the other
// maps read; else into the values of `steps` at s0 - EXT..s1 + EXT, smoothed into out (warp::smooth_steps; a still
// share of few edges a sample in windows around them, warp::smooth_windows: the same bits).
// `read(into, phases, from, to, first)` reads the samples s0 + from..s0 + to (from s0 - EXT) into `into`, sample s0
// at `first` of it and of `phases`, by the lines of its weights from s0 (the reads of s0..s1 those of a segment with
// no jump: the bits of a sample with none within two of it); `onset`: the first segment of a note (none sounded
// before it: warp::quantize_phases); the phase after the segment (inlined into the two calls below)
#[inline(always)]
fn render_quantized(
    (p0, dp, ph, inc, d_inc): (f64, f64, f64, f64, f64),
    onset: bool,
    (phases, ys, steps): (&mut [u32], &mut [f32], &mut Steps),
    out: &mut [f32],
    s0: usize,
    s1: usize,
    mut read: impl FnMut(&mut [f32], &[u32], isize, isize, usize),
) -> f64 {
    let (length, ext) = ((s1 - s0) as isize, warp::EXT as isize);
    if warp::quantize_phases(p0, dp, ph, inc, d_inc, onset, phases, ys, s0, s1) {
        let Steps { values, jumps } = steps;
        values[s0..s1 + 2 * warp::EXT].fill(0.0);
        read(values, phases, -ext, length + ext, s0 + warp::EXT);
        if warp::few_edges(p0, dp, inc) {
            warp::smooth_windows((p0, inc, d_inc), (values, ys, jumps), out, s0, s1);
        } else {
            warp::smooth_steps(p0, dp, inc, values, ys, jumps, out, s0, s1);
        }
    } else {
        read(out, &phases[warp::EXT..], 0, length, s0);
    }
    fixed_end(ph, inc, d_inc, s0, s1)
}

// a segment of a voice on its table under Quantize (render_quantized; not inlined: a call of such voices only)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_table_quantized(
    t: &[f32],
    o: usize,
    len: f64,
    warp: (f64, f64, f64, f64, f64),
    onset: bool,
    work: (&mut [u32], &mut [f32], &mut Steps),
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    render_quantized(warp, onset, work, out, s0, s1, |into, phases, from, to, first| {
        let at = |x: isize| (first as isize + x) as usize;
        render11_warped(t, o, len, phases, g, into, at(from), at(to))
    })
}

// a segment of a voice under Quantize read directly: frame k of `level` and the next one at the share w0 (moving by
// dw a sample), the frame it fades from too until the sample `until` of `fade` (render_quantized: the samples before
// s0, those of the segment and those after it in three, each from the lines at s0). The samples either side of it
// (the jumps at its edges) as the segments there play them: the share of the next level held within 0..1 (its line
// goes past it where the levels change at an edge of the segment; a line through the two samples held there), the
// frame of a fade before it begins alone (it begins at a point: a share under 0 before it). Not inlined: a call of
// such voices only
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_levels_quantized(
    levels: &Levels,
    level: usize,
    (w0, dw): (f64, f64),
    k: usize,
    fade: Option<(usize, (usize, f64, f64))>,
    warp: (f64, f64, f64, f64, f64),
    onset: bool,
    work: (&mut [u32], &mut [f32], &mut Steps),
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    let length = (s1 - s0) as isize;
    render_quantized(warp, onset, work, out, s0, s1, |into, phases, from, to, first| {
        let at = |x: isize| (first as isize + x) as usize;
        // (the sample the fade ends at, from s0)
        let faded = fade.map_or(from, |(until, _)| until as isize - s0 as isize);
        for (x0, x1) in [
            (from, to.min(0)),
            (from.max(0), to.min(length)),
            (from.max(length), to),
        ] {
            if x0 >= x1 {
                continue;
            }
            // (the share of the next level at x and its step: the line of the segment, but outside it where that
            // leaves 0..1)
            let line = |x: isize| w0 + dw * x as f64;
            let inside = |w: f64| (0.0..=1.0).contains(&w);
            let held = (x1 <= 0 || x0 >= length) && !(inside(line(x0)) && inside(line(x1 - 1)));
            let unit = |w: f64| min(max(w, 0.0), 1.0);
            let (a, b) = (unit(line(x0)), unit(line(x1 - 1)));
            let step = if !held {
                dw
            } else if x1 - x0 > 1 {
                (b - a) / (x1 - 1 - x0) as f64
            } else {
                0.0
            };
            let w_at = |x: isize| if held { a + step * (x - x0) as f64 } else { line(x) };
            let mid = faded.clamp(x0, x1);
            if let Some((_, (old, m, dm))) = fade.filter(|_| x0 < mid) {
                let begun = (x0..mid).find(|&x| m + dm * x as f64 >= 0.0).unwrap_or(mid);
                if x0 < begun {
                    let w = w_at(x0);
                    render_span_warped(levels, level, w, step, old, phases, g, into, at(x0), at(begun));
                }
                if begun < mid {
                    let span = (old, m + dm * begun as f64, dm);
                    render_fade_warped(
                        levels,
                        level,
                        w_at(begun),
                        step,
                        k,
                        span,
                        phases,
                        g,
                        into,
                        at(begun),
                        at(mid),
                    );
                }
            }
            if mid < x1 {
                let w = w_at(mid);
                render_span_warped(levels, level, w, step, k, phases, g, into, at(mid), at(x1));
            }
        }
    })
}

// render11_mapped of a segment of render_voices_warped by its mode (`param`: a of a bend, the edge of PWM, the ratio
// of Sync). Not inlined (NO_INLINE of scripts/wasm.mjs too): its two calls in the loop of the segments cost a voice
// moved by an LFO, which never takes them, 2 to 3 %
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_table_mapped(
    mode: u32,
    t: &[f32],
    o: usize,
    len: f64,
    param: f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) -> f64 {
    if warp::bends(mode) {
        return render11_mapped::<true>(t, o, len, (param, 0.0), ph, inc, d_inc, g, out, s0, s1);
    }
    // (the lanes of PWM: at its slope and its edge, Sync at its ratio with no edge)
    let map = if mode == warp::SYNC {
        (param, f32::INFINITY)
    } else {
        (1.0 / param, warp::TOP)
    };
    render11_mapped::<false>(t, o, len, map, ph, inc, d_inc, g, out, s0, s1)
}

// a segment of a voice of render_voices_warped whose levels jump (render_cuts_warped): its line, its fade at t0 and
// its glide (`glide`: t0 while it glides); not inlined (NO_INLINE of scripts/wasm.mjs too: a call of such segments
// only, what it takes is worked out here, out of the loop of the segments)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_jumps_warped(
    levels: &Levels,
    osc: &Osc,
    layout: &OscBlock,
    mode: u32,
    (p0, dp): (f64, f64),
    (v, index, t0): (usize, usize, f64),
    ends: (f64, f64),
    glide: Option<f64>,
    k: usize,
    fade: &FrameFade,
    phases: &[u32],
    g: f64,
    out: &mut [f32],
    s0: usize,
    s1: usize,
) {
    let line = WarpLine {
        mode,
        p0,
        dp,
        offset: layout.offset,
        logs: (osc.logs[index], osc.logs[index + 1]),
        top: layout.top,
        ends,
    };
    let fade = fade.span(t0).map(|span| ((s0 + fade.left(t0)).min(s1), span));
    let glide = glide.map(|t0| (osc.sources[v], t0));
    render_cuts_warped(
        levels,
        &line,
        glide,
        layout.silent,
        k,
        fade,
        phases,
        g,
        out,
        s0,
        s1,
    );
}

// the voices of render_voices whose warp moves a phase in the block (the param of its map at each point in
// scratch.warp_params, the levels it moves the pitch up by in scratch.warp_levels): the phases of each segment
// through the map, a bend of a < 0 by its levels sample by sample; Sync with the drift of each slave, from the ratio
// of the sample before the block (`sync_before`, NaN: none; its drift goes on in a segment that reads nothing too;
// kept for the next block unless `sync_keeps` says no);
// `decided`: the frames of the voices at point 0, whether a fade holds a change of one back, whether it plays a table
// over the block; `first`: the first block of the oscillator, its first segment the onset of its voices (Quantize:
// none sounded before it) (not inlined: the loop of the voices of no warp stays as it is without one, this one a call
// of the warped oscillators only; `SYNC`: an instance of Sync, the other modes the one with none of its drifts, which
// cost their segments 2 to 5 % in the loop of all; `TAPS`: the one of the taps of PD, the voices of the other
// oscillator in any mode, Sync by `mode`: the arms of the taps cost the others 1 to 2 %)
#[inline(never)]
fn render_voices_warped<const SYNC: bool, const TAPS: bool>(
    ctx: &Ctx,
    osc: &mut Osc,
    layout: &OscBlock,
    levels: &Levels,
    (mode, sync_before, sync_keeps): (u32, f64, bool),
    (targets, held_back, on_mix): (&[usize; MAX_UNISON], &[bool; MAX_UNISON], &[bool; MAX_UNISON]),
    constant_position: bool,
    first: bool,
    count: usize,
    a: usize,
    b: usize,
    channels: Channels,
    g: f64,
    counted: bool,
    shared: &mut Shared,
) {
    let (voices, slot) = (osc.voices, channels.version::<TAPS>());
    let points_length = layout.points_length;
    // (the instance of Sync has none of the paths of the bends and of Quantize, the other one none of Sync: the loop
    // of the other modes as it was, the drifts of a slave no work of theirs; the one of the taps all of them)
    let sync = SYNC || (TAPS && mode == warp::SYNC);
    let bend = !sync && warp::bends(mode);
    let quantize = !sync && mode == warp::QUANTIZE;
    let mut v = 0;
    while v < voices {
        let fade_left = osc.fades[v];
        let channel = layout.channel::<TAPS>(v);
        let g = channels.gain::<TAPS>(g * osc.gains[v], channel);
        // (a gain of 0: its loops step its phase alone, nothing goes into `fading`)
        if fade_left > 0 && g != 0.0 {
            shared.scratch.fading[a..b].fill(0.0);
        }
        let mut ph = osc.phases[v];
        // (Sync: the drift of its slave, the ratio of the sample before each segment and the phase of the voice at that
        // sample, the last of the block before, of the segment before: whether its first one wraps)
        let (mut drift, mut k_before) = (osc.drifts[v], sync_before);
        let mut before = if sync { osc.sync_lasts[v] } else { 0 };
        // the end of the glide of its levels (none in the version a crossfade goes to)
        let glide_end = if slot == 0 { osc.sources[v].end } else { 0.0 };
        for p in 0..count - 1 {
            let s0 = shared.scratch.points[p] as usize;
            let s1 = shared.scratch.points[p + 1] as usize;
            let index = v * points_length + p;
            let inc0 = osc.incs[index];
            let t0 = ctx.block_frame + s0 as f64;
            if p > 0 && (!constant_position || held_back[v]) {
                let frame = if constant_position {
                    targets[v]
                } else {
                    layout.frame_at(v, shared.scratch.positions[p])
                };
                osc.frame_fades[slot][v].at_point(frame, t0, inc0, ctx.frame_fade_limit);
            }
            let length = (s1 - s0) as f64;
            let d_inc = (osc.incs[index + 1] - inc0) / length;
            let gliding = t0 < glide_end;
            // Sync: the line of its ratio, and the line while its slave drifts (`running`: a map also at k = 1, not
            // the map of a still k alone; segment_warp has its param and step as they are)
            let sync_line = sync.then(|| {
                let params = &shared.scratch.warp_params;
                let (k, dk) = (params[p], (params[p + 1] - params[p]) / length);
                let step = if k_before.is_nan() { 0.0 } else { k - k_before };
                k_before = k + dk * (length - 1.0);
                let line = warp::SyncLine { k, dk, step, before };
                before = lane_at(ph, inc0, d_inc, (s1 - s0 - 1) as u32);
                line
            });
            let running = sync_line.filter(|line| line.drifts(drift));
            let span_warp = running
                .map(|line| (line.k, line.dk))
                .or_else(|| segment_warp(mode, &shared.scratch.warp_params, p, length));
            // (Quantize: the first segment of a note, none sounded before it)
            let onset = first && p == 0;
            if on_mix[v] && !gliding {
                // its table (decided for the block: a voice on one sounds in every segment), the step of the phase
                // as directly (a warped mix by the phase unwarped: the warp is in it)
                let span_warp = span_warp.filter(|_| osc.mix_keys[v].w != WARPED);
                let (table, o, len) = source(osc, levels, v);
                let (channel_out, fading, phases, shares, steps) =
                    channel_of::<TAPS>(&mut shared.scratch, channels, channel);
                let out = if fade_left > 0 { fading } else { channel_out };
                ph = match span_warp {
                    // (a gain of 0: the phase warp_phases steps to; a drift goes on)
                    Some(_) if g == 0.0 => match running {
                        Some(line) => sync_drift(line, &mut drift, ph, inc0, d_inc, phases, s0, s1),
                        None => fixed_end(ph, inc0, d_inc, s0, s1),
                    },
                    // (Quantize: its passes)
                    Some((p0, dp)) if quantize => {
                        let warp = (p0, dp, ph, inc0, d_inc);
                        let work = (phases, shares, steps);
                        render_table_quantized(table, o, len, warp, onset, work, g, out, s0, s1)
                    }
                    // (a still map: one loop)
                    Some((p0, dp)) if dp == 0.0 && running.is_none() && fixed(len) => {
                        render_table_mapped(mode, table, o, len, p0, ph, inc0, d_inc, g, out, s0, s1)
                    }
                    Some((p0, dp)) => {
                        let warp = (p0, dp, ph, inc0, d_inc);
                        let end = segment_phases(bend, sync_line, &mut drift, warp, phases, s0, s1);
                        render11_warped(table, o, len, phases, g, out, s0, s1);
                        end
                    }
                    None => render11(table, o, len, ph, inc0, d_inc, g, out, s0, s1),
                };
                if cfg!(feature = "perf") && counted {
                    shared.counts[MIX_SAMPLES] += length;
                }
                continue;
            }
            // the levels of its pitch, or of the glide from or to a table while it goes on
            let (up0, up1) = (shared.scratch.warp_levels[p], shared.scratch.warp_levels[p + 1]);
            let pitch_x = (
                layout.pitch_warped(osc, v, p, up0),
                layout.pitch_warped(osc, v, p + 1, up1),
            );
            let (x0, x1) = if gliding {
                osc.sources[v].segment_x(t0, ctx.block_frame + s1 as f64, pitch_x.0, pitch_x.1)
            } else {
                pitch_x
            };
            let Some((level, w0, dw)) = layout.segment(x0, x1, length) else {
                // above the fundamental's nyquist: silent, the phase goes on (a drift of Sync too)
                if let Some(line) = running {
                    let phases = channel_of::<TAPS>(&mut shared.scratch, channels, channel).2;
                    sync_drift(line, &mut drift, ph, inc0, d_inc, phases, s0, s1);
                }
                ph = advance(ph, inc0, d_inc, length);
                continue;
            };
            let k = osc.frame_fades[slot][v].frame as usize;
            if cfg!(feature = "perf") && counted {
                shared.counts[DIRECT_SAMPLES] += length;
            }
            let fade = osc.frame_fades[slot][v];
            // (a of a bend at the ends of the segment: none of the voices of no warp)
            let ends = match span_warp {
                Some(_) if bend => (shared.scratch.warp_params[p], shared.scratch.warp_params[p + 1]),
                _ => (0.0, 0.0),
            };
            let most = (shared.scratch.warp_most[p], shared.scratch.warp_most[p + 1]);
            let (channel_out, fading, phases, seconds, steps) =
                channel_of::<TAPS>(&mut shared.scratch, channels, channel);
            let out = if fade_left > 0 { fading } else { channel_out };
            if let Some((p0, dp)) = span_warp.filter(|_| ends.0 < 0.0 || ends.1 < 0.0) {
                // a bend of a < 0 at an end: its levels sample by sample, from the x of its pitch unwarped (moved as a
                // glide of its levels moves it: x - its pitch), the harmonics of its pitch at the nyquist (warp.rs)
                let line = warp::LocalLine {
                    most,
                    x: (
                        layout.offset + 3.0 * osc.logs[index] + (x0 - pitch_x.0),
                        layout.offset + 3.0 * osc.logs[index + 1] + (x1 - pitch_x.1),
                    ),
                    harmonics: (
                        ctx.log2_nyquist - osc.logs[index],
                        ctx.log2_nyquist - osc.logs[index + 1],
                    ),
                    top: layout.top,
                    length,
                };
                let fade = fade.span(t0).map(|span| ((s0 + fade.left(t0)).min(s1), span));
                let warp = (p0, dp, ph, inc0, d_inc);
                ph = render_local_warped(levels, &line, k, fade, warp, phases, seconds, g, out, s0, s1);
                continue;
            }
            if span_warp.is_some() && g == 0.0 {
                // (a gain of 0: the phase warp_phases steps to, nothing read; a drift goes on)
                ph = match running {
                    Some(line) => sync_drift(line, &mut drift, ph, inc0, d_inc, phases, s0, s1),
                    None => fixed_end(ph, inc0, d_inc, s0, s1),
                };
                continue;
            }
            if let Some((p0, dp)) = span_warp.filter(|_| quantize) {
                // (the levels of its pitch: never more than one in a segment)
                // (where its fade ends, past the segment too: the samples after it read it)
                let fade = fade.span(t0).map(|span| (s0 + fade.left(t0), span));
                let warp = (p0, dp, ph, inc0, d_inc);
                let work = (phases, seconds, steps);
                ph = render_levels_quantized(
                    levels,
                    level,
                    (w0, dw),
                    k,
                    fade,
                    warp,
                    onset,
                    work,
                    g,
                    out,
                    s0,
                    s1,
                );
                continue;
            }
            if let Some((p0, dp)) = span_warp {
                // the phases of the segment through the map, once: the fade and the span read them
                let warp = (p0, dp, ph, inc0, d_inc);
                let end = segment_phases(bend, sync_line, &mut drift, warp, phases, s0, s1);
                let phases = &*phases;
                // (the levels of the warp over more than one in the segment: cut where they leave a crossfade, the
                // samples of a fade too, those of a glide of its levels at the x of the glide)
                if up0 != up1 && (x1 - x0).abs() > 1.0 && s1 - s0 <= SEGMENT {
                    let glide = gliding.then_some(t0);
                    let at = (v, index, t0);
                    render_jumps_warped(
                        levels,
                        osc,
                        layout,
                        mode,
                        (p0, dp),
                        at,
                        (x0, x1),
                        glide,
                        k,
                        &fade,
                        phases,
                        g,
                        out,
                        s0,
                        s1,
                    );
                } else {
                    let mut sample = s0;
                    if let Some(span) = fade.span(t0) {
                        sample = (s0 + fade.left(t0)).min(s1);
                        render_fade_warped(levels, level, w0, dw, k, span, phases, g, out, s0, sample);
                    }
                    if sample < s1 {
                        let offset = (sample - s0) as f64;
                        render_span_warped(
                            levels,
                            level,
                            w0 + dw * offset,
                            dw,
                            k,
                            phases,
                            g,
                            out,
                            sample,
                            s1,
                        );
                    }
                }
                ph = end;
                continue;
            }
            // the frame of the voice, both while it fades into it (a fade starts only at a point): split where the
            // fade ends
            let mut sample = s0;
            if let Some(span) = fade.span(t0) {
                sample = (s0 + fade.left(t0)).min(s1);
                ph = render_fade(
                    levels, level, w0, dw, k, span, ph, inc0, d_inc, g, out, s0, sample,
                );
            }
            if sample < s1 {
                let offset = (sample - s0) as f64;
                ph = render_span(
                    levels,
                    level,
                    w0 + dw * offset,
                    dw,
                    k,
                    ph,
                    inc0 + d_inc * offset,
                    d_inc,
                    g,
                    out,
                    sample,
                    s1,
                );
            }
        }
        osc.phases[v] = ph;
        if sync && sync_keeps {
            osc.drifts[v] = drift;
            osc.sync_lasts[v] = before;
        }
        if fade_left > 0 {
            osc.fades[v] = if g == 0.0 {
                0.max(fade_left - (b - a) as i32)
            } else {
                fade_in::<TAPS>(ctx, &mut shared.scratch, channels, channel, fade_left, a, b)
            };
        }
        v += 1;
    }
}

// The voices of an oscillator under PD of a depth (warp.rs pd_phases) over a..b: each segment of a voice at the phases
// the voice of the other oscillator moves (its voice v mod their count, scratch.taps), each sample on the levels of
// its frequency (two a segment: no mixes while the depth isn't 0, Mixing::Off), the segments every SEGMENT frames of
// the node (render_osc); y of the last sample of each voice for the first of the next segment (Osc.pd_last).
// `decided`: the frames of the voices at point 0 and whether a fade holds a change of one back (not inlined: a call
// of the oscillators under PD only)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn render_voices_pd(
    ctx: &Ctx,
    osc: &mut Osc,
    layout: &OscBlock,
    levels: &Levels,
    (targets, held_back): (&[usize; MAX_UNISON], &[bool; MAX_UNISON]),
    constant_position: bool,
    count: usize,
    a: usize,
    b: usize,
    channels: Channels,
    g: f64,
    counted: bool,
    shared: &mut Shared,
) {
    let (voices, slot) = (osc.voices, channels.version::<true>());
    let points_length = layout.points_length;
    let taps = shared.scratch.tap_voices.max(1);
    // (the x of a step of a cycle a sample: of a pitch offset + 3·log2 of its frequency)
    let lead = layout.offset + 3.0 * (ctx.log2_nyquist + 1.0);
    for v in 0..voices {
        let fade_left = osc.fades[v];
        let channel = layout.channel::<true>(v);
        let g = channels.gain::<true>(g * osc.gains[v], channel);
        // (a gain of 0: its phase steps alone, nothing goes into `fading`)
        if fade_left > 0 && g != 0.0 {
            shared.scratch.fading[a..b].fill(0.0);
        }
        let mut ph = osc.phases[v];
        let mut last = if osc.pd_kept { osc.pd_last[v] } else { f32::NAN };
        let tap = (v % taps) * shared.scratch.tap_stride;
        // the end of the glide of its levels (none in the version a crossfade goes to)
        let glide_end = if slot == 0 { osc.sources[v].end } else { 0.0 };
        for p in 0..count - 1 {
            let s0 = shared.scratch.points[p] as usize;
            let s1 = shared.scratch.points[p + 1] as usize;
            let index = v * points_length + p;
            let inc0 = osc.incs[index];
            let t0 = ctx.block_frame + s0 as f64;
            if p > 0 && (!constant_position || held_back[v]) {
                let frame = if constant_position {
                    targets[v]
                } else {
                    layout.frame_at(v, shared.scratch.positions[p])
                };
                osc.frame_fades[slot][v].at_point(frame, t0, inc0, ctx.frame_fade_limit);
            }
            let length = (s1 - s0) as f64;
            let d_inc = (osc.incs[index + 1] - inc0) / length;
            // the levels of its pitch, or of the glide from or to a table while it goes on (as a shift of the levels
            // of each sample)
            let pitch_x = (layout.pitch(osc, v, p), layout.pitch(osc, v, p + 1));
            let (x0, x1) = if t0 < glide_end {
                osc.sources[v].segment_x(t0, ctx.block_frame + s1 as f64, pitch_x.0, pitch_x.1)
            } else {
                pitch_x
            };
            if layout.segment(x0, x1, length).is_none() {
                // above the fundamental's nyquist: silent, the phase goes on (the next segment from its pitch)
                ph = advance(ph, inc0, d_inc, length);
                last = f32::NAN;
                continue;
            }
            if cfg!(feature = "perf") && counted {
                shared.counts[DIRECT_SAMPLES] += length;
            }
            let (shift0, shift1) = (x0 - pitch_x.0, x1 - pitch_x.1);
            let (from, to) = (
                layout.offset + 3.0 * osc.logs[index] + shift0,
                layout.offset + 3.0 * osc.logs[index + 1] + shift1,
            );
            let depths = &shared.scratch.warp_params;
            let (lead0, lead1) = (
                lead + shift0 + warp::pd_lead(depths[p]),
                lead + shift1 + warp::pd_lead(depths[p + 1]),
            );
            let line = warp::PdLine {
                d: (depths[p], (depths[p + 1] - depths[p]) / length),
                lead: (lead0, (lead1 - lead0) / length),
                x: (from, (to - from) / length),
                top: layout.top,
                last,
            };
            let k = osc.frame_fades[slot][v].frame as usize;
            let fade = osc.frame_fades[slot][v];
            let fade = fade.span(t0).map(|span| ((s0 + fade.left(t0)).min(s1), span));
            let (out, fading, phases, shares, _, taps) =
                channel_and_taps(&mut shared.scratch, channels, channel);
            let out = if fade_left > 0 { fading } else { out };
            (ph, last) = render_pd_warped(
                levels,
                &line,
                &taps[tap..],
                k,
                fade,
                (ph, inc0, d_inc),
                phases,
                shares,
                g,
                out,
                s0,
                s1,
            );
        }
        osc.phases[v] = ph;
        osc.pd_last[v] = last;
        if fade_left > 0 {
            osc.fades[v] = if g == 0.0 {
                0.max(fade_left - (b - a) as i32)
            } else {
                fade_in::<true>(ctx, &mut shared.scratch, channels, channel, fade_left, a, b)
            };
        }
    }
}

// whether the version `slot` of a block of an oscillator under Sync keeps the drifts of its slaves and its ratio for
// the next block: of a crossfade of two versions under Sync (both from the same drifts: of both the same, a drift is
// of the phases and the ratio alone) the second, unless its table is silent (its slaves restart: the first that
// fades out keeps them running); else the one under Sync
fn sync_keeps(osc: &Osc, slot: usize, store: &Store) -> bool {
    match osc.next {
        Some(next) if osc.warp_mode == warp::SYNC && osc.next_mode == warp::SYNC => {
            (slot == 1) != (store.levels(next).harmonics[0] == 0)
        }
        _ => true,
    }
}

// Sync over a block of render_voices (its ratio at the points in scratch.warp_params): k at its last sample for the
// next block (a line between the points; `keeps`: sync_keeps), and whether a slave drifts or k steps into the block
// (warp::SyncLine::drifts: a map at k = 1 too); not inlined: a call of the blocks of Sync only
#[inline(never)]
fn sync_block(osc: &mut Osc, scratch: &Scratch, count: usize, keeps: bool) -> bool {
    let (params, points) = (&scratch.warp_params, &scratch.points);
    let before = osc.sync_k;
    if keeps {
        let (from, to) = (params[count - 2], params[count - 1]);
        let length = (points[count - 1] - points[count - 2]) as f64;
        osc.sync_k = from + (to - from) / length * (length - 1.0);
    }
    (!before.is_nan() && params[0] != before) || osc.drifts[..osc.voices].iter().any(|drift| *drift != 0.0)
}

// the phases of a segment of render_voices_warped through the map (`warp`: its param p0, its step dp a sample, the
// phase, its step and the step of that), into `phases`: warp_phases, of Sync sync_phases on its line with the drift of
// its slave (on to the end of the segment); the phase after it
#[inline(always)]
fn segment_phases(
    bend: bool,
    sync: Option<warp::SyncLine>,
    drift: &mut f64,
    (p0, dp, ph, inc, d_inc): (f64, f64, f64, f64, f64),
    phases: &mut [u32],
    s0: usize,
    s1: usize,
) -> f64 {
    match sync {
        Some(line) => sync_drift(line, drift, ph, inc, d_inc, phases, s0, s1),
        None => warp::warp_phases(bend, p0, dp, ph, inc, d_inc, phases, s0, s1),
    }
}

// the phases of a segment through Sync on its line (warp::sync_phases, into `phases`), the drift of the slave on to its
// end; the phase after it (not inlined: a call of the segments of Sync only)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn sync_drift(
    line: warp::SyncLine,
    drift: &mut f64,
    ph: f64,
    inc: f64,
    d_inc: f64,
    phases: &mut [u32],
    s0: usize,
    s1: usize,
) -> f64 {
    let (end, after) = warp::sync_phases(line, *drift, ph, inc, d_inc, phases, s0, s1);
    *drift = after;
    end
}

fn release_mixes(osc: &mut Osc, shared: &mut Shared) {
    for v in 0..MAX_UNISON {
        if let Some(mix) = osc.mixes[v].take() {
            shared.release_mix(mix);
        }
        osc.built[v] = MixKey::NONE;
        osc.mix_keys[v] = MixKey::NONE;
    }
}

// what an oscillator is to PD in a block (render_pd): nothing (a mode of PD without the other oscillator plays as
// Off), the one whose warp reads the other one (its voices in scratch.taps; Fading: its depth to 0, the knob read as
// 0), the other one (its voices into the taps)
#[derive(Clone, Copy, PartialEq)]
enum Pd {
    None,
    Carrier,
    Fading,
    Taps,
}

// the version of the table of an oscillator and the mode of its warp a block plays (render_osc: before it renders;
// taken again it changes nothing)
#[inline(always)]
fn take_version(osc: &mut Osc, store: &mut Store) {
    if osc.next.is_none() {
        if let Some(latest) = store.latest(osc.table) {
            if latest != osc.entry {
                osc.next = Some(store.acquire(latest));
                osc.crossfade = 0.0;
                // the voices in it on the frames they play (an edit of the frames) or, of another count, each from
                // its own frame there
                osc.frame_fades[1] = if store.levels(latest).frames == store.levels(osc.entry).frames {
                    osc.frame_fades[0]
                } else {
                    [FrameFade::NONE; MAX_UNISON]
                };
                osc.next_mode = osc.warp_mode;
            }
        }
    }
    // a mode of the warp asked for: at once in its first block (it played nothing yet), else a crossfade from its
    // version in the mode it plays to the same version in the new one (on the frames they play); while a crossfade
    // goes on it waits for its end
    if osc.next.is_none() {
        if let Some(mode) = osc.asked_mode.take() {
            if osc.last_entry.is_none() {
                osc.warp_mode = mode;
                osc.next_mode = mode;
            } else if mode != osc.warp_mode {
                osc.next = Some(store.acquire(osc.entry));
                osc.next_mode = mode;
                osc.crossfade = 0.0;
                osc.frame_fades[1] = osc.frame_fades[0];
                // (into Sync: no drift, no ratio of a sample before, whatever an earlier Sync of the note left)
                if mode == warp::SYNC {
                    osc.restart_sync();
                }
            }
        }
    }
}

// an oscillator over a..b, added to the channels of the voice (`pd`: what it is to PD in the block)
fn render_osc(cx: &RenderCx, osc: &mut Osc, store: &mut Store, shared: &mut Shared, pd: Pd) {
    let (ctx, modulation, params, a, b) = (cx.ctx, cx.modulation, cx.params, cx.a, cx.b);
    take_version(osc, store);
    // the modes of the versions it plays: PD as Off but where the other oscillator renders for it
    let mode_of = |mode: u32| {
        if mode == warp::PD_OSC && !matches!(pd, Pd::Carrier | Pd::Fading) {
            warp::OFF
        } else {
            mode
        }
    };
    let (mode, next_mode) = (mode_of(osc.warp_mode), mode_of(osc.next_mode));
    // the browser's params, those the routes move replaced (the detune with the pitch bend on it, the offsets of
    // the pitch added where it is read)
    let frequency = params[FREQUENCY];
    let detune = Detune {
        values: params[osc.param(OSC_PARAM_DETUNE)],
        offsets: [PITCH, FINE].map(|knob| modulation.moved(osc.target(knob))),
    };
    let spread = modulation
        .moved(osc.target(SPREAD))
        .unwrap_or(params[osc.param(OSC_PARAM_SPREAD)]);
    let position = modulation
        .moved(osc.target(POSITION))
        .unwrap_or(params[osc.param(OSC_PARAM_POSITION)]);
    let gain = modulation
        .moved(osc.target(GAIN))
        .unwrap_or(params[osc.param(OSC_PARAM_GAIN)]);
    let blend = modulation
        .moved(osc.target(BLEND))
        .unwrap_or(params[osc.param(OSC_PARAM_BLEND)]);
    // a blend that moves in the block: the voices at their pans, the centre ones apart from the others (split), each
    // group × its gain, at the points of the modulation and linear between them (mix_blend); a still one: the gains
    // of the voices, worked out when it changes (a unison of 1 or 2 is all centre, at 1 whatever the blend)
    let split = osc.blends() && !is_constant(blend);
    if split {
        for v in 0..osc.voices {
            osc.gains[v] = pan_of_voice(v, osc.voices);
        }
        osc.blend_at = None;
    } else if osc.blend_at != Some(blend[0] as f64) {
        set_blend(osc, blend[0] as f64);
    }
    // the knob of the warp (its routes are worked out at the points alone: `sparse`) and the one-pole it goes through,
    // still over the block or not (the knob still, the one-pole there); none to read while neither the voices nor a
    // crossfade play a warp (Off: nothing more than without one; its one-pole starts again from the knob). Sync reads
    // the knob as it is (warp::smoothed): its one-pole stays at the knob (a crossfade of modes reads it as the mode it
    // leaves: into Sync through the one-pole, which is at a still knob; a step after it the slave runs over)
    let warping = mode != warp::OFF || (osc.next.is_some() && next_mode != warp::OFF);
    let smoothed = warp::smoothed(mode);
    let warp_base = osc.warp_one;
    let warp_knob: &[f32] = warping
        .then(|| modulation.moved(targets::target(WARP, osc.index, WARP_KNOB)))
        .flatten()
        .unwrap_or(&warp_base);
    let warp_at = |s: usize| warp::knob_of(read(warp_knob, s) as f64);
    if !warping {
        osc.warp_smooth = f64::NAN;
    } else if osc.warp_smooth.is_nan() {
        osc.warp_smooth = warp_at(a);
    }
    let warp_still = !warping || constant_at_points(warp_knob, a, b);
    // PD: its depth through a one-pole of its own, its knob read on its grid (pd_start, pd_levels: calls of their own,
    // the other modes pay the test of pd_warp alone)
    let pd_warp = mode == warp::PD_OSC || (osc.next.is_some() && next_mode == warp::PD_OSC);
    let fading = pd == Pd::Fading;
    let pd_still = !pd_warp || pd_start(osc, ctx.block_frame, warp_knob, a, b, fading);
    let constant_warp = !warping || (warp_still && (!smoothed || osc.warp_smooth == warp_at(a)) && pd_still);
    let constant_spread = is_constant(spread);
    let constant_pitch = is_constant(frequency) && detune.constant(a, b) && constant_spread;
    // (a table of one frame is played at any position)
    let one_frame =
        store.levels(osc.entry).frames == 1 && osc.next.is_none_or(|next| store.levels(next).frames == 1);
    let constant_position = one_frame || is_constant(position);
    // the points of the pitch, the position and the warp: one segment if they are constant, else every SEGMENT
    // samples; under PD of a depth (its levels a segment: pd_phases) every SEGMENT frames of the node (a block cut
    // elsewhere plays the same segments)
    let pd_grid = pd_warp && !(constant_warp && osc.pd_smooth == 0.0);
    let mut count = 0;
    {
        let points = &mut shared.scratch.points;
        if constant_pitch && constant_position && constant_warp && !pd_grid {
            points[count] = a as i32;
            count += 1;
            points[count] = b as i32;
            count += 1;
        } else {
            let mut s = a;
            if pd_grid {
                points[count] = a as i32;
                count += 1;
                s += SEGMENT - (ctx.block_frame as u64 + a as u64) as usize % SEGMENT;
            }
            while s < b {
                points[count] = s as i32;
                count += 1;
                s += SEGMENT;
            }
            points[count] = b as i32;
            count += 1;
        }
    }
    // the knob of the warp at each point and the levels it moves the pitch of the voices up by (knob_levels)
    let (warp_levels, constant_levels, local) = if !warping {
        (0.0, true, false)
    } else if pd_warp {
        pd_levels(
            osc,
            &mut shared.scratch,
            count,
            mode,
            warp_knob,
            a,
            b,
            constant_warp,
            warp_still,
            fading,
        )
    } else {
        let Scratch {
            points, warp_knobs, ..
        } = &mut shared.scratch;
        knob_levels(
            osc,
            &points[..count],
            warp_knobs,
            mode,
            a,
            b,
            constant_warp,
            warp_still,
            warp_at,
        )
    };

    // the same still position and version as the last block: the frames of the voices stay once they settled
    // (whatever the pitch: a fade starts only at a change of frame)
    let still = constant_position
        && osc.next.is_none()
        && (one_frame || osc.last[3] == position[0] as f64)
        && osc.last_entry == Some(osc.entry);
    let settled = still && osc.frames_settled;
    let first = osc.last_entry.is_none();
    // the same pitch and levels of the warp too: the voices may play their mixes (a bend of a < 0: its knob still, one
    // a over the block)
    let steady = constant_pitch
        && (constant_levels || (local && constant_warp))
        && still
        && osc.last[0] == frequency[0] as f64
        && osc.last[1] == detune.at(0) as f64
        && osc.last[2] == spread[0] as f64
        && osc.last[4] == warp_levels;
    osc.last = [
        frequency[0] as f64,
        detune.at(0) as f64,
        spread[0] as f64,
        position[0] as f64,
        warp_levels,
    ];
    osc.last_entry = Some(osc.entry);

    // a constant pitch is worked out once (the same in every block it stays)
    if !(steady && osc.cached) || count != 2 {
        // the last point is past the block: its pitch is the one of the last sample
        let points = &mut shared.scratch.points;
        let last = points[count - 1];
        points[count - 1] = b as i32 - 1;
        pitch_points(
            ctx,
            osc,
            frequency,
            &detune,
            spread,
            count,
            points,
            !constant_pitch && constant_spread,
        );
        points[count - 1] = last;
    }
    osc.cached = constant_pitch && count == 2;

    // the mixes of the version the voices play: those of the pitch of a steady block (of a bend of a < 0 its warped
    // ones), those whose reach holds another pitch over a constant position and levels of the warp (one that moves
    // changes frames, or the levels the warp reads: directly; a bend of a < 0 never)
    let mixing = if steady && local {
        Mixing::Warped
    } else if steady {
        Mixing::Steady
    } else if constant_position && constant_levels && osc.next.is_none() {
        Mixing::Reach {
            build: !constant_pitch,
        }
    } else {
        Mixing::Off
    };
    let next = osc.next;
    // PD: its voices into the taps (scratch.taps, as each plays before its level, its blend and its pan: a gain of 1;
    // those of the version a crossfade goes to into taps of their own, crossfaded into the first), the other
    // oscillator reads them, then mix_taps puts them into its channels
    let taps = pd == Pd::Taps;
    let (pan, pan_target) = osc_pan(osc, modulation, a, b);
    let constant_gain = is_constant(gain);
    if !taps
        && next.is_none()
        && constant_gain
        && osc.width.is_none()
        && !split
        && !matches!(pan, Pan::Moving)
    {
        // straight into the channels of the voice; a still pan off the centre: the side voices × the gains of their
        // sides, the centre one (of an odd count) into a_center, then into both sides (an even count: no pass more)
        let g = gain[0] as f64 * osc.level;
        let (channels, centre) = match pan {
            Pan::Still(gl, gr) => (Channels::Panned(gl, gr), osc.voices % 2 == 1),
            _ => (Channels::Voice, false),
        };
        if centre {
            shared.scratch.a_center[a..b].fill(0.0);
        }
        render_voices(
            ctx,
            osc,
            osc.entry,
            mode,
            position,
            constant_position,
            settled,
            first,
            count,
            a,
            b,
            channels,
            g,
            mixing,
            true,
            false,
            store,
            shared,
        );
        if let (true, Pan::Still(gl, gr)) = (centre, pan) {
            pan_centre(&mut shared.scratch, a, b, gl, gr);
        }
        return;
    }
    // into the channels of the oscillator, then crossfaded and × the gain of each sample; a still pan at an end
    // without a width (which mixes the sides) multiplies one side by 0 (mix_osc_panned, mix_blend): its voices aren't
    // rendered
    let mute = mute_of(osc, pan);
    let (split, level, versions) = if taps {
        (false, 1.0, [Channels::Tap(0), Channels::Tap(1)])
    } else {
        (split, osc.level, [Channels::A(mute), Channels::B(mute)])
    };
    let voices = osc.voices;
    let clear = |s: &mut Scratch, version: usize| {
        if taps {
            for v in 0..voices {
                let at = (version * MAX_UNISON + v) * s.tap_stride;
                s.taps[at + a..at + b].fill(0.0);
            }
        } else {
            clear_channels(s, version, split, a, b);
        }
    };
    clear(&mut shared.scratch, 0);
    if next.is_some() {
        osc.saved_phases = osc.phases;
        osc.saved_fades = osc.fades;
        osc.saved_pd = osc.pd_last;
    }
    render_voices(
        ctx,
        osc,
        osc.entry,
        mode,
        position,
        constant_position,
        settled,
        first,
        count,
        a,
        b,
        versions[0],
        level,
        mixing,
        true,
        split,
        store,
        shared,
    );
    if let Some(next) = next {
        // the new version from the same phases and fades, on frames of its own
        osc.phases = osc.saved_phases;
        osc.fades = osc.saved_fades;
        // (y of its voices: of the first version for the next block where this one plays none, PD out to another mode)
        if next_mode == warp::PD_OSC {
            osc.pd_last = osc.saved_pd;
        }
        clear(&mut shared.scratch, 1);
        render_voices(
            ctx,
            osc,
            next,
            next_mode,
            position,
            constant_position,
            settled,
            first,
            count,
            a,
            b,
            versions[1],
            level,
            Mixing::Off,
            false,
            split,
            store,
            shared,
        );
        let from = osc.crossfade;
        let mut done = from;
        let s = &mut shared.scratch;
        let fade = |a: f32, b: f32, share: f64| (a as f64 + (b as f64 - a as f64) * share) as f32;
        if taps {
            let stride = s.tap_stride;
            let (first_taps, next_taps) = s.taps.split_at_mut(MAX_UNISON * stride);
            for v in 0..voices {
                let (tap, next_tap) = (&mut first_taps[v * stride..], &next_taps[v * stride..]);
                done = from;
                for i in a..b {
                    tap[i] = fade(tap[i], next_tap[i], min(1.0, done / ctx.crossfade_length));
                    done += 1.0;
                }
            }
        } else {
            for i in a..b {
                let share = min(1.0, done / ctx.crossfade_length);
                s.a_left[i] = fade(s.a_left[i], s.b_left[i], share);
                s.a_right[i] = fade(s.a_right[i], s.b_right[i], share);
                s.a_center[i] = fade(s.a_center[i], s.b_center[i], share);
                if split {
                    s.a_mid_left[i] = fade(s.a_mid_left[i], s.b_mid_left[i], share);
                    s.a_mid_right[i] = fade(s.a_mid_right[i], s.b_mid_right[i], share);
                }
                done += 1.0;
            }
        }
        osc.crossfade = done;
        if done >= ctx.crossfade_length {
            end_crossfade(osc, next, store, shared);
        }
    }
    if taps {
        return;
    }
    mix_channels(
        &mut shared.scratch,
        osc,
        modulation,
        a,
        b,
        (gain, blend, split),
        (pan, pan_target),
    );
}

// the knob of the warp at each point of render_osc (the last one past the block: its last sample; `at`: the knob at a
// sample) through its one-pole, and the levels it moves the pitch of the voices up by: while they stay over the block
// (Bend + reads none, a still knob) the voices may play their mix tables as without a warp (a map of the phase reads a
// mix as it reads a level); `local`: a bend of a < 0 somewhere in the block (its levels sample by sample: its warped
// mixes of a still knob alone)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn knob_levels(
    osc: &mut Osc,
    points: &[i32],
    warp_knobs: &mut [f64],
    mode: u32,
    a: usize,
    b: usize,
    constant_warp: bool,
    warp_still: bool,
    at: impl Fn(usize) -> f64,
) -> (f64, bool, bool) {
    let smoothed = warp::smoothed(mode);
    let levels = |knob: f64| warp::wrap_levels(mode, warp::param(mode, knob));
    let mut constant = true;
    // (the knob through the one-pole: from the knob before at each point, its input a line from the knob there; a
    // bend of a < 0 reads its levels sample by sample: no mixes)
    let (mut y, mut x0) = (osc.warp_smooth, at(a));
    let mut local = false;
    for p in 0..points.len() {
        let x = at((points[p] as usize).min(b - 1));
        if !smoothed {
            y = x;
        } else if p > 0 && !constant_warp {
            let length = (points[p] - points[p - 1]) as f64;
            let pole = (length == SEGMENT as f64).then_some(osc.warp_pole);
            y = warp::smooth(y, x0, x, length, osc.warp_tau, pole);
        }
        warp_knobs[p] = y;
        local |= warp::local(mode, warp::param(mode, y));
        x0 = x;
        if p > 0 && mode != warp::OFF && !constant_warp {
            constant &= levels(warp_knobs[p]) == levels(warp_knobs[0]);
        }
    }
    // there once within 1e-7 of a still knob: still again (one segment, the mixes)
    osc.warp_smooth = if warp_still && (y - x0).abs() < WARP_THERE {
        x0
    } else {
        y
    };
    (
        if mode == warp::OFF {
            0.0
        } else {
            levels(warp_knobs[0])
        },
        constant && !local,
        local,
    )
}

// PD at the start of a block of render_osc: its depth through a one-pole of its own (from the depth of the knob at a,
// but in a block that follows one of PD), settled with the knob (Fading: its depth to 0, still); whether it is at the
// depth of the knob at a. Not inlined: PD alone calls it
#[inline(never)]
fn pd_start(osc: &mut Osc, block_frame: f64, warp_knob: &[f32], a: usize, b: usize, fading: bool) -> bool {
    let depth = if fading {
        0.0
    } else {
        warp::pd_depth(warp::knob_of(read(warp_knob, a) as f64))
    };
    osc.pd_kept = osc.pd_from == block_frame + a as f64;
    osc.pd_from = block_frame + b as f64;
    if !osc.pd_kept || osc.pd_smooth.is_nan() {
        osc.pd_smooth = depth;
    }
    osc.pd_smooth == depth
}

// the levels of render_osc under PD (knob_levels): its depth through its one-pole at each point, as the knob through
// its own, and the knob read between the points of its routes (its grid, on the frames of the node: read_sparse). Not
// inlined: PD alone calls it
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn pd_levels(
    osc: &mut Osc,
    scratch: &mut Scratch,
    count: usize,
    mode: u32,
    warp_knob: &[f32],
    a: usize,
    b: usize,
    constant_warp: bool,
    warp_still: bool,
    fading: bool,
) -> (f64, bool, bool) {
    let warp_at = |s: usize| warp::knob_of(read_sparse(warp_knob, a, b, s) as f64);
    let depth_at = |s: usize| if fading { 0.0 } else { warp::pd_depth(warp_at(s)) };
    let Scratch {
        points,
        warp_knobs,
        warp_depths,
        ..
    } = scratch;
    let (mut y, mut x0) = (osc.pd_smooth, depth_at(a));
    for p in 0..count {
        let x = depth_at((points[p] as usize).min(b - 1));
        if p > 0 && !constant_warp {
            let length = (points[p] - points[p - 1]) as f64;
            let pole = (length == SEGMENT as f64).then_some(osc.pd_pole);
            y = warp::smooth(y, x0, x, length, osc.pd_tau, pole);
        }
        warp_depths[p] = y;
        x0 = x;
    }
    osc.pd_smooth = if (warp_still || fading) && (y - x0).abs() < WARP_THERE {
        x0
    } else {
        y
    };
    let (levels, constant, local) = knob_levels(
        osc,
        &points[..count],
        warp_knobs,
        mode,
        a,
        b,
        constant_warp,
        warp_still,
        warp_at,
    );
    // (the depth of PD moves the levels of its samples: no mixes)
    let moves = mode == warp::PD_OSC && warp_depths[..count].iter().any(|depth| *depth != 0.0);
    (levels, constant && !moves, local)
}

// the pan of an oscillator over a..b of the block (its knob, its routes: pan_of) and the target of its routes; a knob
// that holds the centre, no route on it: the centre at once (the voices of every oscillator that is not panned pay
// nothing more a block)
#[inline(always)]
fn osc_pan(osc: &Osc, modulation: &Modulation, a: usize, b: usize) -> (Pan, usize) {
    let pan_target = targets::target(OSC_PAN, osc.index, PAN_KNOB);
    let pan = match modulation.moved(pan_target) {
        None if osc.pan.constant && osc.pan_one[0] == 0.0 => Pan::Centre,
        moved => pan_of(moved.unwrap_or(osc.pan_base(b)), a, b),
    };
    (pan, pan_target)
}

// the side of the channels of an oscillator a still pan at an end leaves silent (none with a width: it mixes the
// sides)
#[inline(always)]
fn mute_of(osc: &Osc, pan: Pan) -> Option<usize> {
    match pan {
        Pan::Still(gl, gr) if osc.width.is_none() => {
            if gl == 0.0 {
                Some(0)
            } else if gr == 0.0 {
                Some(1)
            } else {
                None
            }
        }
        _ => None,
    }
}

// the end of a crossfade of an oscillator into the version `next` (and its mode)
fn end_crossfade(osc: &mut Osc, next: EntryRef, store: &mut Store, shared: &mut Shared) {
    if osc.entry != EntryRef::Sine {
        store.release(osc.entry);
    }
    // (a new mode on the same entry keeps its mixes: of its levels, not of the warp; a block takes one whose key its
    // pitch still asks for)
    if next != osc.entry {
        release_mixes(osc, shared);
    }
    osc.entry = next;
    osc.warp_mode = osc.next_mode;
    osc.next = None;
    osc.frame_fades[0] = osc.frame_fades[1];
    // (its voices played it directly at their pitches)
    osc.sources = [SourceFade::NONE; MAX_UNISON];
}

// the channels of an oscillator over a..b into those of the voice: × its gain of each sample, its blend while it
// moves, its pan off the centre
fn mix_channels(
    s: &mut Scratch,
    osc: &Osc,
    modulation: &Modulation,
    a: usize,
    b: usize,
    (gain, blend, split): (&[f32], &[f32], bool),
    (pan, pan_target): (Pan, usize),
) {
    // (a pan off the centre: the values of the block again, the voices rendered)
    let panned = match pan {
        Pan::Centre => None,
        _ => Some((pan, modulation.moved(pan_target).unwrap_or(osc.pan_base(b)))),
    };
    if split {
        mix_blend(s, a, b, osc.width, blend, gain, panned);
    } else if let Some((pan, values)) = panned {
        mix_osc_panned(s, a, b, osc.width, gain, pan, values);
    } else if is_constant(gain) {
        let g = gain[0] as f64;
        mix_osc(s, a, b, osc.width, |_| g);
    } else {
        let gain = &gain[a..b];
        mix_osc(s, a, b, osc.width, |i| gain[i] as f64);
    }
}

// version `version` of the channels of an oscillator (A, B) cleared over a..b, the mid ones too while its blend moves
#[inline(always)]
fn clear_channels(s: &mut Scratch, version: usize, split: bool, a: usize, b: usize) {
    let [left, right, center, mid_left, mid_right] = if version == 0 {
        [
            &mut s.a_left,
            &mut s.a_right,
            &mut s.a_center,
            &mut s.a_mid_left,
            &mut s.a_mid_right,
        ]
    } else {
        [
            &mut s.b_left,
            &mut s.b_right,
            &mut s.b_center,
            &mut s.b_mid_left,
            &mut s.b_mid_right,
        ]
    };
    left[a..b].fill(0.0);
    right[a..b].fill(0.0);
    center[a..b].fill(0.0);
    if split {
        mid_left[a..b].fill(0.0);
        mid_right[a..b].fill(0.0);
    }
}

// an oscillator whose voices are in the taps (render_osc of Pd::Taps) into the channels of the voice: each × its level
// and its gain into its channel of the oscillator, then as render_osc mixes them (after the oscillator before it in the
// voice: the sum of its bus in its order)
fn mix_taps(cx: &RenderCx, osc: &Osc, shared: &mut Shared) {
    let (modulation, params, a, b) = (cx.modulation, cx.params, cx.a, cx.b);
    let gain = modulation
        .moved(osc.target(GAIN))
        .unwrap_or(params[osc.param(OSC_PARAM_GAIN)]);
    let blend = modulation
        .moved(osc.target(BLEND))
        .unwrap_or(params[osc.param(OSC_PARAM_BLEND)]);
    let split = osc.blends() && !is_constant(blend);
    let (pan, pan_target) = osc_pan(osc, modulation, a, b);
    let channels = Channels::A(mute_of(osc, pan));
    let (voices, middle) = (osc.voices, middle_of(osc.voices));
    let s = &mut shared.scratch;
    clear_channels(s, 0, split, a, b);
    let stride = s.tap_stride;
    for v in 0..voices {
        let channel = voice_channel(v, middle, split && middle < 0, voices);
        let g = channels.gain::<true>(osc.level * osc.gains[v], channel);
        if g == 0.0 {
            continue;
        }
        let (out, _, _, _, _, taps) = channel_and_taps(s, channels, channel);
        let (tap, gain, out) = (&taps[v * stride..], F32x4::splat(g as f32), &mut out[..b]);
        let mut i = a;
        while i < b {
            add4(out, i, b, gain * F32x4::load(&tap[i..i + 4]));
            i += 4;
        }
    }
    mix_channels(s, osc, modulation, a, b, (gain, blend, split), (pan, pan_target));
}

// the gains of the sides of a pan off the centre at sample i of the block: still, or of its value there
#[inline(always)]
fn pan_gains_at(pan: Pan, values: &[f32], i: usize) -> (f64, f64) {
    match pan {
        Pan::Still(gl, gr) => (gl, gr),
        _ => pan_gains(read(values, i) as f64),
    }
}

// the centre voices of an oscillator at a still pan (rendered into a_center over a..b) added to both sides of the bus ×
// the gains of the sides, four samples in the lanes (each sample the same operations wherever its group starts)
fn pan_centre(s: &mut Scratch, a: usize, b: usize, gl: f64, gr: f64) {
    let Scratch {
        bus: Bus { left, right, .. },
        a_center,
        ..
    } = s;
    let (left, right, centre) = (&mut left[..b], &mut right[..b], &a_center[..b]);
    let (gl, gr) = (gl as f32, gr as f32);
    let (l4, r4) = (F32x4::splat(gl), F32x4::splat(gr));
    let mut s = a;
    while s + 4 <= b {
        let c = F32x4::load(&centre[s..s + 4]);
        (F32x4::load(&left[s..s + 4]) + c * l4).store(&mut left[s..s + 4]);
        (F32x4::load(&right[s..s + 4]) + c * r4).store(&mut right[s..s + 4]);
        s += 4;
    }
    for i in s..b {
        left[i] += centre[i] * gl;
        right[i] += centre[i] * gr;
    }
}

// mix_osc of a pan off the centre (still, or moving: `values` of the block): the sides of the oscillator (after the
// width) and its centre added to each side of the bus × the gain at i × the gain of the side (pan_gains). Over slices
// of one length, four samples in the lanes of doubles (two F64x2), each sample the operations it has alone (the tail
// the same one by one): its bits wherever its group starts. Whether the pan moves and whether there is a width are
// branches of a group, not loops of their own (four copies grew the core 0.5 KB, no faster). Not inlined: one copy of
// the loop, called by the blocks of a pan off the centre that don't render straight into the bus alone
#[inline(never)]
fn mix_osc_panned(
    s: &mut Scratch,
    a: usize,
    b: usize,
    width: Option<(f64, f64)>,
    gain: &[f32],
    pan: Pan,
    values: &[f32],
) {
    // (a still pan: the gains of its sides; one that moves: pan_gains of its values, one a sample: pan_of)
    let (moving, still) = match pan {
        Pan::Still(gl, gr) => (false, (gl, gr)),
        Pan::Moving => (true, (0.0, 0.0)),
        Pan::Centre => return,
    };
    let widened = width.is_some();
    let (cos, sin) = width.unwrap_or((1.0, 0.0));
    let Scratch {
        bus: Bus { left, right, .. },
        a_left,
        a_right,
        a_center,
        ..
    } = s;
    let n = b - a;
    let (left, right) = (&mut left[a..b], &mut right[a..b]);
    let (al, ar, ac) = (&a_left[a..b], &a_right[a..b], &a_center[a..b]);
    // (the gain: one value or one a sample)
    let gains = (gain.len() > 1).then(|| &gain[a..b]);
    let g_one = gain[0] as f64;
    let values = if moving { &values[a..b] } else { &values[..0] };
    let (cos2, sin2) = (F64x2::splat(cos), F64x2::splat(sin));
    let still2 = (F64x2::splat(still.0), F64x2::splat(still.1));
    let g_one2 = F64x2::splat(g_one);
    // one half of a group (two samples): its sides after the width, × the gain and the gains of the sides, added
    let half = |l: F64x2, r: F64x2, c: F64x2, g: F64x2, (gl, gr): (F64x2, F64x2), bl: F64x2, br: F64x2| {
        let (l, r) = if widened {
            (l * cos2 + r * sin2, r * cos2 + l * sin2)
        } else {
            (l, r)
        };
        (bl + (l + c) * (g * gl), br + (r + c) * (g * gr))
    };
    let mut i = 0;
    while i + 4 <= n {
        let group = i..i + 4;
        let (g_lo, g_hi) = match gains {
            Some(gains) => F32x4::load(&gains[group.clone()]).to_f64(),
            None => (g_one2, g_one2),
        };
        let (p_lo, p_hi) = if moving {
            pan_gains4(F32x4::load(&values[group.clone()]))
        } else {
            (still2, still2)
        };
        let (l_lo, l_hi) = F32x4::load(&al[group.clone()]).to_f64();
        let (r_lo, r_hi) = F32x4::load(&ar[group.clone()]).to_f64();
        let (c_lo, c_hi) = F32x4::load(&ac[group.clone()]).to_f64();
        let (bl_lo, bl_hi) = F32x4::load(&left[group.clone()]).to_f64();
        let (br_lo, br_hi) = F32x4::load(&right[group.clone()]).to_f64();
        let (ol_lo, or_lo) = half(l_lo, r_lo, c_lo, g_lo, p_lo, bl_lo, br_lo);
        let (ol_hi, or_hi) = half(l_hi, r_hi, c_hi, g_hi, p_hi, bl_hi, br_hi);
        F32x4::from_f64(ol_lo, ol_hi).store(&mut left[group.clone()]);
        F32x4::from_f64(or_lo, or_hi).store(&mut right[group]);
        i += 4;
    }
    for i in i..n {
        let g = gains.map_or(g_one, |gains| gains[i] as f64);
        let (gl, gr) = if moving {
            pan_gains(values[i] as f64)
        } else {
            still
        };
        let (l, r, c) = (al[i] as f64, ar[i] as f64, ac[i] as f64);
        let (l, r) = if widened {
            (l * cos + r * sin, r * cos + l * sin)
        } else {
            (l, r)
        };
        left[i] = (left[i] as f64 + (l + c) * (g * gl)) as f32;
        right[i] = (right[i] as f64 + (r + c) * (g * gr)) as f32;
    }
}

// pan_gains of noise.rs at the four values of a group: (gL, gR) of samples 0 and 1, then of samples 2 and 3; a NaN the
// centre, clamped (in f32: within ±1 a clamp of the f32 is the clamp of its double), then the operations of pan_gains
// in doubles
#[inline(always)]
fn pan_gains4(values: F32x4) -> ((F64x2, F64x2), (F64x2, F64x2)) {
    let s = values
        .or_else(values.equal(values), F32x4::splat(0.0))
        .max(F32x4::splat(-1.0))
        .min(F32x4::splat(1.0));
    let (lo, hi) = s.to_f64();
    let (one, curve) = (F64x2::splat(1.0), F64x2::splat(PAN_CURVE));
    let gains = |s: F64x2| ((one - s) * (one + curve * s), (one + s) * (one - curve * s));
    (gains(lo), gains(hi))
}

// the channels of an oscillator over a..b × its gain at i (from a) added to those of the voice; a width narrows
// the side voices: each channel × cos plus the other × sin. Over slices of one length (no check per sample, the
// gain once per loop: the loop was a quarter of a held u8 note at a width)
#[inline(always)]
fn mix_osc(s: &mut Scratch, a: usize, b: usize, width: Option<(f64, f64)>, gain: impl Fn(usize) -> f64) {
    let Scratch {
        bus: Bus { left, right, center },
        a_left,
        a_right,
        a_center,
        ..
    } = s;
    let n = b - a;
    let (left, right, center) = (&mut left[a..b], &mut right[a..b], &mut center[a..b]);
    let (al, ar, ac) = (&a_left[a..b], &a_right[a..b], &a_center[a..b]);
    match width {
        Some((cos, sin)) => {
            for i in 0..n {
                let g = gain(i);
                let (l, r) = (al[i] as f64, ar[i] as f64);
                left[i] = (left[i] as f64 + (l * cos + r * sin) * g) as f32;
                right[i] = (right[i] as f64 + (r * cos + l * sin) * g) as f32;
                center[i] = (center[i] as f64 + ac[i] as f64 * g) as f32;
            }
        }
        None => {
            for i in 0..n {
                let g = gain(i);
                left[i] = (left[i] as f64 + al[i] as f64 * g) as f32;
                right[i] = (right[i] as f64 + ar[i] as f64 * g) as f32;
                center[i] = (center[i] as f64 + ac[i] as f64 * g) as f32;
            }
        }
    }
}

// mix_osc of a blend that moves (the values of the block): the centre voices (the centre channel, the mid ones) × the
// gain of the centre at i, the others (left, right) × the one of the sides, then the width over left and right (the
// middle two of an even count are in them as they are while it is still; without one left and right as they are),
// × the gain (one value or one a sample). The gains of the groups are those of the blend (blend_gains) at the points
// of the modulation (every SEGMENT samples from a, then the last one: the routes move the blend linearly between
// them), linear between them: the curves a point, not a sample. A pan off the centre (`panned`: still, or the values
// of the block) puts the centre into both sides, each side × its gain (pan_gains). Not inlined: one copy of the loop,
// called by the blocks of a moving blend only
#[inline(never)]
fn mix_blend(
    s: &mut Scratch,
    a: usize,
    b: usize,
    width: Option<(f64, f64)>,
    blend: &[f32],
    gain: &[f32],
    panned: Option<(Pan, &[f32])>,
) {
    let Scratch {
        bus: Bus { left, right, center },
        a_left,
        a_right,
        a_center,
        a_mid_left,
        a_mid_right,
        ..
    } = s;
    let n = b - a;
    let (left, right, center) = (&mut left[a..b], &mut right[a..b], &mut center[a..b]);
    let (al, ar, ac) = (&a_left[a..b], &a_right[a..b], &a_center[a..b]);
    let (ml, mr, blend) = (&a_mid_left[a..b], &a_mid_right[a..b], &blend[a..b]);
    let (cos, sin) = width.unwrap_or((1.0, 0.0));
    // (the segment p0..p1, the last one with p1 = n - 1 in it; a span of one sample is one point)
    let mut p0 = 0;
    let (mut c0, mut s0) = blend_gains(blend[0] as f64);
    loop {
        let p1 = (p0 + SEGMENT).min(n - 1);
        let (c1, s1) = blend_gains(blend[p1] as f64);
        let end = if p1 == n - 1 { n } else { p1 };
        let length = (p1 - p0).max(1) as f64;
        let (dc, ds) = ((c1 - c0) / length, (s1 - s0) / length);
        for i in p0..end {
            let k = (i - p0) as f64;
            let g = read(gain, a + i) as f64;
            let (gc, gs) = ((c0 + dc * k) * g, (s0 + ds * k) * g);
            let l = al[i] as f64 * gs + ml[i] as f64 * gc;
            let r = ar[i] as f64 * gs + mr[i] as f64 * gc;
            if let Some((pan, values)) = panned {
                let (gl, gr) = pan_gains_at(pan, values, a + i);
                let (l, r) = if width.is_some() {
                    (l * cos + r * sin, r * cos + l * sin)
                } else {
                    (l, r)
                };
                let c = ac[i] as f64 * gc;
                left[i] = (left[i] as f64 + (l + c) * gl) as f32;
                right[i] = (right[i] as f64 + (r + c) * gr) as f32;
                continue;
            }
            if width.is_some() {
                left[i] = (left[i] as f64 + l * cos + r * sin) as f32;
                right[i] = (right[i] as f64 + r * cos + l * sin) as f32;
            } else {
                left[i] = (left[i] as f64 + l) as f32;
                right[i] = (right[i] as f64 + r) as f32;
            }
            center[i] = (center[i] as f64 + ac[i] as f64 * gc) as f32;
        }
        if end == n {
            break;
        }
        (p0, c0, s0) = (p1, c1, s1);
    }
}

#[cfg(test)]
impl Voice {
    /// the values of param `param` the routes moved in its last block (one for the block, or one a sample; None: no
    /// route moves it)
    pub(crate) fn moved(&self, param: usize) -> Option<&[f32]> {
        self.modulation.moved(param)
    }

    /// the levels of LFO `lfo` at the points of its last block
    pub(crate) fn lfo_values(&self, lfo: usize) -> &[f32] {
        &self.lfos[lfo].values
    }

    /// the knob of the warp of oscillator `osc` through its one-pole, at the start of the next block (NaN: none)
    pub(crate) fn warp_smoothed(&self, osc: usize) -> f64 {
        self.slots.oscs[osc]
            .as_ref()
            .map_or(f64::NAN, |osc| osc.warp_smooth)
    }

    /// the depth of PD of oscillator `osc` through its one-pole, at the start of the next block (NaN: none)
    pub(crate) fn pd_smoothed(&self, osc: usize) -> f64 {
        self.slots.oscs[osc]
            .as_ref()
            .map_or(f64::NAN, |osc| osc.pd_smooth)
    }

    /// the drift of the slave of voice v of oscillator `osc` under Sync at the end of its last block (NaN: none)
    pub(crate) fn warp_drift(&self, osc: usize, v: usize) -> f64 {
        self.slots.oscs[osc]
            .as_ref()
            .map_or(f64::NAN, |osc| osc.drifts[v])
    }

    /// the key of the mix voice v of oscillator `osc` keeps (frame, level, w, the warp of a warped one: mode, a, x),
    /// None: none
    #[allow(clippy::type_complexity)]
    pub(crate) fn kept_mix(
        &self,
        osc: usize,
        v: usize,
    ) -> Option<(i32, usize, f64, Option<(u32, f64, f64)>)> {
        let osc = self.slots.oscs[osc].as_ref()?;
        let (key, warp) = (osc.built[v], osc.warps[v]);
        osc.mixes[v].as_ref().map(|_| {
            let warp = (key.w == WARPED).then_some((warp.mode, warp.a, warp.x));
            (key.frame, key.level, key.w, warp)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // sample k of frame j of `len` samples: a wave of its own (two partials, their phases by j)
    fn sample(j: usize, len: usize, k: usize) -> f64 {
        let x = 2.0 * PI * (k % len) as f64 / len as f64;
        sin((j + 1) as f64 * x + 0.3 * j as f64) + 0.25 * cos(3.0 * x + j as f64)
    }

    // the frames (j, len) one after another as the store lays them out (its last sample before it, its first two
    // after it), in f32; the offsets of their samples 0
    fn frames(frames: &[(usize, usize)]) -> (Vec<f32>, Vec<usize>) {
        let (mut data, mut offsets) = (Vec::new(), Vec::new());
        for &(j, len) in frames {
            offsets.push(data.len() + 1);
            data.extend((0..len + FRAME_GUARD).map(|k| sample(j, len, k + len - 1) as f32));
        }
        (data, offsets)
    }

    // frame (j, len) at the phase ph: linear between its samples (in f32), the last one to the first
    fn at(j: usize, len: usize, ph: f64) -> f64 {
        let x = ph * len as f64;
        let i = floor(x) as usize;
        let (a, b) = (
            sample(j, len, i) as f32 as f64,
            sample(j, len, i + 1) as f32 as f64,
        );
        a + (b - a) * (x - i as f64)
    }

    #[derive(Clone, Copy)]
    struct Fade {
        m: f64,
        dm: f64,
        w: f64,
        dw: f64,
        ph: f64,
        inc: f64,
        d_inc: f64,
        g: f64,
    }

    // 100 samples from sample 10 of a block: the share m of the new frame and the share w of the next level moving,
    // the phase wrapping a few times under a pitch that moves
    const FADE: Fade = Fade {
        m: 0.1,
        dm: 0.008,
        w: 0.2,
        dw: 0.005,
        ph: 0.6,
        inc: 0.07,
        d_inc: 1e-4,
        g: 0.7,
    };
    const S0: usize = 10;
    const S1: usize = 110;

    // `out` after a fade over S0..S1 from frame 0 to frame 1 of a level of `len1` and from frame 2 to frame 3 of
    // one of `len2` (four waves: a window read for another one shows), sample by sample in f64 from the weights of
    // the four; the phase after it
    fn expected(fade: Fade, len1: usize, len2: usize, out: &[f32]) -> (Vec<f64>, f64) {
        let mut expected: Vec<f64> = out.iter().map(|v| *v as f64).collect();
        let (mut ph, mut inc) = (fade.ph, fade.inc);
        for (s, value) in expected.iter_mut().enumerate().take(S1).skip(S0) {
            let n = (s - S0) as f64;
            let (m, w) = (fade.m + fade.dm * n, fade.w + fade.dw * n);
            *value += fade.g
                * ((1.0 - m) * (1.0 - w) * at(0, len1, ph)
                    + m * (1.0 - w) * at(1, len1, ph)
                    + (1.0 - m) * w * at(2, len2, ph)
                    + m * w * at(3, len2, ph));
            ph += inc;
            if ph >= 1.0 {
                ph -= 1.0;
            }
            inc += fade.d_inc;
        }
        (expected, ph)
    }

    fn expect_close(out: &[f32], expected: &[f64], tolerance: f64) {
        for (s, (value, expected)) in out.iter().zip(expected).enumerate() {
            assert!(
                (*value as f64 - expected).abs() < tolerance,
                "sample {s}: {value}, not {expected}"
            );
        }
    }

    #[test]
    fn render22_fades_between_the_frames_of_two_levels_of_other_lengths() {
        let (len1, len2) = (64, 32);
        let (t, o) = frames(&[(0, len1), (1, len1), (2, len2), (3, len2)]);
        let mut out = vec![0.5; 128];
        let (expected, phase) = expected(FADE, len1, len2, &out);
        let Fade {
            m,
            dm,
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
        } = FADE;
        let ph = render22(
            &t,
            o[0],
            o[1],
            len1 as f64,
            o[2],
            o[3],
            len2 as f64,
            m,
            dm,
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
            &mut out,
            S0,
            S1,
        );
        expect_close(&out, &expected, 1e-6);
        assert_eq!(ph, phase);
    }

    // the phases render11 steps over s0..s1 (in a buffer from s0, as warp_phases writes them unwarped)
    fn stepped(ph: f64, inc: f64, d_inc: f64, s0: usize, s1: usize) -> Vec<u32> {
        let mut buf = vec![0; s1 + 4];
        let mut phases = Phases::new(ph, inc, d_inc);
        let mut s = s0;
        while s < s1 {
            phases.group().store(&mut buf[s..s + 4]);
            phases.next();
            s += 4;
        }
        buf
    }

    #[test]
    fn the_warped_loops_on_phases_as_they_are_play_the_bits_of_the_loops_of_no_warp() {
        let (len1, len2) = (64, 32);
        let (t, o) = frames(&[(0, len1), (1, len1), (2, len2)]);
        let Fade {
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
            ..
        } = FADE;
        let phases = stepped(ph, inc, d_inc, S0, S1);
        let (mut plain, mut warped) = (vec![0.5; 128], vec![0.5; 128]);
        render11(&t, o[0], len1 as f64, ph, inc, d_inc, g, &mut plain, S0, S1);
        render11_warped(&t, o[0], len1 as f64, &phases, g, &mut warped, S0, S1);
        assert_eq!(plain, warped);
        render21_same(
            &t,
            o[0],
            len1 as f64,
            o[1],
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
            &mut plain,
            S0,
            S1,
        );
        render21_same_warped(
            &t,
            o[0],
            len1 as f64,
            o[1],
            w,
            dw,
            &phases,
            g,
            &mut warped,
            S0,
            S1,
        );
        assert_eq!(plain, warped);
        render21(
            &t,
            o[0],
            len1 as f64,
            o[2],
            len2 as f64,
            w,
            dw,
            ph,
            inc,
            d_inc,
            g,
            &mut plain,
            S0,
            S1,
        );
        render21_warped(
            &t,
            o[0],
            len1 as f64,
            o[2],
            len2 as f64,
            w,
            dw,
            &phases,
            g,
            &mut warped,
            S0,
            S1,
        );
        assert_eq!(plain, warped);
    }

    #[test]
    fn the_warped_fade_between_the_frames_of_two_levels_reads_all_four() {
        // (as render22 in doubles: the same mix of the four, in f32 lanes)
        for (len1, len2) in [(64, 32), (64, 64)] {
            let (t, o) = frames(&[(0, len1), (1, len1), (2, len2), (3, len2)]);
            let mut out = vec![0.5; 128];
            let (expected, phase) = expected(FADE, len1, len2, &out);
            let Fade {
                m,
                dm,
                w,
                dw,
                ph,
                inc,
                d_inc,
                g,
            } = FADE;
            let phases = stepped(ph, inc, d_inc, S0, S1);
            let offsets = [o[0], o[1], o[2], o[3]];
            render22_warped(
                &t,
                offsets,
                len1 as f64,
                len2 as f64,
                (m, dm),
                (w, dw),
                None,
                &phases,
                g,
                &mut out,
                S0,
                S1,
            );
            expect_close(&out, &expected, 1e-5);
            assert!((Phases::new(ph, inc, d_inc).end(inc, d_inc, S1 - S0) - phase).abs() < 1e-12);
        }
    }

    #[test]
    fn a_quantized_segment_is_its_reads_but_where_a_step_jumps() {
        // render_table_quantized and render_levels_quantized (a fade into frame 1 until a sample, the share of the
        // next level moving) against the reads at the phases of the map: the bits but within two samples of a jump
        // (smoothed there), the bits everywhere in a segment with none; the phase after it the one of the read loops
        let (data, offsets) = frames(&[(0, 2048), (1, 2048), (2, 1024), (3, 1024)]);
        let levels = Levels {
            frames: 2,
            harmonics: vec![1, 1],
            lengths: vec![2048, 1024],
            offsets: vec![0, offsets[2] as i32 - 1],
            data,
            rate: 48000.0,
        };
        let (s0, s1, g) = (5, 101, 0.7);
        let (w0, dw, until, m, dm) = (0.2, 0.004, 40, 0.3, 0.01);
        let p = warp::param(warp::QUANTIZE, 0.75);
        // (jumps every 48 samples, or none)
        for (ph, inc, d_inc) in [(0.6, 0.007, 0.0), (0.6, 0.007, 2e-6), (0.4, 0.0002, 0.0)] {
            let mut phases = vec![0u32; 140];
            let mut ys = vec![0.0; 140];
            let edges = warp::quantize_phases(p, 0.0, ph, inc, d_inc, false, &mut phases, &mut ys, s0, s1);
            assert_eq!(edges, inc > 0.001);
            let mapped = &phases[warp::EXT..];
            let warp = (p, 0.0, ph, inc, d_inc);
            let (mut work_phases, mut work_ys) = (vec![0u32; 140], vec![0.0; 140]);
            let mut steps = Steps {
                values: vec![0.0; 140],
                jumps: vec![0.0; 140],
            };
            let end = fixed_end(ph, inc, d_inc, s0, s1);
            // (on a table, and on the levels)
            let mut plain = [vec![0.25f32; 140], vec![0.25f32; 140]];
            let mut smoothed = plain.clone();
            render11_warped(&levels.data, 1, 2048.0, mapped, g, &mut plain[0], s0, s1);
            let table_end = render_table_quantized(
                &levels.data,
                1,
                2048.0,
                warp,
                false,
                (&mut work_phases, &mut work_ys, &mut steps),
                g,
                &mut smoothed[0],
                s0,
                s1,
            );
            render_fade_warped(
                &levels,
                0,
                w0,
                dw,
                1,
                (0, m, dm),
                mapped,
                g,
                &mut plain[1],
                s0,
                until,
            );
            let w = w0 + dw * (until - s0) as f64;
            render_span_warped(&levels, 0, w, dw, 1, mapped, g, &mut plain[1], until, s1);
            let fade = Some((until, (0, m, dm)));
            let levels_end = render_levels_quantized(
                &levels,
                0,
                (w0, dw),
                1,
                fade,
                warp,
                false,
                (&mut work_phases, &mut work_ys, &mut steps),
                g,
                &mut smoothed[1],
                s0,
                s1,
            );
            assert_eq!((table_end, levels_end), (end, end));
            let step = |b: usize| floor(ys[b] as f64 + 0.5);
            for (plain, smoothed) in plain.iter().zip(&smoothed) {
                let mut near = 0;
                for s in s0..s1 {
                    if (s..s + 4).all(|b| step(b) == step(b + 1)) {
                        assert_eq!(smoothed[s], plain[s], "sample {s}");
                    } else {
                        near += (smoothed[s] != plain[s]) as usize;
                    }
                }
                assert_eq!(near > 0, edges);
                assert_eq!(smoothed[..s0], plain[..s0]);
                assert_eq!(smoothed[s1..], plain[s1..]);
            }
        }
    }

    #[test]
    fn the_samples_a_quantized_segment_reads_either_side_of_it_are_the_frame_and_the_levels_played_there() {
        // render_levels_quantized reads two samples before its segment and two after it (the jumps at its edges): a
        // fade into frame 1 from s0 (a point) leaves those before it on frame 0 alone, as the segment before played
        // them, not past it (a share of the fade under 0); the share of the next level a line to 1 at s1 leaves those
        // after it on that level alone, as the segment after plays them, not past it (a share over 1)
        let (data, offsets) = frames(&[(0, 2048), (1, 2048), (2, 1024), (3, 1024)]);
        let levels = Levels {
            frames: 2,
            harmonics: vec![1, 1],
            lengths: vec![2048, 1024],
            offsets: vec![0, offsets[2] as i32 - 1],
            data,
            rate: 48000.0,
        };
        let (s0, s1, g) = (5, 101, 0.7);
        let p = warp::param(warp::QUANTIZE, 0.75);
        let (ph, inc, dw) = (0.6, 0.007, 1.0 / 256.0);
        let warp = (p, 0.0, ph, inc, 0.0);
        let (mut phases, mut ys) = (vec![0u32; 140], vec![0.0; 140]);
        let edges = warp::quantize_phases(p, 0.0, ph, inc, 0.0, false, &mut phases, &mut ys, s0, s1);
        assert!(edges);
        let ext = warp::EXT;
        // (w0, the fade, the samples either side at their buffer index and the share of the level and the frame
        // they play)
        for (w0, fade, (b0, b1), (w, k)) in [
            (0.0, Some((40, (0, 0.0, 0.01))), (s0, s0 + ext), (0.0, 0)),
            (0.625, None, (s1 + ext, s1 + 2 * ext), (1.0, 1)),
        ] {
            let mut steps = Steps {
                values: vec![0.0; 140],
                jumps: vec![0.0; 140],
            };
            let (mut work_phases, mut work_ys) = (vec![0u32; 140], vec![0.0; 140]);
            let mut out = vec![0.0f32; 140];
            let work = (&mut work_phases[..], &mut work_ys[..], &mut steps);
            render_levels_quantized(
                &levels,
                0,
                (w0, dw),
                1,
                fade,
                warp,
                false,
                work,
                g,
                &mut out,
                s0,
                s1,
            );
            let mut expected = vec![0.0f32; 140];
            render_span_warped(&levels, 0, w, 0.0, k, &phases, g, &mut expected, b0, b1);
            let bits = |x: &[f32]| x.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
            assert_eq!(bits(&steps.values[b0..b1]), bits(&expected[b0..b1]), "{w0}");
        }
    }

    #[test]
    fn a_table_under_a_still_map_in_one_loop_is_the_bits_of_its_two_passes() {
        // render11_mapped against warp_phases (Sync: sync_phases of a still ratio, no drift) then render11_warped: a
        // bend at a of either sign, PWM and Sync, a pitch still and one that moves, spans from any sample of a block,
        // of lengths no group of 4 ends and longer than SPAN, over an output that has a sound already; the phase after
        // them too
        let (data, offsets) = frames(&[(0, 2048), (1, 512)]);
        let cases = [
            (warp::BEND_UP, 0.56),
            (warp::BEND_BOTH, -0.3),
            (warp::PWM, 2.0),
            (warp::PWM, 37.5),
            (warp::SYNC, 1.7),
            (warp::SYNC, 16.0),
        ];
        let spans = [(0, 128), (3, 61), (10, 11), (1, SPAN + 139)];
        for (mode, param) in cases {
            for (frame, len) in [(0, 2048.0), (1, 512.0)] {
                for d_inc in [0.0, 3e-7] {
                    for (s0, s1) in spans {
                        let (ph, inc, g) = (0.37, 0.0123, 0.7);
                        let mut two = vec![0.25f32; s1 + 4];
                        let mut one = two.clone();
                        let mut phases = vec![0u32; s1 + 4];
                        let end = if mode == warp::SYNC {
                            let line = warp::SyncLine {
                                k: param,
                                dk: 0.0,
                                step: 0.0,
                                // (no drift: none read)
                                before: 0,
                            };
                            warp::sync_phases(line, 0.0, ph, inc, d_inc, &mut phases, s0, s1).0
                        } else {
                            // (the line of PWM is its edge: 1 / the slope)
                            let bend = warp::bends(mode);
                            let line = if bend { param } else { 1.0 / param };
                            warp::warp_phases(bend, line, 0.0, ph, inc, d_inc, &mut phases, s0, s1)
                        };
                        render11_warped(&data, offsets[frame], len, &phases, g, &mut two, s0, s1);
                        // (the param of a segment: of PWM its edge)
                        let line = if mode == warp::PWM { 1.0 / param } else { param };
                        let table = (&data[..], offsets[frame], len);
                        let mapped = render_table_mapped(
                            mode, table.0, table.1, table.2, line, ph, inc, d_inc, g, &mut one, s0, s1,
                        );
                        let bits = |out: &[f32]| out.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
                        assert_eq!(bits(&one), bits(&two), "mode {mode} at {param}, {s0}..{s1}");
                        assert_eq!(
                            mapped.to_bits(),
                            end.to_bits(),
                            "mode {mode} at {param}, {s0}..{s1}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_length_no_table_has_is_read_in_doubles_through_the_warp_too() {
        let len = 48;
        let (t, o) = frames(&[(0, len)]);
        let Fade { ph, inc, g, .. } = FADE;
        let phases = stepped(ph, inc, 0.0, S0, S1);
        let (mut plain, mut warped) = (vec![0.5; 128], vec![0.5; 128]);
        render11(&t, o[0], len as f64, ph, inc, 0.0, g, &mut plain, S0, S1);
        render11_warped(&t, o[0], len as f64, &phases, g, &mut warped, S0, S1);
        // (the phases of the lanes against those of doubles: within 2^-32 of a cycle a sample)
        expect_close(
            &warped,
            &plain.iter().map(|v| *v as f64).collect::<Vec<_>>(),
            1e-6,
        );
    }

    #[test]
    fn render22_same_fades_between_the_frames_of_two_levels_in_its_lanes() {
        let len = 64;
        let (t, o) = frames(&[(0, len), (1, len), (2, len), (3, len)]);
        // the level moving (the morph and the level lanes step) and still (their product steps by its sums)
        for dw in [FADE.dw, 0.0] {
            let fade = Fade { dw, ..FADE };
            let mut out = vec![0.5; 128];
            let (expected, phase) = expected(fade, len, len, &out);
            let Fade {
                m,
                dm,
                w,
                ph,
                inc,
                d_inc,
                g,
                ..
            } = fade;
            let ph = render22_same(
                &t,
                [o[0], o[1], o[2], o[3]],
                len as f64,
                m,
                dm,
                w,
                dw,
                ph,
                inc,
                d_inc,
                g,
                &mut out,
                S0,
                S1,
            );
            // (in f32: the weights stepped by sums)
            expect_close(&out, &expected, 1e-5);
            assert_eq!(ph, phase);
        }
    }

    #[test]
    fn a_warped_mix_rendered_over_half_its_cycle_is_the_one_of_all_of_it() {
        // the passes over samples 0..=length / 2, the others their mirrors: the bits of the passes over the whole
        // cycle in pieces of a block, as they were (a bend of each a, its levels by the slope of each sample on two
        // levels, the second half as long, and on one; the guard after the cycle aside: the mirror of sample 0)
        for length in [512, 1024, 4096] {
            let (data, offsets) = frames(&[(0, length), (2, length / 2)]);
            let first = (offsets[0], length as f64);
            for a in [-0.8, -0.48, -0.1] {
                for second in [Some((offsets[1], (length / 2) as f64)), None] {
                    let local = warp::LocalLevels {
                        x0: 9.3,
                        dx: 0.0,
                        f0: -3.5,
                        df: 0.0,
                        top: 27.0,
                        lo: 8.0,
                        hi: 13.0,
                    };
                    let (mut phases, mut shares) = (vec![0; 132], vec![0.0; 132]);
                    let mut half = vec![0.0; length + FRAME_GUARD];
                    render_warped_cycle(
                        &data,
                        first,
                        second,
                        a,
                        &local,
                        length,
                        &mut phases,
                        &mut shares,
                        &mut half,
                    );
                    let mut whole = vec![0.0; length + FRAME_GUARD];
                    let inc = 1.0 / length as f64;
                    let mut c = 0;
                    while c < length {
                        let n = 128.min(length - c);
                        let (ph, out) = (c as f64 * inc, &mut whole[1 + c..1 + c + n]);
                        if let Some((o2, len2)) = second {
                            warp::local_phases(a, 0.0, &local, ph, inc, 0.0, &mut phases, &mut shares, 0, n);
                            render21_shared_warped(
                                &data, first.0, first.1, o2, len2, &phases, &shares, 1.0, out, 0, n,
                            );
                        } else {
                            warp::warp_phases(true, a, 0.0, ph, inc, 0.0, &mut phases, 0, n);
                            render11_warped(&data, first.0, first.1, &phases, 1.0, out, 0, n);
                        }
                        c += n;
                    }
                    let bits = |mix: &[f32]| mix.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
                    assert!(whole[1..=length].iter().all(|v| *v != 0.0));
                    assert_eq!(
                        bits(&half[..=length]),
                        bits(&whole[..=length]),
                        "{length} at {a}, two levels: {}",
                        second.is_some()
                    );
                }
            }
        }
    }

    #[test]
    fn a_warped_mix_of_the_cycle_kept_is_the_one_rendered_alone() {
        // the cycle kept once (the phases, the frame on its two levels, the levels of the slopes), then the mix of
        // each pitch of it: the bits of render_warped_cycle of that pitch (a bend of each a on two levels and on one,
        // pitches whose levels are cut at 0, at the top and at the floor, one of -0; a frame with zeros of both signs)
        for length in [512, 1024, 4096] {
            let (mut data, offsets) = frames(&[(0, length), (2, length / 2)]);
            for (k, o) in offsets.iter().enumerate() {
                (data[o + 7], data[o + 8], data[o + 9]) = (0.0, -0.0, if k == 0 { -0.0 } else { 0.0 });
                (data[o + 40], data[o + 41]) = (-0.0, -0.0);
            }
            let first = (offsets[0], length as f64);
            for a in [-0.8, -0.48, -0.1] {
                for second in [Some((offsets[1], (length / 2) as f64)), None] {
                    let mut shared = Shared::default();
                    let key = CycleKey {
                        serial: 1,
                        data: data.as_ptr() as usize,
                        a: f64::to_bits(a),
                        length,
                        first: (first.0, length),
                        second: second.map(|(o, len)| (o, len as usize)),
                    };
                    let (mut phases, mut shares) = (vec![0; 132], vec![0.0; 132]);
                    for (n, (x0, f0, top)) in [
                        (9.3, -3.5, 27.0),
                        (9.31, -3.5, 27.0),
                        (12.9, 1.25, 27.0),
                        (8.2, -3.5, 10.5),
                        (-0.0, -3.5, 27.0),
                        (1.5, -3.5, 27.0),
                        (11.0, 6.0, 27.0),
                    ]
                    .into_iter()
                    .enumerate()
                    {
                        let local = warp::LocalLevels {
                            x0,
                            dx: 0.0,
                            f0,
                            df: 0.0,
                            top,
                            lo: 8.0,
                            hi: 13.0,
                        };
                        let mut alone = vec![0.0; length + FRAME_GUARD];
                        render_warped_cycle(
                            &data,
                            first,
                            second,
                            a,
                            &local,
                            length,
                            &mut phases,
                            &mut shares,
                            &mut alone,
                        );
                        let (i, filled) = shared.cycle(key).unwrap();
                        assert_eq!(filled, n > 0);
                        let kept = &mut shared.cycles[i];
                        if !filled {
                            fill_warped_cycle(&data, first, second, a, length, &mut phases, kept);
                            kept.key = Some(key);
                        }
                        // (a mix out of the pool has what it had)
                        let mut of_kept = vec![0.5; length + FRAME_GUARD];
                        apply_warped_cycle(kept, second.map(|_| &local), length, &mut shares, &mut of_kept);
                        let bits = |mix: &[f32]| mix.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
                        assert_eq!(
                            bits(&of_kept[1..=length]),
                            bits(&alone[1..=length]),
                            "{length} at {a}, x {x0}, two levels: {}",
                            second.is_some()
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_loop_at_a_gain_of_0_adds_nothing_and_steps_its_phase_as_it_renders() {
        // every loop of a voice read directly or from a table, at a gain of 0 against the same at 0.7: no sample
        // touched, the phase after it the same bits. Lengths in fixed point and not (phase_loop!), a still pitch and
        // one that moves, spans from any sample, of lengths no group of 4 ends and longer than SPAN
        let spans = [(0, 128), (3, 61), (10, 11), (5, 5), (1, SPAN + 139)];
        let bits = |out: &[f32]| out.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
        for (len1, len2) in [(64, 32), (64, 64), (48, 24), (48, 48)] {
            let (t, o) = frames(&[(0, len1), (1, len1), (2, len2), (3, len2)]);
            let (l1, l2) = (len1 as f64, len2 as f64);
            for d_inc in [0.0, 3e-7, -2e-6] {
                for (s0, s1) in spans {
                    let (ph, inc, m, dm, w, dw) = (0.37, 0.0123, 0.1, 0.008, 0.2, 0.005);
                    let render = |g: f64, out: &mut [f32]| -> [f64; 7] {
                        [
                            render11(&t, o[0], l1, ph, inc, d_inc, g, out, s0, s1),
                            render21_same(&t, o[0], l1, o[1], w, dw, ph, inc, d_inc, g, out, s0, s1),
                            render21(&t, o[0], l1, o[2], l2, w, dw, ph, inc, d_inc, g, out, s0, s1),
                            render22_same(
                                &t,
                                [o[0], o[1], o[0], o[1]],
                                l1,
                                m,
                                dm,
                                w,
                                dw,
                                ph,
                                inc,
                                d_inc,
                                g,
                                out,
                                s0,
                                s1,
                            ),
                            render22(
                                &t, o[0], o[1], l1, o[2], o[3], l2, m, dm, w, dw, ph, inc, d_inc, g, out, s0,
                                s1,
                            ),
                            render11_mapped::<true>(
                                &t,
                                o[0],
                                l1,
                                (0.56, 0.0),
                                ph,
                                inc,
                                d_inc,
                                g,
                                out,
                                s0,
                                s1,
                            ),
                            render11_mapped::<false>(
                                &t,
                                o[0],
                                l1,
                                (2.5, warp::TOP),
                                ph,
                                inc,
                                d_inc,
                                g,
                                out,
                                s0,
                                s1,
                            ),
                        ]
                    };
                    // (render11_mapped reads tables in fixed point only)
                    let loops = if fixed(l1) { 7 } else { 5 };
                    let mut silent = vec![0.25f32; s1 + 4];
                    let mut sounding = silent.clone();
                    let before = bits(&silent);
                    let (zero, rendered) = (render(0.0, &mut silent), render(0.7, &mut sounding));
                    assert_eq!(bits(&silent), before, "{len1}/{len2}, {d_inc}, {s0}..{s1}");
                    for k in 0..loops {
                        assert_eq!(
                            zero[k].to_bits(),
                            rendered[k].to_bits(),
                            "loop {k}: {len1}/{len2}, {d_inc}, {s0}..{s1}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_phases_of_a_warp_end_where_a_loop_at_a_gain_of_0_puts_them() {
        // warp_phases (a bend, PWM, still or moving) and local_phases (a bend of a < 0) end at fixed_end: the phase of
        // a warped voice at a gain of 0 (render_voices_warped, render_local_warped)
        let line = |length: f64| warp::LocalLine {
            most: (0.4, 0.9),
            x: (3.2, 4.1),
            harmonics: (5.5, 4.8),
            top: 10.0,
            length,
        };
        for d_inc in [0.0, 3e-7] {
            for (s0, s1) in [(0, 128), (3, 61), (10, 11), (1, SPAN + 139)] {
                let (ph, inc) = (0.61, 0.0071);
                let end = fixed_end(ph, inc, d_inc, s0, s1);
                let mut phases = vec![0u32; s1 + 4];
                let mut shares = vec![0f32; s1 + 4];
                for (bend, p0, dp) in [
                    (true, 0.56, 0.0),
                    (true, -0.3, 1e-4),
                    (false, 2.0, 0.0),
                    (false, 1.4, -2e-4),
                ] {
                    let warped = warp::warp_phases(bend, p0, dp, ph, inc, d_inc, &mut phases, s0, s1);
                    assert_eq!(warped.to_bits(), end.to_bits(), "bend {bend} at {p0}, {s0}..{s1}");
                }
                let local = warp::local_levels(&line((s1 - s0) as f64));
                let warped = warp::local_phases(
                    -0.4,
                    1e-4,
                    &local,
                    ph,
                    inc,
                    d_inc,
                    &mut phases,
                    &mut shares,
                    s0,
                    s1,
                );
                assert_eq!(warped.to_bits(), end.to_bits(), "local, {s0}..{s1}");
            }
        }
    }

    // mix_osc_panned as it was, a sample at a time (the bits its lanes keep)
    fn mix_osc_panned_plain(
        s: &mut Scratch,
        a: usize,
        b: usize,
        width: Option<(f64, f64)>,
        gain: &[f32],
        pan: Pan,
        values: &[f32],
    ) {
        let Scratch {
            bus: Bus { left, right, .. },
            a_left,
            a_right,
            a_center,
            ..
        } = s;
        let (cos, sin) = width.unwrap_or((1.0, 0.0));
        for i in a..b {
            let g = read(gain, i) as f64;
            let (gl, gr) = pan_gains_at(pan, values, i);
            let (l, r, c) = (a_left[i] as f64, a_right[i] as f64, a_center[i] as f64);
            let (l, r) = if width.is_some() {
                (l * cos + r * sin, r * cos + l * sin)
            } else {
                (l, r)
            };
            left[i] = (left[i] as f64 + (l + c) * (g * gl)) as f32;
            right[i] = (right[i] as f64 + (r + c) * (g * gr)) as f32;
        }
    }

    #[test]
    fn the_lanes_of_a_pan_off_the_centre_are_the_bits_of_its_samples_one_by_one() {
        // a still pan (an end too) and one that moves past its ends, a width or none, a gain still or moving, spans
        // from any sample of a block and of any length
        const N: usize = 140;
        let mut seed = 0x2545_f491_u64;
        let mut random = move || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        let mut signal = |scale: f64| {
            (0..N)
                .map(|_| ((random() - 0.5) * scale) as f32)
                .collect::<Vec<_>>()
        };
        let channels = [signal(2.0), signal(2.0), signal(1.0), signal(0.5), signal(0.5)];
        let moving: Vec<f32> = signal(2.6);
        let gains = signal(1.0).iter().map(|v| v + 0.5).collect::<Vec<f32>>();
        let scratch = || {
            let mut s = Scratch::default();
            let [a_left, a_right, a_center, left, right] = channels.clone();
            (s.a_left, s.a_right, s.a_center) = (a_left, a_right, a_center);
            (s.bus.left, s.bus.right) = (left, right);
            s
        };
        let pans = [
            Pan::Still(pan_gains(0.4).0, pan_gains(0.4).1),
            Pan::Still(0.0, pan_gains(1.0).1),
            Pan::Moving,
        ];
        for pan in pans {
            for width in [None, Some((cos(0.4), sin(0.4)))] {
                for gain in [&[0.7f32][..], &gains[..]] {
                    for (a, b) in [(0, 128), (3, 64), (5, 7), (2, 2), (1, 133)] {
                        let (mut lanes, mut plain) = (scratch(), scratch());
                        mix_osc_panned(&mut lanes, a, b, width, gain, pan, &moving);
                        mix_osc_panned_plain(&mut plain, a, b, width, gain, pan, &moving);
                        let bits = |out: &[f32]| out.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
                        let at = format!("width {}, gain of {}, {a}..{b}", width.is_some(), gain.len());
                        assert_eq!(bits(&lanes.bus.left), bits(&plain.bus.left), "left: {at}");
                        assert_eq!(bits(&lanes.bus.right), bits(&plain.bus.right), "right: {at}");
                    }
                }
            }
        }
    }
}
