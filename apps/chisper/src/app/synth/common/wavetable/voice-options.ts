import type { EnvelopeParams } from '../envelope/envelope-curve';
import type { WavetableLevels } from './wavetable-levels';
import type { VoiceParam } from './wavetable-osc-params';

// the options of a voice of the wavetable oscillator (its note on, an event to the engine node), the messages
// between the main thread, the store, the worker and the engine node, the routes and the filter of a voice: the
// API of its Rust core (dsp/wavetable-osc, wavetable-osc-wasm.ts), no signal processing here

// an oscillator of a voice, null in VoiceOptions.osc: off for the note
export interface VoiceOscOptions {
  // the table in the store, a voice plays its latest version
  table: string;
  // voices 1..8, detune 0 (spread at the start of the note) plays one, unless it carries PD of an oscillator of more
  // than one voice (each of its voices reads one of those)
  unison: number;
  // shares of a period: the start phase of every unison voice and the most of its random shift (1: any phase)
  phase: number;
  phaseRand: number;
  // how its unison voices sound, UNISON_SHAPE without it
  unisonShape?: UnisonShape;
  // its Warp (warp.rs of the core): the mode (an index of WARP_MODES of the presets, 0 Off) and the knob (0..1) at the
  // note on; a playing note follows them (a `knobs` event of the warp); none: Off
  warpMode?: number;
  warp?: number;
  // its pan (-1 left..1 right) at the note on: a balance of the channels of its unison (pan_gains of noise.rs); a
  // playing note follows it (a `knobs` event of oscPan, it glides 10 ms); none: the centre
  pan?: number;
}

// the stacks of a unison (12 (1x, 2x, 3x), 12+7 (1x, 2x, 3x), Center-12, Center-24; the measurements in
// dsp/measurements): voice j of n at d = j - floor(n/2) from the middle; the centre (the middle one of an
// odd count, the middle two of an even one) moves only by the centre stacks, a single voice too; the others by
// a = |d|: 12 (kx) up 12·(a mod (k + 1)), 12+7 (kx) up 7 at a mod 4 = 2 and 12 ((k - 1)x). A voice of an even
// count and its mirror move apart (d and -d - 1)
export const UNISON_STACKS = [
  'off',
  '12x1',
  '12x2',
  '12x3',
  '12+7x1',
  '12+7x2',
  '12+7x3',
  'center-12',
  'center-24',
] as const;
export type UnisonStack = (typeof UNISON_STACKS)[number];

// how the voices share the spread (dsp/measurements/unison.json): of x = 2j/(n - 1) - 1 from the lowest,
// x (linear), tan(x)/tan(1) (super: the inner voices closer), x·|x| (exp: closer still), sin(x·π/2) (inv: out to the
// edges), or at random shares of it, drawn again at every note on
export const UNISON_DETUNES = ['linear', 'super', 'exp', 'inv', 'random'] as const;
export type UnisonDetune = (typeof UNISON_DETUNES)[number];

// the unison of an oscillator (in the engine: no knobs, not in the presets yet; a type: an ObjectBS
// holds it). Its blend is a param of the oscillator (blend1, blend2: the Blend knob, the routes move it)
export type UnisonShape = {
  // the stereo of the side voices: 1 hard left and right in turn, 0 mono (equal power: as loud)
  width: number;
  stack: UnisonStack;
  detune: UnisonDetune;
  // the positions of the voices around the one of the oscillator, -1..1 (A Uni WT Pos of the Audio Unit of the
  // renders, -100..+100%): voice v (in the order of the detune, from the lowest; a stack moves no one) at the
  // position + its share × this, within the table: 0, -1/2, +1/4, -1/4, +1/8, -1/8, +1/16, -1/16
  // (SPREAD_OFFSETS of voice.rs, dsp/measurements/spread.json)
  positionSpread: number;
};

// the unison as it was before its shape: the same sound bit for bit
export const UNISON_SHAPE: UnisonShape = {
  width: 1,
  stack: 'off',
  detune: 'linear',
  positionSpread: 0,
};

// the knobs of the noise of a note (the noise model): its level 0..1 (the amplitude is its square), its pan -1..1,
// its pitch in cents (Pitch · 100 + Fine); a playing note follows them (a `knobs` event of the noise: the level and
// the pan glide in 10 ms, the cents step)
export interface VoiceNoiseKnobs {
  level: number;
  pan: number;
  cents: number;
}

// the noise of a note (null in VoiceOptions.noise: off for it): a sample of the store (its id, a voice plays its
// latest version), looped or once, its pitch following the note (Pitch Track: the sample at its own pitch at C5)
// or not, its start (a share of the sample) and the most of a random share (Rand: the share drawn × its square,
// noise.rs), its knobs
export interface VoiceNoiseOptions extends VoiceNoiseKnobs {
  sample: string;
  loop: boolean;
  keytrack: boolean;
  start: number;
  rand: number;
}

// the knobs of the sub of a note (the sub model): its level 0..1 (its amplitude SUB_SCALE of sub.rs × its square), its
// pan -1..1, its pitch in cents over the note (Octave · 1200 + Coarse · 100); a playing note follows them (a `knobs`
// event of the sub: the level and the pan glide in 10 ms, the cents step)
export interface VoiceSubKnobs {
  level: number;
  pan: number;
  cents: number;
}

// the sub of a note (null in VoiceOptions.sub: off for it): one cycle of its shape, a table of the store (its id,
// sub-shapes.ts; null: the sine of the store), the share of a cycle it starts at (Phase), or with `contiguous` the
// phase of the sub of the note started last (sub.rs), its knobs
export interface VoiceSubOptions extends VoiceSubKnobs {
  table: string | null;
  phase: number;
  contiguous: boolean;
}

// the velocity of a note: the level of VELO (the curve of its velocity: a source of the routes, after the
// envelopes) and its amp (its volume after ENV 1: 1 - Amp + Amp · level)
export interface VoiceVelocity {
  level: number;
  amp: number;
}

// NOTE of a note (the key of the note through the curve of NOTE: a source of the routes, after the macros): its x
// (the MIDI note / 128, note-curve.ts) and its level; under a glide of the pitch (Legato of NOTE) x glides from
// `from` over `seconds` from the time of the note as the pitch does (the core works the curve out on the way and
// ends on it at x: the level is not read)
export interface VoiceNote {
  x: number;
  level: number;
  glide?: { from: number; seconds: number };
}

export interface VoiceOptions {
  osc: (VoiceOscOptions | null)[];
  // the noise of the note (none: off)
  noise?: VoiceNoiseOptions | null;
  // the sub of the note (none: off)
  sub?: VoiceSubOptions | null;
  // seconds of the context time the note starts at
  start: number;
  // ENV 1–3 as they were at the note on (ENV 1 is the volume of the note) and the seconds of the context
  // time they start at: the note on, in legato the start of the phrase (they don't start again)
  envelopes: EnvelopeParams[];
  envStart: number;
  // the phrase of the note, a number of the main thread unique in the context: the notes of a legato phrase
  // share it (and its envelopes), a note on starts one of its own
  phrase: number;
  // the seed of its LFOs (u32, none: 0): S&H plays the stream of it each (lfoStream), a note that takes the voice
  // over the next seed (nextSeed: the main thread takes it as it flips the gate)
  seed?: number;
  // the envelopes move these params (VoiceRoute), changed on a playing note by a message
  routes: VoiceRoute[];
  // the filter after the oscillators, null: off; its knobs change by a message
  filter: VoiceFilterOptions | null;
  // its velocity (none: no VELO, the amp 1); a note that takes the voice over changes it by a message
  velocity?: VoiceVelocity;
  // its NOTE (none: 0); a note that takes the voice over changes it by a message
  note?: VoiceNote;
  // a voice of mono (Poly 1): it lives on RELEASE_LEAD after the end of its release (silent, its phases running),
  // so a note sent it before that end takes it over (its gate comes at most RELEASE_LEAD late)
  mono?: boolean;
}

// the Warp of both oscillators of a note, the mode and the knob of each (an oscillator off for the note takes none):
// a new mode crossfades in 10 ms, the knob glides through a one-pole of 11.3 ms (`SMOOTHING` of warp.rs; none of
// Sync: its knob as it is, `smoothed`)
export interface VoiceWarpKnobs {
  mode1: number;
  warp1: number;
  mode2: number;
  warp2: number;
}

// the pan of both oscillators of a note (an oscillator off for the note takes none): it glides 10 ms
export interface VoiceOscPanKnobs {
  pan1: number;
  pan2: number;
}

// the knobs of the modules of a voice no param of it carries, which playing voices follow (one `knobs` event for
// every module: KNOB_ORDER of voice-modules.ts on the wire)
export interface VoiceModuleKnobs {
  noise: VoiceNoiseKnobs;
  sub: VoiceSubKnobs;
  warp: VoiceWarpKnobs;
  oscPan: VoiceOscPanKnobs;
}
export type KnobsModule = keyof VoiceModuleKnobs;

// main thread → processor of the engine, the events of a task in the order they were made: a voice of a note (`on`), the
// automation of its params (the AudioParam call of the same name: setValueAtTime, setTargetAtTime,
// exponentialRampToValueAtTime, cancelScheduledValues, linearRampToValueAtTime (the synth makes none); values in
// f32, times in seconds of the context), the routes, the filter, the velocity and the knobs of a module of playing
// voices, and the pitch bend of the node. An event of a voice that has ended changes nothing
export interface VoiceOn {
  kind: 'on';
  voice: number;
  options: VoiceOptions;
  // the values of its params at the note on (a param left out: the default of its descriptor)
  params: Partial<Record<VoiceParam, number>>;
}
export interface VoiceAutomation {
  kind: 'set' | 'target' | 'ramp' | 'cancel' | 'linear';
  voice: number;
  param: VoiceParam;
  time: number;
  // (none for cancel)
  value?: number;
  // the time constant of a target
  constant?: number;
}
export interface VoicesRoutes {
  kind: 'routes';
  voices: number[];
  routes: VoiceRoute[];
}
export interface VoicesFilter {
  kind: 'filter';
  voices: number[];
  filter: VoiceFilterOptions | null;
}
// a note took the voice over (mono): its VELO and its amp glide to its velocity in 10 ms, from the first block at
// `time` or after it (seconds of the context; none: the next block): a note of the track is sent ahead of its time
export interface VoicesVelocity {
  kind: 'velocity';
  voices: number[];
  velocity: VoiceVelocity;
  time?: number;
}
// a note took the voice over: its NOTE goes to `note` from `time` (seconds of the context; none: the next block), at
// that frame: in 10 ms, or with a glide of x as its pitch glides (a note of the track is sent ahead of its time)
export interface VoicesNote {
  kind: 'note';
  voices: number[];
  note: VoiceNote;
  time?: number;
}
// the curve of NOTE of the node (its points [x, level, k], NotePoint of the schema): the glides of x read it
export interface VoicesNoteCurve {
  kind: 'noteCurve';
  points: readonly (readonly [number, number, number])[];
}
// the knobs of a module of playing voices changed (those that don't play it take nothing)
export type VoicesKnobs = {
  [M in KnobsModule]: { kind: 'knobs'; voices: number[]; module: M; values: VoiceModuleKnobs[M] };
}[KnobsModule];
// the pitch bend of every voice of the node (cents on top of the detune of each oscillator): it glides there in
// 10 ms, new voices start with it; `instantly` it is there (a node made again)
export interface VoicesBend {
  kind: 'bend';
  cents: number;
  instantly?: boolean;
}
export type VoiceEvent =
  | VoiceOn
  | VoiceAutomation
  | VoicesRoutes
  | VoicesFilter
  | VoicesVelocity
  | VoicesNote
  | VoicesKnobs
  | VoicesBend
  | VoicesNoteCurve;
export interface VoiceEventsMessage {
  events: VoiceEvent[];
}

// processor of the engine → main thread, after a block that has any: the voices that started (each once: its id, the frame
// it started at and the one it was scheduled at) and those that ended (released to 0, stolen, or failed)
export interface VoicesReportMessage {
  started?: [number, number, number][];
  ended?: number[];
}

// the start of a voice the engine node tells, once, on time too: the frame it was scheduled at and the one it started
// at (its first block: later when its note on came after its start; the fx and Poly follow it from its first
// sample). A note may take the voice over before it is told (its envelopes start again): the main thread keeps
// those starts again until then (the perf test hook times the notes by it)
export interface VoiceStartedMessage {
  started: number;
  scheduled: number;
}

// main thread → store or worker: their counters (the perf test hook)
export interface StatsRequest {
  stats: true;
}
// the tables of the store, the versions held (by the store or by voices still playing a replaced one) and
// their bytes
export interface TableStoreStats {
  tables: number;
  versions: number;
  bytes: number;
}
// the voices of a scope: processors alive and their unison voices; unison-voice samples played from one table (a
// mix table, or the frame of a level alone) and directly (two levels, two frames, a glide of the levels; once during
// a crossfade into a new version; silent spans above the nyquist are not played);
// mix builds, their multiply-adds and those the budget refused; the most multiply-adds of builds in one block
// since the last read; the mix tables allocated (the pool reuses them, a voice that ends gives them back) and
// their bytes
export interface VoiceStats {
  voices: number;
  unison: number;
  mixSamples: number;
  directSamples: number;
  builds: number;
  buildCost: number;
  refused: number;
  peakCost: number;
  mixes: number;
  mixBytes: number;
}
// the voices of the node of the voices and the automation events their timelines hold
export interface VoiceScopeStats {
  scopeVoices: number;
  events: number;
}
// store → main thread: the answer to a StatsRequest, at the frame it was read
export interface StoreStatsMessage {
  stats: TableStoreStats & VoiceStats & VoiceScopeStats & { frame: number };
}

// worker → store (its MessagePort): a new version of a table (its data buffer transferred), or a table that
// is gone (its oscillator was destroyed). store → worker: a version no voice plays anymore, its buffer
// transferred back to be reused, so the audio thread never collects 64 MB
export interface StoreTableMessage {
  table: string;
  version: number;
  levels?: WavetableLevels;
  remove?: boolean;
}
export interface StoreFreedMessage {
  freed: ArrayBuffer;
}

// a route of a note: `source` (0: ENV 1, 1: ENV 2, 2: ENV 3, 3: VELO, the velocity after the envelopes, 4–7: LFO
// 1–4, 8–11: MACRO 1–4, the levels of the node, 12: NOTE; MOD_SOURCES.indexOf) moves `param` (a param of the voice, 'cutoff'…,
// or a knob of an LFO, 'lfo2.rate': no LFO goes there) by amount × its level (0..1; bipolar: amount × (level - ½)), in the units of the param in its
// scale: linear, log (octaves: the base × 2^(amount × level)), pow (a share of the travel of the knob, max ·
// share⁴: the times of the LFOs); the base plus every route is clamped to min..max, the range of the knob (the
// Phase of an LFO goes around the cycle: not clamped). Rate of an LFO is its frequency (Hz, 1 / the period)
export type VoiceRouteScale = 'linear' | 'log' | 'pow';
export interface VoiceRoute {
  source: number;
  param: string;
  amount: number;
  min: number;
  max: number;
  scale?: VoiceRouteScale;
  bipolar?: boolean;
}

// store → main thread: a version is in the store, new voices play it
export interface StoreStoredMessage {
  stored: string;
  version: number;
}

// the types of the filter by their index in the core (Kind::from_index of filter.rs): FILTER_TYPES of the preset
// schema (a worklet can't import it: a spec holds the two alike), only appended. The types of a BiquadFilterNode,
// then the model ones (filter_model.rs of dsp-core)
export const VOICE_FILTER_TYPES = [
  'lowpass',
  'highpass',
  'bandpass',
  'lowshelf',
  'highshelf',
  'peaking',
  'notch',
  'allpass',
  'ladder6',
  'ladder12',
  'ladder18',
  'ladder24',
  'low6',
  'low12',
  'low18',
  'low24',
  'high6',
  'high12',
  'high18',
  'high24',
  'band12',
  'band24',
  'peak12',
  'peak24',
  'notch12',
  'notch24',
  'loweq6',
  'loweq12',
  'bandeq12',
  'higheq6',
  'higheq12',
] as const;
export type VoiceFilterType = (typeof VOICE_FILTER_TYPES)[number];

// the knobs of the filter (the filter model), null: off
export interface VoiceFilterOptions {
  type: VoiceFilterType;
  // Hz; of a type of a BiquadFilterNode: Q (dB for lowpass and highpass), dB; of a model type: Res in % (0..100)
  cutoff: number;
  resonance: number;
  gain: number;
  // of a model type, % (0..100): the gain into it (1 + d)⁴ and its variation (Comp, or the Gain of the EQ types);
  // none: 0
  drive?: number;
  variation?: number;
}

// seconds: the fade-out of a stolen voice, the crossfade into a new version of the table (a note of a legato phrase
// fades in over 1.5 ms). The fade-out is a raised cosine over more than a period of a bass note (C2: 15 ms): a
// stolen pad still sounds, a linear 5 ms clicked (its splatter ~35 dB above this one's)
export const KILL_FADE = 0.02;
export const CROSSFADE = 0.01;
