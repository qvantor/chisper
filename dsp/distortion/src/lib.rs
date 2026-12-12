//! The distortion (the curves of distortion-modes.ts of the app; the goldens hold its sound): drive → 4× oversampled
//! curve of the mode × its makeup gain → tone lowpass × level → DC blocker, the blocks skipped once silent. The
//! oversampled part runs in f32 (four taps of a FIR, four points of the curve in the lanes, a rational tanh), the
//! tone, the level and the DC blocker in f64. A unit of the chain core (dsp/chain).
//! The hard clip is antialiased on top of the oversampling (the mean of the curve between two points: its harmonics
//! fold back less than at 8×): a chain of its own with the same latency (dsp_core::stereo::Chain). A fade
//! between modes runs both chains, each with its curve and gains, their outputs added at the input rate; the chains
//! read one input (its history is theirs both), a chain that starts has its decimator at 0 (its points weighed 0
//! before), a chain that stops flushes its decimator with points of 0 for STREAM samples. So it renders what both
//! chains running all the time would (the spec of the crate).
//! The tube (measured: dsp/measurements/distortion-modes.json, scripts/distortion-fit/fit.mjs) is a curve of its
//! own loop on a chain of the layout of the soft one: x / (A + B·|x|) of the input before the drive, A and B lines
//! of the knob as a place on its travel. On the driven points the chains share that is A times the gain of the
//! drive; its level is the curve's own (a makeup of 0 dB)

#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;

use alloc::{vec, vec::Vec};

use core::ops::{Add, Mul, Sub};
use dsp_core::biquad::FilterType;
use dsp_core::blocks::{peak, Smoothed};
use dsp_core::consts::MAKEUP_TABLES;
use dsp_core::simd::F64x2;
use dsp_core::stereo::{Chain, StereoBiquad, StereoDcBlocker, CHAIN_LATENCY, INPUT_CARRY};
use jsmath::{max, min, pow, round};

// the params, in the order of DISTORTION_KEYS of distortion-wasm.ts
pub const MODE: usize = 0;
pub const DRIVE: usize = 1;
pub const TONE: usize = 2;
pub const LEVEL: usize = 3;
pub const PARAMS: usize = 4;

const TONE_OPEN: f64 = 20000.0;
const GLIDE: f64 = 0.01;
const DC_CUTOFF: f64 = 5.0;
const SILENCE: f64 = 1e-10;
const BLOCK: usize = 128;
const BUTTERWORTH_Q: f64 = -3.01;
const DISTORTION_LATENCY: f64 = CHAIN_LATENCY as f64;
// distortion-makeup.ts
const MAX_DRIVE: f64 = 12.0;
const STEP: f64 = 0.25;
// DISTORTION_MODES: soft clip (tanh), hard clip, tube
const MODES: usize = 3;
const HARD: usize = 1;
const TUBE: usize = 2;
// the chains: the one of tanh, the one of the hard clip, the one of the tube
const SOFT_CHAIN: usize = 0;
const HARD_CHAIN: usize = 1;
const TUBE_CHAIN: usize = 2;
const CHAINS: [usize; 3] = [SOFT_CHAIN, HARD_CHAIN, TUBE_CHAIN];
// the tube: x / (A + B·|x|), A = 2·(1 - q), B = TUBE_KNEE·q, q = TUBE_TOP of the travel of the drive (tubeLaw of
// distortion-modes.ts)
const TUBE_TOP: f64 = 0.989;
const TUBE_KNEE: f64 = 1.212;
// the samples a decimator holds points of (a stopped chain flushes them)
const STREAM: usize = CHAIN_LATENCY + 1;

fn db_to_gain(db: f64) -> f64 {
    pow(10.0, db / 20.0)
}

// thresholds(round(value), 0, DISTORTION_MODES.length - 1); a NaN mode is the first (the TS throws there)
fn mode_index(value: f64) -> usize {
    max(min(round(value), (MODES - 1) as f64), 0.0) as usize
}

fn makeup_gain(mode: usize, drive: f64) -> f64 {
    let table = &MAKEUP_TABLES[mode_index(mode as f64)];
    let position = max(min(drive, MAX_DRIVE), 0.0) / STEP;
    let i = min(jsmath::floor(position), (table.len() - 2) as f64);
    let index = i as usize;
    let db = table[index] + (table[index + 1] - table[index]) * (position - i);
    pow(10.0, db / 20.0)
}

// A and B of the curve of the tube at the drive (dB)
fn tube_law(drive: f64) -> (f64, f64) {
    let q = TUBE_TOP * (max(min(drive, MAX_DRIVE), 0.0) / MAX_DRIVE);
    (2.0 * (1.0 - q), TUBE_KNEE * q)
}

// the buffers of a block (they grow with a longer block): the gains shared by the channels, the signal of each
// channel in f32 through the chains, of both in the lanes after them
#[derive(Default)]
struct Buffers {
    frames: usize,
    drives: Vec<f64>,
    levels: Vec<f64>,
    opens: Vec<f64>,
    // the gains of each sample on the points of the chain that renders it (+ 3: Chain::shape)
    sample_to: Vec<f32>,
    sample_from: Vec<f32>,
    // A of the tube times the drive and its B at each sample (+ 3 too), written while the tube renders
    floors: Vec<f32>,
    knees: Vec<f32>,
    // the input × drive of each channel: INPUT_CARRY samples of before, then the block
    driven: [Vec<f32>; 2],
    decimated: [Vec<f32>; 2],
    filtered: Vec<F64x2>,
    mixed: Vec<F64x2>,
}

impl Buffers {
    fn grow(&mut self, frames: usize) {
        if frames <= self.frames {
            return;
        }
        self.frames = frames;
        for buffer in [&mut self.drives, &mut self.levels, &mut self.opens] {
            *buffer = vec![0.0; frames];
        }
        for buffer in [&mut self.sample_to, &mut self.sample_from] {
            *buffer = vec![0.0; frames + 3];
        }
        for buffer in self.driven.iter_mut() {
            let mut grown = vec![0.0; INPUT_CARRY + frames];
            let kept = buffer.len().min(INPUT_CARRY);
            grown[..kept].copy_from_slice(&buffer[..kept]);
            *buffer = grown;
        }
        for buffer in self.decimated.iter_mut() {
            *buffer = vec![0.0; frames];
        }
        for buffer in [&mut self.filtered, &mut self.mixed] {
            *buffer = vec![F64x2::default(); frames];
        }
    }

    // the lines of the tube, allocated after the buffers of the chains: before them the buffers of the hard clip
    // lay elsewhere in memory, its loop 6 % slower (`distortion hard` of the perf suite)
    fn grow_tube(&mut self) {
        if self.floors.len() < self.frames + 3 {
            // (no point is ever divided by 0, those past the block neither)
            self.floors = vec![1.0; self.frames + 3];
            self.knees = vec![0.0; self.frames + 3];
        }
    }
}

pub struct Distortion {
    sample_rate: f64,
    drive: Smoothed,
    tone: Smoothed,
    level: Smoothed,
    open: Smoothed,
    morph: Smoothed,
    mode_from: usize,
    mode_to: usize,
    // a mode set while two others fade: it waits for the end of their fade (taken at once, the share of the curve
    // that fades out would go in one sample, a click)
    mode_next: Option<usize>,
    morphing: bool,
    chains: [Chain; 3],
    // the chains that rendered the last block, and the samples of 0 a stopped one still flushes
    running: [bool; 3],
    flushing: [usize; 3],
    // (the spec: every chain renders every block, the ones of no mode with gains of 0)
    #[cfg(test)]
    continuous: bool,
    dc_blocker: StereoDcBlocker,
    lowpass: StereoBiquad,
    buffers: Buffers,
    idle: bool,
    quiet_frames: f64,
    rung_out: bool,
}

impl Distortion {
    pub fn new(sample_rate: f64, params: &[f64; PARAMS]) -> Distortion {
        let mode = mode_index(params[MODE]);
        let buffers = Buffers::default();
        let mut distortion = Distortion {
            sample_rate,
            drive: Smoothed::new(params[DRIVE], GLIDE, sample_rate),
            tone: Smoothed::new(params[TONE], GLIDE, sample_rate),
            level: Smoothed::new(params[LEVEL], GLIDE, sample_rate),
            open: Smoothed::new(
                if params[TONE] >= TONE_OPEN { 1.0 } else { 0.0 },
                GLIDE,
                sample_rate,
            ),
            morph: Smoothed::new(1.0, GLIDE, sample_rate),
            mode_from: mode,
            mode_to: mode,
            mode_next: None,
            morphing: false,
            chains: [Chain::new(false), Chain::new(true), Chain::new(false)],
            running: [false; 3],
            flushing: [0; 3],
            #[cfg(test)]
            continuous: false,
            dc_blocker: StereoDcBlocker::new(DC_CUTOFF, sample_rate),
            lowpass: StereoBiquad::new(),
            buffers,
            idle: true,
            quiet_frames: 0.0,
            rung_out: false,
        };
        distortion.grow(BLOCK);
        distortion.running[distortion.chain_of(mode)] = true;
        distortion.update_tone();
        distortion
    }

    fn chain_of(&self, mode: usize) -> usize {
        match mode {
            HARD => HARD_CHAIN,
            TUBE => TUBE_CHAIN,
            _ => SOFT_CHAIN,
        }
    }

    pub fn idle(&self) -> bool {
        self.idle
    }

    fn update_tone(&mut self) {
        self.lowpass.set(
            FilterType::Lowpass,
            self.tone.value,
            BUTTERWORTH_Q,
            0.0,
            self.sample_rate,
        );
    }

    /// the buffers of blocks of `frames` (allocates: not while a block renders)
    pub fn grow(&mut self, frames: usize) {
        self.buffers.grow(frames);
        for chain in self.chains.iter_mut() {
            chain.grow(frames);
        }
        self.buffers.grow_tube();
    }

    fn clear(&mut self) {
        for chain in self.chains.iter_mut() {
            chain.clear();
        }
        for driven in self.buffers.driven.iter_mut() {
            driven[..INPUT_CARRY].fill(0.0);
        }
        self.dc_blocker.clear();
        self.lowpass.clear();
    }

    /// the tail is forgotten (a preset switch, the output muted): as once rung out, the state is empty, the next
    /// sound starts at the params as they are then, no glide from those of before
    pub fn forget(&mut self) {
        self.clear();
        self.idle = true;
    }

    /// set(changes): the params of `changes` whose bit is in `present` (1 << key), applied as the TS does: drive,
    /// tone, level, then mode
    pub fn set(&mut self, present: u32, changes: &[f64; PARAMS]) {
        let idle = self.idle;
        let has = |key: usize| present & (1 << key) != 0;
        if has(DRIVE) {
            self.drive.set(changes[DRIVE], idle, None);
        }
        if has(TONE) {
            self.tone.set(changes[TONE], idle, None);
            self.open
                .set(if changes[TONE] >= TONE_OPEN { 1.0 } else { 0.0 }, idle, None);
        }
        if has(LEVEL) {
            self.level.set(changes[LEVEL], idle, None);
        }
        if has(MODE) {
            let mode = mode_index(changes[MODE]);
            // (the one that waited is no more wanted)
            self.mode_next = None;
            if mode == self.mode_to {
                return;
            }
            let fading = self.morph.value != 1.0;
            if mode == self.mode_from && fading {
                // back to the curve of a fade: it turns around where it is
                core::mem::swap(&mut self.mode_from, &mut self.mode_to);
                self.morph.set(1.0 - self.morph.value, true, None);
            } else if fading && !idle {
                // a third curve during a fade: after it (process)
                self.mode_next = Some(mode);
                return;
            } else {
                self.mode_from = self.mode_to;
                self.mode_to = mode;
                self.morph.set(0.0, true, None);
            }
            self.morph.set(1.0, idle, None);
        }
    }

    // a block of both channels into the outputs, with the gains of the block; returns its peak
    fn render(
        &mut self,
        in_l: &[f32],
        in_r: &[f32],
        out_l: &mut [f32],
        out_r: &mut [f32],
        frames: usize,
    ) -> f64 {
        {
            let Buffers { drives, driven, .. } = &mut self.buffers;
            let [driven_l, driven_r] = driven;
            for s in 0..frames {
                let drive = drives[s] as f32;
                driven_l[INPUT_CARRY + s] = in_l[s] * drive;
                driven_r[INPUT_CARRY + s] = in_r[s] * drive;
            }
        }
        if self.rung_out {
            for decimated in self.buffers.decimated.iter_mut() {
                decimated[..frames].fill(0.0);
            }
        } else {
            let to = self.chain_of(self.mode_to);
            let from = if self.morphing {
                self.chain_of(self.mode_from)
            } else {
                to
            };
            self.render_chains(to, from, frames);
        }
        let Buffers {
            levels,
            opens,
            driven,
            decimated,
            filtered,
            mixed,
            ..
        } = &mut self.buffers;
        // the block is the input of before
        for driven in driven.iter_mut() {
            driven.copy_within(frames..frames + INPUT_CARRY, 0);
        }
        for s in 0..frames {
            mixed[s] = F64x2::new(decimated[0][s] as f64, decimated[1][s] as f64);
        }
        self.lowpass.process_block(mixed, filtered, frames);
        for s in 0..frames {
            let x = mixed[s];
            let y = filtered[s];
            let o = opens[s];
            let mixed = if o == 1.0 {
                x
            } else {
                y.add(x.sub(y).mul(F64x2::splat(o)))
            };
            filtered[s] = F64x2::splat(levels[s]).mul(mixed);
        }
        self.dc_blocker.process_block(filtered, frames);
        let mut loudest = F64x2::default();
        for s in 0..frames {
            let value = filtered[s];
            out_l[s] = value.lo() as f32;
            out_r[s] = value.hi() as f32;
            loudest = loudest.max(value.abs());
        }
        max(loudest.lo(), loudest.hi())
    }

    // the chains of a block: the one of mode_to, of mode_from while they fade (each curve on its chain: the modes
    // of one chain would need both curves on its points), a stopped one flushing; their outputs added into
    // `decimated`
    fn render_chains(&mut self, to: usize, from: usize, frames: usize) {
        #[cfg(not(test))]
        let needed = CHAINS.map(|chain| chain == to || chain == from);
        #[cfg(test)]
        let needed = CHAINS.map(|chain| self.continuous || chain == to || chain == from);
        debug_assert!(!self.morphing || from != to);
        for chain in CHAINS {
            if needed[chain] && !self.running[chain] {
                // its decimator at 0; the input history is the one of the chain that ran
                self.chains[chain].clear();
                self.running[chain] = true;
            }
            if needed[chain] {
                self.flushing[chain] = STREAM;
            }
        }
        let Buffers {
            sample_to,
            sample_from,
            floors,
            knees,
            driven,
            decimated,
            ..
        } = &mut self.buffers;
        let [decimated_l, decimated_r] = decimated;
        let mut first = true;
        for chain in CHAINS {
            if !self.running[chain] {
                continue;
            }
            let points = &mut self.chains[chain];
            if needed[chain] {
                points.up([&driven[0], &driven[1]], frames);
                if chain == TUBE_CHAIN && (chain == to || chain == from) {
                    let gains = if chain == to { &*sample_to } else { &*sample_from };
                    points.shape_tube(gains, floors, knees, frames);
                } else if chain == to {
                    points.shape(sample_to, frames);
                } else if chain == from {
                    points.shape(sample_from, frames);
                } else {
                    // (continuous: a chain of no mode, its points weighed 0)
                    points.silence(frames);
                }
            } else {
                // stopped: points of 0 through its decimator, until it holds none of the ones before
                points.silence(frames);
                self.flushing[chain] = self.flushing[chain].saturating_sub(frames);
                if self.flushing[chain] == 0 {
                    self.running[chain] = false;
                }
            }
            // the first chain writes `decimated`, the next one is added to it
            points.down([&mut decimated_l[..], &mut decimated_r[..]], frames, !first);
            first = false;
        }
    }

    pub fn process(&mut self, in_l: &[f32], in_r: &[f32], out_l: &mut [f32], out_r: &mut [f32]) {
        let frames = out_l.len();
        let n = frames as f64;
        self.quiet_frames = if max(peak(in_l), peak(in_r)) < SILENCE {
            self.quiet_frames + n
        } else {
            0.0
        };
        // silent before this block for longer than the oversampler rings
        self.rung_out = self.quiet_frames - n > 2.0 * DISTORTION_LATENCY;
        if self.idle {
            if self.quiet_frames != 0.0 {
                out_l.fill(0.0);
                out_r.fill(0.0);
                return;
            }
            self.idle = false;
            for value in [
                &mut self.drive,
                &mut self.tone,
                &mut self.level,
                &mut self.open,
                &mut self.morph,
            ] {
                value.snap();
            }
            // (a mode that waited for a fade the silence ended: no fade)
            if let Some(mode) = self.mode_next.take() {
                self.mode_to = mode;
            }
            self.update_tone();
        }
        // the fade before it over, the mode that waited fades in
        if self.morph.value == 1.0 {
            if let Some(mode) = self.mode_next.take() {
                self.mode_from = self.mode_to;
                self.mode_to = mode;
                self.morph.set(0.0, true, None);
                self.morph.set(1.0, false, None);
            }
        }

        if self.tone.step(n) {
            self.update_tone();
        }
        for value in [&mut self.drive, &mut self.level, &mut self.open, &mut self.morph] {
            value.step(n);
        }
        self.morphing = self.morph.from != 1.0 || self.morph.value != 1.0;
        self.grow(frames);
        let morphing = self.morphing;
        let drive_from = db_to_gain(self.drive.from);
        let drive_step = (db_to_gain(self.drive.value) - drive_from) / n;
        let level_from = db_to_gain(self.level.from);
        let level_step = (db_to_gain(self.level.value) - level_from) / n;
        let open_from = self.open.from;
        let open_step = (self.open.value - open_from) / n;
        let morph_from = self.morph.from;
        let morph_step = (self.morph.value - morph_from) / n;
        let makeup_from = makeup_gain(self.mode_to, self.drive.from);
        let makeup_step = (makeup_gain(self.mode_to, self.drive.value) - makeup_from) / n;
        let fading_from = if morphing {
            makeup_gain(self.mode_from, self.drive.from)
        } else {
            0.0
        };
        let fading_step = if morphing {
            (makeup_gain(self.mode_from, self.drive.value) - fading_from) / n
        } else {
            0.0
        };

        let b = &mut self.buffers;
        for s in 0..frames {
            let t = (s + 1) as f64;
            b.drives[s] = drive_from + drive_step * t;
            b.levels[s] = level_from + level_step * t;
            b.opens[s] = open_from + open_step * t;
            let m = morph_from + morph_step * t;
            b.sample_to[s] = ((makeup_from + makeup_step * t) * if morphing { m } else { 1.0 }) as f32;
            b.sample_from[s] = ((fading_from + fading_step * t) * (1.0 - m)) as f32;
        }
        // the curve of the tube on the driven points: A times the gain of the drive at each sample, B as it is
        if self.mode_to == TUBE || (morphing && self.mode_from == TUBE) {
            let (floor_from, knee_from) = tube_law(self.drive.from);
            let (floor_to, knee_to) = tube_law(self.drive.value);
            let floor_step = (floor_to - floor_from) / n;
            let knee_step = (knee_to - knee_from) / n;
            for s in 0..frames {
                let t = (s + 1) as f64;
                b.floors[s] = (b.drives[s] * (floor_from + floor_step * t)) as f32;
                b.knees[s] = (knee_from + knee_step * t) as f32;
            }
        }

        let output_peak = self.render(in_l, in_r, out_l, out_r, frames);

        // the last line: a block that isn't finite (its input is: the chain; NaN through a path no one saw) would
        // stay in the state for good, silent from then on: forgotten, the block is silence
        if output_peak.is_nan() || output_peak > f32::MAX as f64 {
            self.clear();
            out_l.fill(0.0);
            out_r.fill(0.0);
            return;
        }

        // the tails of the dc blocker and the tone have died out after the silence: forget the state
        if self.rung_out && output_peak < SILENCE {
            self.forget();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // a seeded noise in [-1, 1)
    fn noise(seed: &mut u64) -> f32 {
        *seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((*seed >> 40) as f64 / (1u64 << 23) as f64 - 1.0) as f32
    }

    fn render(distortion: &mut Distortion, script: &[(usize, f64)], blocks: usize, seed: u64) -> Vec<f32> {
        let mut seed = seed;
        let mut rendered = Vec::new();
        for block in 0..blocks {
            for &(at, mode) in script {
                if at == block {
                    let mut changes = [0.0; PARAMS];
                    changes[MODE] = mode;
                    distortion.set(1 << MODE, &changes);
                }
            }
            // a sine with noise, silent for a while (the idle path) in the middle
            let silent = (40..60).contains(&block);
            let in_l: Vec<f32> = (0..BLOCK)
                .map(|i| {
                    let n = (block * BLOCK + i) as f64;
                    if silent {
                        0.0
                    } else {
                        (0.6 * jsmath::sin(n * 0.21) + 0.2 * noise(&mut seed) as f64) as f32
                    }
                })
                .collect();
            let in_r: Vec<f32> = in_l.iter().map(|x| -0.7 * x).collect();
            let (mut out_l, mut out_r) = (vec![0.0; BLOCK], vec![0.0; BLOCK]);
            distortion.process(&in_l, &in_r, &mut out_l, &mut out_r);
            rendered.extend(out_l);
            rendered.extend(out_r);
        }
        rendered
    }

    // NaN or an infinity past the chain (it zeroes them, process doesn't): its block is silence, the state
    // forgets it, the next blocks sound, a silence goes idle
    #[test]
    fn a_block_that_is_not_finite_is_forgotten() {
        let sine: Vec<f32> = (0..BLOCK)
            .map(|i| (0.5 * jsmath::sin(i as f64 * 0.21)) as f32)
            .collect();
        let silence = vec![0.0; BLOCK];
        for special in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            for mode in [0.0, 1.0, 2.0] {
                let mut distortion = Distortion::new(48000.0, &[mode, 9.0, 12000.0, 0.0]);
                let mut poisoned = sine.clone();
                poisoned[17] = special;
                let (mut out_l, mut out_r) = (vec![0.0; BLOCK], vec![0.0; BLOCK]);
                distortion.process(&sine, &sine, &mut out_l, &mut out_r);
                distortion.process(&poisoned, &sine, &mut out_l, &mut out_r);
                assert!(out_l.iter().chain(&out_r).all(|x| *x == 0.0));
                for _ in 0..4 {
                    distortion.process(&sine, &sine, &mut out_l, &mut out_r);
                    assert!(out_l.iter().chain(&out_r).all(|x| x.is_finite()));
                }
                assert!(out_l.iter().any(|x| x.abs() > 0.01));
                for _ in 0..1000 {
                    distortion.process(&silence, &silence, &mut out_l, &mut out_r);
                }
                assert!(distortion.idle);
            }
        }
    }

    #[test]
    fn the_chains_render_what_both_running_all_the_time_would() {
        let params = [0.0, 9.0, 12000.0, 0.0];
        // fades across the chains, one turned around halfway, one back right at its end, through silence
        let two = [
            (5, 1.0),
            (9, 0.0),
            (10, 1.0),
            (30, 0.0),
            (34, 1.0),
            (50, 0.0),
            (70, 1.0),
            (75, 0.0),
        ];
        // the same through the tube: soft → tube → hard and back, a chain started while another still flushes
        let three = [
            (5, 2.0),
            (9, 1.0),
            (10, 2.0),
            (12, 0.0),
            (30, 2.0),
            (34, 1.0),
            (50, 2.0),
            (70, 0.0),
            (71, 1.0),
            (75, 2.0),
        ];
        for (seed, script) in (1..20).flat_map(|seed| [(seed, &two[..]), (seed, &three[..])]) {
            let mut chains = Distortion::new(48000.0, &params);
            let mut continuous = Distortion::new(48000.0, &params);
            continuous.continuous = true;
            let a = render(&mut chains, script, 100, seed);
            let b = render(&mut continuous, script, 100, seed);
            for (i, (x, y)) in a.iter().zip(b.iter()).enumerate() {
                assert!(x == y, "seed {seed}, sample {i}: {x} != {y}");
            }
        }
    }

    // the tube at a still drive: the curve of its law on the input before the drive, in time with it by the
    // latency of the chain. Read away from the zero crossings (at the top of the drive the slope there is 45: the
    // few degrees the dc blocker turns the sine by would tell); it tilts the tops by a few %
    #[test]
    fn the_tube_is_its_curve_of_the_input_at_every_drive() {
        let rate = 48000.0;
        let wave = |i: usize| 0.9 * jsmath::sin(2.0 * jsmath::PI * 500.0 * i as f64 / rate);
        for drive in [0.0, 3.0, 8.0, 11.0, 12.0] {
            let mut distortion = Distortion::new(rate, &[2.0, drive, 20000.0, 0.0]);
            let (floor, knee) = tube_law(drive);
            let mut worst = 0.0f64;
            for block in 0..40 {
                let input: Vec<f32> = (0..BLOCK).map(|i| wave(block * BLOCK + i) as f32).collect();
                let (mut out_l, mut out_r) = (vec![0.0; BLOCK], vec![0.0; BLOCK]);
                distortion.process(&input, &input, &mut out_l, &mut out_r);
                if block < 30 {
                    continue;
                }
                for (i, y) in out_l.iter().enumerate() {
                    let x = wave(block * BLOCK + i - CHAIN_LATENCY);
                    if x.abs() > 0.3 {
                        worst = max(worst, (*y as f64 - x / (floor + knee * x.abs())).abs());
                    }
                }
                assert_eq!(out_l, out_r);
            }
            assert!(worst < 0.03, "{drive}: {worst}");
        }
    }

    #[test]
    fn the_law_of_the_tube() {
        // no drive: half of the input; the top of the drive: 33 dB of gain under a ceiling of 0.83
        assert_eq!(tube_law(0.0), (2.0, 0.0));
        assert_eq!(tube_law(-3.0), (2.0, 0.0));
        let (floor, knee) = tube_law(12.0);
        assert!((floor - 0.022).abs() < 1e-12 && (knee - 1.198668).abs() < 1e-12);
        assert_eq!(tube_law(40.0), (floor, knee));
        let (floor, knee) = tube_law(6.0);
        assert!((floor - 1.011).abs() < 1e-12 && (knee - 0.599334).abs() < 1e-12);
    }
}
