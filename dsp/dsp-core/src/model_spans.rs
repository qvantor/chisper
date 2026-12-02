//! The spans of the model types of filter_model (the types of the Audio Unit of the renders) over a block: a slot of
//! a filter (its coefficients, the knobs they were worked out with, the cell of its cutoff), the designs a node keeps
//! (`Designs`), the coefficients of the lanes of two filters along their spans (`take_spans`: lines while a knob
//! moves) and the loops of the lanes of one stereo signal through them (`model_span`, `model_line`,
//! `model_line_plain`). The filter of a voice (wavetable-osc filter.rs) and the filter of the chain (chain
//! fxfilter.rs) run on them: the lanes 0 and 1 are the left and the right channel through the coefficients of the
//! first filter, 2 and 3 through those of the second one (the same filter in both halves for a voice alone), the
//! loops take the channels out of the lanes 0 and 1. Of a stereo signal each channel through a filter of its own
//! (`MIXED`: the filter of the chain at a Pan) the coefficients of the first filter are in the lanes 0 and 2, those of
//! the second in 1 and 3 (LaneCoefs::mixed): the left channel through the first one, the right through the second

use crate::filter_model::{self, Bend, Cell as GridCell, Coefs, LaneCoefs, LaneState, Layout, ModelType};
use crate::simd::{transpose, F32x4, U32x4};
use alloc::vec::Vec;
use core::cell::Cell;
use jsmath::{ceil, cos, log2, min, pow, PI};

/// the samples of a span while a knob moves
pub const SEGMENT: usize = 32;

// the samples of a block (0, 4, 8…) where the saturating sections of a model type work out their steps again (the
// same of every voice: a voice plays the same bits in the lanes of another or alone)
pub const REFRESH: usize = 4;
// Res (%) from which the resonance of a model type saturates in a pass without Drive and FAT
pub const RESONANT: f32 = 40.0;
// The coefficients of a span whose knobs moved go to those of its knobs as a line from where the span before left
// them, a step every sample (held a span each they were a stair of SEGMENT samples: a noise over the note, more of a
// steeper type): of a model type what its sections read at every sample (the gain of FAT, the taps, the steps of the
// integrators of a plain section, the one-pole: `advance_line`; held a refresh each they were a stair of 4 samples,
// its images of the note around fs/4 and fs/2: under the chain of a preset that lifts the highs 80 dB a line at 11 kHz
// over its whole tail; the steps alone or the taps alone left them 45 to 50 dB over a line at every sample), what it
// reads at a refresh a step a refresh (the gain of Drive, g, k0, a, l of a saturating section: `line_refresh`, the
// steps of the section on their way at every sample from those of the coefficients before at the level of the
// refresh), all of it every sample of a fast line (FINE). The knobs of a span are read at its end, a point of the
// routes (the last sample of a pass for its last span): its line goes from those of the end of the span before to
// them (read at its start, the filter of a voice was a span behind its knobs: the top of a pluck came 0.7 ms late, the
// start of the note darker). The first span of a note of the
// voice (and the first after a change of type) is a line too, from the design of its knobs at its start (`Pass::start`
// of the voice: at once to those of its end, a span ahead of them, a fall of the cutoff from the top of an envelope lost
// its top, its first 3 ms 3 to 23 dB further from a design at every sample), and so is the first after a retrigger of
// the note, its pass cut there (`Pass::cut`); a slot with no knobs before (reset: NaN, the FX Filter from a silence)
// takes those of its end at once. The coefficients between two designs whose cutoffs are further than JUMP times apart are
// of no filter: a span whose cutoff goes that far is a line in pieces (`pieces`)
const JUMP: f64 = 4.0;
pub fn glides(cutoff: f64, before: f64) -> bool {
    cutoff <= before * JUMP && before <= cutoff * JUMP
}

// A span whose cutoff goes further than JUMP times (the steep end of the attack of an envelope on it: over 2 octaves in
// a span, a route that jumps) is a line in pieces, each a line to the design at its end: those of the cutoffs on the
// way, a share of the octaves between the knobs of the span before and its own by the share of its samples (the
// other knobs a share of their way, linear), no more than PIECE octaves a piece (two: the worst notes of a pluck 1.5
// to 3 dB louder over 4 kHz). A piece goes from a refresh to a refresh (the spans of a group stay whole groups), as many
// as the refreshes of the span at most; a span of under two takes its coefficients at once (the end of a pass:
// `span_end`). Its coefficients at once were a crackle over the top of a fast sweep, as loud as the grid of the spans
// fell on it (a pluck of 1.7 ms over 6 octaves: its worst clicks over 4 kHz 21 dB louder)
const PIECE: f64 = 1.0;

/// the pieces of a span s..e whose cutoff went from `before` to `cutoff` (Hz): 1 where it glides (no line at all: a
/// `before` that is none, NaN)
pub fn pieces(before: f64, cutoff: f64, s: usize, e: usize) -> usize {
    if !(before > 0.0 && cutoff > 0.0) || glides(cutoff, before) {
        return 1;
    }
    let count = refreshes(s, e);
    if count < 2 {
        return 1;
    }
    min(ceil(log2(cutoff / before).abs() / PIECE), count as f64) as usize
}

/// the end of the piece j of `count` of the span s..e: a refresh, the last one at e
pub fn piece_end(s: usize, e: usize, j: usize, count: usize) -> usize {
    if j + 1 >= count {
        return e;
    }
    (s.div_ceil(REFRESH) + (j + 1) * refreshes(s, e) / count) * REFRESH
}

/// the knobs at the end of a piece that ends at `end` of the span s..e whose knobs go from `from` to `to` (the cutoff
/// first: by its octaves; at e those of `to`)
pub fn piece_knobs<const N: usize>(from: [f64; N], to: [f64; N], s: usize, e: usize, end: usize) -> [f64; N] {
    if end >= e {
        return to;
    }
    let t = (end - s) as f64 / (e - s) as f64;
    core::array::from_fn(|k| {
        if k == 0 {
            from[0] * pow(to[0] / from[0], t)
        } else {
            from[k] + (to[k] - from[k]) * t
        }
    })
}

// A line whose cutoff goes faster than FINE octaves a sample (an eighth of an octave a span: the attack of an envelope
// of a few ms over octaves, its pieces) steps every sample what is read at a refresh too, the steps of its saturating
// sections worked out at every sample (`fine`): its saturation a step every REFRESH samples of so fast a line was a
// stair at a quarter of the rate, its images around fs/4 and fs/2 over the highs of the note (of an attack of 3 ms over
// 6 octaves 10 to 15 dB over the highs around them; a threshold of half an octave a span left them, the slow start of a
// curved attack under it). Slower lines (an LFO of 4 Hz over ±1 octave goes a sixtieth of an octave a span at most)
// work their saturation out every refresh
const FINE: f64 = 1.0 / 256.0;
// 2^(FINE · SEGMENT): how far apart the cutoffs of a span of SEGMENT samples are on a fast line (no logarithm a span)
const FINE_SEGMENT: f64 = 1.0905077326652577;
fn fast(before: f64, cutoff: f64, samples: usize) -> bool {
    let apart = if samples == SEGMENT {
        FINE_SEGMENT
    } else {
        pow(2.0, FINE * samples as f64)
    };
    cutoff > before * apart || before > cutoff * apart
}
// A line goes as a chord between the designs at the ends of its spans: where what it moves at every sample bends at a
// knot (a fast LFO on Res), the kinks every SEGMENT samples weigh the resonant state of a section straight to the output,
// images at the harmonics of fs/SEGMENT over the highs of the note (WAVEFORM-61). There, on a line of a resonance or a
// variation that moves, what a curve of the type moves (ModelType::bends: the gain on the input, FAT times the gain of
// the pass band; the taps of the sections whose shape Res moves; the steps of the second section of a ladder) goes on a
// cubic through the designs at the ends of its spans (`bend`): the tangent at its start the one the span before ended with, the one at
// its end that of the parabola through the knot at its end and the two before it (the knobs of the span after are not
// known at the end of a block, and read a span late the filter would be a span behind its knobs: WAVEFORM-59; a
// quadratic B-spline of the knots, a step a sample cheaper and quieter, is half a span late, its modulation 18 to 21 dB
// off a design at every sample where the chord and this cubic are 30 to 48), stepped by their forward differences
// (`Bend`); at a corner of the knob bounded (CORNER). The rest goes as it went (the steps of the integrators of the
// other sections, the saturation, Drive, the one-pole: their chord leaves no images over the ones of a design at every
// sample along the LFO). Where the chord bends by over CURVE_EPS of the largest of its group over a span of SEGMENT
// samples (the change of its step at the knot the span starts from: an LFO of 100 Hz on Res 0.08, of 30 Hz 0.007, of
// 8 Hz 2e-4), its images were over -100 dB of the note (20 log10 of the bend - 54 dB): a slow LFO and an envelope keep
// the chord and its loop
const CURVE_EPS: f32 = 5e-3;

// what a curve moves of the coefficients of a design (`Bend`), in three groups of lanes: the taps of the first state
// variable filter and the gain on the input (FAT times the gain of its pass band, as LaneCoefs::of has it), the taps of
// the second, the steps of the integrators of the second
type Knots = [F32x4; 3];

fn knots_of(c: &Coefs) -> Knots {
    let [first, second] = c.svf;
    [
        F32x4::new(first[3], first[4], first[5], c.fat * c.gain),
        F32x4::new(second[3], second[4], second[5], 0.0),
        F32x4::new(second[0], second[1], second[2], 0.0),
    ]
}

/// The forward differences at its start of the cubic of a span from a knot to the next (p(n) = c + m0 n + c2 n² +
/// c3 n³, n the samples on from the start, p(L) the knot at its end): the step at its first sample, the step of that step
/// and the step of that, of the step of its chord (`chord`, a sample), the tangents at its ends (`m0`, `m1`, a step a
/// sample) and 1 / its samples (`inv`)
#[inline(always)]
pub fn cubic(chord: F32x4, [m0, m1]: [F32x4; 2], inv: F32x4) -> [F32x4; 3] {
    let (two, three, six) = (F32x4::splat(2.0), F32x4::splat(3.0), F32x4::splat(6.0));
    let c2 = ((three * chord - two * m0) - m1) * inv;
    let c3 = ((m0 + m1) - two * chord) * (inv * inv);
    [(m0 + c2) + c3, two * c2 + six * c3, six * c3]
}

// 1 / the samples of a span: of SEGMENT samples, most of them, without a division (a power of two, exact)
#[inline(always)]
fn inv_of(length: f32) -> f32 {
    if length == SEGMENT as f32 {
        1.0 / SEGMENT as f32
    } else {
        1.0 / length
    }
}

// A jump of the knob (a route at once: an envelope of no attack, a step of a macro, Res held at 100 % by its top)
// turns the chord at the knot a span starts from: the tangent the span before ended with goes on the way it went, the
// curve past the knot by a quarter of the jump. The chord of a smooth knob is that of the parabola through the tangent at
// the knot and the chord before (s1 + (m0 - s1) (L1 + L) / L1); one further from it than CORNER of the steps of the two
// chords turns there (a jump and a fall 1.9 of them): both tangents of the span are bounded by the step of its chord
// (Fritsch-Carlson: a share of it from LOW_SHARE to HIGH_SHARE, 0 of a chord of none), the cubic monotonic from one
// knot to the other. The knots of a smooth knob bend up to 1.2 of them (an LFO of 100 Hz on Res of a filter at 17.7 Hz),
// the corner of a triangle 1: bounded at 0.8 those of the sine took corners
const CORNER: f32 = 1.5;
const LOW_SHARE: f32 = 0.0;
const HIGH_SHARE: f32 = 3.0;

// the refreshes of the saturating sections in the samples s..e
pub fn refreshes(s: usize, e: usize) -> usize {
    e.div_ceil(REFRESH) - s.div_ceil(REFRESH)
}
// The end of a span from s of a pass whose knobs move, of a pass that ends at b: SEGMENT samples on, or b where under
// half a span would be left after it. A short span at the end goes the way of a whole span (from the knobs of the span
// before to its own) in its few steps, under a refresh in none: the block after took it at once, the stair the lines
// take away (a note that starts late in its block, or a voice that sweeps a cutoff of a BiquadFilterNode)
pub fn span_end(s: usize, b: usize) -> usize {
    let e = s + SEGMENT;
    if e + SEGMENT / 2 > b {
        b
    } else {
        e
    }
}

// a model type: its coefficients, the knobs they were worked out with (cutoff, resonance, variation, drive), the
// state of its channels (of each lane of a voice); the cell of its cutoff as it moved last (None: it was still, or
// off the grid), whether it has the designs of that cell (`held`), those designs; `fresh`: reset, its saturating
// sections have no steps yet (its first span gives them those of the small signal: a note that starts between two
// refreshes); `narrow`: the type, knobs and index of a cell it swept that is narrow (Anchors): the cells it sweeps
// within NARROW_CELLS of it take designs; `designed`: the design its coefficients are (None: between the designs of
// a cell)
#[derive(Clone, Copy, Default)]
pub struct ModelSlot {
    pub coefs: Coefs,
    pub last: [f64; 4],
    pub state: [ModelChannel; 2],
    cell: Option<CellKey>,
    held: bool,
    anchors: Anchors,
    fresh: bool,
    pub narrow: Option<(ModelType, [f64; 2], u32)>,
    designed: Option<DesignKey>,
    // its span is a line (`step`), a step every sample (`fine`), 1 / its steps (its refreshes, or samples; 0: none),
    // 1 / its samples (what a line moves at every sample: `inv_line` of LaneCoefs::steer; 0 where it has no step)
    pub ramps: bool,
    fine: bool,
    inv: f32,
    inv_line: f32,
    // the curve of its span (`bend`, CURVE_EPS): the knots of the design its span before started from (`knot`), the
    // samples of that span, the tangent (a step a sample) at the knot its span starts from (`slope`), whether it has
    // them (`behind`: the span before was a line of a resonance or a variation that moves); its span on a curve
    // (`curve`), its forward differences (`cubic`: the step at its first sample off the step of its chord, the step of
    // that step, the step of that)
    knot: Knots,
    knot_len: f32,
    slope: Knots,
    behind: bool,
    curve: bool,
    cubic: [Knots; 3],
}

/// the state of a channel of a model type
#[derive(Clone, Copy, Default)]
pub struct ModelChannel {
    pub drive: f32,
    pub svf: [[f32; 2]; 2],
    pub pole: f32,
    pub droop: f32,
    pub sat: [[f32; 3]; 2],
}

impl ModelSlot {
    pub fn reset(&mut self) {
        self.state = Default::default();
        self.last = [f64::NAN; 4];
        self.cell = None;
        self.held = false;
        self.fresh = true;
        self.narrow = None;
        self.designed = None;
        self.behind = false;
        self.curve = false;
    }

    /// whether it is fresh (its first span begun: `step`); it is not afterwards
    pub fn take_fresh(&mut self) -> bool {
        core::mem::take(&mut self.fresh)
    }

    /// whether its span is a line that steps every sample (FINE)
    pub fn fine(&self) -> bool {
        self.ramps && self.fine
    }

    /// its knobs as `step` takes them (cutoff, resonance, Drive, variation): those of its last span
    pub fn knobs(&self) -> [f64; 4] {
        [self.last[0], self.last[1], self.last[3], self.last[2]]
    }

    /// the pieces of its span s..e to the cutoff f (`pieces`; `moving`: a knob of the pass moves): one of a pass whose
    /// knobs stay, of a slot with no knobs before (reset)
    pub fn pieces(&self, f: f64, s: usize, e: usize, moving: bool) -> usize {
        if moving {
            pieces(self.last[0], f, s, e)
        } else {
            1
        }
    }

    /// The span from s to `next` of a filter of the type `ty` at its knobs there (cutoff in Hz; resonance, Drive and the
    /// variation in %): its coefficients (a design, or between the designs of the cell of its cutoff while it moves
    /// alone in the design: `sweeps`), whether the span is a line to them (`moving`: a knob of the pass moves; `piece`:
    /// a piece of a span, a line however far its cutoff goes) and whether it steps every sample (FINE), its Drive.
    /// `designs`: those of its node (None: its own)
    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        ty: ModelType,
        [f, q, d, v]: [f64; 4],
        s: usize,
        next: usize,
        moving: bool,
        sweeps: bool,
        designs: Option<&Designs>,
        sample_rate: f64,
        piece: bool,
    ) {
        let redesign = f != self.last[0] || q != self.last[1] || v != self.last[2];
        let line = moving && (redesign || d != self.last[3]) && (piece || glides(f, self.last[0]));
        self.ramps = line;
        self.fine = line && fast(self.last[0], f, next - s);
        // (the knots where the span before left them: those of its design; of a resonance or a variation that moves its
        // design or its gains (FAT, the gain of the pass band): a cutoff alone leaves no images of its taps over those of
        // its steps, one too fast steps every sample, FINE; a piece goes to a design of no knot of the routes)
        let tuned = || {
            let ([by_res, by_var], fat) = (ty.designed_by(), ty.has_fat());
            ((by_res || fat) && q != self.last[1]) || ((by_var || fat) && v != self.last[2])
        };
        let before = (line && !self.fine && !piece && tuned()).then(|| knots_of(&self.coefs));
        if line {
            // (a span with no step, no refresh in it, holds all of it: what is read at a refresh and along the span
            // alike, the block after takes its knobs at once; its taps along it and its saturation held were two
            // filters)
            let count = if self.fine { next - s } else { refreshes(s, next) };
            (self.inv, self.inv_line) = if count > 0 {
                (1.0 / count as f32, 1.0 / (next - s) as f32)
            } else {
                (0.0, 0.0)
            };
        }
        if redesign {
            // (its designs and cells by the knobs it is designed by: one it is not designed by may move)
            let knobs = design_knobs(ty, [q, v]);
            // a cutoff that moves alone in its design, no further than to the cell next to the one of the
            // span before: between the designs at the edges of its cell where the design is smooth across
            // it. Faster (a jump, a sweep of over a cell a span) or a first span: a design of its own, as a
            // still one has (the choice is of the cutoffs of the voice alone: the bits of the voice in any
            // node)
            let cell = if sweeps {
                filter_model::cutoff_cell(f, sample_rate)
            } else {
                None
            };
            let key = cell.map(|cell| (ty, cell.index, knobs));
            let near = matches!(
                (self.cell, key),
                (Some((_, before, was)), Some((_, index, _)))
                    if was == knobs && before.abs_diff(index) <= 1
            );
            let narrow = matches!(
                (self.narrow, cell),
                (Some((was, its, index)), Some(cell))
                    if was == ty && its == knobs && index.abs_diff(cell.index) <= NARROW_CELLS
            );
            if let (true, false, Some(cell)) = (near, narrow, cell) {
                if !self.held || self.cell != key {
                    match designs {
                        Some(designs) => {
                            designs.anchors_into(&mut self.anchors, ty, &cell, knobs, sample_rate)
                        }
                        None => {
                            // (the designs of the cell before: an edge of this one)
                            let kept = |index: u32| {
                                let has = self.held && self.cell == Some((ty, index, knobs));
                                has.then_some(self.anchors)
                            };
                            self.anchors = anchors_of(ty, &cell, knobs, sample_rate, 0.0, kept, || ());
                        }
                    }
                }
                self.held = true;
                if self.anchors.narrow {
                    self.narrow = Some((ty, knobs, cell.index));
                }
            } else {
                // (next to a narrow cell: a design, the cell's not worked out)
                self.held = false;
            }
            self.cell = key;
            if self.held && self.anchors.smooth {
                let share = cell.map_or(0.0, |cell| cell.share);
                let [low, high] = &self.anchors.edges;
                self.coefs.set_between(low, high, share);
                self.designed = None;
            } else {
                let [q, v] = knobs;
                let design = (ty, [f, q, v]);
                // (the design it has: a knob it is not designed by moved)
                if self.designed != Some(design) {
                    match designs {
                        Some(designs) => designs.coefs_into(&mut self.coefs, ty, [f, q, v], sample_rate),
                        None => self.coefs = design_coefs(ty, [f, q, v], sample_rate),
                    }
                    self.designed = Some(design);
                }
            }
            // (the FAT of a design: that of the edges of a cell, theirs alike)
            self.coefs.fat = ty.fat_of(q / 100.0, v / 100.0) as f32;
            self.last[..3].copy_from_slice(&[f, q, v]);
        }
        self.curve = false;
        match before {
            // (the gain on the input moves with Res and Var where it is the gain of the pass band or FAT is on)
            Some(before) => {
                let layout = ty.layout();
                let fat = ty.gain_in() || (ty.has_fat() && v > 0.0);
                self.bend(layout, fat, &before, next - s)
            }
            None => self.behind = false,
        }
        // (a design has no Drive: it is set again after one)
        if redesign || d != self.last[3] {
            self.coefs.drive = filter_model::drive_gain(d / 100.0) as f32;
            self.last[3] = d;
        }
    }

    // The curve of its span of `len` samples, a line of a resonance or a variation that moves, from the knots of the
    // design it starts from (`before`) to those of its own (CURVE_EPS): where the span before was such a line too
    // (`behind`), the span is half a SEGMENT at least and the chord of a group bends at the knot it starts from by over
    // CURVE_EPS of the largest of it, a cubic: at its start the tangent of the span before at its end, at its end that of
    // the parabola through the knot before, the one it starts from and its own (s1, s2 the steps of the chords of the
    // span before and its own: s2 + (s2 - s1) len / (len before + len)), both bounded at a corner (CORNER). Then the
    // knots on: the one it starts from, its samples, the tangent at its end (of a chord its step). Each group in lanes
    // (the same operations a coefficient: the bits of each alone), no division but by the samples of the spans: it runs
    // at every span of such a line, a curve or not; the groups a layout curves alone (the steps of the second section
    // of a ladder; once a span of such a line: a call of its own, not a copy in every caller of `step`)
    #[inline(never)]
    fn bend(&mut self, layout: Layout, fat: bool, before: &Knots, len: usize) {
        let length = len as f32;
        let inv = F32x4::splat(inv_of(length));
        let end = knots_of(&self.coefs);
        let chord: Knots = core::array::from_fn(|g| (end[g] - before[g]) * inv);
        let mut slope = chord;
        if self.behind && len >= SEGMENT / 2 {
            let inv_before = F32x4::splat(inv_of(self.knot_len));
            let prior: Knots = core::array::from_fn(|g| (before[g] - self.knot[g]) * inv_before);
            // (the lanes of each group a curve of the type moves: the taps of a section, the gain, the steps)
            let ([taps, taps2], steps) = (layout.bends_taps, layout.bends_steps);
            let moved = [
                [taps, taps, taps, fat],
                [taps2, taps2, taps2, false],
                [steps, steps, steps, false],
            ];
            // (a chord that bends by over CURVE_EPS of the largest of its group over a span of SEGMENT samples; its
            // lanes taken out: shuffles to the largest and a mask of any lane were slower)
            let bends =
                (0..3).any(|g| {
                    let (ends, turns) = (end[g].abs().lanes(), (chord[g] - prior[g]).abs().lanes());
                    let largest = (0..4).filter(|&k| moved[g][k]).fold(0.0f32, |most, k| {
                        if ends[k] > most {
                            ends[k]
                        } else {
                            most
                        }
                    });
                    let eps = CURVE_EPS / SEGMENT as f32 * largest;
                    (0..4).any(|k| moved[g][k] && turns[k] > eps)
                });
            if bends {
                // (of two spans alike 1/2 and 2, exact)
                let (share, ahead) = if self.knot_len == length {
                    (0.5, 2.0)
                } else {
                    (
                        length / (self.knot_len + length),
                        (self.knot_len + length) / self.knot_len,
                    )
                };
                let (share, ahead) = (F32x4::splat(share), F32x4::splat(ahead));
                let (low, high, corner) = (
                    F32x4::splat(LOW_SHARE),
                    F32x4::splat(HIGH_SHARE),
                    F32x4::splat(CORNER),
                );
                for g in 0..3 {
                    let (chord, prior, m0) = (chord[g], prior[g], self.slope[g]);
                    let m1 = chord + (chord - prior) * share;
                    // (the chord a smooth knob would have from the tangent at the knot: of a parabola)
                    let smooth = prior + (m0 - prior) * ahead;
                    let turns = (chord - smooth).abs().over(corner * (chord.abs() + prior.abs()));
                    let (a, b) = (low * chord, high * chord);
                    let (least, most) = (a.min(b), a.max(b));
                    let bounded = |m: F32x4| m.max(least).min(most).or_else(turns, m);
                    let ends = [bounded(m0), bounded(m1)];
                    let [d1, d2, d3] = cubic(chord, ends, inv);
                    // (off the step of the chord: the lanes add it to theirs, from where they are to the knot)
                    self.cubic[0][g] = d1 - chord;
                    self.cubic[1][g] = d2;
                    self.cubic[2][g] = d3;
                    slope[g] = ends[1];
                }
                self.curve = true;
            }
        }
        self.knot = *before;
        self.knot_len = length;
        self.slope = slope;
        self.behind = true;
    }
}

// a cell of the grid of the cutoff of a type at a resonance and a variation (those it is designed by: design_knobs)
type CellKey = (ModelType, u32, [f64; 2]);

// The designs of a cell: at its two edges, and whether the design is smooth across it (the coefficients between
// the edges at its middle are those of the design there: Coefs::near). A cutoff in a smooth cell takes the
// coefficients between its edges, in another a design of its own. `narrow`: its resonance is so narrow (NARROW) that
// the cells next to it are not smooth either
#[derive(Clone, Copy, Default)]
struct Anchors {
    edges: [Coefs; 2],
    smooth: bool,
    narrow: bool,
}

// the narrowness (Coefs::narrowness) of a cell from which those next to it are not smooth either (the error of the
// middle of a cell changes by 4 times at most across an octave), the cells on each side taken as narrow without their
// designs (half an octave: the damping of a ladder changes with its cutoff, its cells high up at Res 100 % are smooth)
const NARROW: f64 = 4.0;
pub const NARROW_CELLS: u32 = 8;

// the designs of a cell: an edge from `kept`, the cell next to it there (by its index), where it is kept, else
// worked out, as the middle is
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn anchors_of(
    ty: ModelType,
    cell: &GridCell,
    [q, v]: [f64; 2],
    sample_rate: f64,
    droop: f64,
    kept: impl Fn(u32) -> Option<Anchors>,
    designed: impl Fn(),
) -> Anchors {
    let design = |f: f64| {
        designed();
        drooped_coefs(ty, [f, q, v], sample_rate, droop)
    };
    let below = cell.index.checked_sub(1).and_then(&kept);
    let low = below.map_or_else(|| design(cell.edges[0]), |next| next.edges[1]);
    let high = kept(cell.index + 1).map_or_else(|| design(cell.edges[1]), |next| next.edges[0]);
    let middle = design(0.5 * (cell.edges[0] + cell.edges[1]));
    let between = low.between(&high, 0.5);
    Anchors {
        smooth: between.near(&middle),
        narrow: between.narrowness(&middle) > NARROW,
        edges: [low, high],
    }
}

// the designs a node keeps: the spans of a block of 128 while a knob moves
const DESIGNS: usize = 4;
// a design: its type, its cutoff, resonance and variation (`design_knobs`)
type DesignKey = (ModelType, [f64; 3]);

// the resonance and the variation (%) a type is designed with: 0 for a knob its design doesn't depend on (its FAT
// is set after it: ModelType::fat_of), so its values share designs
pub fn design_knobs(ty: ModelType, [q, v]: [f64; 2]) -> [f64; 2] {
    let [by_res, by_var] = ty.designed_by();
    [if by_res { q } else { 0.0 }, if by_var { v } else { 0.0 }]
}

// the cells a node keeps, by their index: 8 octaves of the cutoff of one type, resonance and variation
const CELLS: usize = 128;

/// the coefficients of the model types of the last spans of a node, shared by its voices (an LFO, the glide of a
/// knob moves them alike; a voice finishes its block before the next one), and the designs of the cells their
/// cutoffs move in (`Anchors`: the voices of a node sweep the same cells, an LFO comes back to them): a design is
/// a function of its type and knobs, one kept the bits of one worked out again
pub struct Designs {
    keys: [Cell<Option<DesignKey>>; DESIGNS],
    coefs: [Cell<Coefs>; DESIGNS],
    next: Cell<usize>,
    cells: Vec<(Cell<Option<CellKey>>, Cell<Anchors>)>,
    worked_out: Cell<usize>,
    // the droop (dB) of its designs over that of their type, by type (`drooped_coefs`)
    droop: fn(ModelType) -> f64,
}

impl Default for Designs {
    fn default() -> Designs {
        Designs {
            keys: Default::default(),
            coefs: Default::default(),
            next: Cell::new(0),
            cells: (0..CELLS).map(|_| Default::default()).collect(),
            worked_out: Cell::new(0),
            droop: |_| 0.0,
        }
    }
}

impl Designs {
    /// the designs of a filter whose sections droop more than those of its type: `droop` the dB of a type (at
    /// (f/fs)² = 1)
    pub fn drooped(droop: fn(ModelType) -> f64) -> Designs {
        Designs {
            droop,
            ..Designs::default()
        }
    }

    /// the designs it worked out
    pub fn worked_out(&self) -> usize {
        self.worked_out.get()
    }

    // into `out`, straight from the one kept (a span of a voice copies its coefficients once)
    fn coefs_into(&self, out: &mut Coefs, ty: ModelType, knobs: [f64; 3], sample_rate: f64) {
        let key = Some((ty, knobs));
        for (kept, coefs) in self.keys.iter().zip(&self.coefs) {
            if kept.get() == key {
                *out = coefs.get();
                return;
            }
        }
        *out = drooped_coefs(ty, knobs, sample_rate, (self.droop)(ty));
        self.worked_out.set(self.worked_out.get() + 1);
        let i = self.next.get();
        self.coefs[i].set(*out);
        self.keys[i].set(key);
        self.next.set((i + 1) % DESIGNS);
    }

    // the designs of a cell into `out`: those kept, else worked out (an edge the cell next to it has: taken from
    // it). A cell is kept at its index moved by its type and knobs: voices of other knobs (a velocity on the
    // resonance) sweep the same cells, each mostly its own places
    fn anchors_into(
        &self,
        out: &mut Anchors,
        ty: ModelType,
        cell: &GridCell,
        knobs: [f64; 2],
        sample_rate: f64,
    ) {
        let spread = (knobs[0].to_bits() >> 40) ^ (knobs[1].to_bits() >> 36) ^ ((ty as u64) << 5);
        let place = |index: u32| (index as usize).wrapping_add(spread as usize) % CELLS;
        let kept = |index: u32| {
            let (key, anchors) = &self.cells[place(index)];
            (key.get() == Some((ty, index, knobs))).then(|| anchors.get())
        };
        let (key, slot) = &self.cells[place(cell.index)];
        if key.get() == Some((ty, cell.index, knobs)) {
            *out = slot.get();
            return;
        }
        *out = anchors_of(ty, cell, knobs, sample_rate, (self.droop)(ty), kept, || {
            self.worked_out.set(self.worked_out.get() + 1);
        });
        slot.set(*out);
        key.set(Some((ty, cell.index, knobs)));
    }
}

// the coefficients of a model type at its cutoff (Hz), resonance and variation (%), Drive 0
#[inline(never)]
pub fn design_coefs(ty: ModelType, [f, q, v]: [f64; 3], sample_rate: f64) -> Coefs {
    Coefs::of(
        &filter_model::model_design(ty, f, q / 100.0, v / 100.0, sample_rate),
        0.0,
    )
}

// `design_coefs` with `droop` dB more droop (filter_model::more_droop; 0: those of the type)
#[inline(never)]
fn drooped_coefs(ty: ModelType, [f, q, v]: [f64; 3], sample_rate: f64, droop: f64) -> Coefs {
    if droop == 0.0 {
        return design_coefs(ty, [f, q, v], sample_rate);
    }
    let mut design = filter_model::model_design(ty, f, q / 100.0, v / 100.0, sample_rate);
    design.droop = filter_model::more_droop(design.droop, droop);
    Coefs::of(&design, 0.0)
}

// the lanes of two voices (p in 0 and 1, q in 2 and 3) from their channels, and back
pub fn lanes_of(p: &[ModelChannel; 2], q: &[ModelChannel; 2]) -> LaneState {
    let lanes = |f: fn(&ModelChannel) -> f32| F32x4::new(f(&p[0]), f(&p[1]), f(&q[0]), f(&q[1]));
    LaneState {
        drive: lanes(|c| c.drive),
        svf: [
            [lanes(|c| c.svf[0][0]), lanes(|c| c.svf[0][1])],
            [lanes(|c| c.svf[1][0]), lanes(|c| c.svf[1][1])],
        ],
        pole: lanes(|c| c.pole),
        droop: lanes(|c| c.droop),
        sat: [
            [
                lanes(|c| c.sat[0][0]),
                lanes(|c| c.sat[0][1]),
                lanes(|c| c.sat[0][2]),
            ],
            [
                lanes(|c| c.sat[1][0]),
                lanes(|c| c.sat[1][1]),
                lanes(|c| c.sat[1][2]),
            ],
        ],
        // (none from a block to the next: its spans end with it)
        glide: Default::default(),
    }
}
pub fn channels_of(state: &LaneState, half: usize) -> [ModelChannel; 2] {
    let [s00, s01, s10, s11] =
        [state.svf[0][0], state.svf[0][1], state.svf[1][0], state.svf[1][1]].map(F32x4::lanes);
    let (pole, droop) = (state.pole.lanes(), state.droop.lanes());
    let drive = state.drive.lanes();
    let sat = state.sat.map(|steps| steps.map(F32x4::lanes));
    core::array::from_fn(|c| {
        let k = 2 * half + c;
        ModelChannel {
            drive: drive[k],
            svf: [[s00[k], s01[k]], [s10[k], s11[k]]],
            pole: pole[k],
            droop: droop[k],
            sat: sat.map(|steps| steps.map(|lane| lane[k])),
        }
    })
}

// the sections of a model type with the curve of Drive (Drive over 0), the gain of FAT (over 0, of a type that has
// it: the variation of an EQ type is the gain of its band, the FAT of a one-pole or a notch a gain of 1; at every Var
// of a type whose gain at DC goes on the input with it: ModelType::gain_in) and the saturation of the resonance: the
// resonance saturates under Res 40 %, without Drive and FAT, by under 0.3 dB at the cutoff (a sine at full scale): the
// plain sections there
pub fn gated(ty: ModelType, drive: bool, fat: bool, resonant: bool) -> Layout {
    let layout = ty.layout();
    let resonant = drive || (fat && ty.has_fat()) || resonant;
    let fat = (fat || ty.gain_in()) && ty.has_fat();
    Layout {
        drive,
        fat,
        sat: layout.sat && resonant,
        sat2: layout.sat2 && resonant,
        ..layout
    }
}

// A group of REFRESH samples from a refresh on (`rows`: those of each lane) through the sections of a layout: the
// four samples of the lanes turned into the lanes of each sample and back (no sample goes in and out lane by lane),
// the refresh at its first one (no branch a sample); each sample the operations of `sample` alone
#[inline(always)]
pub fn group(
    layout: Layout,
    c: &mut LaneCoefs,
    d: Option<&LaneCoefs>,
    mut bend: Option<&mut Bend>,
    state: &mut LaneState,
    rows: [F32x4; 4],
) -> [F32x4; 4] {
    let x = transpose(rows);
    transpose([
        sample(layout, c, d, bend.as_deref_mut(), state, x[0], 0),
        sample(layout, c, d, bend.as_deref_mut(), state, x[1], 1),
        sample(layout, c, d, bend.as_deref_mut(), state, x[2], 2),
        sample(layout, c, d, bend, state, x[3], 3),
    ])
}

// a sample of the lanes through the sections of a layout (filter_model::tick), the sample j after a refresh (0: a
// refresh); in a span that is a line (`d`: its steps) their coefficients a step on before it, of what is read at a
// refresh there (filter_model::line_refresh), of the rest at every sample (`advance_line`; the steps of a saturating
// section on their way: `line_steps`; of the lanes on a curve along it: `bend`, Bend::advance)
#[inline(always)]
pub fn sample(
    layout: Layout,
    c: &mut LaneCoefs,
    d: Option<&LaneCoefs>,
    bend: Option<&mut Bend>,
    state: &mut LaneState,
    x: F32x4,
    j: usize,
) -> F32x4 {
    let refresh = j == 0;
    match d {
        Some(d) => {
            if refresh {
                filter_model::line_refresh(layout, c, d, state);
            } else {
                filter_model::line_steps(layout, state);
            }
            match bend {
                Some(bend) => {
                    c.advance_bent(layout, d);
                    bend.advance(layout, c);
                }
                None => c.advance_line(layout, d),
            }
            filter_model::tick(layout, c, state, x, false)
        }
        None => filter_model::tick(layout, c, state, x, refresh),
    }
}
const _: () = assert!(REFRESH == 4);

/// A sample of the lanes of a span some lanes of which step every sample (`fine`, FINE): what is read at a refresh a
/// step on, `d` at a refresh, `every` at the others (-0 of the lanes that step every refresh: x + -0 is x bit for
/// bit), the steps of their saturating sections worked out at every sample (of the others on their way from a
/// refresh: `line_refresh`); the rest a step `d` at every sample in every lane: each lane the operations `sample` does
/// of its own (the sample j after a refresh)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
pub fn fine_sample(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    every: &LaneCoefs,
    bend: Option<&mut Bend>,
    fine: U32x4,
    state: &mut LaneState,
    x: F32x4,
    j: usize,
) -> F32x4 {
    if j == 0 {
        filter_model::line_refresh(layout, c, d, state);
    } else {
        c.advance_ends(layout, every);
        filter_model::line_steps(layout, state);
    }
    filter_model::refresh_steps(layout, c, state, fine);
    // (a lane on a curve next to one FINE: a curve never steps every sample)
    match bend {
        Some(bend) => bent_sample(layout, c, d, bend),
        None => c.advance_line(layout, d),
    }
    filter_model::tick(layout, c, state, x, false)
}

// the coefficients of the lanes a sample on where some go on a curve next to one FINE (a few spans: a call of its own,
// not a copy of it in each loop of them)
#[inline(never)]
fn bent_sample(layout: Layout, c: &mut LaneCoefs, d: &LaneCoefs, bend: &mut Bend) {
    c.advance_bent(layout, d);
    bend.advance(layout, c);
}

// (the spans of a pass that starts at 0 start at a refresh)
const _: () = assert!(SEGMENT.is_multiple_of(REFRESH));

/// the coefficients of the lanes over a span (`take_spans`): those of their knobs, still; lines, what is read at a
/// refresh a step every refresh, the rest a step every sample; lines some lanes of which go on a curve (`Curve`: the
/// steps of their curves in a `Bend`, CURVE_EPS); lines some lanes of which step all of it every sample (`Fine`: those
/// lanes, FINE; the others on a curve where a `Bend` is)
#[derive(Clone, Copy)]
pub enum Line {
    Still,
    Refresh,
    Curve,
    Fine(U32x4),
}

impl Line {
    /// whether a lane is on a line
    pub fn moves(self) -> bool {
        !matches!(self, Line::Still)
    }
}

// The coefficients `c` of the lanes of two voices for the samples from here on, where the span of each one that
// `stepped` starts, and whether a span of theirs is a line. None is: those of their knobs, as they were held before
// the lines. One is: a voice whose span is a line goes on from where its coefficients are (`c`; before the first
// span of a pass those of the block before: `before`), a step `d` a sample to those of its knobs, of what is read at a
// refresh a step a refresh (LaneCoefs::steer); another that stepped has those of its knobs, still; one that did not
// goes on along its line (one function for a voice alone, a pair and the pairs of a group: in each of them it would be
// a fifth of the core). A line that steps every sample (FINE) has its step in `every` too, the step at the samples
// between the refreshes; `every` None: no lane's line does (the others' are -0 there). The steps of the saturating
// sections of a voice whose span is a line go on their way from the last refresh of the span before up to the first
// of its own (a span that starts between two: a note that starts there); of one that stepped onto no line they stay
// (`glide` 0 in `state`: alone it runs no line, next to one its samples up to its first refresh hold them too). A
// voice whose span is on a curve (ModelSlot::bend) has the steps of its curve in `bend` (its step in `d` of what it
// curves -0); `bend` None: no lane is on one
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub fn take_spans<const MIXED: bool>(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &mut LaneCoefs,
    every: &mut Option<LaneCoefs>,
    bend: &mut Option<Bend>,
    slots: [&ModelSlot; 2],
    ramps: [bool; 2],
    stepped: [bool; 2],
    state: &mut LaneState,
) -> Line {
    let to = lanes_of_coefs::<MIXED>(slots);
    let halves_of = |two: [bool; 2]| if MIXED { mixed_of(two) } else { halves_of(two) };
    let jumps = [stepped[0] && !ramps[0], stepped[1] && !ramps[1]];
    if jumps[0] || jumps[1] {
        let (none, mask) = (F32x4::splat(0.0), halves_of(jumps));
        state.glide = state.glide.map(|row| row.map(|g| none.or_else(mask, g)));
    }
    if !ramps[0] && !ramps[1] {
        // (still: next to lanes that are on a line, a pair of a group, they step by nothing)
        (*c, *d, *every, *bend) = (to, LaneCoefs::still(), None, None);
        return Line::Still;
    }
    if jumps[0] || jumps[1] {
        *c = to.pick(c, halves_of(jumps));
    }
    let ramping = [stepped[0] && ramps[0], stepped[1] && ramps[1]];
    let lanes = |of: fn(&ModelSlot) -> f32| {
        let [p, q] = slots.map(of);
        if MIXED {
            F32x4::new(p, q, p, q)
        } else {
            F32x4::new(p, p, q, q)
        }
    };
    let (inv, inv_line) = (lanes(|slot| slot.inv), lanes(|slot| slot.inv_line));
    c.steer(
        d,
        &to,
        layout,
        inv,
        inv_line,
        halves_of(ramping),
        halves_of(stepped),
    );
    // (a voice on a curve: stepped onto one, or going on along it where the span of the other starts)
    let curving = [ramping[0] && slots[0].curve, ramping[1] && slots[1].curve];
    let bending = [ramps[0] && slots[0].curve, ramps[1] && slots[1].curve];
    let curves = bending[0] || bending[1];
    if curves {
        // (the lanes on their lines where no lane was on a curve: their steps from `d`)
        let steps = bend.get_or_insert_with(|| Bend::along(layout, d));
        take_curves::<MIXED>(layout, d, steps, slots, halves_of(curving), halves_of(stepped));
    } else {
        *bend = None;
    }
    let fine = [ramps[0] && slots[0].fine, ramps[1] && slots[1].fine];
    if !fine[0] && !fine[1] {
        *every = None;
        return if curves { Line::Curve } else { Line::Refresh };
    }
    // (the same steps of the lanes that step every sample, -0 of the others that stepped, the rest as they are: what
    // `steer` gives `d` again, its coefficients read at the ends as they are already)
    let fining = [ramping[0] && fine[0], ramping[1] && fine[1]];
    let steps = every.get_or_insert_with(LaneCoefs::still);
    c.steer(
        steps,
        &to,
        layout,
        inv,
        inv_line,
        halves_of(fining),
        halves_of(stepped),
    );
    Line::Fine(halves_of(fine))
}

// The steps of the curves of the voices that stepped onto one (`curving`, a mask of their lanes): of each coefficient a
// curve of the layout moves (ModelType::bends, the gain on the input), its step at the first sample (the step of its
// chord `steer` gave `d` and the curve's off it: from where the lanes are to the knot), the step of that and the step
// of that into `bend`; of the others that stepped (`stepped`) the step of their chords and -0; the rest go on as they
// are (`d` of them is not read while a `Bend` is: `advance_bent`). The forward differences of each voice (`cubic` of
// its slot, of a group a coefficient a lane) turned into those of a coefficient in the lanes of each voice (a
// transpose)
#[inline(always)]
fn take_curves<const MIXED: bool>(
    layout: Layout,
    d: &LaneCoefs,
    bend: &mut Bend,
    slots: [&ModelSlot; 2],
    curving: U32x4,
    stepped: U32x4,
) {
    let still = F32x4::splat(-0.0);
    let rows = |x: usize, g: usize| {
        let (p, q) = (slots[0].cubic[x][g], slots[1].cubic[x][g]);
        transpose(if MIXED { [p, q, p, q] } else { [p, p, q, q] })
    };
    let take =
        |chord: F32x4, d1: &mut F32x4, d2: &mut F32x4, d3: &mut F32x4, [off, two, three]: [F32x4; 3]| {
            *d1 = (chord + off).or_else(curving, chord.or_else(stepped, *d1));
            *d2 = two.or_else(curving, still.or_else(stepped, *d2));
            *d3 = three.or_else(curving, still.or_else(stepped, *d3));
        };
    let groups = [0, 1, 2].map(|g| [rows(0, g), rows(1, g), rows(2, g)]);
    let of = |g: usize, k: usize| [groups[g][0][k], groups[g][1][k], groups[g][2][k]];
    let (d1, d2, d3) = (&mut bend.d1, &mut bend.d2, &mut bend.d3);
    if layout.fat {
        take(d.fat, &mut d1.fat, &mut d2.fat, &mut d3.fat, of(0, 3));
    }
    for i in 0..layout.svfs.min(2) {
        if layout.bends_taps[i] {
            for k in 0..3 {
                take(
                    d.svf[i][3 + k],
                    &mut d1.taps[i][k],
                    &mut d2.taps[i][k],
                    &mut d3.taps[i][k],
                    of(i, k),
                );
            }
        }
    }
    if layout.bends_steps && layout.svfs > 1 {
        for k in 0..3 {
            take(
                d.svf[1][k],
                &mut d1.steps[k],
                &mut d2.steps[k],
                &mut d3.steps[k],
                of(2, k),
            );
        }
    }
}

// `take_spans` where a knob of one of the voices moves; no knob does: no span is a line, their coefficients as they
// were held before the lines (nothing more a block)
#[inline(always)]
#[allow(clippy::too_many_arguments)]
pub fn spans<const MIXED: bool>(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &mut LaneCoefs,
    every: &mut Option<LaneCoefs>,
    bend: &mut Option<Bend>,
    slots: [&ModelSlot; 2],
    ramps: [bool; 2],
    moving: bool,
    stepped: [bool; 2],
    state: &mut LaneState,
) -> Line {
    if moving {
        return take_spans::<MIXED>(layout, c, d, every, bend, slots, ramps, stepped, state);
    }
    *c = lanes_of_coefs::<MIXED>(slots);
    *bend = None;
    Line::Still
}

/// the coefficients of two filters in the lanes: by halves, or mixed (LaneCoefs::mixed)
#[inline(always)]
pub fn lanes_of_coefs<const MIXED: bool>([p, q]: [&ModelSlot; 2]) -> LaneCoefs {
    let lanes = LaneCoefs::of(&p.coefs, &q.coefs);
    if MIXED {
        lanes.mixed()
    } else {
        lanes
    }
}

// the mask of the lanes of each of two filters mixed in the lanes (p: 0 and 2, q: 1 and 3) that are set
fn mixed_of([p, q]: [bool; 2]) -> U32x4 {
    let all = |on: bool| if on { u32::MAX } else { 0 };
    U32x4::new(all(p), all(q), all(p), all(q))
}

// the coefficients of the lanes of two voices before the first spans of their passes (`take_spans`): those the block
// before left them at, where a knob of one moves (else no span is a line: nothing reads them)
#[inline(always)]
pub fn before<const MIXED: bool>(slots: [&ModelSlot; 2], moving: bool) -> LaneCoefs {
    if moving {
        lanes_of_coefs::<MIXED>(slots)
    } else {
        LaneCoefs::default()
    }
}

/// the samples a..b of a stereo signal through the sections of a layout (the left channel through the first filter of
/// the lanes, the right one through the second)
#[inline(never)]
pub fn model_span(
    layout: Layout,
    c: &LaneCoefs,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    // (without the curve of Drive its state takes the last input of the span)
    let last = (b > a).then(|| F32x4::new(left[b - 1], right[b - 1], left[b - 1], right[b - 1]));
    // (the state of the span in locals: through the reference every sample would load and store it)
    let mut state = *lanes;
    for i in a..b {
        // (lanes 2 and 3 the voice again, as their state and coefficients are: fed zeros they never step, and the
        // curve of Drive would work out the one of a small step at every sample)
        let x = F32x4::new(left[i], right[i], left[i], right[i]);
        let y = filter_model::tick(layout, c, &mut state, x, i % REFRESH == 0).lanes();
        left[i] = y[0];
        right[i] = y[1];
    }
    *lanes = state;
    end_span(layout, c, lanes, last);
}

/// the same of a span that is a line: its coefficients from `c` on, a step `d` a sample (of what is read at a refresh a
/// step a refresh: `sample`)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub fn model_line(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    line_samples(layout, c, d, None, lanes, a, b, left, right);
}

/// the same of a span some lanes of which go on a curve (`bend`: the steps of their curves)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub fn curve_line(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    bend: &mut Bend,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    line_samples(layout, c, d, Some(bend), lanes, a, b, left, right);
}

// whether the sections of a layout are the plain ones: no curve of Drive, no saturation (the clip of a ladder is of
// its saturation: none without it); FAT, a gain on the input alone, they may have (the gain at DC of a lowpass with
// it at every Var)
pub fn plain(layout: Layout) -> bool {
    !(layout.drive || layout.sat || layout.sat2)
}

// `model_line` of plain sections (`plain`: the types of Normal under Res 40 % without Drive and FAT, the EQ types; the
// gain of FAT they may have, the gain at DC of a lowpass on its input at every Var), the same operations: a loop without the coefficients and the state of the others (with them a span keeps more than
// the registers hold)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn model_line_plain(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    // (what a plain layout has not, written out: its loop is compiled without the rest; FAT as the layout has it)
    line_samples(plain_layout(layout), c, d, None, lanes, a, b, left, right);
}

// a plain layout (`plain`) with what it has not written out
#[inline(always)]
fn plain_layout(layout: Layout) -> Layout {
    Layout {
        drive: false,
        sat: false,
        sat2: false,
        clip: false,
        ..layout
    }
}

// `curve_line` of plain sections (`model_line_plain`)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn curve_line_plain(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    bend: &mut Bend,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    line_samples(plain_layout(layout), c, d, Some(bend), lanes, a, b, left, right);
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn line_samples(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    mut bend: Option<&mut Bend>,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    let last = (b > a).then(|| F32x4::new(left[b - 1], right[b - 1], left[b - 1], right[b - 1]));
    let (left, right) = (&mut left[..b], &mut right[..b]);
    // (the state and the coefficients of the span in locals)
    let (mut state, mut now) = (*lanes, *c);
    let mut i = a;
    while i < b {
        // from a refresh on a whole group (`group`: its samples one by one), as two voices in the lanes run; else
        // (the samples up to the first refresh, the last ones) one by one
        if i.is_multiple_of(REFRESH) && i + REFRESH <= b {
            let (l, r) = (
                F32x4::load(&left[i..i + REFRESH]),
                F32x4::load(&right[i..i + REFRESH]),
            );
            let y = group(
                layout,
                &mut now,
                Some(d),
                bend.as_deref_mut(),
                &mut state,
                [l, r, l, r],
            );
            y[0].store(&mut left[i..i + REFRESH]);
            y[1].store(&mut right[i..i + REFRESH]);
            i += REFRESH;
            continue;
        }
        let x = F32x4::new(left[i], right[i], left[i], right[i]);
        let y = sample(
            layout,
            &mut now,
            Some(d),
            bend.as_deref_mut(),
            &mut state,
            x,
            i % REFRESH,
        )
        .lanes();
        left[i] = y[0];
        right[i] = y[1];
        i += 1;
    }
    (*lanes, *c) = (state, now);
    end_span(layout, c, lanes, last);
}

// the end of a span of the lanes: without the curve of Drive its state takes the last input of the span (`last`: none
// of an empty one), without the saturation the steps of the small signal
#[inline(always)]
pub fn end_span(layout: Layout, c: &LaneCoefs, lanes: &mut LaneState, last: Option<F32x4>) {
    if let (false, Some(last)) = (layout.drive, last) {
        filter_model::drive_rest(c, lanes, last);
    }
    if !layout.sat {
        filter_model::keep_steps(c, lanes);
    }
}

// the mask of the lanes of the halves (0: lanes 0 and 1, 1: 2 and 3) that are set
pub fn halves_of([p, q]: [bool; 2]) -> U32x4 {
    let all = |on: bool| if on { u32::MAX } else { 0 };
    U32x4::new(all(p), all(p), all(q), all(q))
}

/// the samples s..e of a stereo signal through the sections of a layout, the span a line (`line`: from `c` on, a step
/// `d` a sample, of what is read at a refresh a step `d` a refresh, of the lanes that step all of it every sample `d`
/// and `every`, of those on a curve the steps of their curves in `bend`) or still
#[inline(always)]
#[allow(clippy::too_many_arguments)]
pub fn run_span(
    layout: Layout,
    line: Line,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    every: &Option<LaneCoefs>,
    bend: &mut Option<Bend>,
    lanes: &mut LaneState,
    s: usize,
    e: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    match (line, every, bend) {
        (Line::Fine(fine), Some(every), bend) => {
            fine_line(layout, c, d, every, bend.as_mut(), fine, lanes, s, e, left, right)
        }
        (Line::Still, ..) => model_span(layout, c, lanes, s, e, left, right),
        (Line::Curve, _, Some(bend)) if plain(layout) => {
            curve_line_plain(layout, c, d, bend, lanes, s, e, left, right)
        }
        (Line::Curve, _, Some(bend)) => curve_line(layout, c, d, bend, lanes, s, e, left, right),
        _ if plain(layout) => model_line_plain(layout, c, d, lanes, s, e, left, right),
        _ => model_line(layout, c, d, lanes, s, e, left, right),
    }
}

/// `model_line` of a span some lanes of which step every sample (`fine_sample`): a sample at a time (a few spans of a
/// fast sweep: no loop of its own a layout)
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub fn fine_line(
    layout: Layout,
    c: &mut LaneCoefs,
    d: &LaneCoefs,
    every: &LaneCoefs,
    mut bend: Option<&mut Bend>,
    fine: U32x4,
    lanes: &mut LaneState,
    a: usize,
    b: usize,
    left: &mut [f32],
    right: &mut [f32],
) {
    let last = (b > a).then(|| F32x4::new(left[b - 1], right[b - 1], left[b - 1], right[b - 1]));
    let (left, right) = (&mut left[..b], &mut right[..b]);
    let (mut state, mut now) = (*lanes, *c);
    for i in a..b {
        let x = F32x4::new(left[i], right[i], left[i], right[i]);
        let y = fine_sample(
            layout,
            &mut now,
            d,
            every,
            bend.as_deref_mut(),
            fine,
            &mut state,
            x,
            i % REFRESH,
        )
        .lanes();
        left[i] = y[0];
        right[i] = y[1];
    }
    (*lanes, *c) = (state, now);
    end_span(layout, c, lanes, last);
}

/// the new filter (`left`, `right` from a to b) in over the one before (`old`), the one before out: a raised cosine,
/// `rest` the samples left of a fade of `length` (none left: the new one alone)
#[inline(always)]
pub fn crossfade(
    left: &mut [f32],
    right: &mut [f32],
    [old_l, old_r]: [&[f32]; 2],
    a: usize,
    b: usize,
    rest: &mut usize,
    length: usize,
) {
    for i in a..b {
        if *rest == 0 {
            break;
        }
        let t = 1.0 - *rest as f64 / length as f64;
        let share = (0.5 - 0.5 * cos(PI * t)) as f32;
        left[i] = old_l[i] + share * (left[i] - old_l[i]);
        right[i] = old_r[i] + share * (right[i] - old_r[i]);
        *rest -= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48000.0;

    // two slots of the type `ty` at the design of their knobs at s (as a note starts there: `Pass::start` of a voice),
    // the coefficients of the lanes there and the state of a fresh filter (the steps of its small signal)
    fn started(ty: ModelType, knobs: [f64; 4], s: usize) -> ([ModelSlot; 2], LaneCoefs, LaneState) {
        let mut slot = ModelSlot::default();
        slot.reset();
        slot.step(ty, knobs, s, s, false, false, None, RATE, false);
        let c = lanes_of_coefs::<false>([&slot, &slot]);
        let mut state = LaneState::default();
        filter_model::keep_steps(&c, &mut state);
        ([slot, slot], c, state)
    }

    // A span that ends between two refreshes (a note that starts at 5: its spans 5..37, 37..69) leaves the steps of its
    // saturating sections a share of their way from its last refresh (36); the next span, a line too, takes them on up
    // to its first refresh (37, 38, 39: there at 39 as within a span; zeroed at the edge they stayed a quarter of the
    // way, then jumped the rest at 40, a stair once a span). A voice next to it that steps onto no line holds its steps
    // there (alone it runs no line: the same bits). A Low 24 with Drive at Res 80 %: both its sections saturate
    #[test]
    fn a_span_that_ends_between_two_refreshes_leaves_its_steps_on_their_way() {
        let ty = ModelType::Low24;
        let layout = gated(ty, true, false, true);
        assert!(layout.sat && layout.sat2);
        let knobs = |f: f64| [f, 80.0, 40.0, 0.0];
        let ([mut p, mut q], mut c, mut state) = started(ty, knobs(2000.0), 5);
        let (mut d, mut every) = (LaneCoefs::still(), None);
        let mut left: Vec<f32> = (0..128)
            .map(|i| (0.5 * cos(2.0 * PI * 220.0 * i as f64 / RATE)) as f32)
            .collect();
        let mut right = left.clone();
        // (5..37: both on a line, not a fast one)
        for slot in [&mut p, &mut q] {
            slot.step(ty, knobs(1900.0), 5, 37, true, false, None, RATE, false);
            assert!(slot.ramps && !slot.fine);
        }
        let slots = [&p, &q];
        let mut bend = None;
        let line = take_spans::<false>(
            layout, &mut c, &mut d, &mut every, &mut bend, slots, [true; 2], [true; 2], &mut state,
        );
        run_span(
            layout, line, &mut c, &d, &every, &mut bend, &mut state, 5, 37, &mut left, &mut right,
        );
        state.flush();
        let (sat, glide) = (state.sat, state.glide);
        // (37..69: the first voice on along a line, the second still)
        p.step(ty, knobs(1805.0), 37, 69, true, false, None, RATE, false);
        q.step(ty, knobs(1900.0), 37, 69, true, false, None, RATE, false);
        assert!(p.ramps && !q.ramps);
        let slots = [&p, &q];
        let line = take_spans::<false>(
            layout,
            &mut c,
            &mut d,
            &mut every,
            &mut bend,
            slots,
            [true, false],
            [true; 2],
            &mut state,
        );
        run_span(
            layout, line, &mut c, &d, &every, &mut bend, &mut state, 37, 40, &mut left, &mut right,
        );
        let bits = |x: F32x4| x.lanes().map(f32::to_bits);
        for i in 0..2 {
            for k in 0..3 {
                let g = glide[i][k].lanes();
                assert!(g.iter().all(|g| *g != 0.0), "{i} {k}: {g:?}");
                let on = ((sat[i][k] + glide[i][k]) + glide[i][k]) + glide[i][k];
                let now = bits(state.sat[i][k]);
                assert_eq!(now[..2], bits(on)[..2], "{i} {k}: on their way");
                assert_eq!(now[2..], bits(sat[i][k])[2..], "{i} {k}: held");
                assert_eq!(state.glide[i][k].lanes()[2..], [0.0; 2], "{i} {k}");
            }
        }
    }

    // A span with no refresh in it (a note that starts at 125 of a block of 128, not a fast line) steps nothing: what
    // is read at a refresh (Drive, the saturation of a section) and what along the span (its taps, FAT) alike held, the
    // block after takes the knobs of its end at once (the taps along it, the saturation held: two filters)
    #[test]
    fn a_span_with_no_refresh_holds_its_coefficients_together() {
        let ty = ModelType::Low12;
        let layout = gated(ty, true, true, true);
        assert!(layout.sat && layout.fat && layout.drive);
        let ([mut p, _], mut c, mut state) = started(ty, [2000.0, 80.0, 40.0, 30.0], 125);
        p.step(
            ty,
            [1995.0, 82.0, 40.0, 30.0],
            125,
            128,
            true,
            false,
            None,
            RATE,
            false,
        );
        assert!(p.ramps && !p.fine && refreshes(125, 128) == 0);
        let (mut d, mut every, mut bend) = (LaneCoefs::still(), None, None);
        let was = c;
        let line = take_spans::<false>(
            layout,
            &mut c,
            &mut d,
            &mut every,
            &mut bend,
            [&p, &p],
            [true; 2],
            [true; 2],
            &mut state,
        );
        assert!(line.moves());
        let (mut left, mut right) = (vec![0.25f32; 128], vec![0.25f32; 128]);
        run_span(
            layout, line, &mut c, &d, &every, &mut bend, &mut state, 125, 128, &mut left, &mut right,
        );
        let along = |c: &LaneCoefs| -> Vec<f32> {
            let s = &c.svf[0];
            [s[3], s[4], s[5], c.fat, c.drive]
                .into_iter()
                .chain(c.saturation[0])
                .flat_map(F32x4::lanes)
                .collect()
        };
        assert_eq!(along(&c), along(&was));
    }

    // a span of SEGMENT samples is fast past the ratio of FINE (FINE_SEGMENT), one of another length past its own
    #[test]
    fn a_fast_span_goes_further_than_fine() {
        assert_eq!(FINE_SEGMENT, pow(2.0, FINE * SEGMENT as f64));
        for (samples, octaves, is) in [
            (SEGMENT, 0.13, true),
            (SEGMENT, 0.12, false),
            (8, 0.04, true),
            (8, 0.02, false),
        ] {
            for (before, cutoff) in [
                (1000.0, 1000.0 * pow(2.0, octaves)),
                (1000.0 * pow(2.0, octaves), 1000.0),
            ] {
                assert_eq!(fast(before, cutoff, samples), is, "{samples} {octaves}");
            }
        }
    }
}
