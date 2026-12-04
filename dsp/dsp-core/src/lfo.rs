//! apps/chisper/src/app/synth/common/lfo/lfo-curve.ts: the LFOs LFO 1–4, the same operations in the same order (a
//! level of a voice at its points is the one of the TS runner at them, but for a route of Rate: its base in f32,
//! as the routes read it). What the voices of a scope share is in the shared (LfoGlobal: the clock of each LFO, its
//! knobs from the time a state takes over, its shape crossfaded into a new one); each voice runs each LFO a route
//! reads (LfoBlock) from the start of its envelopes, at the points of its routes: every 32 samples and the last one
//! of a block (those of a pass of its filter cut at a retrigger too, run again from the state of the block: `cut`).
//! Without a route of an LFO none of it runs. ENV (measured: dsp/measurements/lfo-env.json) is one pass of the shape
//! from the note, from its Phase to the end of the cycle, then its level at the end held as the pass left it (smoothed
//! or not, a Rise longer than the pass as far as it went at the end, however late a point tells it: nothing of it runs
//! any more), or the part from its loopback point to the end again and again. Its Phase is
//! a place on the pass, not on a circle: a new one glides there in a line (across 0 by the shortest arc it went
//! through the end and ended the pass), a route moves it within 0..1 (`moved_phase`: past 1 the pass is over). A note
//! switched into ENV from another mode reads its pass from its Delay as if it had played it all along (over: its end
//! at once); the wraps between two points are their cycles at the period of each anchor between them less what the
//! phase moved (points far apart too)

use crate::finite;
use alloc::{vec, vec::Vec};
use jsmath::{ceil, cos, exp, floor, max, min, round, PI};

pub const LFOS: usize = 4;
/// the levels of a cycle of a table (and the first one again)
pub const TABLE: usize = 2048;
/// seconds: a new Phase glides there (by the shortest arc, of ENV in a line), a new shape crossfades in
pub const GLIDE: f64 = 0.01;
pub const FREE: u32 = 1;
pub const ENV: u32 = 2;
const ANCHORS: usize = 4;
const SEGMENT: f64 = 32.0;
const BLOCK: usize = 128;

/// the knobs of an LFO a route moves, by their index among its 5 targets
pub const RATE: usize = 0;
pub const DELAY: usize = 1;
pub const RISE: usize = 2;
pub const SMOOTH: usize = 3;
pub const PHASE: usize = 4;
pub const KNOBS: usize = 5;

pub fn frac(x: f64) -> f64 {
    x - floor(x)
}

/// the Phase a route moved to (`value`: the knob and the sum of the routes): around the cycle, or (`on_pass`: ENV) a
/// place on the pass within 0..1, past its end the pass over (wrapped, a little more ended it at once or played it
/// nearly whole)
pub fn moved_phase(on_pass: bool, value: f64) -> f64 {
    if !on_pass {
        frac(value)
    } else if value > 1.0 {
        1.0
    } else if value >= 0.0 {
        value
    } else {
        0.0
    }
}

/// the loopback point of ENV from a state: within 0..1, not a number or 1 and over: none (1)
fn loopback_of(value: f64) -> f64 {
    if (0.0..1.0).contains(&value) {
        value
    } else if value < 0.0 {
        0.0
    } else {
        1.0
    }
}

/// tableLevel: the level at the share x of the cycle, linear between the levels of the table
pub fn table_level(table: &[f32], x: f64) -> f64 {
    let position = x * TABLE as f64;
    let i = min(floor(position), (TABLE - 1) as f64);
    let f = position - i;
    let i = i as usize;
    table[i] as f64 + (table[i + 1] as f64 - table[i] as f64) * f
}

// the table of a sine, the shape of an LFO before its state comes (lfoTable('sine'))
fn sine_table() -> Vec<f32> {
    let mut table = vec![0.0f32; TABLE + 1];
    for (i, value) in table.iter_mut().enumerate().take(TABLE) {
        let x = i as f64 / TABLE as f64;
        *value = ((1.0 - cos(2.0 * PI * x)) / 2.0) as f32;
    }
    table[TABLE] = table[0];
    table
}

/// at `time` (seconds) the cycle is at `phase` and lasts `period` seconds from there on
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Anchor {
    pub time: f64,
    pub phase: f64,
    pub period: f64,
}

const FIRST_ANCHOR: Anchor = Anchor {
    time: 0.0,
    phase: 0.0,
    period: 0.5,
};

// the anchors of a clock, the oldest first (the newest may be in the future)
struct Clock {
    anchors: [Anchor; ANCHORS],
    count: usize,
}

impl Clock {
    // the index of the last one at or before t (the oldest one before them all)
    fn index(&self, t: f64) -> usize {
        let mut k = 0;
        for i in 1..self.count {
            if self.anchors[i].time <= t {
                k = i;
            }
        }
        k
    }

    fn anchor(&self, t: f64) -> &Anchor {
        &self.anchors[self.index(t)]
    }

    fn push(&mut self, anchor: Anchor) {
        if self.anchors[self.count - 1] == anchor {
            return;
        }
        if self.count == ANCHORS {
            self.anchors.copy_within(1.., 0);
            self.count -= 1;
        }
        self.anchors[self.count] = anchor;
        self.count += 1;
    }
}

/// the knobs of an LFO from `at` on: Phase glides from `from` to `to` by the shortest arc in GLIDE (ENV in a line: no
/// arc through the end of its pass)
#[derive(Clone, Copy)]
pub struct Knobs {
    pub mode: u32,
    pub delay: f64,
    pub rise: f64,
    pub smooth: f64,
    /// ENV: the share of the cycle its pass goes back to at the end (1 and over: none, it holds)
    pub loopback: f64,
    from: f64,
    to: f64,
    arc: f64,
    at: f64,
}

impl Knobs {
    pub fn phase(&self, t: f64) -> f64 {
        if t >= self.at + GLIDE {
            return self.to;
        }
        if t <= self.at {
            return self.from;
        }
        frac(self.from + self.arc * ((t - self.at) / GLIDE))
    }
}

/// a state of an LFO (LfoWire): its knobs, the newest anchor of its clock, a new shape (in `incoming`)
#[derive(Clone, Copy)]
pub struct LfoState {
    pub mode: u32,
    pub delay: f64,
    pub rise: f64,
    pub smooth: f64,
    pub phase: f64,
    pub loopback: f64,
    pub anchor: Option<Anchor>,
    pub table: bool,
}

/// the values of a state of an LFO in the buffers of both halves (LfoWire): mode, delay, rise, smooth, phase, the
/// anchor (time, phase, period), a new table, the loopback point of ENV (1: none)
pub const STATE: usize = 10;

impl LfoState {
    /// a state of its STATE values: a value that is not finite is 0, a period that is not one keeps the clock as it
    /// was (no anchor)
    pub fn from_values(state: &[f64]) -> LfoState {
        let period = state[7];
        let anchor = (period.is_finite() && period > 0.0 && state[5].is_finite() && state[6].is_finite())
            .then_some(Anchor {
                time: state[5],
                phase: state[6],
                period,
            });
        LfoState {
            mode: state[0] as u32,
            delay: max(0.0, finite(state[1])),
            rise: max(0.0, finite(state[2])),
            smooth: max(0.0, finite(state[3])),
            phase: frac(finite(state[4])),
            loopback: loopback_of(state[9]),
            anchor,
            table: state[8] != 0.0,
        }
    }
}

/// createLfoGlobal: an LFO the voices of a scope share: its clock, its knobs and its shape (`table`, crossfaded in
/// from `previous`, the shape it played at `fade_at`, in GLIDE; until `pending_at` the crossfade before goes on, so
/// a shape to come waits in `pending_table` with the mix it starts from; a third one meanwhile takes the one
/// waiting as played from now on)
pub struct LfoGlobal {
    clock: Clock,
    current: Knobs,
    next: Option<Knobs>,
    table: Vec<f32>,
    previous: Vec<f32>,
    fade_at: f64,
    pending_table: Vec<f32>,
    pending_previous: Vec<f32>,
    pending_at: Option<f64>,
    /// the levels of a new shape (TABLE + 1), until a state takes them
    pub incoming: Vec<f32>,
    /// every level of the newest shape is the same
    pub flat: bool,
}

impl Default for LfoGlobal {
    fn default() -> LfoGlobal {
        LfoGlobal {
            clock: Clock {
                anchors: [FIRST_ANCHOR; ANCHORS],
                count: 1,
            },
            current: Knobs {
                mode: 0,
                delay: 0.0,
                rise: 0.0,
                smooth: 0.0,
                loopback: 1.0,
                from: 0.0,
                to: 0.0,
                arc: 0.0,
                at: f64::NEG_INFINITY,
            },
            next: None,
            table: sine_table(),
            previous: sine_table(),
            fade_at: f64::NEG_INFINITY,
            pending_table: sine_table(),
            pending_previous: sine_table(),
            pending_at: None,
            incoming: sine_table(),
            flat: false,
        }
    }
}

impl LfoGlobal {
    pub fn knobs(&self, t: f64) -> &Knobs {
        match &self.next {
            Some(next) if t >= next.at => next,
            _ => &self.current,
        }
    }

    /// the time its knobs change after t (a state to come), Infinity: none
    fn knobs_until(&self, t: f64) -> f64 {
        match &self.next {
            Some(next) if next.at > t => next.at,
            _ => f64::INFINITY,
        }
    }

    pub fn clock(&self, t: f64) -> f64 {
        let anchor = self.clock.anchor(t);
        frac(anchor.phase + (t - anchor.time) / anchor.period)
    }

    pub fn period(&self, t: f64) -> f64 {
        self.clock.anchor(t).period
    }

    /// the cycles of the clock from `from` to t (from ≤ t), each anchor's time at its period, as `clock` reads them:
    /// the wraps of a gap between two points of a runner, where a Rate or a tempo may have changed (one anchor:
    /// (t - from) / period)
    fn cycles(&self, from: f64, t: f64) -> f64 {
        let clock = &self.clock;
        let mut s = from;
        let mut sum = 0.0;
        loop {
            let k = clock.index(s);
            // (the anchors after the one at s start after it: the next to take over is the first of them)
            let mut end = t;
            for anchor in &clock.anchors[k + 1..clock.count] {
                end = min(end, anchor.time);
            }
            sum += (end - s) / clock.anchors[k].period;
            if end >= t {
                return sum;
            }
            s = end;
        }
    }

    fn weight(fade_at: f64, t: f64) -> f64 {
        if t >= fade_at + GLIDE {
            1.0
        } else if t <= fade_at {
            0.0
        } else {
            (t - fade_at) / GLIDE
        }
    }

    // the crossfade playing at t: the shape it goes from, the one it goes into, the time it starts
    fn fade(&self, t: f64) -> (&[f32], &[f32], f64) {
        match self.pending_at {
            Some(at) if t >= at => (&self.pending_previous, &self.pending_table, at),
            _ => (&self.previous, &self.table, self.fade_at),
        }
    }

    /// the level of its shape at the share x of the cycle at t
    pub fn shape(&self, x: f64, t: f64) -> f64 {
        let (previous, table, fade_at) = self.fade(t);
        let w = Self::weight(fade_at, t);
        if w == 1.0 {
            return table_level(table, x);
        }
        let a = table_level(previous, x);
        a + (table_level(table, x) - a) * w
    }

    // the time the newest shape crossfades in from
    fn newest_fade_at(&self) -> f64 {
        self.pending_at.unwrap_or(self.fade_at)
    }

    /// every level of the shape it plays at t is the same (`flat` is the one of the newest shape, which plays only
    /// once its crossfade is over)
    pub fn flat_at(&self, t: f64) -> bool {
        self.flat && t >= self.newest_fade_at() + GLIDE
    }

    /// the time from which on nothing it gives changes (a state or a shape still to take over: before them), from t;
    /// -Infinity: its shape crossfades from t on
    pub fn still_until(&self, t: f64) -> f64 {
        let (_, _, fade_at) = self.fade(t);
        if t < fade_at + GLIDE && t >= fade_at {
            return f64::NEG_INFINITY;
        }
        let mut until = f64::INFINITY;
        if fade_at > t {
            until = fade_at;
        }
        if let Some(pending_at) = self.pending_at {
            if pending_at > t {
                until = min(until, pending_at);
            }
        }
        min(until, self.knobs_until(t))
    }

    /// the state from `at` on (a new shape from `incoming`); `instantly`: there at once
    pub fn set(&mut self, at: f64, state: &LfoState, instantly: bool) {
        if let Some(anchor) = state.anchor {
            self.clock.push(anchor);
        }
        let from = if instantly {
            state.phase
        } else {
            self.knobs(at).phase(at)
        };
        let knobs = Knobs {
            mode: state.mode,
            delay: state.delay,
            rise: state.rise,
            smooth: state.smooth,
            loopback: state.loopback,
            from,
            to: state.phase,
            arc: if state.mode == ENV {
                state.phase - from
            } else {
                frac(state.phase - from + 0.5) - 0.5
            },
            at,
        };
        if instantly {
            self.current = knobs;
            self.next = None;
        } else {
            if let Some(next) = self.next {
                if next.at <= at {
                    self.current = next;
                }
            }
            self.next = Some(knobs);
        }
        if state.table {
            if instantly {
                self.previous.copy_from_slice(&self.incoming);
                core::mem::swap(&mut self.table, &mut self.incoming);
                self.fade_at = f64::NEG_INFINITY;
                self.pending_at = None;
            } else {
                if let Some(pending_at) = self.pending_at.take() {
                    core::mem::swap(&mut self.table, &mut self.pending_table);
                    core::mem::swap(&mut self.previous, &mut self.pending_previous);
                    self.fade_at = pending_at;
                }
                // the shape at `at`: the mix of the crossfade playing then (the TS: mixAt)
                let w = Self::weight(self.fade_at, at);
                if w == 1.0 {
                    self.pending_previous.copy_from_slice(&self.table);
                } else {
                    for ((mix, previous), table) in self
                        .pending_previous
                        .iter_mut()
                        .zip(self.previous.iter())
                        .zip(self.table.iter())
                    {
                        *mix = (*previous as f64 + (*table as f64 - *previous as f64) * w) as f32;
                    }
                }
                core::mem::swap(&mut self.pending_table, &mut self.incoming);
                self.pending_at = Some(at);
            }
            let newest = if self.pending_at.is_some() {
                &self.pending_table
            } else {
                &self.table
            };
            let first = newest[0];
            self.flat = newest.iter().all(|value| *value == first);
        }
    }
}

/// a cached coefficient of Smooth: its time, the frames between the points, 1 - e^(-frames / (rate · smooth))
#[derive(Clone, Copy)]
struct Coefficient {
    smooth: f64,
    frames: f64,
    value: f64,
}

/// createLfoRunner: an LFO of a voice, from the start of its envelopes; its levels at the points of a block
pub struct LfoBlock {
    rate: f64,
    start: f64,
    restart: f64,
    t_d: f64,
    phase_d: f64,
    delta: f64,
    out: f64,
    // the frame of the last point (NaN: none yet)
    last: f64,
    // no note runs it (free())
    noteless: bool,
    env_pass: EnvPass,
    coefficients: [Coefficient; 3],
    next_coefficient: usize,
    flat_until: f64,
    pub values: Vec<f32>,
    /// its levels at the points of a pass cut at a retrigger r (a, a + 32 … r - 1, then r, r + 32 … b - 1: the
    /// knobs of the filter of a voice are worked out there, `filter::point` of the voices), run again from its state
    /// at a: `render` with a cut. Those of `values` keep their bits
    pub cut: Vec<f32>,
    pub constant: bool,
    pub value: f64,
}

// ENV: its pass from tD
#[derive(Clone, Copy)]
struct EnvPass {
    // the whole cycles since tD (the phase of the clock from tD wrapped), that phase at the last point, the pass over
    // (until a retrigger)
    turns: f64,
    wrap: f64,
    ended: bool,
    // the share of the pass at the last point that counted it (not bounded by 0; NaN: none since tD) and the time the
    // pass ended, its Rise frozen there: the point that tells may come a gap, a first point late or a switch after it
    share: f64,
    end: f64,
    // the time of the last point that counted it (-Infinity: none since tD): the points of a hold count nothing, a
    // loopback after them counts the cycles from there
    at: f64,
    // the last point that counted it read the loop: a hold after it (its loopback taken away) starts at the level of
    // the end, as a runner from tD holds it, not at the level the loop had there
    looping: bool,
    // ENV at the last point (or none yet): its pass counted up to it; after a point of another mode a point of ENV
    // counts it from tD again
    counted: bool,
}

impl EnvPass {
    // a pass from tD (`ended`: none, a runner without a note)
    fn new(ended: bool) -> EnvPass {
        EnvPass {
            turns: 0.0,
            wrap: 0.0,
            ended,
            share: f64::NAN,
            end: f64::NAN,
            at: f64::NEG_INFINITY,
            looping: false,
            counted: true,
        }
    }

    // its pass from tD again (a retrigger, ENV after a point of another mode)
    fn again(&mut self) {
        *self = EnvPass {
            counted: self.counted,
            ..EnvPass::new(false)
        };
    }
}

// what its points carry from one to the next (point()): a block cut at a retrigger runs its points again from it
#[derive(Clone, Copy)]
struct Carried {
    start: f64,
    restart: f64,
    t_d: f64,
    phase_d: f64,
    delta: f64,
    out: f64,
    last: f64,
    env_pass: EnvPass,
}

impl LfoBlock {
    pub fn new(rate: f64, start_frame: f64) -> LfoBlock {
        LfoBlock {
            rate,
            start: start_frame / rate,
            restart: f64::INFINITY,
            t_d: f64::INFINITY,
            phase_d: 0.0,
            delta: 0.0,
            out: f64::NAN,
            last: f64::NAN,
            noteless: false,
            env_pass: EnvPass::new(false),
            coefficients: [Coefficient {
                smooth: f64::NAN,
                frames: f64::NAN,
                value: 0.0,
            }; 3],
            next_coefficient: 0,
            flat_until: f64::NEG_INFINITY,
            values: Vec::new(),
            cut: Vec::new(),
            constant: false,
            value: 0.0,
        }
    }

    /// the levels of a block (a voice whose routes read an LFO: none allocated without)
    pub fn reserve(&mut self) {
        if self.values.len() < BLOCK {
            self.values = vec![0.0; BLOCK];
        }
        if self.cut.len() < BLOCK {
            self.cut = vec![0.0; BLOCK];
        }
    }

    fn carried(&self) -> Carried {
        Carried {
            start: self.start,
            restart: self.restart,
            t_d: self.t_d,
            phase_d: self.phase_d,
            delta: self.delta,
            out: self.out,
            last: self.last,
            env_pass: self.env_pass,
        }
    }

    fn carry(&mut self, carried: Carried) {
        self.start = carried.start;
        self.restart = carried.restart;
        self.t_d = carried.t_d;
        self.phase_d = carried.phase_d;
        self.delta = carried.delta;
        self.out = carried.out;
        self.last = carried.last;
        self.env_pass = carried.env_pass;
    }

    /// it starts at `frame` (the envelopes of a voice processed late, of a note of a phrase), nothing run yet
    pub fn start_at(&mut self, frame: f64) {
        self.start = frame / self.rate;
        self.restart = f64::INFINITY;
        self.t_d = f64::INFINITY;
        self.delta = 0.0;
        self.out = f64::NAN;
        self.last = f64::NAN;
        self.noteless = false;
        self.env_pass = EnvPass::new(false);
        self.flat_until = f64::NEG_INFINITY;
    }

    /// no note: on the clock, its Delay and Rise passed, the pass of ENV too (the knobs of the effects without a note)
    pub fn free(&mut self) {
        self.start = f64::NEG_INFINITY;
        self.restart = f64::INFINITY;
        self.t_d = f64::NEG_INFINITY;
        self.phase_d = 0.0;
        self.delta = 0.0;
        self.out = f64::NAN;
        self.last = f64::NAN;
        self.noteless = true;
        self.env_pass = EnvPass::new(true);
        self.flat_until = f64::NEG_INFINITY;
    }

    /// the frame of its last point (NaN: none yet) and its level there
    pub fn last(&self) -> (f64, f64) {
        (self.last, self.out)
    }

    /// it starts again at `frame` (mono: the envelopes start again there): its Delay and Rise again, retrig its
    /// phase too, ENV its pass, the smoothing goes on
    pub fn retrigger(&mut self, frame: f64) {
        self.restart = frame / self.rate;
        self.flat_until = f64::NEG_INFINITY;
    }

    /// what it reads may have changed (a state of the LFOs)
    pub fn wake(&mut self) {
        self.flat_until = f64::NEG_INFINITY;
    }

    /// the frame the flat level of the last block lasts until (-Infinity: it moved)
    pub fn flat_until(&self) -> f64 {
        if self.constant {
            self.flat_until
        } else {
            f64::NEG_INFINITY
        }
    }

    fn coefficient(&mut self, smooth: f64, frames: f64) -> f64 {
        for coefficient in &self.coefficients {
            if coefficient.smooth == smooth && coefficient.frames == frames {
                return coefficient.value;
            }
        }
        let value = 1.0 - exp(-(frames / (self.rate * smooth)));
        self.coefficients[self.next_coefficient] = Coefficient {
            smooth,
            frames,
            value,
        };
        self.next_coefficient = (self.next_coefficient + 1) % self.coefficients.len();
        value
    }

    /// the level at frame `f`, the knobs a route moves in `mods` (Rate a frequency)
    pub fn point(&mut self, f: f64, lfo: &LfoGlobal, mods: &[Option<f64>; KNOBS]) -> f64 {
        let rate = self.rate;
        let t = f / rate;
        let knobs = *lfo.knobs(t);
        if t >= self.restart {
            self.start = self.restart;
            self.restart = f64::INFINITY;
            self.t_d = f64::INFINITY;
            if knobs.mode != FREE {
                self.delta = 0.0;
            }
            self.env_pass.again();
        }
        // (ENV after a point of another mode, a state that switched it on a note: its pass from tD again, as if it had
        // played it all along: the pass of before or what the other mode left is not its)
        let env = knobs.mode == ENV;
        let recount = env && !self.env_pass.counted && !self.noteless;
        self.env_pass.counted = env;
        if recount {
            self.env_pass.again();
        }
        let delay = mods[DELAY].unwrap_or(knobs.delay);
        let previous = self.last / rate;
        if self.t_d == f64::INFINITY && t - self.start >= delay {
            self.t_d = max(
                self.start + delay,
                if previous >= self.start {
                    previous
                } else {
                    self.start
                },
            );
            self.phase_d = lfo.clock(self.t_d);
        }
        // (from the point before, not before tD; at the first point from tD. A free runner has no tD, -inf: its
        // first point has no point before it either, it adds nothing)
        if self.t_d != f64::INFINITY {
            if let Some(frequency) = mods[RATE] {
                let from = if previous > self.t_d { previous } else { self.t_d };
                if from.is_finite() {
                    // (the base of the route in f32, as the routes read it)
                    let extra = frequency - (1.0 / lfo.period(t)) as f32 as f64;
                    self.delta += extra * (t - from);
                }
            }
        }
        // (held: the phase a route of Rate adds goes on, as a loopback or another mode later reads it)
        if self.held(&knobs) {
            self.last = f;
            return self.out;
        }
        let rise = mods[RISE].unwrap_or(knobs.rise);
        let smooth = mods[SMOOTH].unwrap_or(knobs.smooth);
        let phase = match mods[PHASE] {
            Some(phase) => phase,
            None => knobs.phase(t),
        };
        let clock = lfo.clock(t);
        let theta = if self.noteless || knobs.mode == FREE {
            clock + self.delta
        } else {
            clock - self.phase_d + self.delta
        };
        let c = lfo.shape(0.0, t);
        let mut x = c;
        // ENV out of its loop into its hold at this point (its loopback taken away)
        let mut settled = false;
        if t >= self.t_d {
            // (the time its Rise is read at: of ENV whose pass ended into its hold at this point, the end of the pass)
            let mut u = t;
            let at = if env {
                let looping = self.env_pass.looping;
                let at = self.pass(lfo, t, clock, phase, knobs.loopback);
                if self.held(&knobs) {
                    u = self.env_pass.end;
                    settled = looping;
                }
                at
            } else {
                frac(theta + phase)
            };
            let y = lfo.shape(at, t);
            let r = if rise > 0.0 {
                min(1.0, (u - self.t_d) / rise)
            } else {
                1.0
            };
            x = c + (y - c) * r;
        }
        if self.out.is_nan() || (recount && self.env_pass.ended) || settled {
            // (ENV whose pass is over at its first point, a point late, or at the point a switch into ENV counts it
            // from: from where the pass ends, not from the left point or the level of the other mode, which its
            // smoothing would hold for ever. How far behind the smoothing of the pass was there is not known to it.
            // So out of its loop into its hold: the level of the end, wherever the loop was)
            self.out = if env && self.env_pass.ended { x } else { c };
        }
        if smooth > 0.0 {
            let frames = if self.last.is_nan() { 0.0 } else { f - self.last };
            self.out += (x - self.out) * self.coefficient(smooth, frames);
        } else {
            self.out = x;
        }
        self.last = f;
        self.out
    }

    // ENV of a note whose pass is over without a loopback: its level held as the pass left it, nothing of it runs (one
    // whose loopback is taken away on its loop: from the point that leaves the loop, `looping`)
    fn held(&self, knobs: &Knobs) -> bool {
        knobs.mode == ENV
            && self.env_pass.ended
            && !self.env_pass.looping
            && knobs.loopback >= 1.0
            && !self.noteless
    }

    // ENV: the share of the cycle read at t (past tD): from Phase on to the end of the cycle once (the phase of the
    // clock from tD, its wraps counted at the points that count it, from the last one, `at`, or tD at the first: the
    // points of a hold count none; the cycles of a gap at the periods of the anchors in it, the phase a route of Rate
    // adds), then the end (1: the level at the end, ENV's last level of the table), or from the loopback point to the
    // end again and again, as long as that part of the cycle each time. Once over its cycles are not counted unless
    // it loops (a note's level is held: `held`). Without a note none are counted: its loop goes by the phase of the
    // clock alone (the same wherever its points began), a whole number of loops a cycle of the clock, the nearest to
    // as many as a note plays (by the phase alone a loop that doesn't divide the cycle jumped at its wrap), the phase a
    // route of Rate adds on it as it is (under a macro that slows Rate it never stops). Out of `point` (inlined it grew
    // the loops of RETRIG and FREE: the distortion of the chain under two LFOs 3.3 % slower)
    #[inline(never)]
    fn pass(&mut self, lfo: &LfoGlobal, t: f64, clock: f64, phase: f64, loopback: f64) -> f64 {
        let pass = &mut self.env_pass;
        if pass.ended && loopback >= 1.0 {
            pass.looping = false;
            return 1.0;
        }
        let length = 1.0 - loopback;
        if self.noteless {
            let loops = max(1.0, round(1.0 / length));
            return loopback + length * frac(loops * (clock + self.delta + phase));
        }
        let w = frac(clock - self.phase_d);
        // the wraps since the last point that counted them, or since tD at the first point past it: the cycles between
        // them (points a period apart or more: the main thread after a hidden tab, the chain that reads the LFO from a
        // route set late, a loopback after a hold; at the period of each anchor between them) less what the phase
        // moved, a whole number (a whole cycle and a wrap of the phase apart, each rounded its way, were a cycle more or
        // less at a gap of whole periods)
        let from = if pass.at >= self.t_d { pass.at } else { self.t_d };
        pass.turns += round(lfo.cycles(from, t) - w + pass.wrap);
        pass.wrap = w;
        pass.at = t;
        let share = pass.turns + w + self.delta + phase;
        let p = max(0.0, share);
        if p >= 1.0 && !pass.ended {
            pass.ended = true;
            // its time: between the point before (tD at the first, the share of its Phase there) and this one by the
            // shares of the pass (one period and one Rate between them: exact)
            let before = if pass.share.is_nan() { phase } else { pass.share };
            pass.end = if before < 1.0 {
                from + (t - from) * ((1.0 - before) / (share - before))
            } else {
                from
            };
        }
        pass.share = share;
        if !pass.ended {
            return p;
        }
        if loopback >= 1.0 {
            return 1.0;
        }
        pass.looping = true;
        let q = p - 1.0;
        max(loopback, loopback + (q - length * floor(q / length)))
    }

    // the frame its flat level lasts until from frame `end` on (after a flat block), smoothed to it, before a state or
    // a shape of the LFO that takes over later: past its Delay on a flat shape for ever (not while a route moves
    // Rate: it adds to the phase meanwhile); in its Delay (no route moves it) until the Delay ends, on a flat shape
    // too (tD at its point: the runner of the TS skips no point)
    fn flat_from(&self, end: f64, lfo: &LfoGlobal, delay_moved: bool, rate_moved: bool) -> f64 {
        let rate = self.rate;
        let t = end / rate;
        if self.restart != f64::INFINITY {
            return f64::NEG_INFINITY;
        }
        // ENV past its Delay: held until its knobs change (no shape read); without a note over at the level of its end,
        // once smoothed to it, while nothing it reads changes; else its pass or its loop runs (its cycles counted)
        let knobs = lfo.knobs(t);
        if knobs.mode == ENV && self.t_d != f64::INFINITY {
            // (another mode at the last point: its next point counts its pass again)
            if !self.env_pass.counted && !self.noteless {
                return f64::NEG_INFINITY;
            }
            // (not while a route moves Rate: the phase it adds goes on in the hold, point by point)
            if self.held(knobs) {
                return if rate_moved {
                    f64::NEG_INFINITY
                } else {
                    floor(lfo.knobs_until(t) * rate)
                };
            }
            let still = lfo.still_until(t);
            return if self.env_pass.ended
                && knobs.loopback >= 1.0
                && still != f64::NEG_INFINITY
                && self.out == lfo.shape(1.0, t)
            {
                floor(still * rate)
            } else {
                f64::NEG_INFINITY
            };
        }
        let still = lfo.still_until(t);
        if still == f64::NEG_INFINITY || self.out != lfo.shape(0.0, t) {
            return f64::NEG_INFINITY;
        }
        // (Infinity: for ever)
        let bound = floor(still * rate);
        if self.t_d != f64::INFINITY {
            return if lfo.flat_at(t) && !rate_moved {
                bound
            } else {
                f64::NEG_INFINITY
            };
        }
        if delay_moved {
            return f64::NEG_INFINITY;
        }
        // the first frame whose point is past the Delay, as point() tests it
        let delay = knobs.delay;
        let mut first = ceil((self.start + delay) * rate);
        while (first - 1.0) / rate - self.start >= delay {
            first -= 1.0;
        }
        while first / rate - self.start < delay {
            first += 1.0;
        }
        min(first, bound)
    }

    /// its levels at the points a, a + 32 … b - 1 of the block of `n` at `frame` (values[a] when b is a), the knobs
    /// the routes move (one value for the block, or one a sample; None: the knob). One value while it is flat.
    /// `cut`: the sample a retrigger cuts the pass of the filter of the voice at, its levels at the points of that
    /// pass in `cut` too (only where the block isn't one value)
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        frame: f64,
        a: f64,
        b: f64,
        n: usize,
        lfo: &LfoGlobal,
        moved: &[Option<&[f32]>; KNOBS],
        cut: Option<f64>,
    ) {
        if self.values.len() < n {
            self.values = vec![0.0; n];
        }
        if b <= a {
            self.values[a as usize] = self.value as f32;
            return;
        }
        if frame + b <= self.flat_until {
            self.constant = true;
            self.values[a as usize] = self.value as f32;
            self.last = frame + b - 1.0;
            return;
        }
        let (first, constant) = match cut.filter(|&r| r > a && r < b) {
            Some(r) => self.points_cut(frame, a, b, n, r, lfo, moved),
            None => self.points::<false>(frame, a, b, b, lfo, moved),
        };
        self.constant = constant;
        self.value = first as f64;
        self.flat_until = if constant {
            self.flat_from(frame + b, lfo, moved[DELAY].is_some(), moved[RATE].is_some())
        } else {
            f64::NEG_INFINITY
        };
    }

    // the points of the block and those of its pass cut at r (a < r < b), the first from the state at a again, then
    // the state of the block goes on; one value only while they are that value too. Once a note: a function of its
    // own, out of `render` (two passes of the points in it kept the LFOs of a voice out of its block, a call of their
    // own)
    #[allow(clippy::too_many_arguments)]
    #[cold]
    #[inline(never)]
    fn points_cut(
        &mut self,
        frame: f64,
        a: f64,
        b: f64,
        n: usize,
        r: f64,
        lfo: &LfoGlobal,
        moved: &[Option<&[f32]>; KNOBS],
    ) -> (f32, bool) {
        let begun = self.carried();
        let (first, constant) = self.points::<false>(frame, a, b, b, lfo, moved);
        if self.cut.len() < n {
            self.cut = vec![0.0; n];
        }
        let ended = self.carried();
        self.carry(begun);
        let (_, same) = self.points::<true>(frame, a, b, r, lfo, moved);
        self.carry(ended);
        (first, constant && same)
    }

    // its levels at the points of a pass a..b (a, a + 32 … b - 1) into `values`, or (CUT) of one cut at `cut` (a, a +
    // 32 … cut - 1, then cut, cut + 32 … b - 1) into `cut`; the first and whether all of them are it
    #[inline(always)]
    fn points<const CUT: bool>(
        &mut self,
        frame: f64,
        a: f64,
        b: f64,
        cut: f64,
        lfo: &LfoGlobal,
        moved: &[Option<&[f32]>; KNOBS],
    ) -> (f32, bool) {
        let last = b - 1.0;
        let mut p = a;
        let mut first = 0.0f32;
        let mut constant = true;
        loop {
            let i = p as usize;
            let mods: [Option<f64>; KNOBS] = core::array::from_fn(|k| {
                moved[k].map(|values| values[if values.len() > 1 { i } else { 0 }] as f64)
            });
            let level = self.point(frame + p, lfo, &mods) as f32;
            if CUT {
                self.cut[i] = level;
            } else {
                self.values[i] = level;
            }
            if p == a {
                first = level;
            } else if level != first {
                constant = false;
            }
            if p == last {
                break;
            }
            p = if !CUT {
                min(p + SEGMENT, last)
            } else if p < cut - 1.0 {
                min(p + SEGMENT, cut - 1.0)
            } else if p < cut {
                cut
            } else {
                min(p + SEGMENT, last)
            };
        }
        (first, constant)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE_48: f64 = 48000.0;
    const NONE: [Option<f64>; KNOBS] = [None; KNOBS];

    fn state(change: impl FnOnce(&mut LfoState)) -> LfoState {
        let mut state = LfoState {
            mode: 0,
            delay: 0.0,
            rise: 0.0,
            smooth: 0.0,
            phase: 0.0,
            loopback: 1.0,
            anchor: Some(FIRST_ANCHOR),
            table: false,
        };
        change(&mut state);
        state
    }

    fn lfo_of(change: impl FnOnce(&mut LfoState)) -> LfoGlobal {
        let mut lfo = LfoGlobal::default();
        lfo.set(0.0, &state(change), true);
        lfo
    }

    fn sine(x: f64) -> f64 {
        (1.0 - cos(2.0 * PI * x)) / 2.0
    }

    // the levels at the points of blocks of 128 from frame `from` to `to` (the frame and the level of each)
    fn points(lfo: &LfoGlobal, block: &mut LfoBlock, from: usize, to: usize) -> Vec<(f64, f64)> {
        points_moved(lfo, block, from, to, &[None; KNOBS])
    }

    fn points_moved(
        lfo: &LfoGlobal,
        block: &mut LfoBlock,
        from: usize,
        to: usize,
        moved: &[Option<&[f32]>; KNOBS],
    ) -> Vec<(f64, f64)> {
        let mut levels = Vec::new();
        for frame in (from..to).step_by(128) {
            block.render(frame as f64, 0.0, 128.0, 128, lfo, moved, None);
            let mut p = 0.0;
            loop {
                let level = if block.constant {
                    block.value
                } else {
                    block.values[p as usize] as f64
                };
                levels.push((frame as f64 + p, level));
                if p == 127.0 {
                    break;
                }
                p = min(p + SEGMENT, 127.0);
            }
        }
        levels
    }

    // the levels at the same points worked out one by one, none skipped (the runner of the TS)
    fn every_point(
        lfo: &LfoGlobal,
        block: &mut LfoBlock,
        from: usize,
        to: usize,
        mods: &[Option<f64>; KNOBS],
    ) -> Vec<(f64, f64)> {
        let mut levels = Vec::new();
        for frame in (from..to).step_by(128) {
            for p in [0.0, 32.0, 64.0, 96.0, 127.0] {
                let f = frame as f64 + p;
                levels.push((f, block.point(f, lfo, mods) as f32 as f64));
            }
        }
        levels
    }

    // a flat shape (0.5) of `period` from 0, its Delay
    fn flat_lfo(period: f64, delay: f64) -> LfoGlobal {
        let mut lfo = LfoGlobal::default();
        lfo.incoming.fill(0.5);
        lfo.set(
            0.0,
            &state(|s| {
                s.delay = delay;
                s.anchor = Some(Anchor {
                    period,
                    ..FIRST_ANCHOR
                });
                s.table = true;
            }),
            true,
        );
        lfo
    }

    // a sine from `at` on (crossfaded into), the blocks woken as a state of the shared wakes the voices
    fn sine_from(lfo: &mut LfoGlobal, at: f64, blocks: &mut [&mut LfoBlock]) {
        lfo.incoming.copy_from_slice(&sine_table());
        lfo.set(
            at,
            &state(|s| {
                s.anchor = None;
                s.table = true;
            }),
            false,
        );
        blocks.iter_mut().for_each(|block| block.wake());
    }

    #[test]
    fn a_flat_shape_skips_blocks_but_not_the_phase_a_route_of_rate_adds() {
        let mut lfo = flat_lfo(0.5, 0.0);
        let rates = [4.0f32];
        let moved: [Option<&[f32]>; KNOBS] = [Some(&rates), None, None, None, None];
        let mut mods = NONE;
        mods[RATE] = Some(4.0);
        let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
        points_moved(&lfo, &mut skipping, 0, 12800, &moved);
        every_point(&lfo, &mut every, 0, 12800, &mods);
        sine_from(&mut lfo, 12800.0 / RATE_48, &mut [&mut skipping]);
        let played = points_moved(&lfo, &mut skipping, 12800, 24064, &moved);
        let expected = every_point(&lfo, &mut every, 12800, 24064, &mods);
        assert_eq!(played, expected);
    }

    #[test]
    fn a_flat_shape_in_its_delay_starts_its_cycle_where_the_delay_ends() {
        let mut lfo = flat_lfo(0.25, 0.1);
        let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
        points(&lfo, &mut skipping, 0, 9600);
        every_point(&lfo, &mut every, 0, 9600, &NONE);
        sine_from(&mut lfo, 0.2, &mut [&mut skipping]);
        assert_eq!(
            points(&lfo, &mut skipping, 9600, 19200),
            every_point(&lfo, &mut every, 9600, 19200, &NONE)
        );
    }

    #[test]
    fn a_retrig_lfo_starts_its_cycle_with_the_note() {
        let lfo = lfo_of(|s| {
            s.anchor = Some(Anchor {
                time: 0.0,
                phase: 0.3,
                period: 0.25,
            })
        });
        let mut block = LfoBlock::new(RATE_48, 1000.0);
        for (f, level) in points(&lfo, &mut block, 1000, 49000) {
            let expected = sine(frac((f - 1000.0) / RATE_48 / 0.25));
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn free_lfos_of_two_voices_are_the_same_to_the_bit() {
        let lfo = lfo_of(|s| {
            s.mode = FREE;
            s.anchor = Some(Anchor {
                time: 0.0,
                phase: 0.3,
                period: 0.25,
            });
        });
        let mut first = LfoBlock::new(RATE_48, 0.0);
        let mut second = LfoBlock::new(RATE_48, 14400.0);
        points(&lfo, &mut first, 0, 14400);
        assert_eq!(
            points(&lfo, &mut first, 14400, 24000),
            points(&lfo, &mut second, 14400, 24000)
        );
    }

    #[test]
    fn the_delay_holds_the_left_point_then_the_rise_morphs_into_the_shape() {
        let lfo = lfo_of(|s| {
            s.delay = 0.3;
            s.rise = 0.5;
            s.anchor = Some(Anchor {
                period: 0.25,
                ..FIRST_ANCHOR
            });
        });
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let levels = points(&lfo, &mut block, 0, 48000);
        for (f, level) in levels {
            let t = f / RATE_48;
            let expected = if t < 0.3 {
                0.0
            } else {
                sine(frac((t - 0.3) / 0.25)) * min(1.0, (t - 0.3) / 0.5)
            };
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn a_block_in_the_delay_is_one_value_until_the_delay_ends() {
        let lfo = lfo_of(|s| s.delay = 0.1);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.render(0.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
        assert!(block.constant);
        assert_eq!(block.flat_until(), 4800.0);
        // the blocks before it are not worked out again: one value
        block.render(4608.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
        assert!(block.constant && block.value == 0.0);
        // the block of the end of the delay moves (a sine from 0 rises at once)
        block.render(4736.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
        assert!(!block.constant);
        assert_eq!(block.values[64], 0.0);
        assert!(block.values[127] > 0.0);
    }

    #[test]
    fn a_route_of_the_delay_or_a_state_to_come_keep_it_from_flat_blocks() {
        let mut lfo = lfo_of(|s| s.delay = 1.0);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let delays = [5.0f32; 128];
        block.render(
            0.0,
            0.0,
            128.0,
            128,
            &lfo,
            &[None, Some(&delays), None, None, None],
            None,
        );
        assert!(block.constant);
        assert_eq!(block.flat_until(), f64::NEG_INFINITY);
        lfo.set(0.5, &state(|s| s.delay = 0.2), false);
        block.render(128.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
        assert_eq!(block.flat_until(), 24000.0);
    }

    #[test]
    fn smooth_is_one_pole_of_its_time() {
        let mut lfo = LfoGlobal::default();
        let mut square = vec![0.0f32; TABLE + 1];
        square[..TABLE / 2].fill(1.0);
        square[TABLE] = 1.0;
        lfo.incoming.copy_from_slice(&square);
        lfo.set(
            0.0,
            &state(|s| {
                s.smooth = 0.025;
                s.anchor = Some(Anchor {
                    period: 0.4,
                    ..FIRST_ANCHOR
                });
                s.table = true;
            }),
            true,
        );
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let levels = points(&lfo, &mut block, 0, 19200);
        // a step at 0.2 s: from the point before it at the latest
        for (f, level) in levels {
            let t = f / RATE_48;
            if t < 0.199 {
                assert_eq!(level, 1.0);
            } else if t > 0.201 && t < 0.399 {
                assert!(level <= exp(-(t - 0.2) / 0.025) + 1e-6);
                assert!(level >= exp(-(t - 0.2 + 32.0 / RATE_48) / 0.025) - 1e-6);
            }
        }
    }

    #[test]
    fn a_route_of_rate_runs_the_phase_faster() {
        let lfo = lfo_of(|s| {
            s.anchor = Some(Anchor {
                period: 0.5,
                ..FIRST_ANCHOR
            })
        });
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let mut mods = NONE;
        mods[RATE] = Some(4.0);
        let mut level = 0.0;
        let mut f = 0.0;
        while f <= 4800.0 {
            level = block.point(f, &lfo, &mods);
            f += 32.0;
        }
        assert!((level - sine(frac(0.1 * 4.0))).abs() < 1e-6);
    }

    #[test]
    fn a_new_phase_glides_by_the_shortest_arc_and_a_new_shape_crossfades() {
        let mut lfo = lfo_of(|s| s.phase = 0.9);
        lfo.set(1.0, &state(|s| s.phase = 0.1), false);
        assert_eq!(lfo.knobs(1.0).phase(1.0), 0.9);
        let half = lfo.knobs(1.005).phase(1.005);
        assert!(min(half, 1.0 - half) < 1e-9);
        assert_eq!(lfo.knobs(1.01).phase(1.01), 0.1);
        lfo.incoming.fill(1.0);
        lfo.set(2.0, &state(|s| s.table = true), false);
        assert!((lfo.shape(0.25, 2.0) - 0.5).abs() < 1e-6);
        assert!((lfo.shape(0.25, 2.005) - 0.75).abs() < 1e-6);
        assert_eq!(lfo.shape(0.25, 2.01), 1.0);
        assert!(lfo.flat);
        assert_eq!(lfo.still_until(2.005), f64::NEG_INFINITY);
        assert_eq!(lfo.still_until(1.5), 2.0);
        // (from the time it starts: a block that ends there is flat only until then)
        assert_eq!(lfo.still_until(2.0), f64::NEG_INFINITY);
    }

    #[test]
    fn a_shape_set_while_one_crossfades_waits_for_its_time_the_one_before_going_on() {
        let mut lfo = LfoGlobal::default();
        lfo.incoming.fill(1.0);
        lfo.set(1.0, &state(|s| s.table = true), false);
        let sine = lfo.shape(0.25, 0.5);
        // a second shape at 1.008 (as a state of LFO_LEAD after 0.998, while the first one still fades): until
        // then the first crossfade goes on, from then the second one from the mix there
        lfo.incoming.fill(0.0);
        lfo.set(1.008, &state(|s| s.table = true), false);
        assert!((lfo.shape(0.25, 1.004) - (sine + (1.0 - sine) * 0.4)).abs() < 1e-6);
        let mix = sine + (1.0 - sine) * 0.8;
        assert!((lfo.shape(0.25, 1.008) - mix).abs() < 1e-6);
        assert!((lfo.shape(0.25, 1.013) - mix / 2.0).abs() < 1e-6);
        assert_eq!(lfo.shape(0.25, 1.018), 0.0);
        assert!(lfo.flat && !lfo.flat_at(1.017) && lfo.flat_at(1.018));
        assert_eq!(lfo.still_until(1.004), f64::NEG_INFINITY);
        assert_eq!(lfo.still_until(0.5), 1.0);
        assert_eq!(lfo.still_until(1.018), f64::INFINITY);
        // a third one while the second waits: the second plays from now on, the third from the mix at its time
        lfo.incoming.fill(0.5);
        lfo.set(1.012, &state(|s| s.table = true), false);
        assert!((lfo.shape(0.25, 1.006) - mix).abs() < 1e-6);
        let mix = mix + (0.0 - mix) * 0.4;
        assert!((lfo.shape(0.25, 1.012) - mix).abs() < 1e-6);
        assert!((lfo.shape(0.25, 1.022) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn a_flat_shape_to_come_holds_nothing_before_it_plays() {
        // a square of 1 s, a flat shape from 0.6 s on: the blocks of its top half are flat, its fall at 0.5 s is
        // played
        let mut lfo = LfoGlobal::default();
        let mut square = vec![0.0f32; TABLE + 1];
        square[..TABLE / 2].fill(1.0);
        square[TABLE] = 1.0;
        lfo.incoming.copy_from_slice(&square);
        lfo.set(
            0.0,
            &state(|s| {
                s.anchor = Some(Anchor {
                    period: 1.0,
                    ..FIRST_ANCHOR
                });
                s.table = true;
            }),
            true,
        );
        let mut block = LfoBlock::new(RATE_48, 0.0);
        points(&lfo, &mut block, 0, 12800);
        lfo.incoming.fill(0.5);
        lfo.set(
            0.6,
            &state(|s| {
                s.anchor = None;
                s.table = true;
            }),
            false,
        );
        assert!(!lfo.flat_at(0.6) && lfo.flat_at(0.62));
        let levels = points(&lfo, &mut block, 12800, 25600);
        for (f, level) in levels {
            let expected = if f < 24000.0 { 1.0 } else { 0.0 };
            assert_eq!(level, expected, "{f}");
        }
    }

    // A retrigger at 70 of the block at 128 cuts the pass of a filter there: the levels at the points of that pass (0,
    // 32, 64, 69, then 70, 102, 127) are those of the points worked out one by one (smoothed: each from the one before);
    // the points of the block and of the block after keep their bits
    #[test]
    fn a_cut_block_has_the_levels_of_the_points_of_its_cut_pass_too() {
        let lfo = lfo_of(|s| {
            s.smooth = 0.002;
            s.anchor = Some(Anchor {
                period: 0.02,
                ..FIRST_ANCHOR
            });
        });
        let render = |cut: Option<f64>| {
            let mut block = LfoBlock::new(RATE_48, 0.0);
            block.render(0.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
            block.retrigger(198.0);
            block.render(128.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], cut);
            let (values, levels) = (block.values.clone(), block.cut.clone());
            assert!(!block.constant);
            block.render(256.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
            (values, levels, block.values.clone())
        };
        let (values, cut, after) = render(Some(70.0));
        let (plain, _, plain_after) = render(None);
        let points = [0, 32, 64, 96, 127];
        for p in points {
            assert_eq!(values[p], plain[p], "{p}");
            assert_eq!(after[p], plain_after[p], "{p}");
        }
        let mut one_by_one = LfoBlock::new(RATE_48, 0.0);
        for p in points {
            one_by_one.point(p as f64, &lfo, &NONE);
        }
        one_by_one.retrigger(198.0);
        for p in [0, 32, 64, 69, 70, 102, 127] {
            let level = one_by_one.point(128.0 + p as f64, &lfo, &NONE) as f32;
            assert_eq!(cut[p], level, "{p}");
        }
        // (the last point after another one before it)
        assert_ne!(cut[127], values[127]);
    }

    #[test]
    fn retrig_starts_again_free_keeps_its_phase() {
        let lfo = lfo_of(|s| {
            s.anchor = Some(Anchor {
                period: 0.25,
                ..FIRST_ANCHOR
            })
        });
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let mut f = 0.0;
        while f < 6000.0 {
            block.point(f, &lfo, &NONE);
            f += 32.0;
        }
        block.retrigger(6000.0);
        assert_eq!(block.point(6000.0, &lfo, &NONE), 0.0);
        let free = lfo_of(|s| {
            s.mode = FREE;
            s.anchor = Some(Anchor {
                period: 0.25,
                ..FIRST_ANCHOR
            });
        });
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.point(0.0, &free, &NONE);
        block.retrigger(6000.0);
        let level = block.point(6000.0, &free, &NONE);
        assert!((level - sine(frac(0.125 / 0.25))).abs() < 1e-6);
    }

    // an ENV of `period` on a table of `level` (its last level the one at the end of the cycle, as ENV has it)
    fn env_lfo(
        period: f64,
        level: impl Fn(f64) -> f64,
        end: f64,
        change: impl FnOnce(&mut LfoState),
    ) -> LfoGlobal {
        let mut lfo = LfoGlobal::default();
        for (i, value) in lfo.incoming.iter_mut().enumerate().take(TABLE) {
            *value = level(i as f64 / TABLE as f64) as f32;
        }
        lfo.incoming[TABLE] = end as f32;
        lfo.set(
            0.0,
            &state(|s| {
                s.mode = ENV;
                s.anchor = Some(Anchor {
                    period,
                    ..FIRST_ANCHOR
                });
                s.table = true;
                change(s);
            }),
            true,
        );
        lfo
    }

    fn ramp(x: f64) -> f64 {
        x
    }

    #[test]
    fn env_is_one_pass_of_its_shape_then_its_end_held() {
        let lfo = env_lfo(0.25, ramp, 1.0, |_| {});
        let mut block = LfoBlock::new(RATE_48, 960.0);
        for (f, level) in points(&lfo, &mut block, 896, 48000) {
            let t = (f - 960.0) / RATE_48;
            let expected = if t < 0.0 { 0.0 } else { min(1.0, t / 0.25) };
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
        // held: one value a block, for ever
        assert!(block.constant && block.value == 1.0);
        assert_eq!(block.flat_until(), f64::INFINITY);
    }

    #[test]
    fn env_starts_at_its_phase_and_ends_at_the_end_of_the_cycle() {
        let lfo = env_lfo(1.0, ramp, 1.0, |s| s.phase = 0.25);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        for (f, level) in points(&lfo, &mut block, 0, 48000) {
            let expected = min(1.0, 0.25 + f / RATE_48);
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn env_holds_the_level_its_smoothing_had_at_the_end() {
        let lfo = env_lfo(0.5, |x| 1.0 - x, 0.0, |s| s.smooth = 0.04);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let levels = points(&lfo, &mut block, 0, 48000);
        let (_, at_end) = levels.iter().find(|(f, _)| *f >= 24000.0).copied().unwrap();
        // behind the ramp by about its time constant, never down to 0
        assert!((at_end - 0.08).abs() < 0.005, "{at_end}");
        for (f, level) in levels {
            if f > 24032.0 {
                assert_eq!(level, at_end, "{f}");
            }
        }
        assert_eq!(block.flat_until(), f64::INFINITY);
    }

    #[test]
    fn env_in_its_delay_and_rise_ends_its_pass_after_them() {
        let lfo = env_lfo(1.0, ramp, 1.0, |s| {
            s.delay = 0.3;
            s.rise = 0.3;
        });
        let mut block = LfoBlock::new(RATE_48, 0.0);
        for (f, level) in points(&lfo, &mut block, 0, 96000) {
            let t = f / RATE_48;
            let expected = if t < 0.3 {
                0.0
            } else {
                min(1.0, t - 0.3) * min(1.0, (t - 0.3) / 0.3)
            };
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    // the loop of lfo-env.json: 0 to 1 at 0.25, 0.3 at 0.5, 0.8 at 1
    fn looped(x: f64) -> f64 {
        if x < 0.25 {
            x * 4.0
        } else if x < 0.5 {
            1.0 - (x - 0.25) / 0.25 * 0.7
        } else {
            0.3 + (x - 0.5) / 0.5 * 0.5
        }
    }

    #[test]
    fn env_with_a_loopback_point_plays_the_part_from_it_to_the_end_again_and_again() {
        for loopback in [0.25, 0.5] {
            let lfo = env_lfo(1.0, looped, 0.8, |s| s.loopback = loopback);
            let mut block = LfoBlock::new(RATE_48, 0.0);
            for (f, level) in points(&lfo, &mut block, 0, 4 * 48000) {
                let t = f / RATE_48;
                let x = if t < 1.0 {
                    t
                } else {
                    let length = 1.0 - loopback;
                    loopback + (t - 1.0) % length
                };
                // (a level of the table between two of its points around the corners)
                assert!((level - looped(x)).abs() < 2e-3, "{loopback} {f}: {level} {x}");
            }
            assert!(!block.constant);
        }
    }

    #[test]
    fn a_retrigger_starts_the_pass_of_env_again() {
        let lfo = env_lfo(0.25, ramp, 1.0, |_| {});
        let mut block = LfoBlock::new(RATE_48, 0.0);
        points(&lfo, &mut block, 0, 24000);
        assert!(block.constant && block.value == 1.0);
        block.retrigger(24000.0 + 64.0);
        for (f, level) in points(&lfo, &mut block, 24000, 48000) {
            let t = (f - 24064.0) / RATE_48;
            let expected = if t < 0.0 { 1.0 } else { min(1.0, t / 0.25) };
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn env_skips_its_held_blocks_as_the_points_one_by_one_go_until_a_loopback_comes() {
        let mut lfo = env_lfo(0.1, ramp, 1.0, |s| s.smooth = 0.01);
        let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
        points(&lfo, &mut skipping, 0, 12800);
        every_point(&lfo, &mut every, 0, 12800, &NONE);
        assert_eq!(skipping.flat_until(), f64::INFINITY);
        // a loopback from 0.5 s on: the held level as it is, then the loop from the end of the pass on
        lfo.set(
            0.5,
            &state(|s| {
                s.mode = ENV;
                s.smooth = 0.01;
                s.loopback = 0.5;
                s.anchor = None;
            }),
            false,
        );
        skipping.wake();
        assert_eq!(
            points(&lfo, &mut skipping, 12800, 48000),
            every_point(&lfo, &mut every, 12800, 48000, &NONE)
        );
        assert!(!skipping.constant);
    }

    // a ramp of 0.1 s in ENV, its pass over at 0.1 s, then held; a loopback from 0.5 s on (a loop that doesn't divide
    // the cycle), a route of Rate or none: the loop from the end of the pass on, as if it had looped all along. The
    // voice stepped all along (its held blocks skipped or not), one whose first point comes at 0.62 s (the chain from a
    // route set late) and one that looped from the start read the same
    #[test]
    fn a_loopback_set_in_the_hold_loops_as_if_it_had_since_the_end_of_the_pass() {
        let late_frame = 0.62 * RATE_48;
        for loopback in [0.25, 0.7] {
            for rate in [None, Some(14.0f32)] {
                let rates = rate.map(|rate| [rate]);
                let mut moved: [Option<&[f32]>; KNOBS] = [None; KNOBS];
                moved[RATE] = rates.as_ref().map(|rates| &rates[..]);
                let mut mods = NONE;
                mods[RATE] = rate.map(f64::from);
                let mut lfo = env_lfo(0.1, ramp, 1.0, |_| {});
                lfo.set(
                    0.5,
                    &state(|s| {
                        s.mode = ENV;
                        s.loopback = loopback;
                        s.anchor = None;
                    }),
                    false,
                );
                let always = env_lfo(0.1, ramp, 1.0, |s| s.loopback = loopback);
                let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
                let stepped = points_moved(&lfo, &mut skipping, 0, 48000, &moved);
                assert_eq!(
                    stepped,
                    every_point(&lfo, &mut every, 0, 48000, &mods),
                    "{loopback} {rate:?}"
                );
                let looping = every_point(&always, &mut LfoBlock::new(RATE_48, 0.0), 0, 48000, &mods);
                let mut late = LfoBlock::new(RATE_48, 0.0);
                for ((f, level), (_, all_along)) in stepped.iter().zip(&looping) {
                    if *f < late_frame {
                        continue;
                    }
                    let first = late.point(*f, &lfo, &mods);
                    // (at a jump of the loop the rounding of the clock decides which side a point is on)
                    let near = |level: f64| min(level - loopback, 1.0 - level) < 1e-3;
                    if near(*level) || near(first) {
                        continue;
                    }
                    assert!(
                        (level - all_along).abs() < 1e-6,
                        "{loopback} {rate:?} {f}: {level} {all_along}"
                    );
                    assert!(
                        (level - first).abs() < 1e-6,
                        "{loopback} {rate:?} {f}: {level} {first}"
                    );
                }
            }
        }
    }

    // the loop of lfo-env.json, its loopback taken away at 2.3 s: the end held at once (0.8), smoothed or not, as a
    // runner whose first point comes later holds it, not the level the loop had at the last point; then its blocks skip
    #[test]
    fn a_loopback_taken_away_on_its_loop_holds_the_end_at_once() {
        for smooth in [0.0, 0.01] {
            let mut lfo = env_lfo(1.0, looped, 0.8, |s| {
                s.loopback = 0.5;
                s.smooth = smooth;
            });
            lfo.set(
                2.3,
                &state(|s| {
                    s.mode = ENV;
                    s.smooth = smooth;
                    s.anchor = None;
                }),
                false,
            );
            let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
            let stepped = points(&lfo, &mut skipping, 0, 4 * 48000);
            assert_eq!(
                stepped,
                every_point(&lfo, &mut every, 0, 4 * 48000, &NONE),
                "{smooth}"
            );
            let end = lfo.shape(1.0, 3.0);
            assert_eq!(end, 0.8f32 as f64);
            for (f, level) in &stepped {
                if *f >= 2.3 * RATE_48 {
                    assert_eq!(*level, end, "{smooth} {f}");
                }
            }
            assert_eq!(skipping.flat_until(), f64::INFINITY);
            let mut late = LfoBlock::new(RATE_48, 0.0);
            assert_eq!(late.point(2.5 * RATE_48, &lfo, &NONE), end, "{smooth}");
        }
    }

    #[test]
    fn a_cut_block_of_env_has_the_levels_of_its_points_one_by_one() {
        let lfo = env_lfo(0.005, ramp, 1.0, |s| s.loopback = 0.5);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.render(0.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], None);
        block.retrigger(198.0);
        block.render(128.0, 0.0, 128.0, 128, &lfo, &[None; KNOBS], Some(70.0));
        let mut one_by_one = LfoBlock::new(RATE_48, 0.0);
        for p in [0, 32, 64, 96, 127] {
            one_by_one.point(p as f64, &lfo, &NONE);
        }
        one_by_one.retrigger(198.0);
        for p in [0, 32, 64, 69, 70, 102, 127] {
            let level = one_by_one.point(128.0 + p as f64, &lfo, &NONE) as f32;
            assert_eq!(block.cut[p], level, "{p}");
        }
    }

    #[test]
    fn env_without_a_note_is_at_its_end_or_on_its_loop() {
        let lfo = env_lfo(1.0, looped, 0.8, |_| {});
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.free();
        assert!(points(&lfo, &mut block, 0, 1280)
            .iter()
            .all(|(_, level)| (level - 0.8).abs() < 1e-6));
        assert_eq!(block.flat_until(), f64::INFINITY);
        let lfo = env_lfo(1.0, looped, 0.8, |s| s.loopback = 0.5);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.free();
        for (f, level) in points(&lfo, &mut block, 0, 96000) {
            // by the phase of the clock alone
            let x = 0.5 + (f / RATE_48) % 0.5;
            assert!((level - looped(x)).abs() < 2e-3, "{f}: {level} {x}");
        }
        // a loop that doesn't divide the cycle: a whole number of loops a cycle, the nearest to as many as a note
        // plays (one of 0.75, three of 0.3), no jump where the clock wraps
        for (loopback, loops) in [(0.25, 1.0), (0.7, 3.0)] {
            let lfo = env_lfo(1.0, looped, 0.8, |s| s.loopback = loopback);
            let mut block = LfoBlock::new(RATE_48, 0.0);
            block.free();
            for (f, level) in points(&lfo, &mut block, 0, 3 * 48000) {
                let share = frac(loops * frac(f / RATE_48));
                // (at the jump of the loop the rounding of the clock decides which side a point is on)
                if min(share, 1.0 - share) < 1e-6 {
                    continue;
                }
                let x = loopback + (1.0 - loopback) * share;
                assert!((level - looped(x)).abs() < 2e-3, "{loopback} {f}: {level} {x}");
            }
        }
    }

    #[test]
    fn env_without_a_note_loops_on_under_a_macro_that_slows_its_rate() {
        // (the knob at 1 Hz, a macro on Rate at 0.25 Hz: the phase the route adds falls 0.75 a second, under -2 of it
        // the pass from the phase of the clock was held at its start)
        let lfo = env_lfo(1.0, looped, 0.8, |s| s.loopback = 0.5);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        block.free();
        let slow = [0.25f32];
        let mut moved: [Option<&[f32]>; KNOBS] = [None; KNOBS];
        moved[RATE] = Some(&slow[..]);
        let levels = points_moved(&lfo, &mut block, 0, 8 * 48000, &moved);
        for &(f, level) in &levels {
            let t = f / RATE_48;
            let share = frac(2.0 * (frac(t) - 0.75 * t));
            if min(share, 1.0 - share) < 1e-6 {
                continue;
            }
            let x = 0.5 + 0.5 * share;
            assert!((level - looped(x)).abs() < 2e-3, "{f}: {level} {x}");
        }
        let late = levels.iter().filter(|(f, _)| *f >= 4.0 * RATE_48);
        let (low, high) = late.fold((1.0f64, 0.0f64), |(low, high), (_, level)| {
            (min(low, *level), max(high, *level))
        });
        assert!(high - low > 0.4, "{low} {high}");
    }

    #[test]
    fn env_whose_first_point_comes_after_its_pass_holds_its_end_smoothed_or_not() {
        // (the chain reads the LFO of the last note from a route set after its pass: its smoothing from the left
        // point held the start of the shape)
        let lfo = env_lfo(0.25, ramp, 1.0, |s| s.smooth = 0.04);
        let mut block = LfoBlock::new(RATE_48, 0.0);
        assert!(points(&lfo, &mut block, 24000, 48000)
            .iter()
            .all(|(_, level)| *level == 1.0));
        assert_eq!(block.flat_until(), f64::INFINITY);
    }

    #[test]
    fn a_new_phase_of_env_glides_in_a_line_across_0_and_its_pass_goes_on() {
        // a pass from 0.95, at 20 ms (0.97 of it) Phase to 0.05: by the shortest arc it went through the end, its pass
        // over at once; in a line the pass goes back to 0.08 in 10 ms and on to the end of the cycle (at 0.95 s)
        let mut lfo = env_lfo(1.0, ramp, 1.0, |s| s.phase = 0.95);
        lfo.set(
            0.02,
            &state(|s| {
                s.mode = ENV;
                s.phase = 0.05;
                s.anchor = None;
            }),
            false,
        );
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let levels = points(&lfo, &mut block, 0, 48000);
        for (f, level) in levels {
            let t = f / RATE_48;
            let expected = if t <= 0.02 {
                t + 0.95
            } else if t >= 0.03 {
                min(1.0, t + 0.05)
            } else {
                continue;
            };
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn env_whose_first_point_comes_late_counts_the_cycles_since_its_delay() {
        // (the chain reads the LFO of the last note from a route set while it plays)
        let lfo = env_lfo(0.37, looped, 0.8, |s| s.loopback = 0.25);
        let mut stepped = LfoBlock::new(RATE_48, 0.0);
        let mut late = LfoBlock::new(RATE_48, 0.0);
        let frame = 3.3 * RATE_48;
        let mut f = 0.0;
        while f < frame {
            stepped.point(f, &lfo, &[None; KNOBS]);
            f += 32.0;
        }
        let level = stepped.point(frame, &lfo, &[None; KNOBS]);
        assert!((late.point(frame, &lfo, &[None; KNOBS]) - level).abs() < 1e-9);
        // and on from there as the one stepped all along
        for f in [frame + 32.0, frame + 64.0] {
            assert!(
                (late.point(f, &lfo, &[None; KNOBS]) - stepped.point(f, &lfo, &[None; KNOBS])).abs() < 1e-9
            );
        }
    }

    // a ramp of 0.2 s in ENV, its pass over at 0.2 s; Retrig from 0.5 s, ENV again from 0.75 s: the pass of the note
    // long over, its end at once (smoothed or not), not the level Retrig left held for ever; a note switched into ENV
    // within its first cycle goes on along its pass. The blocks that skip are the points one by one
    #[test]
    fn env_switched_into_on_a_note_reads_its_pass_from_its_delay() {
        for smooth in [0.0, 0.02] {
            let mut lfo = env_lfo(0.2, ramp, 1.0, |s| s.smooth = smooth);
            let (mut skipping, mut every) = (LfoBlock::new(RATE_48, 0.0), LfoBlock::new(RATE_48, 0.0));
            assert_eq!(
                points(&lfo, &mut skipping, 0, 24000),
                every_point(&lfo, &mut every, 0, 24000, &NONE)
            );
            for (at, mode, from, to) in [(0.5, 0, 24000, 36000), (0.75, ENV, 36000, 60000)] {
                lfo.set(
                    at,
                    &state(|s| {
                        s.mode = mode;
                        s.smooth = smooth;
                        s.anchor = None;
                    }),
                    false,
                );
                skipping.wake();
                let levels = points(&lfo, &mut skipping, from, to);
                assert_eq!(levels, every_point(&lfo, &mut every, from, to, &NONE));
                if mode == ENV {
                    assert!(levels.iter().all(|(_, level)| *level == 1.0), "{smooth}");
                } else {
                    assert!(levels.iter().any(|(_, level)| *level < 0.5), "{smooth}");
                }
            }
            assert_eq!(skipping.flat_until(), f64::INFINITY);
        }
        let mut lfo = env_lfo(1.0, ramp, 1.0, |s| s.mode = 0);
        lfo.set(
            0.3,
            &state(|s| {
                s.mode = ENV;
                s.anchor = None;
            }),
            false,
        );
        let mut block = LfoBlock::new(RATE_48, 0.0);
        for (f, level) in points(&lfo, &mut block, 0, 96000) {
            let expected = min(1.0, f / RATE_48);
            assert!((level - expected).abs() < 1e-6, "{f}: {level} {expected}");
        }
    }

    #[test]
    fn a_moved_phase_wraps_around_the_cycle_but_env_keeps_it_on_its_pass() {
        assert_eq!(moved_phase(false, 1.25), 0.25);
        assert_eq!(moved_phase(false, -0.25), 0.75);
        assert_eq!(moved_phase(true, 0.4), 0.4);
        assert_eq!(moved_phase(true, 1.25), 1.0);
        assert_eq!(moved_phase(true, -0.25), 0.0);
        assert_eq!(moved_phase(true, f64::NAN), 0.0);
        // a route that moves Phase of ENV past the end: the pass over at once, its end held; a little under it: a
        // short pass
        let lfo = env_lfo(1.0, ramp, 1.0, |s| s.phase = 0.9);
        let mut mods = NONE;
        mods[PHASE] = Some(moved_phase(true, 1.05));
        let mut block = LfoBlock::new(RATE_48, 0.0);
        assert_eq!(block.point(0.0, &lfo, &mods), 1.0);
        mods[PHASE] = Some(moved_phase(true, 0.95));
        let mut block = LfoBlock::new(RATE_48, 0.0);
        assert!((block.point(0.0, &lfo, &mods) - 0.95).abs() < 1e-6);
        assert_eq!(block.point(4800.0, &lfo, &mods), 1.0);
    }

    // a first point late, or two points far apart, across a change of the period (Rate, a tempo): the cycles of each
    // period, as the points one by one count them
    #[test]
    fn env_counts_the_cycles_of_a_gap_at_the_period_of_each_anchor_in_it() {
        let stepped_to = |lfo: &LfoGlobal, frame: f64| stepped(lfo, 0.0, frame, &NONE);
        // a ramp of 1 s, of 0.1 s from 0.1 s on: at 0.15 s 0.6 of its pass (by the period at 0.15 s a cycle had gone)
        let mut lfo = env_lfo(1.0, ramp, 1.0, |_| {});
        lfo.set(
            0.1,
            &state(|s| {
                s.mode = ENV;
                s.anchor = Some(Anchor {
                    time: 0.1,
                    phase: 0.1,
                    period: 0.1,
                });
            }),
            false,
        );
        let frame = 0.15 * RATE_48;
        let level = stepped_to(&lfo, frame);
        assert!((level - 0.6).abs() < 1e-6, "{level}");
        let mut late = LfoBlock::new(RATE_48, 0.0);
        assert!((late.point(frame, &lfo, &NONE) - level).abs() < 1e-9);
        // a loop of 0.1 s, of 1 s from 0.25 s on: points at 0.05 and 0.45 s, two cycles of 0.1 s between them
        let mut lfo = env_lfo(0.1, looped, 0.8, |s| s.loopback = 0.25);
        lfo.set(
            0.25,
            &state(|s| {
                s.mode = ENV;
                s.loopback = 0.25;
                s.anchor = Some(Anchor {
                    time: 0.25,
                    phase: 0.5,
                    period: 1.0,
                });
            }),
            false,
        );
        let frame = 0.45 * RATE_48;
        let level = stepped_to(&lfo, frame);
        let mut apart = LfoBlock::new(RATE_48, 0.0);
        apart.point(0.05 * RATE_48, &lfo, &NONE);
        assert!((apart.point(frame, &lfo, &NONE) - level).abs() < 1e-9);
        assert!((lfo.cycles(0.05, 0.45) - 2.2).abs() < 1e-12);
    }

    #[test]
    fn env_moved_into_retrig_runs_on_from_its_held_level() {
        let mut lfo = env_lfo(0.25, ramp, 1.0, |_| {});
        let mut block = LfoBlock::new(RATE_48, 0.0);
        points(&lfo, &mut block, 0, 24000);
        lfo.set(
            0.5,
            &state(|s| {
                s.anchor = None;
            }),
            false,
        );
        block.wake();
        let levels = points(&lfo, &mut block, 24000, 36000);
        // the phase of retrig from its tD on: at 0.6 s 0.4 of its cycle again
        let (_, level) = levels.iter().find(|(f, _)| *f == 28800.0).copied().unwrap();
        assert!((level - 0.4).abs() < 1e-6, "{level}");
    }

    // its level at `frame` worked out at the points of 32 samples from `start` on, as a voice works it out
    fn stepped(lfo: &LfoGlobal, start: f64, frame: f64, mods: &[Option<f64>; KNOBS]) -> f64 {
        let mut block = LfoBlock::new(RATE_48, start);
        let mut f = start;
        while f < frame {
            block.point(f, lfo, mods);
            f += 32.0;
        }
        block.point(frame, lfo, mods)
    }

    // a ramp of 0.25 s under a Rise of 1 s: its pass over at 0.25 s, the Rise frozen there a quarter of the way up (a
    // route of Rate at twice the knob: at 0.125 s). A point that tells it late, the first one (the chain from a route
    // set late), one after a gap (a hidden tab) or one that switches it into ENV, holds what the points one by one hold
    #[test]
    fn env_freezes_its_rise_at_the_end_of_its_pass_however_late_a_point_tells_it() {
        let lfo = env_lfo(0.25, ramp, 1.0, |s| s.rise = 1.0);
        for (rate, held) in [(None, 0.25), (Some(8.0), 0.125)] {
            let mut mods = NONE;
            mods[RATE] = rate;
            let level = stepped(&lfo, 0.0, 0.6 * RATE_48, &mods);
            assert!((level - held).abs() < 1e-9, "{level} {held}");
            let mut late = LfoBlock::new(RATE_48, 0.0);
            assert!((late.point(0.6 * RATE_48, &lfo, &mods) - level).abs() < 1e-9);
            let mut apart = LfoBlock::new(RATE_48, 0.0);
            apart.point(0.1 * RATE_48, &lfo, &mods);
            assert!((apart.point(0.6 * RATE_48, &lfo, &mods) - level).abs() < 1e-9);
        }
        let mut lfo = env_lfo(0.25, ramp, 1.0, |s| {
            s.mode = 0;
            s.rise = 1.0;
        });
        lfo.set(
            0.5,
            &state(|s| {
                s.mode = ENV;
                s.rise = 1.0;
                s.anchor = None;
            }),
            false,
        );
        let mut block = LfoBlock::new(RATE_48, 0.0);
        let levels = points(&lfo, &mut block, 0, 48000);
        assert!(levels
            .iter()
            .filter(|(f, _)| *f >= 0.5 * RATE_48)
            .all(|(_, level)| (level - 0.25).abs() < 1e-7));
    }

    // a first point (or one after a gap) a whole number of periods from tD, the anchor of the clock anywhere: its
    // cycles and the wrap of its phase, each rounded its way, are as many wraps as the points one by one count
    #[test]
    fn env_counts_a_gap_of_whole_periods_as_the_points_one_by_one() {
        let start = 1000.0;
        for period in [0.37, 0.29, 0.123, 0.7, 1.1] {
            for phase in [0.31, 0.77, 0.05] {
                let lfo = env_lfo(period, looped, 0.8, |s| {
                    s.loopback = 0.25;
                    s.anchor = Some(Anchor {
                        time: 0.0123,
                        phase,
                        period,
                    });
                });
                for k in 1..=8 {
                    let frame = start + k as f64 * period * RATE_48;
                    let level = stepped(&lfo, start, frame, &NONE);
                    let mut late = LfoBlock::new(RATE_48, start);
                    let jumped = late.point(frame, &lfo, &NONE);
                    assert!(
                        (jumped - level).abs() < 1e-6,
                        "{period} {phase} {k}: {jumped} {level}"
                    );
                    let mut apart = LfoBlock::new(RATE_48, start);
                    apart.point(start + 0.5 * period * RATE_48, &lfo, &NONE);
                    let frame = start + (k as f64 + 0.5) * period * RATE_48;
                    let jumped = apart.point(frame, &lfo, &NONE);
                    let level = stepped(&lfo, start, frame, &NONE);
                    assert!(
                        (jumped - level).abs() < 1e-6,
                        "{period} {phase} {k}: {jumped} {level}"
                    );
                }
            }
        }
    }
}
