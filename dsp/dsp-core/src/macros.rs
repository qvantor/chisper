//! The macros of a node (MACRO 1–4): a level within 0..1 each, which the routes of its voices and of its chain read
//! as a source (MOD_SOURCES of the app: 8–11, after the LFOs). A new level glides there linearly in ROUTE_GLIDE (a
//! knob turned is no step; linear: the same bits everywhere), one sent `instantly` is there at once (a node made
//! again).
//!
//! What a half is told of them waits in a queue of its own (the voices and the chain have the same one: they take
//! the same entries in the same samples), not with the other events of the chain (a level of now waits for no
//! mute, a knob of an effect for no level): levels, from the first block at their frame or after it, none of now
//! before one that came with a frame before it; and the pieces of an automation, each from its frame, inside a
//! block too, linearly from where its macro is to its level, there at its `until` (a ramp, a curve and a step of a
//! line are pieces one after the other). A piece moves no frame of the levels: a level of now (a hand, a CC: it
//! takes the macro over) is taken at the next block and forgets the pieces of its macros that wait; a piece forgets
//! those of its macros that would start at its frame or after it (what is sent again from a frame on is new from
//! there; one that started before it plays until it starts)

use crate::glided::Glided;
use alloc::vec::Vec;
use jsmath::{ceil, max, min, round};

pub const MACROS: usize = 4;

/// the entries a queue holds at most (its room allocated with it): the pieces of the four lines of a clip sent
/// ahead by the track at the shortest a piece is, and levels; one more and the first is taken at once
pub const QUEUE: usize = 512;

/// the MACROS levels of `values` (one past them is not a number: its macro as it is)
pub fn levels_of(values: &[f64]) -> [f64; MACROS] {
    core::array::from_fn(|k| values.get(k).copied().unwrap_or(f64::NAN))
}

#[derive(Clone, Copy)]
struct Entry {
    // the frame it is taken at: levels from the first block at it or after it, a piece there
    due: f64,
    // a piece: the frame it is at its levels (NaN: levels)
    until: f64,
    // (NaN leaves a macro)
    levels: [f64; MACROS],
}

impl Entry {
    fn piece(&self) -> bool {
        !self.until.is_nan()
    }
}

fn within(level: f64) -> f64 {
    min(1.0, max(0.0, level))
}

pub struct Macros {
    pub levels: [Glided; MACROS],
    // the frame of the block rendered last (NaN: none yet) and its samples
    at: f64,
    frames: usize,
    // none glides and each is one value: a block renders none of them (a level set renders them again)
    still: bool,
    // what waits, in the order it is due (of one frame, in the order it came), and the latest frame levels came
    // with
    queue: Vec<Entry>,
    stamped: f64,
}

impl Default for Macros {
    fn default() -> Self {
        Macros {
            levels: core::array::from_fn(|_| Glided::new(0.0)),
            at: f64::NAN,
            frames: 0,
            still: true,
            queue: Vec::with_capacity(QUEUE),
            stamped: 0.0,
        }
    }
}

impl Macros {
    /// new levels from the next block: each glides there in `length` samples (`instantly`: there at once); a level
    /// that is not a number leaves its macro as it is, the others are within 0..1. The macros set (bit k: macro k)
    pub fn set(&mut self, levels: &[f64; MACROS], instantly: bool, length: f64) -> u8 {
        let mut set = 0;
        for (k, (glided, &level)) in self.levels.iter_mut().zip(levels).enumerate() {
            if level.is_nan() {
                continue;
            }
            let level = within(level);
            if instantly {
                glided.set(level);
            } else {
                glided.glide(level, length);
            }
            set |= 1 << k;
        }
        // (one set at once may still be of a glide: one value from its next block)
        self.still &= set == 0;
        set
    }

    /// what a half is told: levels from the first block that starts at frame `at` or after it (0: now, and now is
    /// not before a frame levels came with before), or a piece from frame `at` to them, there at frame `until`
    /// (a number: a piece); a level that is not a number leaves its macro. `instantly`: levels there at once and
    /// all that waits forgotten (a node made again: the levels of now). The macros set at once (bit k: macro k;
    /// `instantly`, or the first that waits taken to make room: `length` samples of a glide)
    pub fn push(&mut self, at: f64, until: f64, levels: &[f64; MACROS], instantly: bool, length: f64) -> u8 {
        if instantly {
            self.queue.clear();
            self.stamped = 0.0;
            return self.set(levels, true, length);
        }
        let piece = until.is_finite();
        let due = if piece {
            max(0.0, at)
        } else if at > 0.0 {
            self.stamped = max(self.stamped, at);
            at
        } else {
            self.stamped
        };
        // a level of now takes its macros over, a piece is new from its frame: the pieces of its macros that wait
        // (those that start at its frame or after it) are no more
        if piece || at <= 0.0 {
            let after = if piece { due } else { f64::NEG_INFINITY };
            for (k, level) in levels.iter().enumerate() {
                if !level.is_nan() {
                    self.forget(k, after);
                }
            }
        }
        let mut set = 0;
        if self.queue.len() == QUEUE {
            let first = self.queue.remove(0);
            set = self.take(&first, max(1.0, first.until - first.due), length);
        }
        // (after those due by then: most often the last place)
        let mut place = self.queue.len();
        while place > 0 && self.queue[place - 1].due > due {
            place -= 1;
        }
        self.queue.insert(
            place,
            Entry {
                due,
                until: if piece { until } else { f64::NAN },
                levels: *levels,
            },
        );
        set
    }

    // `entry` taken: its levels glide `length` samples, a piece goes from where its macros are to its levels in
    // `rest` samples. The macros set (bit k: macro k)
    fn take(&mut self, entry: &Entry, rest: f64, length: f64) -> u8 {
        let set = if entry.piece() {
            take_piece(&mut self.levels, entry, rest)
        } else {
            self.set(&entry.levels, false, length)
        };
        self.still &= set == 0;
        set
    }

    // the pieces of macro `k` that wait from frame `after` on are no more
    fn forget(&mut self, k: usize, after: f64) {
        self.queue.retain_mut(|entry| {
            if entry.piece() && entry.due >= after {
                entry.levels[k] = f64::NAN;
            }
            entry.levels.iter().any(|level| !level.is_nan())
        });
    }

    /// the levels of the block of `n` samples at `frame` (one value of each that does not glide), once a block: a
    /// call again at the same frame renders nothing (a glide takes its time). What is due by its start is taken
    /// first (levels glide `length` samples from it, a piece that started before it goes on from it), then each
    /// piece due in it from its sample (the block cut there: the samples before it as its macro had them). The
    /// macros a level or a piece was taken of (bit k: macro k; the routes that rest on them wake)
    pub fn render(&mut self, frame: f64, n: usize, length: f64) -> u8 {
        if self.rendered(frame) {
            return 0;
        }
        self.at = frame;
        self.frames = n;
        let mut taken = 0;
        let mut first = 0;
        while first < self.queue.len() && self.queue[first].due <= frame {
            let entry = self.queue[first];
            taken |= self.take(&entry, entry.until - frame, length);
            first += 1;
        }
        self.queue.drain(..first);

        // the pieces due in the block (a macro whose levels wait for the next block keeps its pieces after them)
        let end = frame + n as f64;
        let mut cut = [0usize; MACROS];
        let mut split = [false; MACROS];
        let mut waits = [false; MACROS];
        let mut index = 0;
        while index < self.queue.len() && self.queue[index].due < end {
            let entry = self.queue[index];
            let mut left = entry.levels;
            for k in 0..MACROS {
                if entry.levels[k].is_nan() || waits[k] {
                    continue;
                }
                if !entry.piece() {
                    waits[k] = true;
                    continue;
                }
                let at = min(n as f64, ceil(entry.due - frame)) as usize;
                let glided = &mut self.levels[k];
                glided.render_span(cut[k], at);
                start(glided, entry.levels[k], entry.until - entry.due);
                cut[k] = at;
                split[k] = true;
                left[k] = f64::NAN;
                taken |= 1 << k;
            }
            if left.iter().all(|level| level.is_nan()) {
                self.queue.remove(index);
            } else {
                self.queue[index].levels = left;
                index += 1;
            }
        }

        if taken != 0 {
            self.still = false;
        }
        if self.still {
            return taken;
        }
        for (k, glided) in self.levels.iter_mut().enumerate() {
            if split[k] {
                glided.render_span(cut[k], n);
                glided.constant = false;
            } else {
                glided.render(0, n);
            }
        }
        self.still = self
            .levels
            .iter()
            .all(|glided| glided.constant && !glided.gliding());
        taken
    }

    /// the block at `frame` is the one rendered last
    pub fn rendered(&self, frame: f64) -> bool {
        frame == self.at
    }

    /// the level of macro `k` at sample `i` of the block rendered last (past it: where it is after the block)
    pub fn level(&self, k: usize, i: usize) -> f64 {
        let glided = &self.levels[k];
        if glided.constant || i >= self.frames {
            glided.value()
        } else {
            glided.values[i] as f64
        }
    }

    /// the level of macro `k` at `frame` (the nearest sample of the block rendered last; one before it: at its start)
    pub fn level_at(&self, k: usize, frame: f64) -> f64 {
        self.level(k, max(0.0, round(frame - self.at)) as usize)
    }

    /// the entries that wait (the specs: the room of the queue)
    pub fn waiting(&self) -> usize {
        self.queue.len()
    }
}

// a piece of `length` samples from where `glided` is to `level` (none left: there at once)
fn start(glided: &mut Glided, level: f64, length: f64) {
    let level = within(level);
    if length >= 1.0 {
        glided.glide_piece(level, length);
    } else {
        glided.set(level);
    }
}

// the macros of a piece set going from where they are, there in `length` samples (start); those that were (bit k:
// macro k)
fn take_piece(levels: &mut [Glided; MACROS], entry: &Entry, length: f64) -> u8 {
    let mut taken = 0;
    for (k, (glided, &level)) in levels.iter_mut().zip(&entry.levels).enumerate() {
        if !level.is_nan() {
            start(glided, level, length);
            taken |= 1 << k;
        }
    }
    taken
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glided::glide_length;

    #[test]
    fn a_level_glides_there_in_10_ms_a_nan_leaves_it_one_out_of_range_is_within_0_1() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        assert_eq!(macros.set(&[0.5, f64::NAN, 2.0, -1.0], false, length), 0b1101);
        macros.render(0.0, 128, length);
        assert!(!macros.levels[0].constant);
        assert_eq!(macros.level(0, 0), 0.0);
        assert_eq!(macros.level(0, 96), (0.5 * 96.0 / 480.0) as f32 as f64);
        // (NaN: as it was, 0; 2 is 1, -1 is 0)
        assert!(macros.levels[1].constant && macros.level(1, 5) == 0.0);
        assert_eq!(macros.level(2, 96), (96.0 / 480.0) as f32 as f64);
        assert!(macros.levels[3].constant);
        for block in 1..4 {
            macros.render(block as f64 * 128.0, 128, length);
        }
        assert_eq!(macros.level(0, 127), 0.5);
        // (once a block: the same frame again renders nothing)
        macros.render(384.0, 128, length);
        assert!(!macros.levels[0].constant);
        macros.render(512.0, 128, length);
        assert!(macros.levels[0].constant && !macros.levels[0].gliding());
        assert_eq!(macros.level(0, 64), 0.5);
        assert_eq!(macros.level(2, 64), 1.0);
        assert_eq!(macros.set(&[f64::NAN; MACROS], false, length), 0);
    }

    #[test]
    fn levels_that_stand_still_render_nothing_a_new_one_glides_from_where_they_are() {
        let length = glide_length(48000.0);
        let nan = f64::NAN;
        let mut macros = Macros::default();
        assert!(macros.still);
        macros.set(&[0.5, nan, nan, nan], false, length);
        assert!(!macros.still);
        // (480 samples: over in the 4th block, one value from the 5th, a block that renders nothing after it)
        for block in 0..6 {
            macros.render(block as f64 * 128.0, 128, length);
        }
        assert!(macros.still && macros.rendered(640.0));
        assert_eq!(macros.level(0, 0), 0.5);
        assert_eq!(macros.level_at(0, 700.0), 0.5);
        // a level set again glides from where it is, from the next block
        macros.set(&[0.25, nan, nan, nan], false, length);
        macros.render(768.0, 128, length);
        assert!(!macros.still && !macros.levels[0].constant);
        assert_eq!(macros.level(0, 0), 0.5);
        assert_eq!(
            macros.level(0, 96),
            (0.5 + (0.25 - 0.5) / length * 96.0) as f32 as f64
        );
        // one set at once in a glide: one value from the next block
        macros.set(&[0.75, nan, nan, nan], true, length);
        macros.render(896.0, 128, length);
        assert!(macros.still && macros.levels[0].constant);
        assert_eq!(macros.level(0, 5), 0.75);
    }

    #[test]
    fn a_level_sent_instantly_is_there_at_once() {
        let length = glide_length(44100.0);
        let mut macros = Macros::default();
        macros.set(&[0.25, 0.75, f64::NAN, 1.0], true, length);
        macros.render(0.0, 128, length);
        assert!(macros.levels.iter().all(|glided| glided.constant));
        assert_eq!(
            core::array::from_fn::<f64, MACROS, _>(|k| macros.level(k, 0)),
            [0.25, 0.75, 0.0, 1.0]
        );
    }

    // the level of macro `k` at every sample of `frames` as the routes read it in f32 (a block of one value has it in
    // a double), rendered in blocks of `sizes` (one after the other, again and again); `tell` before each block
    fn levels_of_blocks(
        macros: &mut Macros,
        frames: usize,
        sizes: &[usize],
        k: usize,
        mut tell: impl FnMut(&mut Macros, usize),
    ) -> Vec<f32> {
        let length = glide_length(48000.0);
        let mut out = Vec::new();
        let mut frame = 0;
        let mut size = sizes.iter().cycle();
        while frame < frames {
            let n = (*size.next().unwrap()).min(frames - frame);
            tell(macros, frame);
            macros.render(frame as f64, n, length);
            out.extend((0..n).map(|i| macros.level(k, i) as f32));
            frame += n;
        }
        out
    }

    const NAN: f64 = f64::NAN;

    #[test]
    fn a_piece_goes_linearly_from_its_frame_and_is_at_its_level_at_its_until_inside_a_block_too() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        // from 0 at frame 200 to 0.5 at frame 300, then to 0.25 at 340 (both inside the second block), held after
        assert_eq!(macros.push(200.0, 300.0, &[0.5, NAN, NAN, NAN], false, length), 0);
        macros.push(300.0, 340.0, &[0.25, NAN, NAN, NAN], false, length);
        let values = levels_of_blocks(&mut macros, 1024, &[128], 0, |_, _| {});
        assert!(values[..=200].iter().all(|value| *value == 0.0));
        assert_eq!(values[201], (0.5 / 100.0) as f32);
        assert_eq!(values[250], 0.25);
        assert_eq!(values[300], 0.5);
        assert_eq!(values[320], (0.5 + (0.25 - 0.5) / 40.0 * 20.0) as f32);
        assert!(values[340..].iter().all(|value| *value == 0.25));
        assert_eq!(macros.waiting(), 0);
        // (the block it starts in moves, the one after the last piece is one value again)
        assert!(macros.still && macros.levels[0].constant);
    }

    #[test]
    fn a_step_is_at_its_level_at_its_frame_the_sample_a_note_starts_at() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        macros.set(&[0.2, NAN, NAN, NAN], true, length);
        // 2.5 ms before frame 1000, there at 1000
        macros.push(880.0, 1000.0, &[0.9, NAN, NAN, NAN], false, length);
        // (a piece inside a block: its macro taken in that block alone)
        let mut taken = Vec::new();
        let mut probe = Macros::default();
        probe.push(880.0, 1000.0, &[NAN, NAN, 0.9, NAN], false, length);
        for block in 0..10 {
            taken.push(probe.render(block as f64 * 128.0, 128, length));
        }
        assert_eq!(taken, [0, 0, 0, 0, 0, 0, 0b100, 0, 0, 0]);
        let values = levels_of_blocks(&mut macros, 1280, &[128], 0, |_, _| {});
        assert!(values[..=880].iter().all(|value| *value == 0.2));
        assert!(values[881] > 0.2 && values[999] < 0.9);
        assert_eq!(values[940], 0.55);
        assert!(values[1000..].iter().all(|value| *value == 0.9));
    }

    #[test]
    fn the_levels_of_pieces_are_the_same_however_the_blocks_are_cut() {
        // pieces of two macros, one after the other and with a gap, inside blocks and on their edges
        let run = |sizes: &[usize], k: usize| {
            let mut macros = Macros::default();
            let length = glide_length(48000.0);
            for (at, until, level) in [
                (37.0, 400.0, 0.7),
                (400.0, 401.0, 0.1),
                (512.0, 2000.0, 0.95),
                (2000.0, 3333.0, 0.3),
            ] {
                macros.push(at, until, &[level, NAN, NAN, NAN], false, length);
                macros.push(
                    at + 64.0,
                    until + 64.0,
                    &[NAN, 1.0 - level, NAN, NAN],
                    false,
                    length,
                );
            }
            levels_of_blocks(&mut macros, 4096, sizes, k, |_, _| {})
        };
        for k in 0..2 {
            let blocks = run(&[128], k);
            assert_eq!(blocks, run(&[64], k), "{k}");
            assert_eq!(blocks, run(&[37, 91, 128, 5], k), "{k}");
            assert_eq!(blocks, run(&[1], k), "{k}");
        }
    }

    #[test]
    fn pieces_one_after_the_other_along_a_line_are_the_line() {
        let length = glide_length(48000.0);
        let line = |frame: f64| 0.1 + 0.8 * (frame - 100.0) / 4000.0;
        let run = |cuts: &[f64]| {
            let mut macros = Macros::default();
            macros.set(&[0.1, NAN, NAN, NAN], true, length);
            for pair in cuts.windows(2) {
                macros.push(pair[0], pair[1], &[line(pair[1]), NAN, NAN, NAN], false, length);
            }
            levels_of_blocks(&mut macros, 4352, &[128], 0, |_, _| {})
        };
        let whole = run(&[100.0, 4100.0]);
        let pieces = run(&[100.0, 1000.0, 1777.0, 3000.0, 4100.0]);
        for (frame, (&one, &cut)) in whole.iter().zip(&pieces).enumerate() {
            // (an ulp of f32 at most: the start and the step of a piece are of doubles, rounded once each)
            let ulp = f32::EPSILON * one.abs();
            assert!((one - cut).abs() <= ulp, "{frame}: {one} {cut}");
            let on = line(frame as f64).clamp(0.1, 0.9) as f32;
            assert!((one - on).abs() <= ulp, "{frame}: {one} {on}");
        }
    }

    #[test]
    fn a_level_of_now_takes_its_macro_over_at_the_next_block_and_forgets_only_its_pieces() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        // the pieces of MACRO 1 and 2 sent ahead, then a level of MACRO 1 of now (a hand) at the block of 256
        for (at, level) in [(300.0, 1.0), (600.0, 0.0), (900.0, 1.0)] {
            macros.push(at, at + 300.0, &[level, level, NAN, NAN], false, length);
        }
        let mut one = Vec::new();
        let two = levels_of_blocks(&mut macros, 2048, &[128], 1, |macros, frame| {
            if frame == 256 {
                macros.push(0.0, NAN, &[0.25, NAN, NAN, NAN], false, length);
            }
            if frame >= 128 {
                one.push(macros.level(0, 0));
            }
        });
        // (MACRO 1 from the block of 256, gliding there in 10 ms: its pieces are no more)
        assert!(macros.levels[0].constant);
        assert_eq!(macros.level(0, 0), 0.25);
        assert!(one.iter().all(|level| *level <= 0.25), "{one:?}");
        // MACRO 2 plays its pieces as they were sent
        assert_eq!(two[600], 1.0);
        assert_eq!(two[900], 0.0);
        assert_eq!(two[1200], 1.0);
    }

    #[test]
    fn a_level_of_now_waits_for_no_piece_and_a_piece_moves_no_frame_of_the_levels() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        // a piece far ahead, then a level of now of another macro: taken at the next block
        macros.push(100_000.0, 100_100.0, &[1.0, NAN, NAN, NAN], false, length);
        macros.push(0.0, NAN, &[NAN, 0.5, NAN, NAN], false, length);
        // (MACRO 2 alone taken)
        assert_eq!(macros.render(0.0, 128, length), 0b10);
        assert!(macros.levels[1].gliding());
        // a level with a frame still holds back one of now after it
        macros.push(1000.0, NAN, &[NAN, NAN, 0.5, NAN], false, length);
        macros.push(0.0, NAN, &[NAN, NAN, NAN, 0.5], false, length);
        macros.render(128.0, 128, length);
        assert!(!macros.levels[3].gliding());
        for block in 2..9 {
            macros.render(block as f64 * 128.0, 128, length);
        }
        assert!(macros.levels[2].gliding() && macros.levels[3].gliding());
    }

    #[test]
    fn a_piece_is_new_from_its_frame_one_that_started_before_it_plays_until_it_starts() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        // 0 to 1 over 1000..2000 and 1 to 0 over 2000..3000, sent again from 1500 on (a locate): to 0.5 at 1600
        macros.push(1000.0, 2000.0, &[1.0, NAN, NAN, NAN], false, length);
        macros.push(2000.0, 3000.0, &[0.0, NAN, NAN, NAN], false, length);
        macros.push(1500.0, 1600.0, &[0.5, NAN, NAN, NAN], false, length);
        assert_eq!(macros.waiting(), 2);
        let values = levels_of_blocks(&mut macros, 4096, &[128], 0, |_, _| {});
        assert_eq!(values[1250], 0.25);
        assert_eq!(values[1500], 0.5);
        assert_eq!(values[1550], 0.5);
        assert!(values[1600..].iter().all(|value| *value == 0.5));
    }

    #[test]
    fn a_piece_that_comes_late_goes_on_from_the_next_block_to_its_until() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        macros.render(0.0, 128, length);
        // due at 50, taken at the block of 128: from 0 there to 1 at 228; one over before the block: there at once
        macros.push(50.0, 228.0, &[1.0, NAN, NAN, NAN], false, length);
        macros.push(10.0, 100.0, &[NAN, 0.5, NAN, NAN], false, length);
        // (both taken: MACRO 1 and 2, none of the others)
        assert_eq!(macros.render(128.0, 128, length), 0b11);
        assert_eq!(macros.level(0, 0), 0.0);
        assert_eq!(macros.level(0, 50), 0.5);
        assert_eq!(macros.level(0, 100), 1.0);
        assert_eq!(macros.level(1, 0), 0.5);
    }

    #[test]
    fn past_the_room_of_the_queue_the_first_entry_is_taken_at_once_and_instantly_forgets_all() {
        let length = glide_length(48000.0);
        let mut macros = Macros::default();
        for k in 0..QUEUE {
            assert_eq!(
                macros.push(
                    10_000.0 + k as f64,
                    10_001.0 + k as f64,
                    &[0.5, NAN, NAN, NAN],
                    false,
                    length
                ),
                0
            );
        }
        assert_eq!(macros.waiting(), QUEUE);
        assert_eq!(
            macros.push(20_000.0, 20_001.0, &[1.0, NAN, NAN, NAN], false, length),
            0b1
        );
        assert_eq!(macros.waiting(), QUEUE);
        assert!(macros.levels[0].gliding());
        assert_eq!(macros.push(0.0, NAN, &[NAN, 0.75, NAN, NAN], true, length), 0b10);
        assert_eq!(macros.waiting(), 0);
        macros.render(0.0, 128, length);
        assert_eq!(macros.level(1, 0), 0.75);
    }
}
