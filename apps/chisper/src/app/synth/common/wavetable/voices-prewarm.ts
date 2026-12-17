import { ENV, lfoTable, LfoShapeName, LfosState, RETRIG } from '../lfo/lfo-curve';
import { NOTE_SOURCE } from '../chain/chain-params';
import type {
  VoiceEvent,
  VoiceFilterOptions,
  VoiceNote,
  VoicesNoteCurve,
  VoiceOptions,
  VoiceOscOptions,
  VoiceOscPanKnobs,
  VoiceRoute,
  VoiceWarpKnobs,
} from './voice-options';
import { noiseLevels } from './noise-layout';
import { createLevels, levelBase } from './wavetable-levels';
import { VOICE_PARAMETERS, VoiceParam } from './wavetable-osc-params';
import {
  createTableStoreWasm,
  createVoiceScopeWasm,
  createVoiceSharedWasm,
  createVoiceWasm,
  OscScope,
  TableStoreWasm,
  VoiceSharedWasm,
} from './wavetable-osc-wasm';

// what renders the voices of the warm-up in a node: the scope of the voices alone, or the engine they play in (its
// block is another function of the core: the one the node calls is the one to compile)
export interface WarmVoices {
  apply: (events: VoiceEvent[]) => void;
  process: (frame: number, outL: Float32Array, outR: Float32Array) => unknown;
  reports: () => unknown;
  free: () => void;
}
export type WarmVoicesFactory = (store: TableStoreWasm, shared: VoiceSharedWasm) => WarmVoices;

// the functions of a block compile lazily, on their first call: while the module loads, a voice of both
// oscillators (a table of 2 frames and the placeholder sine) on a store and a shared of its own renders a moving
// position (the direct path, the fades from a frame into the other at three pitches, the filter, a route of an
// envelope (on the blends too: their centre voices apart), of the velocity and of an LFO, its amp, the routes of the
// knobs of the LFO: a new Phase glides, a new shape crossfades), then a steady one (the mix builds, the pairs), and
// is freed with them (the first block of the first note 0.014 ms instead of 0.93 in Node, the module 2 ms longer:
// before the first note); then the same through the warp of both oscillators (`WARM_WARPED`: a bend and PWM, their
// knobs still: the pass of the phases of each, the loops that read them, of one level and of two, the fades of the
// frames, the mix; the second panned: its centre voice apart, then to the sides); then Quantize on both, a still knob
// and one that moves (`WARM_QUANTIZED`: its steps smoothed); then Sync the same (`WARM_SYNCED`: its slave running
// under the moving one); then PD of OSC 2 on OSC 1, its knob moved, OSC 2 warped (`WARM_PD`); then PWM alone under
// a knob that moves as its pitch sweeps (`WARM_CUT`: its levels cut), its pan moved by ENV 2 (the mix of a pan that
// moves); then the same voice in a scope of voices, its params from events (a step, a target and
// ramps: the curves of the timelines), its velocity gliding to another one, bent (the pitch bend of the node,
// gliding), its LFO switched into Env (`WARM_ENV`), stolen at its end. Its noise: a stereo loop of silence of two levels and the pair under Pitch Track, its
// pitch moved by ENV 2 (the steps at the points, a change of kernel and of level crossfading), then in the scope a
// mono one-shot an octave down (the pair), its knobs changed (up: into the bank, crossfading). Its sub: frame 0 of
// the table of the oscillators, panned, its Coarse moved by ENV 2 (its levels read alone and blended, of one length
// and of two), then in the scope in the centre (its steady loop), Contiguous, its knobs changed (the level glides).
// In the scope its oscillators warped (the bend, PWM on the sine), the knob of the bend moved by ENV 2 (a route),
// then their knobs changed (both glide: the passes of a moving knob; PWM into Bend -: a new mode on a note
// crossfades), the sine panned, then the pans of both changed (they glide). NOTE on the gain of its sine
// (`WARM_NOTE_CURVE`): a curve of the node, x gliding as a pitch would, then a note that takes it over (a line).
// After it in the scope, voices of a sine whose filters take each path of a node (`WARM_FILTERS`), the cutoff of some
// swept by a pluck (`WARM_SWEPT`), the resonance of others moved by ENV 2 (`WARM_BENT`)
const WARM_ENVELOPE = { attack: 0.001, hold: 0, decay: 0.01, sustain: 0.5, release: 0.01 };
const WARM_OSC: VoiceOscOptions = { table: 'warm', unison: 4, phase: 0.5, phaseRand: 1 };
const WARM_SINE: VoiceOscOptions = { table: '', unison: 3, phase: 0, phaseRand: 0 };
const WARM_VOICE: VoiceOptions = {
  osc: [WARM_OSC, WARM_SINE],
  noise: {
    sample: 'warm-noise',
    loop: true,
    keytrack: true,
    start: 0.9,
    rand: 0.5,
    level: 0.5,
    pan: 0.3,
    cents: 1500,
  },
  sub: { table: 'warm', phase: 0.25, contiguous: false, level: 0.5, pan: 0.3, cents: -1200 },
  start: 0,
  envelopes: [WARM_ENVELOPE, WARM_ENVELOPE, WARM_ENVELOPE],
  envStart: 0,
  phrase: -1,
  routes: [
    { source: 1, param: 'gain1', amount: -0.5, min: 0, max: 1 },
    { source: 3, param: 'gain2', amount: 0.25, min: 0, max: 1 },
    // (LFO 1 on a gain: the voice stays on its mix tables)
    { source: 4, param: 'gain1', amount: 0.25, min: 0, max: 1 },
    // (ENV 2 on the blends: they move, the centre voices apart from the others, of an even unison and an odd one)
    { source: 1, param: 'blend1', amount: 0.5, min: 0, max: 1 },
    { source: 1, param: 'blend2', amount: -0.25, min: 0, max: 1 },
    { source: 1, param: 'lfo1.rate', amount: 0.5, min: 1 / 32, max: 100, scale: 'log' },
    { source: 1, param: 'lfo1.smooth', amount: 0.25, min: 0, max: 1, scale: 'pow' },
    { source: 1, param: 'lfo1.phase', amount: 0.25, min: 0, max: 1 },
    { source: 1, param: 'noise.pitch', amount: 600, min: -4800, max: 4800 },
    { source: 3, param: 'noise.level', amount: 0.25, min: 0, max: 1 },
    { source: 1, param: 'sub.crs', amount: 700, min: -6400, max: 6400 },
  ],
  filter: { type: 'lowpass', cutoff: 4000, resonance: 3, gain: 0, drive: 0, variation: 0 },
  velocity: { level: 0.5, amp: 0.75 },
};
// the modes of the warp (warp.rs, by their index in WARP_MODES of the presets)
const BEND_UP = 1;
const BEND_DOWN = 2;
const PWM = 4;
const QUANTIZE = 5;
const SYNC = 6;
const PD_OSC = 7;
// the warp of the oscillators of the warm-up (in the scope): a bend whose levels stay (Bend +: its mixes play) and
// PWM, at knobs that warp; then their knobs changed: both move through their one-pole (the edge of PWM a line), PWM
// into Bend - (its levels sample by sample as its knob moves)
const WARP_OF = [
  { warpMode: BEND_UP, warp: 0.5 },
  { warpMode: PWM, warp: 0.5 },
];
const WARM_WARP_KNOBS: VoiceWarpKnobs = { mode1: BEND_UP, warp1: 0.75, mode2: BEND_DOWN, warp2: 0.25 };
// NOTE of the voice of the scope (note.rs, its functions out of line: compiled on the first note of a route of NOTE
// otherwise): a curve of the node of curved segments (`osc_shared_note_curve`), x gliding over the first two blocks
// (the curve at the points of the routes), then a note that takes it over inside block 2 (`osc_scope_note`: a line
// of 10 ms from its frame), on the gain of its sine (the voice stays on its mix tables)
const WARM_NOTE_CURVE: VoicesNoteCurve['points'] = [
  [0, 0, 3],
  [0.5, 1, -3],
  [1, 0.5, 0],
];
const WARM_NOTE_ROUTE: VoiceRoute = { source: NOTE_SOURCE, param: 'gain2', amount: 0.25, min: 0, max: 1 };
// (its level is not read: a glide ends on the curve at x)
const warmNoteGlide = (seconds: number): VoiceNote => ({
  x: 0.75,
  level: 0.5,
  glide: { from: 0.25, seconds },
});
const WARM_NOTE_TAKEN: VoiceNote = { x: 0.5, level: 1 };
// the pans of the oscillators of the warm-up (in the scope): the sine panned, then both change (they glide)
const WARM_PAN = 0.25;
const WARM_PAN_KNOBS: VoiceOscPanKnobs = { pan1: -0.3, pan2: 0.4 };
// a voice of both oscillators of the table of 2 frames, nothing else: Bend + and Bend - at a still knob (the levels
// of Bend - sample by sample, as its frames fade too; once still, block 8, its warped mix built and read)
const WARM_WARPED: VoiceOptions = {
  ...WARM_VOICE,
  osc: [
    { warpMode: BEND_UP, warp: 0.5 },
    { warpMode: BEND_DOWN, warp: 0.6, pan: -WARM_PAN },
  ].map((warp) => ({ table: 'warm', unison: 1, phase: 0, phaseRand: 0, ...warp })),
  noise: null,
  sub: null,
  routes: [],
  filter: null,
};
// a voice of Quantize on both oscillators, three steps a cycle at a still knob and ENV 2 on the knob of the second
// (its steps smoothed: the passes of a span and of the samples either side, still and moving, the reads of its
// levels, of the fades of its frames and of its mix, `render_levels_quantized` and `render_table_quantized` of
// voice.rs)
const WARM_QUANTIZED: VoiceOptions = {
  ...WARM_WARPED,
  osc: [
    { warpMode: QUANTIZE, warp: 0.75 },
    { warpMode: QUANTIZE, warp: 0.4 },
  ].map((warp) => ({ table: 'warm', unison: 1, phase: 0, phaseRand: 0, ...warp })),
  routes: [{ source: 1, param: 'warp2', amount: 0.3, min: 0, max: 1 }],
};
// a voice of Sync on both oscillators, a still knob (its map, its mixes) and ENV 2 on the knob of the second (its
// slave running: the drifts of a span summed in the lanes, `sync_pass` of warp.rs, carried from a span to the next)
const WARM_SYNCED: VoiceOptions = {
  ...WARM_QUANTIZED,
  osc: [
    { warpMode: SYNC, warp: 0.6 },
    { warpMode: SYNC, warp: 0.3 },
  ].map((warp) => ({ table: 'warm', unison: 1, phase: 0, phaseRand: 0, ...warp })),
};
// a voice of PD of OSC 2 on OSC 1, its knob moved by ENV 2 (its depth through its one-pole: the voices of the other
// one into the taps, the loop of the voices it moves, the phases and the levels of each sample, `pd_phases` of
// warp.rs; the sound of OSC 2 mixed after it, `mix_taps` of voice.rs); OSC 2 on Bend +: its voices into the taps
// through the instance of the loop of warped voices of their own (`render_voices_warped::<false, true>`; compiled on
// the first note of PD under a warped oscillator otherwise, its first block 0.26 ms instead of 0.03 in Node)
const WARM_PD: VoiceOptions = {
  ...WARM_QUANTIZED,
  osc: [
    { warpMode: PD_OSC, warp: 0.5 },
    { warpMode: BEND_UP, warp: 0.5 },
  ].map((warp) => ({ table: 'warm', unison: 1, phase: 0, phaseRand: 0, ...warp })),
  routes: [{ source: 1, param: 'warp1', amount: 0.3, min: 0, max: 1 }],
};
// a voice of PWM alone whose knob ENV 2 moves while its pitch sweeps four octaves a block: the levels of the warp
// jump over more than one in a segment, cut where they leave a crossfade (`render_cuts_warped` of voice.rs; the
// knob alone, through its one-pole, moves them a quarter of a level a segment at most)
const WARM_CUT: VoiceOptions = {
  ...WARM_WARPED,
  osc: [{ table: 'warm', unison: 1, phase: 0, phaseRand: 0, warpMode: PWM, warp: 0.5 }, null],
  routes: [
    { source: 1, param: 'warp1', amount: 0.4, min: 0, max: 1 },
    { source: 1, param: 'pan1', amount: 0.5, min: -1, max: 1 },
  ],
};
// LFO 1 a square of 50 ms in its Delay for a block (a flat block), its Rise and Smooth; then another Phase (it
// glides: the bases of its knobs per sample) and another shape (a crossfade), then S&H (its steps smoothed: `step` of
// lfo.rs, out of line, compiled on the first note of an S&H otherwise); in the scope then Env (of a `loopback` point),
// its shape kept
const warmLfos = (
  at: number,
  phase: number,
  shape: LfoShapeName | null,
  instantly = false,
  loopback?: number
): LfosState => ({
  at,
  instantly,
  lfos: [0, 1, 2, 3].map((lfo) => ({
    mode: loopback === undefined ? RETRIG : ENV,
    delay: lfo === 0 ? 0.003 : 0,
    rise: 0.005,
    smooth: 0.002,
    phase,
    loopback,
    anchor: { time: 0, phase: 0, period: 0.05 },
    ...(lfo === 0 && shape && { table: lfoTable(shape) }),
    ...(lfo === 0 && shape === 'random' && { random: true }),
  })),
});
// (the block of the voice alone S&H comes in at)
const WARM_RANDOM = 6;
// the LFO of the voice of the scope into Env in block 3, a loopback point at the middle: the note switched into it
// counts its pass from its Delay, over at once at Phase 0.9 (ENV 2 on it takes it to 1, the end), then the loop
// (`LfoBlock::pass` of lfo.rs, out of line: compiled on the first note of an LFO in Env otherwise)
const WARM_ENV = { block: 3, phase: 0.9, loopback: 0.5 };
// the filters of the voices after it, by the paths of a node: a Biquad (a pair of them with it in the lanes of one),
// two of a model type of one layout with Drive (a pair), four wide ones (a Ladder that saturates: two pairs in one
// loop, `interleaves` of filter.rs), then those swept (`WARM_SWEPT`) and a Biquad after them. The cutoff of the
// Ladders then glides by less than a cell a span (the designs of its cells) and the last Ladder changes its type (the
// crossfade, the other three in one loop)
const WARM_LADDER: VoiceFilterOptions = {
  type: 'ladder12',
  cutoff: 1500,
  resonance: 80,
  gain: 0,
  drive: 0,
  variation: 0,
};
const WARM_DRIVEN: VoiceFilterOptions = {
  type: 'low24',
  cutoff: 1500,
  resonance: 40,
  gain: 0,
  drive: 30,
  variation: 50,
};
// (the voices of the Ladders)
const WARM_LADDERS = [4, 5, 6, 7];
// The voices of a pluck: ENV 2 sweeps their cutoff six octaves up in its attack of 1 ms and three down in its decay (a
// span in pieces, lines that step every sample: their loops of their own, `fine_*` of filter.rs and model_spans.rs,
// compiled on the first pluck otherwise): a pair with Drive (`fine_pair_samples`), four Ladders (`fine_group_samples`)
// and one with Drive alone next to the Biquad after it (`fine_line`)
const WARM_SWEEP: VoiceRoute = { source: 1, param: 'cutoff', amount: 6, min: 20, max: 20000, scale: 'log' };
// ENV 2 on the resonance of the pair with Drive and of the four Ladders (a fast attack and decay: their taps on a
// curve through the designs of the spans, ModelSlot::bend of model_spans.rs; its loops, `curve_pair_samples` and
// `curve_group_samples`, compiled on the first such note otherwise)
const WARM_RESONANCE: VoiceRoute = { source: 1, param: 'resonance', amount: -40, min: 0, max: 100 };
const WARM_BENT = [2, 3, 4, 5, 6, 7];
const WARM_SWEPT = [8, 9, 10, 11, 12, 13, 14];
const SWEPT_DRIVEN: VoiceFilterOptions = { ...WARM_DRIVEN, cutoff: 200 };
const SWEPT_LADDER: VoiceFilterOptions = { ...WARM_LADDER, cutoff: 200 };
const WARM_FILTERS: VoiceFilterOptions[] = [
  { type: 'bandpass', cutoff: 2000, resonance: 2, gain: 0, drive: 0, variation: 0 },
  WARM_DRIVEN,
  WARM_DRIVEN,
  ...WARM_LADDERS.map(() => WARM_LADDER),
  SWEPT_DRIVEN,
  SWEPT_DRIVEN,
  ...[0, 1, 2, 3].map(() => SWEPT_LADDER),
  SWEPT_DRIVEN,
  { type: 'lowpass', cutoff: 4000, resonance: 3, gain: 0, drive: 0, variation: 0 },
];
const WARM_NOISE = WARM_VOICE.noise as NonNullable<VoiceOptions['noise']>;
const WARM_SUB = WARM_VOICE.sub as NonNullable<VoiceOptions['sub']>;
// (the kernels of the noise the warm store built go to `store`: built as the module loads, not with its first
// sample on the audio thread)
export const prewarmVoices = (
  scope: OscScope,
  store: TableStoreWasm,
  sampleRate: number,
  createVoices: WarmVoicesFactory = (warmStore, warmShared) =>
    createVoiceScopeWasm(scope, sampleRate, warmStore, warmShared)
) => {
  const warmStore = createTableStoreWasm(scope);
  const warmShared = createVoiceSharedWasm(scope);
  try {
    // two frames of silence of 32 harmonics, on levels of 1024 samples, of 512 from level 6: by the pitch a fade
    // between them reads one level (x = 1 + 3·log2(base·f / nyquist) below 0), two of one length (0.9) or of two
    // lengths (5.9), and the steady blocks at 5.9 build a mix of both (the short one upsampled: `add_to_mix`);
    // two only in the top LEVEL_BAND of a third of an octave (`level_x` of the core), below it a level alone
    warmStore.set('warm', 1, createLevels(2, 32));
    // (samples of silence: level 0, a one-shot level 1, a loop level 1, the pair)
    warmStore.set('warm-noise', 1, noiseLevels([256, 128, 128, 640, 512], 2, 44100, undefined, true));
    warmStore.set('warm-mono', 1, noiseLevels([256, 128, 128, 640, 512], 1, 44100, undefined, true));
    const pitches = [-1, 0.9, 5.9].map((x) => (sampleRate / 2 / levelBase(32)) * 2 ** ((x - 1) / 3));
    warmShared.setLfos(warmLfos(0, 0, 'square', true));
    const voice = createVoiceWasm(scope, sampleRate, WARM_VOICE, warmStore, Math.random, warmShared);
    const [outL, outR] = [new Float32Array(128), new Float32Array(128)];
    const params = Object.fromEntries(
      VOICE_PARAMETERS.map(({ name, defaultValue }) => [name, Float32Array.of(defaultValue)])
    ) as Record<VoiceParam, Float32Array>;
    params.spread1 = Float32Array.of(20);
    params.spread2 = Float32Array.of(10);
    // up and down across the frames at each pitch, a block apart (a fade lasts up to 5 ms), then still
    const up = Float32Array.from({ length: 128 }, (_, i) => i / 128);
    const down = up.map((value) => 1 - value);
    const position = (block: number) => (block < 6 ? (block % 4 < 2 ? up : down) : Float32Array.of(0.5));
    for (let block = 0; block < 10; block++) {
      if (block === 3) warmShared.setLfos(warmLfos((4 * 128) / sampleRate, 0.5, 'triangle'));
      if (block === WARM_RANDOM) warmShared.setLfos(warmLfos((block * 128) / sampleRate, 0.5, 'random'));
      params.frequency = Float32Array.of(pitches[Math.min(2, block >> 1)]);
      params.position1 = position(block);
      voice.process(block * 128, params, outL, outR);
    }
    voice.end();
    // (the same through the warp, the positions of both oscillators)
    for (const options of [WARM_WARPED, WARM_QUANTIZED, WARM_SYNCED, WARM_PD]) {
      const warped = createVoiceWasm(scope, sampleRate, options, warmStore, Math.random, warmShared);
      for (let block = 0; block < 10; block++) {
        params.frequency = Float32Array.of(pitches[Math.min(2, block >> 1)]);
        params.position1 = params.position2 = position(block);
        warped.process(block * 128, params, outL, outR);
      }
      warped.end();
    }
    // (PWM: up from the pitch of x = -1 four octaves, then down)
    const cut = createVoiceWasm(scope, sampleRate, WARM_CUT, warmStore, Math.random, warmShared);
    const sweep = Float32Array.from({ length: 128 }, (_, i) => pitches[0] * 2 ** ((4 * i) / 128));
    for (let block = 0; block < 2; block++) {
      params.frequency = block === 0 ? sweep : sweep.slice().reverse();
      cut.process(block * 128, params, outL, outR);
    }
    cut.end();
    const voices = createVoices(warmStore, warmShared);
    const at = (block: number) => (block * 128) / sampleRate;
    warmShared.setLfos(warmLfos(0, 0, 'square', true));
    warmShared.setLfos(warmLfos(at(2), 0.5, 'triangle'));
    warmShared.setLfos(warmLfos(at(WARM_ENV.block), WARM_ENV.phase, null, false, WARM_ENV.loopback));
    const events: VoiceEvent[] = [
      { kind: 'noteCurve', points: WARM_NOTE_CURVE },
      {
        kind: 'on',
        voice: 0,
        options: {
          ...WARM_VOICE,
          osc: [WARM_OSC, { ...WARM_SINE, pan: WARM_PAN }].map((osc, index) => ({
            ...osc,
            ...WARP_OF[index],
          })),
          noise: { ...WARM_NOISE, sample: 'warm-mono', loop: false, keytrack: false, cents: -1200 },
          sub: { ...WARM_SUB, pan: 0, contiguous: true },
          routes: [
            ...WARM_VOICE.routes,
            { source: 1, param: 'warp1', amount: 0.25, min: 0, max: 1 },
            WARM_NOTE_ROUTE,
          ],
          note: warmNoteGlide(at(2)),
        },
        params: { spread1: 20, spread2: 10 },
      },
      ...WARM_FILTERS.map((filter, index): VoiceEvent => ({
        kind: 'on',
        voice: index + 1,
        options: {
          ...WARM_VOICE,
          osc: [{ ...WARM_OSC, unison: 1 }, null],
          noise: null,
          sub: null,
          routes: WARM_SWEPT.includes(index + 1)
            ? [WARM_SWEEP]
            : WARM_BENT.includes(index + 1)
              ? [WARM_RESONANCE]
              : [],
          filter,
        },
        params: {},
      })),
      { kind: 'set', voice: 0, param: 'frequency', value: 220, time: at(1) },
      { kind: 'ramp', voice: 0, param: 'frequency', value: 330, time: at(3) },
      { kind: 'cancel', voice: 0, param: 'position1', time: at(1) },
      { kind: 'target', voice: 0, param: 'position1', value: 0.5, time: at(1), constant: 0.0033 },
      { kind: 'set', voice: 0, param: 'position1', value: 0.5, time: at(3) },
      { kind: 'velocity', voices: [0], velocity: { level: 1, amp: 1 } },
      // (from the middle of block 2: it waits for its frame)
      { kind: 'note', voices: [0], note: WARM_NOTE_TAKEN, time: at(2.5) },
      { kind: 'bend', cents: 200 },
      { kind: 'set', voice: 0, param: 'gate', value: -1, time: at(4) },
    ];
    voices.apply(events);
    for (let block = 0; block < 6; block++) {
      if (block === 1)
        voices.apply([{ kind: 'filter', voices: WARM_LADDERS, filter: { ...WARM_LADDER, cutoff: 1400 } }]);
      // (its noise from the pair into the bank; its warp: both knobs glide, PWM into Bend -, crossfading; the pans of
      // its oscillators glide)
      if (block === 2)
        voices.apply([
          { kind: 'knobs', voices: [0], module: 'noise', values: { level: 0.7, pan: -0.2, cents: 300 } },
          { kind: 'knobs', voices: [0], module: 'sub', values: { level: 0.7, pan: 0, cents: 0 } },
          { kind: 'knobs', voices: [0], module: 'warp', values: WARM_WARP_KNOBS },
          { kind: 'knobs', voices: [0], module: 'oscPan', values: WARM_PAN_KNOBS },
          {
            kind: 'filter',
            voices: WARM_LADDERS.slice(-1),
            filter: { type: 'low18', cutoff: 900, resonance: 60, gain: 0, drive: 0, variation: 20 },
          },
        ]);
      voices.process(block * 128, outL, outR);
      voices.reports();
    }
    voices.free();
  } finally {
    // (also those of a prewarm that failed after them)
    store.takeKernels(warmStore);
  }
  warmStore.free();
  warmShared.free();
};
