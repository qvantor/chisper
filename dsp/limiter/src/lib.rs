//! The master limiter (the goldens hold its sound): a stereo linked, true peak (its interpolation in f32, the
//! gain in doubles: under the ceiling the output is the input to the bit), lookahead brickwall limiter that skips the blocks of silence once it has let go. A unit of
//! the chain core (dsp/chain)

#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;

use alloc::{vec, vec::Vec};

use dsp_core::consts::CEILING;
use dsp_core::finite;
use dsp_core::true_peak::{StereoTruePeak, TRUE_PEAK_DELAY, TRUE_PEAK_TAPS};
use jsmath::{exp, log10, pow, round};

const LOOKAHEAD: f64 = 0.002;
const HOLD: f64 = 0.02;
const FAST_RELEASE: f64 = 0.05;
const SLOW: f64 = 0.5;
const RECENT: f64 = 0.25;
const RELEASED_DB: f64 = 1e-4;
// the samples between two looks at whether the gain path is steady (a block after a release may get there)
const STEADY_CHECK: usize = 32;

// the larger and the smaller of two values that are never NaN nor zeros of two signs: the bits of jsmath's max and
// min in a comparison and a select. The levels are +0 or more (the true peaks of `abs`, one that is NaN `f32::MAX`:
// `StereoTruePeak::channel`), the bounds of the output ±CEILING; a debug build (cargo test) checks it
#[inline(always)]
fn larger(a: f64, b: f64) -> f64 {
    debug_assert!(comparable(a, b), "larger({a}, {b})");
    if a > b {
        a
    } else {
        b
    }
}

#[inline(always)]
fn smaller(a: f64, b: f64) -> f64 {
    debug_assert!(comparable(a, b), "smaller({a}, {b})");
    if a < b {
        a
    } else {
        b
    }
}

// neither is NaN and they are not zeros of two signs
fn comparable(a: f64, b: f64) -> bool {
    !a.is_nan() && !b.is_nan() && (a != b || a.to_bits() == b.to_bits())
}

// the max of the last `length` values (van Herk/Gil-Werman): the values come in blocks of `length`, the window is a
// suffix of the block before and the start of the one coming in. Its values are +0 or more, never NaN (the true
// peaks, the dB over the ceiling): their max is the same bits whichever way it is taken, and the values before the
// first are a block of +0
#[cfg_attr(test, derive(Clone))]
struct SlidingMax {
    // before `at` the values of the block coming in, from `at` on the max of each suffix of the block before
    values: Vec<f64>,
    at: usize,
    // the max of the block coming in
    prefix: f64,
}

impl SlidingMax {
    fn new(length: usize) -> SlidingMax {
        let mut max = SlidingMax {
            values: vec![0.0; length],
            at: 0,
            prefix: 0.0,
        };
        // a block of +0 closed as it is made (nothing changes): a function of a core compiles on its first call, and
        // the warm-up of the chain (chain-prewarm.ts) is shorter than the window of `recent` and of `held` at 176.4
        // kHz and over; `close` compiles with the core, not in the block of the first loud sound
        max.close();
        max
    }

    #[inline(always)]
    fn next(&mut self, value: f64) -> f64 {
        self.values[self.at] = value;
        self.prefix = larger(value, self.prefix);
        self.at += 1;
        if self.at == self.values.len() {
            return self.close();
        }
        larger(self.values[self.at], self.prefix)
    }

    // the block coming in is whole (its max is the window's): the max of each of its suffixes, a new block starts. A
    // block of +0 (its max +0) is its own suffixes: no pass (so `recent` closes while nothing went over the ceiling,
    // `held` in a silence; under limiting each close is a pass over the whole window)
    #[cold]
    #[inline(never)]
    fn close(&mut self) -> f64 {
        let max = self.prefix;
        if max > 0.0 {
            let mut suffix = 0.0;
            for value in self.values.iter_mut().rev() {
                suffix = larger(*value, suffix);
                *value = suffix;
            }
            self.prefix = 0.0;
        }
        self.at = 0;
        max
    }

    // it holds only +0 (`values[at]` is the largest of the suffixes, `prefix` of the values coming in): the max of
    // its window since a +0 came in, and of a +0 from then on
    fn still(&self) -> bool {
        self.prefix == 0.0 && self.values[self.at] == 0.0
    }

    // as `n` values of +0 while it is still: the place in its block goes on (a block of +0 closes as it was; a
    // division only where it goes around)
    fn skip(&mut self, n: usize) {
        let at = self.at + n;
        let length = self.values.len();
        self.at = if at < length { at } else { at % length };
    }

    fn clear(&mut self) {
        self.values.fill(0.0);
        self.at = 0;
        self.prefix = 0.0;
    }
}

// the mean of the last `length` values, from 1; the sum is summed up again once per pass
struct Boxcar {
    values: Vec<f64>,
    sum: f64,
    index: usize,
}

impl Boxcar {
    fn new(length: usize) -> Boxcar {
        Boxcar {
            values: vec![1.0; length],
            sum: length as f64,
            index: 0,
        }
    }

    #[inline(always)]
    fn next(&mut self, value: f64) -> f64 {
        let length = self.values.len();
        self.sum += value - self.values[self.index];
        self.values[self.index] = value;
        self.index += 1;
        if self.index == length {
            self.index = 0;
            self.sum = 0.0;
            for v in &self.values {
                self.sum += *v;
            }
        }
        self.sum / length as f64
    }

    // every value is 1 and their sum exactly their count: 1 in, 1 out
    fn settled(&self) -> bool {
        self.sum == self.values.len() as f64 && self.values.iter().all(|&value| value == 1.0)
    }

    // as `n` values of 1 while it is settled: the index goes on (where the sum is summed up again)
    fn skip(&mut self, n: usize) {
        self.index = (self.index + n) % self.values.len();
    }

    fn clear(&mut self) {
        self.values.fill(1.0);
        self.sum = self.values.len() as f64;
        self.index = 0;
    }
}

// a whole number of samples of delay
struct Delay {
    buffer: Vec<f64>,
    index: usize,
}

impl Delay {
    fn new(length: usize) -> Delay {
        Delay {
            buffer: vec![0.0; length],
            index: 0,
        }
    }

    #[inline(always)]
    fn next(&mut self, value: f64) -> f64 {
        let delayed = self.buffer[self.index];
        self.buffer[self.index] = value;
        self.index += 1;
        if self.index == self.buffer.len() {
            self.index = 0;
        }
        delayed
    }

    // as `n` samples of +0 while it holds only +0
    fn skip(&mut self, n: usize) {
        self.index = (self.index + n) % self.buffer.len();
    }

    fn clear(&mut self) {
        self.buffer.fill(0.0);
        self.index = 0;
    }
}

pub struct Limiter {
    pub latency: usize,
    peaks: StereoTruePeak,
    held: SlidingMax,
    recent: SlidingMax,
    smooth1: Boxcar,
    smooth2: Boxcar,
    delay_l: Delay,
    delay_r: Delay,
    fast_release: f64,
    slow_coefficient: f64,
    fast: f64,
    slow: f64,
    last_peak: f64,
    last_over: f64,
    last_attenuation: f64,
    last_gain: f64,
    // the samples of +0 on both sides the last blocks ended with (a −0 or a NaN ends them: rendered as any sample),
    // as many as `rest_after` at least (its delay lines and the history of its true peaks hold only +0 then)
    zeros: usize,
    rest_after: usize,
    // it has let go and its input has been +0 long enough: a block of +0 changes nothing but the places in its
    // rings, it is skipped (`skip`), its output +0
    rest: bool,
    // its gain path is steady (`steadies`): while no true peak goes over the ceiling a sample is its peaks and its
    // delayed input, the rings of the gain path only move on (`ahead` samples they are behind)
    steady: bool,
    ahead: usize,
    // the plain path at every sample (the cargo tests: what the steady one skips)
    #[cfg(test)]
    plain: bool,
}

impl Limiter {
    pub fn new(sample_rate: f64) -> Limiter {
        let lookahead = round(LOOKAHEAD * sample_rate);
        let average1 = jsmath::floor(lookahead / 2.0) + 1.0;
        let average2 = lookahead + 2.0 - average1;
        let latency = lookahead as usize + TRUE_PEAK_DELAY;
        Limiter {
            latency,
            peaks: StereoTruePeak::new(CEILING),
            held: SlidingMax::new((lookahead + 1.0 + round(HOLD * sample_rate)) as usize),
            recent: SlidingMax::new(round(RECENT * sample_rate) as usize),
            smooth1: Boxcar::new(average1 as usize),
            smooth2: Boxcar::new(average2 as usize),
            delay_l: Delay::new(latency),
            delay_r: Delay::new(latency),
            fast_release: exp(-1.0 / (FAST_RELEASE * sample_rate)),
            slow_coefficient: 1.0 - exp(-1.0 / (SLOW * sample_rate)),
            fast: 0.0,
            slow: 0.0,
            last_peak: 0.0,
            last_over: 0.0,
            last_attenuation: 0.0,
            last_gain: 1.0,
            zeros: 0,
            rest_after: latency.max(TRUE_PEAK_TAPS),
            rest: false,
            steady: false,
            ahead: 0,
            #[cfg(test)]
            plain: false,
        }
    }

    pub fn process(&mut self, in_l: &[f32], in_r: &[f32], out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len();
        if self.rest && zero(&in_l[..n]) && zero(&in_r[..n]) {
            out_l.fill(0.0);
            out_r.fill(0.0);
            self.skip(n);
            return;
        }
        self.render_block(in_l, in_r, out_l, out_r);
    }

    // a block rendered sample by sample, then whether the limiter rests
    fn render_block(&mut self, in_l: &[f32], in_r: &[f32], out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len();
        self.render(in_l, in_r, out_l, out_r);
        let tail = in_l[..n]
            .iter()
            .zip(&in_r[..n])
            .rev()
            .take_while(|(l, r)| l.to_bits() == 0 && r.to_bits() == 0)
            .count();
        self.zeros = if tail == n {
            self.zeros.saturating_add(n)
        } else {
            tail
        };
        self.rest = self.at_rest();
    }

    // (no NaN reaches its comparisons: the levels are +0 or more, the samples finite). While the gain path is steady
    // (looked at every STEADY_CHECK samples) a sample is its true peaks and its delayed input clamped: its gain is
    // exactly 1, the rings of `recent` and the boxcars hold +0 and 1 and only move on (as `skip` moves them, once:
    // `ahead`). A peak over the ceiling leaves it at once: the rings where the samples before put them, that sample
    // and the next on the plain path. The same bits as the plain path at every sample (the cargo test
    // `the_steady_path_is_the_plain_one`); one function, both paths compiled at the first call (chain-prewarm.ts)
    fn render(&mut self, in_l: &[f32], in_r: &[f32], out_l: &mut [f32], out_r: &mut [f32]) {
        let n = out_l.len();
        let mut s = 0;
        while s < n {
            let end = (s + STEADY_CHECK).min(n);
            if !self.steady {
                self.steady = self.steadies();
            }
            if self.steady {
                while s < end {
                    let l = finite(in_l[s] as f64);
                    let r = finite(in_r[s] as f64);
                    let peak = self.peak(l, r);
                    if peak > CEILING {
                        self.leave();
                        let gain = self.gain(peak);
                        out_l[s] = larger(-CEILING, smaller(CEILING, self.delay_l.next(l) * gain)) as f32;
                        out_r[s] = larger(-CEILING, smaller(CEILING, self.delay_r.next(r) * gain)) as f32;
                        s += 1;
                        break;
                    }
                    // (under the ceiling its over stays 0)
                    self.last_peak = peak;
                    out_l[s] = larger(-CEILING, smaller(CEILING, self.delay_l.next(l))) as f32;
                    out_r[s] = larger(-CEILING, smaller(CEILING, self.delay_r.next(r))) as f32;
                    self.ahead += 1;
                    s += 1;
                }
            }
            while s < end {
                let l = finite(in_l[s] as f64);
                let r = finite(in_r[s] as f64);
                let peak = self.peak(l, r);
                let gain = self.gain(peak);
                out_l[s] = larger(-CEILING, smaller(CEILING, self.delay_l.next(l) * gain)) as f32;
                out_r[s] = larger(-CEILING, smaller(CEILING, self.delay_r.next(r) * gain)) as f32;
                s += 1;
            }
        }
        self.catch_up();
    }

    // the true peak of a sample of both sides held over the lookahead and the hold
    #[inline(always)]
    fn peak(&mut self, l: f64, r: f64) -> f64 {
        let peaks = self.peaks.next(l as f32, r as f32);
        self.held.next(larger(peaks.lo(), peaks.hi()))
    }

    // the gain of a sample of `peak` on the plain path: its dB over the ceiling, the followers, the averages
    #[inline(always)]
    fn gain(&mut self, peak: f64) -> f64 {
        if peak != self.last_peak {
            self.last_peak = peak;
            self.last_over = if peak > CEILING {
                20.0 * log10(peak / CEILING)
            } else {
                0.0
            };
        }
        let over = self.last_over;
        let recent_over = self.recent.next(over);
        self.fast = larger(over, self.fast * self.fast_release);
        self.slow = if self.slow > recent_over {
            larger(recent_over, self.slow * self.fast_release)
        } else {
            self.slow + (over - self.slow) * self.slow_coefficient
        };
        if self.fast < RELEASED_DB {
            self.fast = 0.0;
        }
        if self.slow < RELEASED_DB {
            self.slow = 0.0;
        }
        let attenuation = larger(self.fast, self.slow);
        if attenuation != self.last_attenuation {
            self.last_attenuation = attenuation;
            self.last_gain = if attenuation > 0.0 {
                pow(10.0, -attenuation / 20.0)
            } else {
                1.0
            };
        }
        smaller(1.0, self.smooth2.next(self.smooth1.next(self.last_gain)))
    }

    // the gain path is let go of: its followers at 0, its gain exactly 1, `recent` holding +0, its averages at
    // exactly 1 (a sample under the ceiling leaves it so: over 0 into `recent`, 1 into the boxcars). The cheap
    // values first: the boxcars are read only once those hold (a few samples after a release, not under limiting)
    fn steadies(&self) -> bool {
        #[cfg(test)]
        if self.plain {
            return false;
        }
        self.fast == 0.0
            && self.slow == 0.0
            && self.last_over == 0.0
            && self.last_attenuation == 0.0
            && self.last_gain == 1.0
            && self.recent.still()
            && self.smooth1.settled()
            && self.smooth2.settled()
    }

    // the rings of the gain path where the samples of the steady path put them
    #[inline(always)]
    fn catch_up(&mut self) {
        if self.ahead > 0 {
            self.recent.skip(self.ahead);
            self.smooth1.skip(self.ahead);
            self.smooth2.skip(self.ahead);
            self.ahead = 0;
        }
    }

    // a peak over the ceiling: the steady path is over (its rings caught up)
    #[inline(always)]
    fn leave(&mut self) {
        self.catch_up();
        self.steady = false;
    }

    // a sample of +0 leaves every value as it is (its windows hold +0, the gain is back at 1, its averages at
    // exactly 1, its lines and the history of its peaks hold +0), only the places in the rings move on: its blocks
    // can be skipped
    fn at_rest(&self) -> bool {
        self.zeros >= self.rest_after
            && self.peaks.quiet()
            && self.fast == 0.0
            && self.slow == 0.0
            && self.last_peak == 0.0
            && self.last_over == 0.0
            && self.last_attenuation == 0.0
            && self.last_gain == 1.0
            && self.held.still()
            && self.recent.still()
            && self.smooth1.settled()
            && self.smooth2.settled()
    }

    // what `n` samples of +0 at rest leave: the state of a limiter that rendered them, to the bit
    fn skip(&mut self, n: usize) {
        self.peaks.skip(n);
        self.held.skip(n);
        self.recent.skip(n);
        self.smooth1.skip(n);
        self.smooth2.skip(n);
        self.delay_l.skip(n);
        self.delay_r.skip(n);
        self.zeros = self.zeros.saturating_add(n);
    }

    /// the next block of +0 is skipped
    pub fn idle(&self) -> bool {
        self.rest
    }

    /// the sound before is forgotten (a preset switch, the output muted): its gain reduction, its lookahead, as
    /// a new limiter
    pub fn forget(&mut self) {
        self.peaks = StereoTruePeak::new(CEILING);
        self.held.clear();
        self.recent.clear();
        self.smooth1.clear();
        self.smooth2.clear();
        self.delay_l.clear();
        self.delay_r.clear();
        self.fast = 0.0;
        self.slow = 0.0;
        self.last_peak = 0.0;
        self.last_over = 0.0;
        self.last_attenuation = 0.0;
        self.last_gain = 1.0;
        self.zeros = 0;
        self.rest = false;
        self.steady = false;
        self.ahead = 0;
    }
}

// every sample of the block is +0 (−0 and NaN are not)
fn zero(block: &[f32]) -> bool {
    block.iter().fold(0, |bits, value| bits | value.to_bits()) == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    // a deterministic noise within ±1 (xorshift)
    fn noise(seed: u64) -> impl FnMut() -> f64 {
        let mut x = seed;
        move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 11) as f64 / (1u64 << 52) as f64 - 1.0
        }
    }

    fn bits(values: &[f64]) -> impl Iterator<Item = u64> + '_ {
        values.iter().map(|value| value.to_bits())
    }

    impl SlidingMax {
        // its place, the max of the block coming in and its values, as bits
        fn state_bits(&self) -> Vec<u64> {
            let mut state = vec![self.at as u64, self.prefix.to_bits()];
            state.extend(bits(&self.values));
            state
        }
    }

    impl Limiter {
        // every value it holds, as bits
        fn state_bits(&self) -> Vec<u64> {
            let mut state: Vec<u64> = self.peaks.state_bits().collect();
            for max in [&self.held, &self.recent] {
                state.extend(max.state_bits());
            }
            for boxcar in [&self.smooth1, &self.smooth2] {
                state.extend([boxcar.index as u64, boxcar.sum.to_bits()]);
                state.extend(bits(&boxcar.values));
            }
            for delay in [&self.delay_l, &self.delay_r] {
                state.push(delay.index as u64);
                state.extend(bits(&delay.buffer));
            }
            state.extend(bits(&[
                self.fast,
                self.slow,
                self.last_peak,
                self.last_over,
                self.last_attenuation,
                self.last_gain,
            ]));
            state.extend([self.zeros as u64, self.rest as u64]);
            state
        }
    }

    // a note (its level: under the ceiling or over it), on one side or both, then a silence (seconds) of +0, with −0
    // over its first third or a NaN in its middle
    const NEG: u8 = 1;
    const NAN: u8 = 2;
    const PARTS: [(f64, bool, f64, u8); 12] = [
        (0.3, false, 0.001, 0),
        (0.9, false, 0.3, 0),
        (5.0, false, 0.01, 0),
        (2.0, true, 0.03, 0),
        (0.9, false, 1.4, NAN),
        (5.0, false, 0.3, 0),
        (0.3, true, 1.2, NEG),
        (0.9, false, 0.05, 0),
        (2.0, false, 0.9, 0),
        (0.3, false, 0.6, NAN),
        (5.0, true, 1.4, NEG),
        (0.9, false, 0.2, 0),
    ];

    fn signal(rate: f64, seed: u64) -> [Vec<f32>; 2] {
        let mut next = noise(seed);
        let (mut left, mut right) = (Vec::new(), Vec::new());
        for (level, one_side, silence, special) in PARTS {
            let frames = (rate * (0.02 + 0.08 * next().abs())) as usize;
            let step = 0.01 + 0.2 * next().abs();
            for n in 0..frames {
                let x = level * jsmath::sin(step * n as f64);
                left.push(x as f32);
                right.push(if one_side { 0.0 } else { (0.8 * x) as f32 });
            }
            let frames = (rate * silence) as usize;
            for n in 0..frames {
                let x = match special {
                    NEG if n < frames / 3 => -0.0,
                    NAN if n == frames / 2 => f32::NAN,
                    _ => 0.0,
                };
                left.push(x);
                right.push(if special == NEG { x } else { 0.0 });
            }
        }
        [left, right]
    }

    // a limiter that skips its blocks of silence and one that renders them: the same output to the bit, and the
    // same state where it went idle and woke again
    #[test]
    fn a_skipped_silence_is_a_rendered_one() {
        for (rate, seed) in [(44100.0, 1), (48000.0, 2), (96000.0, 3)] {
            let [in_l, in_r] = signal(rate, seed);
            let (mut skipping, mut rendering) = (Limiter::new(rate), Limiter::new(rate));
            let mut next = noise(seed + 10);
            let (mut at, mut skipped, mut woken, mut was_skipped) = (0, 0, 0, false);
            while at < in_l.len() {
                let size = if next() > 0.0 {
                    128
                } else {
                    1 + (next().abs() * 999.0) as usize
                };
                let n = size.min(in_l.len() - at);
                let (l, r) = (&in_l[at..at + n], &in_r[at..at + n]);
                let skips = skipping.idle() && zero(l) && zero(r);
                let [mut a_l, mut a_r, mut b_l, mut b_r] = [0, 1, 2, 3].map(|_| vec![0.0f32; n]);
                skipping.process(l, r, &mut a_l, &mut a_r);
                rendering.render_block(l, r, &mut b_l, &mut b_r);
                for (a, b) in [(&a_l, &b_l), (&a_r, &b_r)] {
                    let same = a.iter().zip(b.iter()).all(|(a, b)| a.to_bits() == b.to_bits());
                    assert!(same, "{rate} Hz, the block at {at}: the output differs");
                }
                skipped += usize::from(skips);
                woken += usize::from(was_skipped && !skips);
                if skips != was_skipped || (skips && skipped % 16 == 0) {
                    let same = skipping.state_bits() == rendering.state_bits();
                    assert!(same, "{rate} Hz, the block at {at}: the state differs");
                }
                was_skipped = skips;
                at += n;
            }
            assert!(
                skipped > 100 && woken >= 4,
                "{rate} Hz: {skipped} blocks skipped, woken {woken} times"
            );
        }
    }

    // the steady path (the gain path let go of: a sample its true peaks and its delayed input) and the plain one at
    // every sample: the same output and state to the bit, in blocks of any length (it starts at a look, every
    // STEADY_CHECK samples of a block, and leaves at any sample: notes under the ceiling, over it, silences)
    #[test]
    fn the_steady_path_is_the_plain_one() {
        for (rate, seed) in [(44100.0, 4), (48000.0, 5), (96000.0, 6)] {
            let [in_l, in_r] = signal(rate, seed);
            let (mut steady, mut plain) = (Limiter::new(rate), Limiter::new(rate));
            plain.plain = true;
            let mut next = noise(seed + 20);
            let (mut at, mut steadies, mut left) = (0, 0, 0);
            while at < in_l.len() {
                let size = [128, 1, 7, 31, 61, 300][(next().abs() * 6.0) as usize % 6];
                let n = size.min(in_l.len() - at);
                let (l, r) = (&in_l[at..at + n], &in_r[at..at + n]);
                let [mut a_l, mut a_r, mut b_l, mut b_r] = [0, 1, 2, 3].map(|_| vec![0.0f32; n]);
                let was = steady.steady;
                steady.process(l, r, &mut a_l, &mut a_r);
                plain.process(l, r, &mut b_l, &mut b_r);
                for (a, b) in [(&a_l, &b_l), (&a_r, &b_r)] {
                    let same = a.iter().zip(b.iter()).all(|(a, b)| a.to_bits() == b.to_bits());
                    assert!(same, "{rate} Hz, the block at {at}: the output differs");
                }
                let same = steady.state_bits() == plain.state_bits();
                assert!(same, "{rate} Hz, the block at {at}: the state differs");
                steadies += usize::from(steady.steady && !steady.rest);
                left += usize::from(was && !steady.steady);
                at += n;
            }
            assert!(
                steadies > 100 && left >= 4,
                "{rate} Hz: {steadies} blocks steady, left {left} times"
            );
        }
    }

    // it rests only once it has let go: not while it releases a sound over the ceiling, nor while −0 comes in;
    // forgotten, it starts again
    #[test]
    fn it_rests_once_it_has_let_go() {
        let rate = 48000.0;
        let mut limiter = Limiter::new(rate);
        let mut out = [vec![0.0f32; 128], vec![0.0f32; 128]];
        let mut run = |limiter: &mut Limiter, input: &[f32], blocks: usize| {
            let [out_l, out_r] = &mut out;
            for _ in 0..blocks {
                limiter.process(input, input, out_l, out_r);
            }
            limiter.idle()
        };
        let loud: Vec<f32> = (0..128)
            .map(|n| (4.0 * jsmath::sin(n as f64 / 3.0)) as f32)
            .collect();
        let silent = vec![0.0f32; 128];
        let negative = vec![-0.0f32; 128];
        assert!(run(&mut limiter, &silent, 2));
        assert!(!run(&mut limiter, &loud, 40));
        // the release of 0.5 s (the slow one waits for 0.25 s without a peak, then falls at the fast rate)
        assert!(!run(&mut limiter, &silent, 150));
        assert!(run(&mut limiter, &silent, 150));
        assert!(!run(&mut limiter, &negative, 10));
        assert!(run(&mut limiter, &silent, 1));
        limiter.forget();
        assert!(!limiter.idle());
    }

    // whatever comes in (the top of f32 on both signs in turn: its FIRs sum to an infinity, four and five of them to
    // none; its infinities, NaN, −0, subnormals) nothing it compares is NaN or zeros of two signs (`larger` and
    // `smaller` check it in a debug build), its output finite and within the ceiling
    #[test]
    fn nothing_it_compares_is_nan() {
        let mut limiter = Limiter::new(48000.0);
        let inputs: [fn(usize) -> f32; 6] = [
            |n| if n % 3 == 0 { f32::MAX } else { -f32::MAX },
            |n| if n % 9 < 4 { f32::MAX } else { -f32::MAX },
            |n| {
                if n % 2 == 0 {
                    f32::INFINITY
                } else {
                    f32::NEG_INFINITY
                }
            },
            |_| f32::NAN,
            |_| -0.0,
            |n| {
                if n % 2 == 0 {
                    f32::MIN_POSITIVE / 2.0
                } else {
                    -f32::MIN_POSITIVE / 4.0
                }
            },
        ];
        let [mut out_l, mut out_r] = [vec![0.0f32; 128], vec![0.0f32; 128]];
        for (index, input) in inputs.iter().enumerate() {
            let left: Vec<f32> = (0..128).map(input).collect();
            let right: Vec<f32> = left.iter().rev().copied().collect();
            for _ in 0..8 {
                limiter.process(&left, &right, &mut out_l, &mut out_r);
                for out in out_l.iter().chain(&out_r) {
                    let within = out.is_finite() && out.abs() <= CEILING as f32;
                    assert!(within, "input {index}: {out}");
                }
            }
        }
    }

    // the max of its window to the bit (the values before the first are +0) over values of +0 or more: runs of +0,
    // noise, a few values repeated, a ramp down, sparse peaks, across the ends of its blocks; still exactly while
    // its window holds only +0. Values of +0 skipped while it is still (one, to just before the end of its block, to
    // its end, to the end of the next one, past them) leave the state of one that took them; cleared, it is new
    #[test]
    fn the_sliding_max_is_the_max_of_its_window() {
        for length in [1, 2, 3, 7, 64, 1057] {
            let mut sliding = SlidingMax::new(length);
            let mut next = noise(length as u64);
            let stretch = length + 13;
            let mut inputs: Vec<f64> = Vec::new();
            let (mut still, mut moving, mut skips) = (0, 0, 0);
            for step in 0..20 * length + 3000 {
                let value = match (step / stretch) % 5 {
                    0 => 0.0,
                    1 => next().abs(),
                    2 => jsmath::floor(4.0 * next().abs()) / 4.0,
                    3 => (stretch - step % stretch) as f64 / 8.0,
                    _ if step % 5 == 0 => 3.0 * next().abs(),
                    _ => 0.0,
                };
                inputs.push(value);
                let out = sliding.next(value);
                let window = &inputs[inputs.len().saturating_sub(length)..];
                let exact = window.iter().fold(0.0, |max, &value| jsmath::max(max, value));
                assert_eq!(out.to_bits(), exact.to_bits(), "length {length}, step {step}");
                let zeros = window.iter().all(|value| value.to_bits() == 0);
                assert_eq!(sliding.still(), zeros, "length {length}, step {step}");
                (still, moving) = (still + usize::from(zeros), moving + usize::from(!zeros));
                if zeros && step % 3 == 0 {
                    let at = sliding.at;
                    let n = [
                        1,
                        length - at - 1,
                        length - at,
                        2 * length - at,
                        length + 1,
                        2 * length + 3,
                    ][skips % 6];
                    let mut taking = sliding.clone();
                    for _ in 0..n {
                        taking.next(0.0);
                    }
                    sliding.skip(n);
                    let same = sliding.state_bits() == taking.state_bits();
                    assert!(same, "length {length}, step {step}: {n} skipped at {at}");
                    inputs.resize(inputs.len() + n, 0.0);
                    skips += 1;
                }
            }
            assert!(
                still > 100 && moving > 100 && skips >= 12,
                "length {length}: {still} still, {moving} not, {skips} skips"
            );
            sliding.clear();
            let new = sliding.state_bits() == SlidingMax::new(length).state_bits();
            assert!(new, "length {length}: cleared");
        }
    }
}
