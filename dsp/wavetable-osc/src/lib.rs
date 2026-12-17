//! The wavetable oscillator (from the TS core it replaced, with its modulation, filter and envelopes; the goldens
//! hold its sound, the loops of its tables run in fixed point and f32 lanes: voice.rs): the store of the tables in the linear memory of
//! the core, the voices of a scope and what they share. The C ABI: handles of stores, shareds and voices; the
//! options of a voice, its routes and the layout of a table come through osc_command (a Float64Array of the
//! wrapper, wavetable-osc-wasm.ts), the params and the outputs of a block through osc_io. The voices of a node play
//! in a scope (scope.rs): their params as AudioParams would give them (timeline.rs), the events of the main thread
//! and the options of a new voice through osc_command too, the sum of their outputs at osc_scope_output. A voice is
//! made of modules: its sources (source.rs: the oscillators, the noise, the sub) into its bus, its filter, its envelopes and
//! LFOs; the knobs the routes move are those of the modules of targets.rs

#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;

use wasm_rt as _;

// (the envelopes, the LFOs and the glides are of dsp-core: the chain runs them for the knobs of the effects)
pub use dsp_core::{envelope, glided, lfo, macros, sources};

pub mod filter;
pub mod modulation;
pub mod noise;
pub mod note;
pub mod scope;
pub mod shared;
pub mod source;
pub mod store;
pub mod sub;
pub mod targets;
pub mod timeline;
pub mod velocity;
pub mod voice;
pub mod warp;

use alloc::{boxed::Box, vec::Vec};
use envelope::EnvelopeParams;
use filter::{FilterOptions, Kind};
use modulation::VoiceRoute;
use noise::{NoiseKnobs, NoiseOptions};
use note::VoiceNote;
use scope::Scope;
use shared::{Shared, IO_ROWS, LFO_STATE, PARAMS};
use store::Store;
use sub::SubOptions;
use velocity::VoiceVelocity;
use voice::{OscOptions, Params, UnisonShape, Voice, VoiceOptions, MAX_UNISON};

const COMMAND_SIZE: usize = 4096;
static mut COMMAND: [f64; COMMAND_SIZE] = [0.0; COMMAND_SIZE];

fn command() -> &'static mut [f64; COMMAND_SIZE] {
    // SAFETY: one thread (the audio thread of the scope); the wrapper writes it right before the call reading it,
    // a call reads or writes it and returns
    unsafe { &mut *core::ptr::addr_of_mut!(COMMAND) }
}

/// the buffer of the options, the routes, the layouts and the answers
#[no_mangle]
pub extern "C" fn osc_command() -> *mut f64 {
    core::ptr::addr_of_mut!(COMMAND) as *mut f64
}

/// the modules of the knobs the routes move (targets.rs) into the command buffer: their count, then the instances and
/// the knobs of each in the order of their ids; the count of the ids
#[no_mangle]
pub extern "C" fn osc_targets() -> usize {
    let command = command();
    command[0] = targets::MODULES.len() as f64;
    for (m, (instances, knobs)) in targets::MODULES.iter().enumerate() {
        command[1 + 2 * m] = *instances as f64;
        command[2 + 2 * m] = *knobs as f64;
    }
    targets::TARGETS
}

// reads the command buffer in order
struct Reader<'a> {
    values: &'a [f64],
    at: usize,
}

impl Reader<'_> {
    fn next(&mut self) -> f64 {
        let value = self.values[self.at];
        self.at += 1;
        value
    }
}

// the routes: their count, then source, param, amount, min, max, scale, bipolar of each
fn read_routes(reader: &mut Reader) -> Vec<VoiceRoute> {
    let count = reader.next() as usize;
    (0..count)
        .map(|_| VoiceRoute {
            source: reader.next(),
            param: reader.next() as usize,
            amount: reader.next(),
            min: reader.next(),
            max: reader.next(),
            scale: reader.next() as u32,
            bipolar: reader.next() != 0.0,
        })
        .collect()
}

// the filter: on, type, cutoff, resonance, gain, drive, variation
fn read_filter(reader: &mut Reader) -> Option<FilterOptions> {
    let on = reader.next() != 0.0;
    let kind = Kind::from_index(reader.next() as u32);
    let (cutoff, resonance, gain) = (reader.next(), reader.next(), reader.next());
    let (drive, variation) = (reader.next(), reader.next());
    on.then_some(FilterOptions {
        kind,
        cutoff,
        resonance,
        gain,
        drive,
        variation,
    })
}

// the velocity: the level of VELO, the amp
fn read_velocity(reader: &mut Reader) -> VoiceVelocity {
    VoiceVelocity {
        level: reader.next(),
        amp: reader.next(),
    }
}

// the NOTE of a note: x, its level, a glide of x from (NaN: none), its seconds
fn read_note(reader: &mut Reader) -> VoiceNote {
    VoiceNote {
        x: reader.next(),
        level: reader.next(),
        from: reader.next(),
        seconds: reader.next(),
    }
}

// the knobs of the noise: level, pan, cents
fn read_noise_knobs(reader: &mut Reader) -> NoiseKnobs {
    NoiseKnobs {
        level: reader.next(),
        pan: reader.next(),
        cents: reader.next(),
    }
}

// the noise of a note: present, sample, loop, keytrack, start, rand, its random share, then its knobs
fn read_noise(reader: &mut Reader) -> Option<NoiseOptions> {
    let present = reader.next() != 0.0;
    let sample = reader.next() as u32;
    let looped = reader.next() != 0.0;
    let keytrack = reader.next() != 0.0;
    let (start, rand, draw) = (reader.next(), reader.next(), reader.next());
    let NoiseKnobs { level, pan, cents } = read_noise_knobs(reader);
    present.then_some(NoiseOptions {
        sample,
        looped,
        keytrack,
        start,
        rand,
        draw,
        level,
        pan,
        cents,
    })
}

// the sub of a note: present, the sine of the store (else its table), table, cents, phase, contiguous, level, pan
fn read_sub(reader: &mut Reader) -> Option<SubOptions> {
    let present = reader.next() != 0.0;
    let sine = reader.next() != 0.0;
    let table = reader.next() as u32;
    let (cents, phase) = (reader.next(), reader.next());
    let contiguous = reader.next() != 0.0;
    let (level, pan) = (reader.next(), reader.next());
    present.then_some(SubOptions {
        table: (!sine).then_some(table),
        cents,
        phase,
        contiguous,
        level,
        pan,
    })
}

// an oscillator of a note: present, table, unison, phase, phaseRand and its 8 random shares, its UnisonShape (width,
// stack, detune, position spread and the 8 random shares of a random detune), its warp (mode, knob), its pan
fn read_osc(reader: &mut Reader) -> Option<OscOptions> {
    let present = reader.next() != 0.0;
    let table = reader.next() as u32;
    let unison = reader.next();
    let phase = reader.next();
    let phase_rand = reader.next();
    let random: [f64; MAX_UNISON] = core::array::from_fn(|_| reader.next());
    let shape = UnisonShape {
        width: reader.next(),
        stack: reader.next() as u32,
        detune: reader.next() as u32,
        position_spread: reader.next(),
        detune_random: core::array::from_fn(|_| reader.next()),
    };
    let (warp_mode, warp) = (reader.next() as u32, reader.next());
    let pan = reader.next();
    present.then_some(OscOptions {
        table,
        unison,
        phase,
        phase_rand,
        random,
        shape,
        warp_mode,
        warp,
        pan,
    })
}

// (one copy for osc_voice_new and osc_scope_on)
#[inline(never)]
// VoiceOptions: start, envStart, phrase, the seed of its LFOs; its sources in the order of their slots, each a block with whether it is on
// first (read_osc × 2, read_noise, read_sub; a new source after them); the envelopes (count, then 8 each: the stages and the
// curves), the velocity (VELO, amp), the filter, the routes
fn read_voice_options(reader: &mut Reader) -> VoiceOptions {
    let start = reader.next();
    let env_start = reader.next();
    let phrase = reader.next();
    let seed = reader.next() as u32;
    let osc = core::array::from_fn(|_| read_osc(reader));
    let noise = read_noise(reader);
    let sub = read_sub(reader);
    let count = reader.next() as usize;
    let envelopes = (0..count)
        .map(|_| EnvelopeParams {
            attack: reader.next(),
            hold: reader.next(),
            decay: reader.next(),
            sustain: reader.next(),
            release: reader.next(),
            curves: [reader.next(), reader.next(), reader.next()],
        })
        .collect();
    let velocity = read_velocity(reader);
    let note = read_note(reader);
    let filter = read_filter(reader);
    let routes = read_routes(reader);
    VoiceOptions {
        osc,
        noise,
        sub,
        start,
        envelopes,
        env_start,
        phrase,
        seed,
        routes,
        filter,
        velocity,
        note,
    }
}

/// the scope of the voices of a node at `sample_rate`, the range of each param in the command buffer (min, max)
#[no_mangle]
pub extern "C" fn osc_scope_new(sample_rate: f64) -> *mut Scope {
    let command = command();
    let ranges = core::array::from_fn(|k| (command[2 * k] as f32, command[2 * k + 1] as f32));
    Box::into_raw(Box::new(Scope::new(sample_rate, ranges)))
}

/// every voice of the scope ends (gives its versions and mixes back), the scope is freed
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_free(scope: *mut Scope, store: *mut Store, shared: *mut Shared) {
    let mut scope = Box::from_raw(scope);
    scope.end(&mut *store, &mut *shared);
}

// the bits of `flags` of osc_scope_on: the voice tells its start on time too (mono, traced); it lives on
// RELEASE_LEAD after its release (mono: a note the main thread sends before the end of the release takes it over)
const SCOPE_ON_REPORT: i32 = 1;
const SCOPE_ON_LINGER: i32 = 2;

/// a voice `id` of a note, its options in the command buffer followed by the values of its params at the note on;
/// `flags`: SCOPE_ON_REPORT, SCOPE_ON_LINGER
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_on(
    scope: *mut Scope,
    store: *mut Store,
    shared: *mut Shared,
    id: f64,
    flags: i32,
) {
    let mut reader = Reader {
        values: command(),
        at: 0,
    };
    let options = read_voice_options(&mut reader);
    let values = core::array::from_fn(|_| reader.next());
    let (report, linger) = (flags & SCOPE_ON_REPORT != 0, flags & SCOPE_ON_LINGER != 0);
    (*scope).on(id, options, values, report, linger, &mut *store, &mut *shared);
}

/// `count` automation events in the command buffer, in order: kind, voice, param, value, time, time constant each
/// (a voice an event finds no memory for ends)
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_events(
    scope: *mut Scope,
    store: *mut Store,
    shared: *mut Shared,
    count: usize,
) {
    let command = command();
    for event in command.chunks_exact(6).take(count) {
        (*scope).event(
            event[0] as u32,
            event[1],
            event[2] as usize,
            event[3],
            event[4],
            event[5],
            &mut *store,
            &mut *shared,
        );
    }
}

/// the routes of voice `id` changed (in the command buffer)
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_routes(scope: *mut Scope, id: f64) {
    let routes = read_routes(&mut Reader {
        values: command(),
        at: 0,
    });
    (*scope).set_routes(id, &routes);
}

/// the knobs of the filter of voice `id` changed (in the command buffer: on, type, cutoff, resonance, gain, drive,
/// variation)
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_filter(scope: *mut Scope, id: f64) {
    let filter = read_filter(&mut Reader {
        values: command(),
        at: 0,
    });
    (*scope).set_filter(id, filter);
}

/// new knobs of `module` (targets.rs) for voice `id`, `count` values in the command buffer (the noise, the sub: level,
/// pan, cents; the warp: the mode and the knob of each oscillator; the pan of each oscillator); a voice that doesn't
/// play the module takes nothing
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_knobs(scope: *mut Scope, id: f64, module: usize, count: usize) {
    (*scope).set_knobs(id, module, &command()[..count.min(COMMAND_SIZE)]);
}

/// the pitch bend of every voice of the node, cents on top of the detune of each oscillator: it glides there in
/// 10 ms, `instantly` (not 0) it is there
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_bend(scope: *mut Scope, cents: f64, instantly: u32) {
    (*scope).set_bend(cents, instantly != 0);
}

/// a note took voice `id` over (mono): its velocity glides to the one in the command buffer (VELO, amp) from the
/// time after it (seconds of the context; 0: now)
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_velocity(scope: *mut Scope, id: f64) {
    let mut reader = Reader {
        values: command(),
        at: 0,
    };
    let velocity = read_velocity(&mut reader);
    let time = reader.next();
    (*scope).set_velocity(id, velocity, time);
}

/// a note took voice `id` over: its NOTE goes to the one in the command buffer (x, level, glide from, seconds) from
/// the time after it (seconds of the context; 0: now)
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_note(scope: *mut Scope, id: f64) {
    let mut reader = Reader {
        values: command(),
        at: 0,
    };
    let note = read_note(&mut reader);
    let time = reader.next();
    (*scope).set_note(id, note, time);
}

/// the params of voice `id` given directly from now on, for blocks of `frames`: their lengths (1: one value), then
/// param k from PARAMS + k · frames; null: no such voice
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_direct(scope: *mut Scope, id: f64, frames: usize) -> *mut f32 {
    match (*scope).direct(id, frames) {
        Some(params) => params.as_mut_ptr(),
        None => core::ptr::null_mut(),
    }
}

/// a block of `frames` at `frame`: every voice in the order they were created, their sum at osc_scope_output
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_process(
    scope: *mut Scope,
    store: *mut Store,
    shared: *mut Shared,
    frame: f64,
    frames: usize,
) {
    (*scope).process(frame, frames, &mut *store, &mut *shared);
}

/// the voices of the block after the one that failed
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_resume(scope: *mut Scope, store: *mut Store, shared: *mut Shared) {
    (*scope).resume(&mut *store, &mut *shared);
}

/// osc_scope_process or osc_scope_resume trapped: the voice rendering then ends; 0: the trap was not in a voice
///
/// # Safety
/// `scope`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_fail(scope: *mut Scope, store: *mut Store, shared: *mut Shared) -> i32 {
    (*scope).fail(&mut *store, &mut *shared) as i32
}

/// the sum of the block: left at 0, right at `frames`
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_output(scope: *mut Scope) -> *mut f32 {
    (*scope).sum.as_mut_ptr()
}

/// the starts and the ends since the last call into the command buffer: the count of the starts, then id, the
/// frame it started at and the one it was scheduled at of each, the count of the ends, then their ids; 0: none
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_reports(scope: *mut Scope) -> usize {
    let scope = &mut *scope;
    let count = scope.started.len() + scope.ended.len();
    if count == 0 {
        return 0;
    }
    let command = command();
    // (more than the buffer holds would be thousands of voices in a block)
    let started = scope.started.len().min((COMMAND_SIZE - 2) / 4);
    command[0] = started as f64;
    let mut at = 1;
    for report in scope.started.iter().take(started) {
        command[at..at + 3].copy_from_slice(report);
        at += 3;
    }
    let ended = scope.ended.len().min(COMMAND_SIZE - at - 1);
    command[at] = ended as f64;
    command[at + 1..at + 1 + ended].copy_from_slice(&scope.ended[..ended]);
    scope.started.clear();
    scope.ended.clear();
    count
}

/// the outputs of the voices of every block apart from now on (on) or no more
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_tap(scope: *mut Scope, on: i32) {
    (*scope).set_tap(on != 0);
}

/// the ids of the voices of the last block in the command buffer, their count; their outputs (left, then right of
/// each) at osc_scope_tap_data
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_taps(scope: *mut Scope) -> usize {
    let scope = &*scope;
    let count = scope.tapped.len().min(COMMAND_SIZE);
    command()[..count].copy_from_slice(&scope.tapped[..count]);
    count
}

/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_tap_data(scope: *mut Scope) -> *mut f32 {
    (*scope).taps.as_mut_ptr()
}

/// voice `id` traps as it finishes its blocks from now on (the specs: only the perf build has it)
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[cfg(feature = "perf")]
#[no_mangle]
pub unsafe extern "C" fn osc_scope_trap(scope: *mut Scope, id: f64) {
    (*scope).set_trap(id);
}

/// the design of the model type `index` (filter_model::MODEL_TYPES) at its knobs (cutoff in Hz, resonance and
/// variation 0..1) and the sample rate into the command buffer: the count of its state variable filters, g, k and
/// the mix of each of two (0 past the count), 1 with a one-pole (else 0), its g and mix, the droop, FAT; 0: no such
/// type (the specs hold the design of the chart, libs/math/src/filter/model.ts, to it bit for bit: only the perf
/// build has it)
#[cfg(feature = "perf")]
#[no_mangle]
pub extern "C" fn osc_model_design(
    index: u32,
    cutoff: f64,
    resonance: f64,
    variation: f64,
    sample_rate: f64,
) -> u32 {
    use dsp_core::filter_model::{model_design, ModelType};
    let Some(ty) = ModelType::from_index(index) else {
        return 0;
    };
    let design = model_design(ty, cutoff, resonance, variation, sample_rate);
    let command = command();
    command[0] = design.svfs as f64;
    for (s, svf) in design.svf.iter().enumerate() {
        command[1 + 5 * s..6 + 5 * s].copy_from_slice(&[svf.g, svf.k, svf.mix[0], svf.mix[1], svf.mix[2]]);
    }
    let pole = design.pole.unwrap_or_default();
    command[11..17].copy_from_slice(&[
        f64::from(u8::from(design.pole.is_some())),
        pole.g,
        pole.mix[0],
        pole.mix[1],
        design.droop,
        design.fat,
    ]);
    1
}

/// the level at `x` of the curve of NOTE of the `count` points (x, level, k) of the command buffer (note.rs; NaN: not
/// such points). The perf build: the specs hold `noteCurveLevel` of the app to it bit for bit
#[cfg(feature = "perf")]
#[no_mangle]
pub extern "C" fn osc_note_curve_level(count: usize, x: f64) -> f64 {
    let mut curve = note::NoteCurve::default();
    let count = count.min(note::NOTE_POINTS + 1);
    if curve.set(&command()[..count * note::POINT]) {
        curve.level(x)
    } else {
        f64::NAN
    }
}

/// the warp of `mode` at `knob` (warp.rs) on the `count` phases (0.32) of the command buffer, in place (a mode that
/// maps none or a neutral knob: as they are; PD maps them by the other oscillator, none here), then its param (PD: its
/// depth), the levels it moves a pitch up by and the seconds of the one-pole of its knob (0: none, Sync; PD of its
/// depth) (the perf build: the chart of the app holds its map to it bit for bit)
#[cfg(feature = "perf")]
#[no_mangle]
pub extern "C" fn osc_warp(mode: u32, knob: f64, count: usize) {
    let count = count.min(COMMAND_SIZE - 3);
    let param = warp::param(mode, knob);
    let command = command();
    if !warp::neutral(mode, param) {
        for phase in command[..count].iter_mut() {
            *phase = warp::warp_sample(mode, param as f32, *phase as u32) as f64;
        }
    }
    command[count] = param;
    command[count + 1] = warp::wrap_levels(mode, param);
    command[count + 2] = if mode == warp::PD_OSC {
        warp::PD_SMOOTHING
    } else if warp::smoothed(mode) {
        warp::SMOOTHING
    } else {
        0.0
    };
}

/// the voices of the scope and the events their timelines hold, into the command buffer
///
/// # Safety
/// `scope` comes from osc_scope_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_scope_stats(scope: *mut Scope) {
    let scope = &*scope;
    command()[..2].copy_from_slice(&[scope.voices() as f64, scope.events() as f64]);
}

#[no_mangle]
pub extern "C" fn osc_store_new() -> *mut Store {
    Box::into_raw(Box::default())
}

/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_free(store: *mut Store) {
    drop(Box::from_raw(store));
}

#[no_mangle]
pub extern "C" fn osc_shared_new() -> *mut Shared {
    Box::into_raw(Box::default())
}

/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_free(shared: *mut Shared) {
    drop(Box::from_raw(shared));
}

/// a slot for a version of `table` of `length` samples, its layout in the command buffer (harmonics, lengths,
/// offsets: `levels` each), a sample of the noise at `rate` (0: a table); -1: refused (no memory for it)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_begin(
    store: *mut Store,
    table: u32,
    version: f64,
    frames: i32,
    levels: usize,
    length: usize,
    rate: f64,
) -> i32 {
    let command = command();
    let layout: [Vec<i32>; 3] = core::array::from_fn(|k| {
        command[k * levels..(k + 1) * levels]
            .iter()
            .map(|v| *v as i32)
            .collect()
    });
    match (*store).begin(table, version, frames, layout, length, rate) {
        Some(slot) => slot as i32,
        None => -1,
    }
}

/// the room of a chunk of `len` samples from sample `at` of a slot (the wrapper copies it there); null: not the
/// next chunk of the slot, or past the length of its version
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_chunk(store: *mut Store, slot: u32, at: usize, len: usize) -> *mut f32 {
    match (*store).chunk(slot, at, len) {
        Some(data) => data.as_mut_ptr(),
        None => core::ptr::null_mut(),
    }
}

/// the version of a slot is complete; 0: refused (a chunk is missing or no memory for it, the slot is aborted)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_commit(store: *mut Store, slot: u32) -> i32 {
    (*store).commit(slot) as i32
}

/// a slot that will not be committed gives its buffer back; -1: every slot (a new worker)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_abort(store: *mut Store, slot: i32) {
    if slot < 0 {
        (*store).abort_all();
    } else {
        (*store).abort(slot as u32);
    }
}

/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_remove(store: *mut Store, table: u32) {
    (*store).remove(table);
}

/// the latest version of a table, -1: none
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_latest(store: *mut Store, table: u32) -> i32 {
    match (*store).latest(table) {
        Some(store::EntryRef::Id(id)) => id as i32,
        _ => -1,
    }
}

/// a holder more of a version (a voice plays it)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed, `entry` is held
#[no_mangle]
pub unsafe extern "C" fn osc_store_acquire(store: *mut Store, entry: u32) {
    (*store).acquire(store::EntryRef::Id(entry));
}

/// # Safety
/// `store` comes from osc_store_new and was not freed, `entry` is held
#[no_mangle]
pub unsafe extern "C" fn osc_store_release(store: *mut Store, entry: u32) {
    (*store).release(store::EntryRef::Id(entry));
}

/// TableStoreStats into the command buffer: tables, versions, bytes
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_stats(store: *mut Store) {
    command()[..3].copy_from_slice(&(*store).stats());
}

/// the kernels of the noise `from` built go to `store`, unless it has its own (the prewarm's to the store of the
/// worklet)
///
/// # Safety
/// `store` and `from` come from osc_store_new, are not the same and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_take_kernels(store: *mut Store, from: *mut Store) {
    (*store).take_kernels(&mut *from);
}

/// the store keeps the versions it frees (table, version) until osc_store_freed reads them (the specs)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_track_freed(store: *mut Store, on: bool) {
    (*store).track_freed = on;
}

/// the versions freed since the last call into the command buffer (table, version each): their count
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_freed(store: *mut Store) -> usize {
    let freed = core::mem::take(&mut (*store).freed);
    let command = command();
    let count = freed.len().min(COMMAND_SIZE / 2);
    for (i, (table, version)) in freed.iter().take(count).enumerate() {
        command[2 * i] = *table as f64;
        command[2 * i + 1] = *version;
    }
    count
}

/// where the store counts the bytes of the versions it freed (an f64 the wrapper reads after a call that may free
/// one and sets back to 0: no call per block)
///
/// # Safety
/// `store` comes from osc_store_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_store_freed_bytes(store: *mut Store) -> *mut f64 {
    core::ptr::addr_of_mut!((*store).freed_bytes)
}

/// the levels of a new shape of LFO `lfo` in the command buffer (2049 within 0..1): the next state that has a
/// new shape for it takes them
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_lfo_table(shared: *mut Shared, lfo: usize) {
    (*shared).lfo_table(lfo, &command()[..lfo::TABLE + 1]);
}

/// the LFOs of the voices from `at` (seconds of the context) on, in the command buffer: LFO_STATE values of each
/// (mode, delay, rise, smooth, phase, the time, phase and period of the newest anchor of its clock, whether it has
/// a new shape); `instantly` (not 0): there at once, no glide and no crossfade (a node made again)
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_lfos(shared: *mut Shared, at: f64, instantly: u32) {
    (*shared).set_lfos(at, instantly != 0, &command()[..lfo::LFOS * LFO_STATE]);
}

/// the levels of the macros of the voices in the command buffer (`macros::MACROS` values within 0..1, one that is
/// not a number leaves its macro) from the first block that starts at frame `at` or after it (0: the next block);
/// `instantly` (not 0): there at once, no glide (a node made again)
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_macros(shared: *mut Shared, at: f64, instantly: u32) {
    (*shared).set_macros(at, instantly != 0, &command()[..macros::MACROS]);
}

/// a piece of the automation of the macros of the voices: from frame `at` (inside a block too) linearly to the
/// levels in the command buffer (as osc_shared_macros has them), there at frame `until`
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_macros_until(shared: *mut Shared, at: f64, until: f64) {
    (*shared).set_macros_until(at, until, &command()[..macros::MACROS]);
}

/// the curve of NOTE of the voices: `count` points (x, level, k) in the command buffer (not such points: the curve
/// as it was)
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_note_curve(shared: *mut Shared, count: usize) {
    let count = count.min(note::NOTE_POINTS + 1);
    (*shared).note_curve.set(&command()[..count * note::POINT]);
}

/// VoiceStats into the command buffer (the peak cost starts again)
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_shared_stats(shared: *mut Shared) {
    command()[..10].copy_from_slice(&(*shared).stats());
}

/// room for the params and the outputs of a block of `frames`: the params of the block (param k from
/// k · osc_io_stride, then the pitch bend: row PARAMS), their lengths at osc_io_lengths (1: one value), the
/// outputs at osc_io_output
///
/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_io(shared: *mut Shared, frames: usize) -> *mut f32 {
    let shared = &mut *shared;
    shared.reserve_io(frames);
    shared.params.as_mut_ptr()
}

/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_io_stride(shared: *mut Shared) -> usize {
    (*shared).io_frames()
}

/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_io_lengths(shared: *mut Shared) -> *mut f32 {
    (*shared).lengths.as_mut_ptr()
}

/// # Safety
/// `shared` comes from osc_shared_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_io_output(shared: *mut Shared) -> *mut f32 {
    (*shared).output.as_mut_ptr()
}

/// a voice of a note, its options in the command buffer
///
/// # Safety
/// `store` and `shared` come from osc_store_new and osc_shared_new and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_new(
    sample_rate: f64,
    store: *mut Store,
    shared: *mut Shared,
) -> *mut Voice {
    let options = read_voice_options(&mut Reader {
        values: command(),
        at: 0,
    });
    // boxed before it holds its versions and its phrase: a trap of an allocation pins nothing
    let mut voice = Box::new(Voice::new(sample_rate, options, &mut *shared));
    voice.attach(&mut *store, &mut *shared);
    Box::into_raw(voice)
}

/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_free(voice: *mut Voice) {
    drop(Box::from_raw(voice));
}

/// a block of `frames` at `frame` (the params in osc_io) into the outputs; 0 once the voice has ended
///
/// # Safety
/// `voice`, `store` and `shared` come from their constructors and were not freed, the io reserved for the block
#[no_mangle]
pub unsafe extern "C" fn osc_voice_process(
    voice: *mut Voice,
    store: *mut Store,
    shared: *mut Shared,
    frame: f64,
    frames: usize,
) -> i32 {
    let shared = &mut *shared;
    // (the macros of the block, once for the voices of the shared)
    shared.render_macros(frame, frames, (*voice).sample_rate());
    // the io out of the shared while the voice borrows it
    let buffer = core::mem::take(&mut shared.params);
    let mut output = core::mem::take(&mut shared.output);
    let stride = shared.io_frames();
    let lengths = shared.lengths;
    let row = |k: usize| {
        let length = if lengths[k] > 1.0 { frames } else { 1 };
        &buffer[k * stride..k * stride + length]
    };
    let params: Params = core::array::from_fn(row);
    let bend = row(IO_ROWS - 1);
    let (out_l, out_r) = output[..2 * frames].split_at_mut(frames);
    let playing = (*voice).process(frame, &params, bend, out_l, out_r, &mut *store, shared);
    shared.params = buffer;
    shared.output = output;
    playing as i32
}

/// the routes of a playing note changed (in the command buffer)
///
/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_set_routes(voice: *mut Voice) {
    let routes = read_routes(&mut Reader {
        values: command(),
        at: 0,
    });
    (*voice).set_routes(&routes);
}

/// the knobs of the filter changed (in the command buffer: on, type, cutoff, resonance, gain, drive, variation)
///
/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_set_filter(voice: *mut Voice) {
    let filter = read_filter(&mut Reader {
        values: command(),
        at: 0,
    });
    (*voice).set_filter(filter);
}

/// new knobs of `module` (targets.rs), `count` values in the command buffer (the noise, the sub: level, pan, cents; the
/// warp: the mode and the knob of each oscillator; the pan of each oscillator)
///
/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_set_knobs(voice: *mut Voice, module: usize, count: usize) {
    (*voice).set_knobs(module, &command()[..count.min(COMMAND_SIZE)]);
}

/// a note took the voice over (mono): its velocity glides to the one in the command buffer (VELO, amp) from the
/// time after it (seconds of the context; 0: now)
///
/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_set_velocity(voice: *mut Voice) {
    let mut reader = Reader {
        values: command(),
        at: 0,
    };
    let velocity = read_velocity(&mut reader);
    let time = reader.next();
    (*voice).set_velocity(velocity, time);
}

/// a note took the voice over: its NOTE goes to the one in the command buffer (x, level, glide from, seconds) from
/// the time after it (seconds of the context; 0: now)
///
/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_set_note(voice: *mut Voice) {
    let mut reader = Reader {
        values: command(),
        at: 0,
    };
    let note = read_note(&mut reader);
    let time = reader.next();
    (*voice).set_note(note, time);
}

/// ends the voice at once (its process threw): its versions and mixes are given back
///
/// # Safety
/// `voice`, `store` and `shared` come from their constructors and were not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_end(voice: *mut Voice, store: *mut Store, shared: *mut Shared) {
    (*voice).end(&mut *store, &mut *shared);
}

/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_ended(voice: *mut Voice) -> i32 {
    (*voice).ended as i32
}

/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_started_at(voice: *mut Voice) -> f64 {
    (*voice).started_at
}

/// # Safety
/// `voice` comes from osc_voice_new and was not freed
#[no_mangle]
pub unsafe extern "C" fn osc_voice_start_frame(voice: *mut Voice) -> f64 {
    (*voice).start_frame
}

#[cfg(test)]
mod tests;

// the number of params of a block (frequency, gate, 5 per oscillator)
const _: () = assert!(PARAMS == 12);
