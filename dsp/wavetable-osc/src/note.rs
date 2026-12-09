//! NOTE, source 12 of the routes (after the macros): the key of the note of a voice, x = its MIDI note / 128 (127
//! and over: 1; no bend, no octave of an oscillator), through the curve of points of the node (NoteCurve, the same
//! sums as `noteCurveLevel` of the app: its bits). The main thread works x and its level out at the note on and when
//! a note takes the voice over; the voice holds that level, goes to a new one in ROUTE_GLIDE (a line from where it
//! is) or, in a glide of its pitch (Legato of NOTE), glides x along the GLIDE_SEGMENTS segments of the frequency
//! (glide.ts: each linear in pitch, at the shares 1 - (1 - i / 8)² of the interval, at the same times), the curve
//! worked out at the points of the routes alone (one exponential a point). A change acts from its frame, inside a
//! block too (the glide of the pitch starts there). A glide that takes the voice over starts where its level is (what
//! it is off the glide there fades in ROUTE_GLIDE) and ends on the curve at its x (the level sent not read: a curve
//! changed on its way leaves no step)

use crate::glided::glide_length;
use alloc::{vec, vec::Vec};
use jsmath::{ceil, exp, floor, min};

/// the points of a curve at most (NOTE_POINTS_MAX of the schema)
pub const NOTE_POINTS: usize = 64;
/// the values of a point: x, level, k (of the segment after it)
pub const POINT: usize = 3;
// the segments of a glide (GLIDE_SEGMENTS of glide.ts)
const SEGMENTS: f64 = 8.0;
// the changes that wait at most: the notes of the track are sent 50 ms ahead
const PENDING: usize = 16;
const BLOCK: usize = 128;
const SEGMENT: f64 = 32.0;

/// the curve of NOTE of a node: from 2 to NOTE_POINTS points (x, level, k), the first at x 0, the last at x 1, x
/// going up (two at one x: a step); a segment from x0 to x1 is y0 + (y1 - y0) · curveShape(k, its share), x 1 the
/// level of the last point. The diagonal by default. Its room for NOTE_POINTS allocated with it (arrays of them in the
/// shared state were 2.3 KB of stores of zeros in its constructor)
pub struct NoteCurve {
    // x, level, k and 1 - e^(-k) of each point (the denominator of curve_shape of its segment: the same bits, one
    // exponential a level)
    points: Vec<[f64; 4]>,
}

impl Default for NoteCurve {
    fn default() -> NoteCurve {
        let mut points = Vec::with_capacity(NOTE_POINTS);
        points.push([0.0; 4]);
        points.push([1.0, 1.0, 0.0, 0.0]);
        NoteCurve { points }
    }
}

impl NoteCurve {
    /// the points of `values` (x, level, k each) as the curve; false (the curve as it was): not such points
    pub fn set(&mut self, values: &[f64]) -> bool {
        let count = values.len() / POINT;
        let valid = (2..=NOTE_POINTS).contains(&count)
            && values.iter().all(|value| value.is_finite())
            && values[0] == 0.0
            && values[(count - 1) * POINT] == 1.0
            && (0..count).all(|i| {
                let [x, y] = [values[i * POINT], values[i * POINT + 1]];
                (0.0..=1.0).contains(&y) && (i == 0 || x >= values[(i - 1) * POINT])
            });
        if !valid {
            return false;
        }
        // (within the room it has: no allocation)
        self.points.clear();
        for point in values[..count * POINT].chunks_exact(POINT) {
            let [x, y, k] = [point[0], point[1], point[2]];
            self.points.push([x, y, k, 1.0 - exp(-k)]);
        }
        true
    }

    /// its level at x (0..1)
    pub fn level(&self, x: f64) -> f64 {
        let points = &self.points[..];
        let mut j = 0;
        for (i, point) in points.iter().enumerate().skip(1) {
            if point[0] <= x {
                j = i;
            }
        }
        let [x0, y0, k, den] = points[j];
        if j + 1 == points.len() {
            return y0;
        }
        let [x1, y1, _, _] = points[j + 1];
        let share = (x - x0) / (x1 - x0);
        // (curve_shape with its denominator kept: its bits)
        let shape = if k == 0.0 {
            share
        } else {
            (1.0 - exp(-k * share)) / den
        };
        y0 + (y1 - y0) * shape
    }

    /// its level at x by curve_shape itself (the specs: `level` gives its bits)
    #[cfg(test)]
    fn plain(&self, x: f64) -> f64 {
        let points = &self.points[..];
        let j = (1..points.len()).rfind(|&i| points[i][0] <= x).unwrap_or(0);
        let [x0, y0, k, _] = points[j];
        if j + 1 == points.len() {
            return y0;
        }
        let [x1, y1, _, _] = points[j + 1];
        y0 + (y1 - y0) * crate::envelope::curve_shape(k, (x - x0) / (x1 - x0))
    }
}

/// the NOTE of a note on a voice (VoiceNote of the app): its x and its level; a glide of x from `from` over
/// `seconds` from the time of the note (the glide of its pitch), none: `seconds` 0. The level of a glide is not read:
/// it ends on the curve at x
#[derive(Clone, Copy, Debug)]
pub struct VoiceNote {
    pub x: f64,
    pub level: f64,
    pub from: f64,
    pub seconds: f64,
}

impl Default for VoiceNote {
    // a voice without a NOTE: no route reads it
    fn default() -> VoiceNote {
        VoiceNote {
            x: 0.0,
            level: 0.0,
            from: f64::NAN,
            seconds: 0.0,
        }
    }
}

impl VoiceNote {
    fn glides(&self) -> bool {
        self.seconds > 0.0 && self.from.is_finite()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Still,
    Line,
    Glide,
}

// where the level goes: `level`; a line from `from` at frame `start` over `length` frames, a glide of x from `from`
// to `x` at `start` seconds over `length` seconds (`x` a glide's alone; its level the curve at x as it ends: `end`).
// A glide that took the voice over is `jump` off it at its frame, gone in a line of `jump_length` frames at
// `jump_end` (none: -Infinity)
#[derive(Clone, Copy, Debug)]
struct Motion {
    kind: Kind,
    level: f64,
    x: f64,
    from: f64,
    start: f64,
    length: f64,
    jump: f64,
    jump_end: f64,
    jump_length: f64,
}

// the share of the interval at the share s of the time of a glide (shape of glide.ts)
fn shape(s: f64) -> f64 {
    1.0 - (1.0 - s) * (1.0 - s)
}

impl Motion {
    fn still(level: f64) -> Motion {
        Motion {
            kind: Kind::Still,
            level,
            x: 0.0,
            from: level,
            start: 0.0,
            length: 0.0,
            jump: 0.0,
            jump_end: f64::NEG_INFINITY,
            jump_length: 0.0,
        }
    }

    // the glide of x of `note` from `start` (seconds of the context)
    fn glide(note: &VoiceNote, start: f64) -> Motion {
        Motion {
            kind: Kind::Glide,
            x: note.x,
            from: note.from,
            start,
            length: note.seconds,
            ..Motion::still(note.level)
        }
    }

    // its level at frame `f` (the frames of a line, the times of a glide: seconds of frames at `rate`). Once a point
    // of the routes at most: a call of its own (inlined, the curve and the glide were copied into every caller)
    #[inline(never)]
    fn value(&self, f: f64, rate: f64, curve: &NoteCurve) -> f64 {
        match self.kind {
            Kind::Still => self.level,
            Kind::Line if f >= self.start + self.length => self.level,
            Kind::Line => self.from + (self.level - self.from) * ((f - self.start) / self.length),
            Kind::Glide => {
                let t = f / rate;
                let x = if t >= self.start + self.length {
                    // (its time over, the jump it took the voice over with not yet gone)
                    self.x
                } else {
                    // (on the segments of the ramps of the frequency, linear in pitch between their points)
                    let u = (t - self.start) / self.length * SEGMENTS;
                    let u = if u > 0.0 { u } else { 0.0 };
                    let i = min(floor(u), SEGMENTS - 1.0);
                    let (a, b) = (shape(i / SEGMENTS), shape((i + 1.0) / SEGMENTS));
                    self.from + (self.x - self.from) * (a + (b - a) * (u - i))
                };
                let level = curve.level(x);
                if f < self.jump_end {
                    level + self.jump * ((self.jump_end - f) / self.jump_length)
                } else {
                    level
                }
            }
        }
    }

    // it is still from frame `f` on
    fn over(&self, f: f64, rate: f64) -> bool {
        match self.kind {
            Kind::Still => true,
            Kind::Line => f >= self.start + self.length,
            Kind::Glide => f / rate >= self.start + self.length && f >= self.jump_end,
        }
    }

    // its level once it is over: that of a glide the curve at its x (the curve of the node then: one changed on its
    // way, no step). Once a block at most: a call of its own (inlined into its callers, 66 B of gzip)
    #[inline(never)]
    fn end(&self, curve: &NoteCurve) -> f64 {
        if self.kind == Kind::Glide {
            curve.level(self.x)
        } else {
            self.level
        }
    }
}

/// the NOTE of a voice: its level, its motion, the changes that wait for their frames (notes of the track that take
/// it over are sent ahead: one sent replaces those that wait from its frame on), its levels in a block at the points
/// of the routes (`values`; one value while it is still: `constant`). No allocation after `reserve`
pub struct NoteLevel {
    rate: f64,
    glide: f64,
    motion: Motion,
    pending: Vec<(f64, f64, VoiceNote)>,
    // the motions of the block, each from its frame on (the first from its start); room for PENDING + 1 allocated
    // with it (an array of them was 1.5 KB of stores in the note on of a voice)
    block: Vec<(f64, Motion)>,
    pub values: Vec<f32>,
    pub constant: bool,
    pub value: f64,
}

impl NoteLevel {
    /// the NOTE of a voice from its note on at `start` (seconds of the context): its level, or a glide to it from there
    pub fn new(sample_rate: f64, note: VoiceNote, start: f64) -> NoteLevel {
        let motion = if note.glides() {
            Motion::glide(&note, start)
        } else {
            Motion::still(note.level)
        };
        NoteLevel {
            rate: sample_rate,
            glide: glide_length(sample_rate),
            motion,
            pending: Vec::with_capacity(PENDING),
            block: Vec::with_capacity(PENDING + 1),
            values: Vec::new(),
            constant: true,
            value: note.level,
        }
    }

    /// room for its levels in a block of `n` (a route reads it)
    pub fn reserve(&mut self, n: usize) {
        if self.values.len() < n {
            self.values = vec![0.0; n.max(BLOCK)];
        }
    }

    /// a note takes the voice over from `time` (seconds of the context; one before the next block: from it), its
    /// NOTE `note`: a glide of x (its pitch glides) or a line of ROUTE_GLIDE from where it is (a call of its own: both
    /// exports that take a NOTE call it)
    #[inline(never)]
    pub fn push(&mut self, note: VoiceNote, time: f64) {
        let frame = ceil(time * self.rate - 1e-6);
        self.pending.retain(|&(at, _, _)| at < frame);
        if self.pending.len() == PENDING {
            self.pending.remove(0);
        }
        self.pending.push((frame, time, note));
    }

    // its levels at the points p, p + 32 … `last` of the block at `frame`. The motion of a point: the last one from
    // its frame or before (their frames go up, as the points)
    #[inline(never)]
    fn fill(&mut self, frame: f64, mut p: f64, last: f64, curve: &NoteCurve) {
        let mut j = 0;
        loop {
            let f = frame + p;
            while j + 1 < self.block.len() && self.block[j + 1].0 <= f {
                j += 1;
            }
            self.values[p as usize] = self.block[j].1.value(f, self.rate, curve) as f32;
            if p == last {
                break;
            }
            p = min(p + SEGMENT, last);
        }
    }

    /// the block of `n` at `frame` (the voice plays its samples a..b): the changes whose frames it reaches taken, its
    /// levels at the points of the routes when they read it (`read`): a, a + 32 … b - 1, and with a retrigger at
    /// `restart` those of the pass of the filter cut there too (r - 1, r, r + 32 …: `filter::point`); true: a change
    /// was taken (the routes that rest on it wake)
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &mut self,
        frame: f64,
        a: f64,
        b: f64,
        n: usize,
        restart: Option<f64>,
        curve: &NoteCurve,
        read: bool,
    ) -> bool {
        // (no route reads it, nothing waits, it is still: nothing changes)
        if !read && self.pending.is_empty() && self.motion.kind == Kind::Still {
            return false;
        }
        let end = frame + n as f64;
        self.block.clear();
        self.block.push((f64::NEG_INFINITY, self.motion));
        let due = self.pending.iter().take_while(|&&(at, _, _)| at < end).count();
        for d in 0..due {
            let (at, time, note) = self.pending[d];
            let f = if at > frame { at } else { frame };
            let before = self.block[self.block.len() - 1].1;
            let motion = if note.glides() {
                // (from where the voice is: what it is off the glide there goes in ROUTE_GLIDE, a line on it)
                let mut glide = Motion::glide(&note, time);
                let jump = before.value(f, self.rate, curve) - glide.value(f, self.rate, curve);
                if jump != 0.0 {
                    glide.jump = jump;
                    glide.jump_end = f + self.glide;
                    glide.jump_length = self.glide;
                }
                glide
            } else {
                let from = before.value(f, self.rate, curve);
                if from == note.level {
                    Motion::still(note.level)
                } else {
                    Motion {
                        kind: Kind::Line,
                        from,
                        start: f,
                        length: self.glide,
                        ..Motion::still(note.level)
                    }
                }
            };
            // (within its room: PENDING wait at most)
            self.block.push((f, motion));
        }
        self.pending.drain(..due);
        let last = self.block[self.block.len() - 1].1;
        self.motion = if last.over(end, self.rate) {
            Motion::still(last.end(curve))
        } else {
            last
        };
        if !read {
            return due > 0;
        }
        // (one value: every motion of the block still from where the voice plays it, at one level; the level of a
        // glide, the curve at its x, worked out once it is over alone)
        let from = frame + a;
        let first = self.block[0].1;
        if first.over(from, self.rate) {
            let level = first.end(curve);
            let still = self.block[1..].iter().all(|&(f, motion)| {
                let f = if f > from { f } else { from };
                motion.over(f, self.rate) && motion.end(curve) == level
            });
            if still {
                self.constant = true;
                self.value = level;
                return due > 0;
            }
        }
        self.constant = false;
        self.reserve(n);
        if b <= a {
            return due > 0;
        }
        let last = b - 1.0;
        self.fill(frame, a, last, curve);
        if let Some(r) = restart.filter(|&r| r > a && r < b) {
            // (the pass cut there: the points of a..r - 1 are those of the plain one, then r - 1, r, r + 32 …)
            self.fill(frame, r - 1.0, r - 1.0, curve);
            self.fill(frame, r, last, curve);
        }
        due > 0
    }

    /// the frame its levels stay flat until: Infinity while it is still, else -Infinity
    pub fn flat_until(&self) -> f64 {
        if self.constant {
            f64::INFINITY
        } else {
            f64::NEG_INFINITY
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48000.0;

    fn curve(points: &[[f64; 3]]) -> NoteCurve {
        let mut curve = NoteCurve::default();
        assert!(curve.set(&points.concat()));
        curve
    }

    #[test]
    fn the_curve_is_the_diagonal_by_default_and_its_segments_are_curve_shape_to_the_bit() {
        let diagonal = NoteCurve::default();
        for note in 0..=127 {
            let x = if note >= 127 { 1.0 } else { note as f64 / 128.0 };
            assert_eq!(diagonal.level(x), x);
        }
        let curved = curve(&[
            [0.0, 0.0, 6.82],
            [0.5, 1.0, -6.82],
            [0.75, 0.3, 0.0],
            [1.0, 0.6, 0.0],
        ]);
        for note in 0..=128 {
            let x = min(1.0, note as f64 / 128.0);
            assert_eq!(curved.level(x).to_bits(), curved.plain(x).to_bits(), "{x}");
        }
        assert_eq!(curved.level(0.5), 1.0);
        assert_eq!(curved.level(1.0), 0.6);
        // a step: the level of the later point from its x on
        let step = curve(&[[0.0, 0.0, 0.0], [0.5, 0.2, 0.0], [0.5, 0.8, 0.0], [1.0, 1.0, 0.0]]);
        assert_eq!(step.level(0.5), 0.8);
        assert!((step.level(0.25) - 0.1).abs() < 1e-15);
    }

    #[test]
    fn points_that_are_no_curve_leave_it_as_it_was() {
        let mut curve = NoteCurve::default();
        for values in [
            &[0.0, 0.0, 0.0][..],
            &[0.1, 0.0, 0.0, 1.0, 1.0, 0.0],
            &[0.0, 0.0, 0.0, 0.9, 1.0, 0.0],
            &[0.0, 0.0, 0.0, 0.6, 1.0, 0.0, 0.5, 1.0, 0.0, 1.0, 1.0, 0.0],
            &[0.0, 0.0, f64::NAN, 1.0, 1.0, 0.0],
            &[0.0, 1.5, 0.0, 1.0, 1.0, 0.0],
        ] {
            assert!(!curve.set(values));
            assert_eq!(curve.level(0.25), 0.25);
        }
    }

    fn render(note: &mut NoteLevel, frame: f64, curve: &NoteCurve) -> bool {
        note.render(frame, 0.0, 128.0, 128, None, curve, true)
    }

    #[test]
    fn a_note_holds_its_level_one_of_now_comes_in_a_line_of_10_ms_from_the_next_block() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        assert!(!render(&mut note, 0.0, &curve));
        assert_eq!((note.constant, note.value), (true, 0.5));
        // (one value: nothing written)
        assert!(note.values.is_empty());
        note.push(
            VoiceNote {
                x: 0.25,
                level: 0.25,
                ..VoiceNote::default()
            },
            0.0,
        );
        assert!(render(&mut note, 128.0, &curve));
        assert_eq!(note.values[0], 0.5);
        assert_eq!(note.values[96], (0.5 - 0.25 * 96.0 / 480.0) as f32);
    }

    #[test]
    fn a_change_acts_from_its_frame_inside_the_block() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        note.push(
            VoiceNote {
                x: 0.75,
                level: 0.75,
                ..VoiceNote::default()
            },
            (128.0 + 40.0) / RATE,
        );
        // not yet in the first block
        assert!(!render(&mut note, 0.0, &curve));
        assert!(note.constant);
        assert!(render(&mut note, 128.0, &curve));
        assert!(!note.constant);
        // the points before it hold the level, those after it on the line from its frame (480 samples)
        assert_eq!(note.values[0], 0.5);
        assert_eq!(note.values[32], 0.5);
        assert_eq!(note.values[64], (0.5 + 0.25 * 24.0 / 480.0) as f32);
        assert_eq!(note.values[127], (0.5 + 0.25 * 87.0 / 480.0) as f32);
        // there 480 samples on, then one value
        for block in 2..6 {
            render(&mut note, block as f64 * 128.0, &curve);
        }
        assert_eq!(note.values[127], 0.75);
        assert!(!render(&mut note, 6.0 * 128.0, &curve));
        assert_eq!((note.constant, note.value), (true, 0.75));
    }

    #[test]
    fn a_line_to_the_level_it_is_at_moves_nothing() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        note.push(
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        assert!(render(&mut note, 0.0, &curve));
        assert_eq!((note.constant, note.value), (true, 0.5));
    }

    // the semitones of a glide of the frequency from note `p0` to `p1` as its ramps render it (glide.ts: the points
    // of the segments, exponential between them) at time t
    fn pitch(p0: f64, p1: f64, start: f64, seconds: f64, t: f64) -> f64 {
        let hz = |p: f64| 440.0 * jsmath::pow(2.0, (p - 69.0) / 12.0);
        let point = |i: f64| {
            if i >= SEGMENTS {
                hz(p1)
            } else {
                hz(p0) * jsmath::pow(hz(p1) / hz(p0), shape(i / SEGMENTS))
            }
        };
        if t >= start + seconds {
            return p1;
        }
        let u = (t - start) / seconds * SEGMENTS;
        let i = floor(u);
        let a = point(i) as f32 as f64;
        let b = point(i + 1.0) as f32 as f64;
        let f = a * jsmath::pow(b / a, u - i);
        69.0 + 12.0 * jsmath::log2(f / 440.0)
    }

    #[test]
    fn a_glide_of_x_goes_as_the_pitch_of_its_ramps_at_every_point_of_the_routes() {
        let curve = NoteCurve::default();
        // C2 to C7 in 0.3 s from 0.01 s, then interrupted at 0.2 s by a glide to C4 over 0.25 s
        let (p0, p1, p2) = (36.0, 96.0, 60.0);
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: p1 / 128.0,
                level: p1 / 128.0,
                from: p0 / 128.0,
                seconds: 0.3,
            },
            0.01,
        );
        let start = 0.2;
        // (x where the first glide is then: as the main thread works it out, glideShare)
        let s = (start - 0.01) / 0.3 * SEGMENTS;
        let i = floor(s);
        let share = shape(i / SEGMENTS) + (shape((i + 1.0) / SEGMENTS) - shape(i / SEGMENTS)) * (s - i);
        let from = (p0 + (p1 - p0) * share) / 128.0;
        note.push(
            VoiceNote {
                x: p2 / 128.0,
                level: p2 / 128.0,
                from,
                seconds: 0.25,
            },
            start,
        );
        let mut worst: f64 = 0.0;
        for block in 0..180 {
            let frame = block as f64 * 128.0;
            render(&mut note, frame, &curve);
            let mut p = 0.0;
            loop {
                let t = (frame + p) / RATE;
                let expected = if t < 0.01 {
                    p0
                } else if t < ceil(start * RATE - 1e-6) / RATE {
                    pitch(p0, p1, 0.01, 0.3, t)
                } else {
                    pitch(from * 128.0, p2, start, 0.25, t)
                };
                let level = if note.constant {
                    note.value
                } else {
                    note.values[p as usize] as f64
                };
                worst = jsmath::max(worst, (level * 128.0 - expected).abs());
                if p == 127.0 {
                    break;
                }
                p = min(p + SEGMENT, 127.0);
            }
        }
        // (the levels in f32: 1e-5 of a semitone at C7)
        assert!(worst < 1e-4, "{worst}");
        assert_eq!((note.constant, note.value), (true, p2 / 128.0));
    }

    #[test]
    fn a_glide_reads_the_curve_at_the_points_and_ends_at_the_curve_at_its_x() {
        let curve = curve(&[[0.0, 0.0, 3.0], [1.0, 1.0, 0.0]]);
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.75,
                level: 0.7,
                from: 0.25,
                seconds: 0.01,
            },
            0.0,
        );
        render(&mut note, 0.0, &curve);
        assert_eq!(note.values[0], curve.level(0.25) as f32);
        // 480 samples: point 64 at 0.1333 of the time, on segment 1
        let u = 64.0 / 480.0 * SEGMENTS;
        let share = shape(1.0 / SEGMENTS) + (shape(2.0 / SEGMENTS) - shape(1.0 / SEGMENTS)) * (u - 1.0);
        assert_eq!(note.values[64], curve.level(0.25 + 0.5 * share) as f32);
        for block in 1..4 {
            render(&mut note, block as f64 * 128.0, &curve);
        }
        // the curve at its x from its end on (not the level sent: the main thread's)
        let level = curve.level(0.75);
        assert!((level - 0.7).abs() > 0.2);
        assert_eq!(note.values[127], level as f32);
        render(&mut note, 4.0 * 128.0, &curve);
        assert_eq!((note.constant, note.value), (true, level));
    }

    // x of a glide from `from` to `to` at `start` over `seconds` at frame `f` (glide.ts: the segments of its pitch;
    // `to` from its end on)
    fn glide_x(from: f64, to: f64, start: f64, seconds: f64, f: f64) -> f64 {
        let t = f / RATE;
        if t >= start + seconds {
            return to;
        }
        let u = jsmath::max(0.0, (t - start) / seconds * SEGMENTS);
        let i = min(floor(u), SEGMENTS - 1.0);
        let (a, b) = (shape(i / SEGMENTS), shape((i + 1.0) / SEGMENTS));
        from + (to - from) * (a + (b - a) * (u - i))
    }

    // its levels (in f32, as the points write them) at the points of the routes of `blocks` (each rendered with the
    // curve `curve` gives it), by frame
    fn points<'a>(
        note: &mut NoteLevel,
        blocks: core::ops::Range<usize>,
        curve: impl Fn(usize) -> &'a NoteCurve,
    ) -> Vec<(f64, f64)> {
        let mut points = Vec::new();
        for block in blocks {
            let frame = block as f64 * 128.0;
            render(note, frame, curve(block));
            for p in [0, 32, 64, 96, 127] {
                let level = if note.constant {
                    note.value as f32
                } else {
                    note.values[p]
                };
                points.push((frame + p as f64, level as f64));
            }
        }
        points
    }

    #[test]
    fn a_glide_that_takes_over_a_line_starts_where_it_is_then_goes_its_way_in_10_ms() {
        let curve = curve(&[[0.0, 0.0, 3.0], [1.0, 1.0, 0.0]]);
        let [a, b] = [curve.level(0.25), curve.level(0.5)];
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.25,
                level: a,
                ..VoiceNote::default()
            },
            0.0,
        );
        // a line to B from frame 0, a glide to C (from the x of B) at frame 224, a point of the routes (block 1, 96):
        // 4.7 ms into the line
        note.push(
            VoiceNote {
                x: 0.5,
                level: b,
                ..VoiceNote::default()
            },
            0.0,
        );
        let (at, seconds) = (224.0, 0.05);
        note.push(
            VoiceNote {
                x: 0.75,
                level: 0.0,
                from: 0.5,
                seconds,
            },
            at / RATE,
        );
        let points = points(&mut note, 0..60, |_| &curve);
        let line = |f: f64| (a + (b - a) * (f / 480.0)) as f32 as f64;
        let glide = |f: f64| curve.level(glide_x(0.5, 0.75, at / RATE, seconds, f)) as f32 as f64;
        let level = |f: f64| points.iter().find(|&&(p, _)| p == f).unwrap().1;
        // on the line up to it, there no step (the glide alone was at B there: 0.14 over it)
        assert_eq!(level(192.0), line(192.0));
        assert_eq!(level(at), line(at));
        assert!((glide(at) - line(at)).abs() > 0.1);
        // what it was off the glide fades in a line of 10 ms
        let jump = line(at) - curve.level(0.5);
        assert!((level(384.0) - (glide(384.0) + jump * (at + 480.0 - 384.0) / 480.0)).abs() < 1e-6);
        // then the glide alone, the curve at the x of C from its end on
        for &(f, value) in points.iter().filter(|&&(f, _)| f >= at + 480.0) {
            assert_eq!(value, glide(f), "{f}");
        }
        assert_eq!((note.constant, note.value), (true, curve.level(0.75)));
        // no point further from the one before than the line or the glide go in 32 samples (and the jump)
        for pair in points.windows(2) {
            assert!((pair[1].1 - pair[0].1).abs() < 0.02, "{pair:?}");
        }
    }

    #[test]
    fn a_curve_changed_on_the_way_of_a_glide_takes_it_to_its_end_without_a_step() {
        let before = curve(&[[0.0, 0.0, 3.0], [1.0, 1.0, 0.0]]);
        let after = curve(&[[0.0, 1.0, 0.0], [1.0, 0.0, 0.0]]);
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.75,
                level: before.level(0.75),
                from: 0.25,
                seconds: 0.01,
            },
            0.0,
        );
        // the curve of the blocks from 2 on another: the glide ends in block 3 (480 samples)
        let points = points(&mut note, 0..6, |block| if block < 2 { &before } else { &after });
        let on_after = || points.iter().filter(|&&(f, _)| f >= 256.0);
        for &(f, value) in on_after() {
            let x = glide_x(0.25, 0.75, 0.0, 0.01, f);
            assert_eq!(value, after.level(x) as f32 as f64, "{f}");
        }
        assert_eq!((note.constant, note.value), (true, after.level(0.75)));
        // from its last point to its end as far as the glide goes there (the level sent, of the curve before: 0.69 off)
        let level = |f: f64| points.iter().find(|&&(p, _)| p == f).unwrap().1;
        let glide = (after.level(glide_x(0.25, 0.75, 0.0, 0.01, 448.0)) - after.level(0.75)).abs();
        assert!((level(480.0) - level(448.0)).abs() <= glide + 1e-7);
        assert!((before.level(0.75) - after.level(0.75)).abs() > 0.6);
    }

    #[test]
    fn a_glide_that_takes_over_a_level_of_a_curve_changed_since_starts_at_that_level() {
        let before = curve(&[[0.0, 0.0, 3.0], [1.0, 1.0, 0.0]]);
        let after = curve(&[[0.0, 1.0, 0.0], [1.0, 0.0, 0.0]]);
        let held = before.level(0.5);
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: held,
                ..VoiceNote::default()
            },
            0.0,
        );
        // a glide of 5 ms from block 1 on, the curve another: its jump goes on 5 ms after it
        note.push(
            VoiceNote {
                x: 0.75,
                level: after.level(0.75),
                from: 0.5,
                seconds: 0.005,
            },
            128.0 / RATE,
        );
        let points = points(&mut note, 0..6, |block| if block < 1 { &before } else { &after });
        let level = |f: f64| points.iter().find(|&&(p, _)| p == f).unwrap().1;
        assert_eq!(level(127.0), held as f32 as f64);
        assert_eq!(level(128.0), held as f32 as f64);
        let jump = held - after.level(0.5);
        assert!(jump.abs() > 0.3);
        // the glide over at 368, its jump at 608
        let end = after.level(0.75);
        assert!((level(448.0) - (end + jump * (608.0 - 448.0) / 480.0)).abs() < 1e-6);
        assert_eq!(level(639.0), end as f32 as f64);
        assert_eq!((note.constant, note.value), (true, end));
        // (its glide of 5 ms over a quarter of the curve and the jump: 0.08 in 32 samples at most; the jump 0.32)
        for pair in points.windows(2) {
            assert!((pair[1].1 - pair[0].1).abs() < 0.1, "{pair:?}");
        }
    }

    #[test]
    fn a_retrigger_works_its_level_out_at_the_points_of_the_pass_cut_there_too() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        note.push(
            VoiceNote {
                x: 0.75,
                level: 0.75,
                ..VoiceNote::default()
            },
            50.0 / RATE,
        );
        note.render(0.0, 0.0, 128.0, 128, Some(50.0), &curve, true);
        let line = |p: f64| {
            if p < 50.0 {
                0.5
            } else {
                (0.5 + 0.25 * (p - 50.0) / 480.0) as f32 as f64
            }
        };
        for p in [0, 32, 49, 50, 64, 82, 96, 114, 127] {
            assert_eq!(note.values[p] as f64, line(p as f64), "{p}");
        }
    }

    #[test]
    fn a_note_no_route_reads_takes_its_changes_and_works_nothing_out() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(
            RATE,
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            0.0,
        );
        note.push(
            VoiceNote {
                x: 0.25,
                level: 0.25,
                ..VoiceNote::default()
            },
            0.0,
        );
        assert!(note.render(0.0, 0.0, 128.0, 128, None, &curve, false));
        assert!(note.values.is_empty());
        // read from the next blocks on: on the line from where it was taken
        note.render(128.0, 0.0, 128.0, 128, None, &curve, true);
        assert_eq!(note.values[0], (0.5 - 0.25 * 128.0 / 480.0) as f32);
    }

    #[test]
    fn changes_sent_ahead_wait_and_past_pending_the_earliest_goes_without_an_allocation() {
        let curve = NoteCurve::default();
        let mut note = NoteLevel::new(RATE, VoiceNote::default(), 0.0);
        note.reserve(128);
        let capacity = note.pending.capacity();
        for i in 0..=PENDING {
            note.push(
                VoiceNote {
                    x: i as f64 / 32.0,
                    level: i as f64 / 32.0,
                    ..VoiceNote::default()
                },
                (1000.0 + i as f64) / RATE,
            );
        }
        assert_eq!((note.pending.len(), note.pending.capacity()), (PENDING, capacity));
        // one sent replaces those that wait from its frame on
        note.push(
            VoiceNote {
                x: 0.5,
                level: 0.5,
                ..VoiceNote::default()
            },
            1005.0 / RATE,
        );
        assert_eq!(note.pending.len(), 5);
        crate::tests::without_memory(|| {
            for block in 0..13 {
                note.render(block as f64 * 128.0, 0.0, 128.0, 128, None, &curve, true);
            }
        });
        assert_eq!((note.constant, note.value), (true, 0.5));
    }
}
