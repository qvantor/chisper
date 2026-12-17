// first: the Math of JS as jsmath (test-utils/js-math.ts): the inputs and the levels the TS builds the same on every
// machine (Node's own Math differs in the last bits on arm64), so are the goldens
import '../../../../test-utils/js-math';
import {
  isWebFilterType,
  MODEL_FILTER_TYPES,
  type SubShape,
  WARP_MODES,
  WEB_FILTER_TYPES,
} from '@chisper/preset-schema';
import { EnvelopeParams } from '../envelope/envelope-curve';
import {
  FREE,
  LfoPoints,
  LfosState,
  lfoTable,
  LfoWire,
  nextAnchor,
  noteSeed,
  RETRIG,
} from '../lfo/lfo-curve';
import { withCurves } from '../../../../test-utils/envelopes';
import { pick, Random } from '../../../../test-utils/fuzz-signals';
import {
  createBitsHash,
  createGoldens,
  expectFinite,
  expectSameBits,
  FUZZ_SCALE,
  fuzzSeeds,
} from '../../../../test-utils/parity';
import { seeded } from '../../../../test-utils/seeded';
import { wasmCore } from '../../../../test-utils/wasm';
import { buildNoiseLevels } from './noise-levels';
import { subShapeFrame } from './sub-shapes';
import { expandFrames } from './wavetable-frames';
import { buildLevels } from './wavetable-mipmap';
import {
  UNISON_DETUNES,
  UNISON_SHAPE,
  UNISON_STACKS,
  VoiceFilterOptions,
  VoiceNoiseKnobs,
  VoiceNoiseOptions,
  VoiceOptions,
  VoiceOscOptions,
  VoiceOscPanKnobs,
  VoiceRoute,
  VoiceSubKnobs,
  VoiceSubOptions,
  VoiceVelocity,
  VoiceWarpKnobs,
} from './voice-options';
import { HELD_AGAIN_GATE, RELEASE_GATE, VoiceParam } from './wavetable-osc-params';
import {
  createOscScope,
  createTableStoreWasm,
  createVoiceScopeWasm,
  createVoiceSharedWasm,
  createVoiceWasm,
  OscExports,
} from './wavetable-osc-wasm';

// the Rust core of the wavetable oscillator (dsp/wavetable-osc): a scope of voices on a store and a shared,
// rendered block by block as the worklet does; the bits of every output sample of every voice on the golden
// scenarios (dsp/goldens/wavetable-osc.json), and random scopes: finite, every voice ends, the store and the shared
// give everything back. Each again as the voices of one node (scope.rs: the params of each voice given as the
// arrays of the block, every voice tapped): the same bits for every voice, and the sum of a block the f32 sum of
// the voices in the order they were made (its own golden)

const core = wasmCore<OscExports>('engine');
const goldens = createGoldens('wavetable-osc');
afterAll(() => goldens.save());

// a param of a block: one value, or one per sample
type ParamBlock = (frame: number, n: number) => number | ((frame: number) => number);
type Params = Partial<Record<VoiceParam, ParamBlock>>;

interface ScenarioVoice {
  // the block it is created before (its node), its options and its params
  at: number;
  options: VoiceOptions;
  params: Params;
  // the messages before a block: routes, filter, velocity, the knobs of its noise and of its sub (undefined: none)
  routes?: Record<number, VoiceRoute[]>;
  filters?: Record<number, VoiceFilterOptions | null>;
  velocities?: Record<number, VoiceVelocity>;
  noises?: Record<number, VoiceNoiseKnobs>;
  subs?: Record<number, VoiceSubKnobs>;
  // the Warp of both oscillators (a mode and a knob each) before a block
  warps?: Record<number, VoiceWarpKnobs>;
  // the pan of both oscillators before a block
  pans?: Record<number, VoiceOscPanKnobs>;
}

interface Scenario {
  rate: number;
  blocks: number[];
  // the tables: frames of samples, set as version 1 before the first block; the samples of the noise (their
  // channels at 44.1 kHz) too
  tables: Record<string, number[][]>;
  samples?: Record<string, number[][]>;
  // new versions (or a removal: null) before a block
  versions?: Record<number, [string, number[][] | null][]>;
  voices: ScenarioVoice[];
  // the pitch bend of the node (cents) from a block on
  bends?: Record<number, number>;
  // the states of the LFOs before a block (the first one at once, with every table: as a node gets them)
  lfos?: Record<number, LfosState>;
  seed: number;
}

const DEFAULTS: Record<VoiceParam, number> = {
  frequency: 440,
  gate: 1,
  position1: 0,
  position2: 0,
  detune1: 0,
  detune2: 0,
  spread1: 0,
  spread2: 0,
  gain1: 0.5,
  gain2: 0.5,
  blend1: 0.75,
  blend2: 0.75,
};
const PARAM_NAMES = Object.keys(DEFAULTS) as VoiceParam[];

const blockParams = (voice: ScenarioVoice, frame: number, n: number) =>
  Object.fromEntries(
    PARAM_NAMES.map((name) => {
      const value = voice.params[name]?.(frame, n) ?? DEFAULTS[name];
      return [
        name,
        typeof value === 'number'
          ? Float32Array.of(value)
          : Float32Array.from({ length: n }, (_, i) => value(frame + i)),
      ];
    })
  ) as Record<VoiceParam, Float32Array>;

// the pitch bend of the node as the core glides it (glided.rs: linearly to each new value in 10 ms) and puts it on
// the detunes of a voice (bend_into of scope.rs): the voices played alone take it in their params
const nodeBend = (rate: number) => {
  const length = Math.max(1, Math.round(0.01 * rate));
  // the samples of the glide left: it ends by them
  let [current, target, step, left] = [0, 0, 0, 0];
  // the bend of a block of n: one value, or one a sample while it glides
  const block = (n: number): number | Float32Array => {
    if (step === 0) return current;
    const values = Float32Array.from({ length: n }, (_, i) => (i >= left ? target : current + step * i));
    left -= n;
    [current, step] = left <= 0 ? [target, 0] : [current + step * n, step];
    return values;
  };
  return {
    set: (cents: number) => {
      target = cents;
      step = (target - current) / length;
      left = length;
    },
    block,
    // the params of a voice with the bend of the block on their detunes (none at rest)
    bent: (params: Record<VoiceParam, Float32Array>, bend: number | Float32Array, n: number) => {
      if (bend === 0) return params;
      const detunes = (['detune1', 'detune2'] as const).map((name) => {
        const detune = params[name];
        if (typeof bend === 'number' && detune.length === 1) return [name, Float32Array.of(detune[0] + bend)];
        const at = (i: number) => (detune.length === 1 ? detune[0] : detune[i]);
        return [
          name,
          Float32Array.from({ length: n }, (_, i) => at(i) + (typeof bend === 'number' ? bend : bend[i])),
        ];
      });
      return { ...params, ...Object.fromEntries(detunes) };
    },
  };
};

// the options of a voice of the app: its envelopes with the default shape (synth.ts)
const production = (options: VoiceOptions): VoiceOptions => ({
  ...options,
  envelopes: options.envelopes.map(withCurves),
});

// the levels of the frames of a table: built once for frames every scenario shares (the shapes of the sub; the store
// copies them)
const builtLevels = new WeakMap<number[][], ReturnType<typeof buildLevels>>();
const levelsOf = (frames: number[][]) => {
  const levels = builtLevels.get(frames) ?? buildLevels(frames);
  builtLevels.set(frames, levels);
  return levels;
};

// a scope of voices on a store with the tables of a scenario (its new versions set by `before`)
const scopeOf = ({ tables, samples = {}, versions = {} }: Scenario) => {
  const scope = createOscScope(core);
  const store = createTableStoreWasm(scope);
  const shared = createVoiceSharedWasm(scope);
  const version: Record<string, number> = {};
  // the tables in the store
  const live = new Set<string>();
  const setTable = (table: string, frames: number[][] | null) => {
    version[table] = (version[table] ?? 0) + 1;
    if (frames) {
      store.set(table, version[table], levelsOf(frames));
      live.add(table);
    } else {
      store.remove(table);
      live.delete(table);
    }
  };
  Object.entries(tables).forEach(([table, frames]) => setTable(table, frames));
  Object.entries(samples).forEach(([id, channels]) => {
    store.set(
      id,
      1,
      buildNoiseLevels(
        channels.map((channel) => Float32Array.from(channel)),
        44100
      )
    );
    live.add(id);
  });
  return {
    scope,
    store,
    shared,
    before: (block: number) => versions[block]?.forEach(([table, frames]) => setTable(table, frames)),
    // every version and mix table is given back, the scope freed (thousands of scopes in one instance: its memory
    // would grow past 2 GiB)
    free: (name: string) => {
      expect({ name, ...shared.stats() }).toMatchObject({ name, voices: 0, unison: 0 });
      expect({ name, ...store.stats() }).toMatchObject({ name, tables: live.size, versions: live.size });
      store.free();
      shared.free();
    },
  };
};

// the scenario on the core, its envelopes curved as the app gives them: the hash of its outputs
const run = (name: string, scenario: Scenario) => {
  const { rate, blocks, voices } = scenario;
  const { scope, store, shared, before, free } = scopeOf(scenario);
  const random = seeded(scenario.seed);
  const alive: { voice: ScenarioVoice; wasm: ReturnType<typeof createVoiceWasm> }[] = [];
  const hash = createBitsHash();
  const bend = nodeBend(rate);
  let frame = 0;
  blocks.forEach((n, block) => {
    before(block);
    const cents = scenario.bends?.[block];
    if (cents !== undefined) bend.set(cents);
    const lfos = scenario.lfos?.[block];
    if (lfos) shared.setLfos(lfos);
    const bendOfBlock = bend.block(n);
    voices.forEach((voice) => {
      if (voice.at === block)
        alive.push({
          voice,
          wasm: createVoiceWasm(scope, rate, production(voice.options), store, random, shared),
        });
    });
    alive.forEach(({ voice, wasm }) => {
      const routes = voice.routes?.[block];
      if (routes) wasm.setRoutes(routes);
      const filter = voice.filters?.[block];
      if (filter !== undefined) wasm.setFilter(filter);
      const velocity = voice.velocities?.[block];
      if (velocity) wasm.setVelocity(velocity);
      const noise = voice.noises?.[block];
      if (noise) wasm.setKnobs('noise', noise);
      const sub = voice.subs?.[block];
      if (sub) wasm.setKnobs('sub', sub);
      const warp = voice.warps?.[block];
      if (warp) wasm.setKnobs('warp', warp);
      const pan = voice.pans?.[block];
      if (pan) wasm.setKnobs('oscPan', pan);
      const [outL, outR] = [new Float32Array(n), new Float32Array(n)];
      // (the bend on the detunes, and as it is for the noise of Pitch Track)
      const row = typeof bendOfBlock === 'number' ? Float32Array.of(bendOfBlock) : bendOfBlock;
      wasm.process(frame, bend.bent(blockParams(voice, frame, n), bendOfBlock, n), outL, outR, row);
      expectFinite(name, block, outL);
      expectFinite(name, block, outR);
      hash.add(outL);
      hash.add(outR, false);
    });
    for (let i = alive.length - 1; i >= 0; i--) if (alive[i].wasm.ended) alive.splice(i, 1);
    frame += n;
  });
  // the voices still playing end (their processors are stopped): every version and mix table is given back
  alive.forEach(({ wasm }) => wasm.end());
  free(name);
  return hash.digest();
};

// the scenario as the voices of one node: the hash of the outputs of its voices (tapped) and of their sum, which
// must be the f32 sum of the voices in the order they were made. `trap`: that voice traps in that block (its
// params read past their end), it ends alone
const runScope = (name: string, scenario: Scenario, trap?: { block: number; voice: number }) => {
  const { rate, blocks, voices } = scenario;
  const { scope, store, shared, before, free } = scopeOf(scenario);
  const errors: unknown[] = [];
  const node = createVoiceScopeWasm(scope, rate, store, shared, seeded(scenario.seed), (error) =>
    errors.push(error)
  );
  node.tap(true);
  let trapped = false;
  const alive = new Map<number, ScenarioVoice>();
  const [hash, sum] = [createBitsHash(), createBitsHash()];
  let frame = 0;
  blocks.forEach((n, block) => {
    before(block);
    const cents = scenario.bends?.[block];
    if (cents !== undefined) node.setBend(cents);
    const lfos = scenario.lfos?.[block];
    if (lfos) shared.setLfos(lfos);
    voices.forEach((voice, id) => {
      if (voice.at !== block) return;
      node.on(id, production(voice.options), {});
      alive.set(id, voice);
    });
    alive.forEach((voice, id) => {
      const routes = voice.routes?.[block];
      if (routes) node.setRoutes(id, routes);
      const filter = voice.filters?.[block];
      if (filter !== undefined) node.setFilter(id, filter);
      const velocity = voice.velocities?.[block];
      if (velocity) node.setVelocity(id, velocity);
      const noise = voice.noises?.[block];
      if (noise) node.setKnobs(id, 'noise', noise);
      const sub = voice.subs?.[block];
      if (sub) node.setKnobs(id, 'sub', sub);
      const warp = voice.warps?.[block];
      if (warp) node.setKnobs(id, 'warp', warp);
      const pan = voice.pans?.[block];
      if (pan) node.setKnobs(id, 'oscPan', pan);
      const params = blockParams(voice, frame, n);
      if (trap?.block !== block || trap.voice !== id) node.params(id, params, n);
      else {
        // arrays of half a block: the core reads a block of each
        const half = Object.fromEntries(
          PARAM_NAMES.map((param) => [param, new Float32Array(n >> 1).fill(params[param][0])])
        ) as typeof params;
        node.params(id, half, n >> 1);
        trapped = true;
      }
    });
    const [outL, outR] = [new Float32Array(n), new Float32Array(n)];
    node.process(frame, outL, outR);
    const tapped = node.taps(n);
    const failed = trap?.block === block && alive.has(trap.voice);
    expect({ name, block, voices: tapped.map(({ voice }) => voice) }).toEqual({
      name,
      block,
      voices: [...alive.keys()].filter((id) => !failed || id !== trap.voice),
    });
    const [left, right] = [new Float32Array(n), new Float32Array(n)];
    tapped.forEach((voice) => {
      hash.add(voice.left);
      hash.add(voice.right, false);
      for (let i = 0; i < n; i++) {
        left[i] = Math.fround(left[i] + voice.left[i]);
        right[i] = Math.fround(right[i] + voice.right[i]);
      }
    });
    expectSameBits(name, block, 'sum left', left, outL);
    expectSameBits(name, block, 'sum right', right, outR);
    sum.add(outL);
    sum.add(outR, false);
    const ended = node.reports()?.ended ?? [];
    if (failed)
      expect({ name, block, ended }).toEqual({ name, block, ended: expect.arrayContaining([trap.voice]) });
    ended.forEach((id) => alive.delete(id));
    frame += n;
  });
  expect({ name, errors: errors.length }).toEqual({ name, errors: trapped ? 1 : 0 });
  // the voices still playing end with the node
  expect({ name, voices: node.stats().voices }).toEqual({ name, voices: alive.size });
  node.free();
  free(name);
  return { voices: hash.digest(), sum: sum.digest() };
};

// --- tables ---

const cycle = (size: number, harmonics: [number, number, number][]) =>
  Array.from({ length: size }, (_, n) =>
    harmonics.reduce((sum, [k, a, phase]) => sum + a * Math.sin((2 * Math.PI * k * n) / size + phase), 0)
  );
const sawFrame = (size: number, count: number, shift = 0) =>
  cycle(
    size,
    Array.from({ length: count }, (_, i): [number, number, number] => [i + 1, 1 / (i + 1), shift * (i + 1)])
  );
const SAW = sawFrame(2048, 1023);
const SINE = cycle(2048, [[1, 1, 0]]);
const SQUARE = cycle(
  2048,
  Array.from({ length: 512 }, (_, i): [number, number, number] => [2 * i + 1, 1 / (2 * i + 1), 0])
);

const FLAT: EnvelopeParams = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
const ENV: EnvelopeParams = { attack: 0.01, hold: 0.005, decay: 0.05, sustain: 0.6, release: 0.03 };
const osc = (config: Partial<VoiceOscOptions> = {}): VoiceOscOptions => ({
  table: 'a',
  unison: 1,
  phase: 0,
  phaseRand: 0,
  ...config,
});
const note = (options: Partial<VoiceOptions> = {}): VoiceOptions => ({
  osc: [osc(), null],
  start: 0,
  envelopes: [FLAT, FLAT, FLAT],
  envStart: 0,
  phrase: 0,
  routes: [],
  filter: null,
  ...options,
});
const RATE = 48000;
const quanta = (seconds: number, rate = RATE) => Array<number>(Math.ceil((seconds * rate) / 128)).fill(128);
const constant = (value: number) => () => value;
const perSample = (f: (frame: number) => number) => () => f;
const gateAt =
  (stop: number, value = 0) =>
  (frame: number, n: number) =>
    frame + n <= stop ? 1 : (i: number) => (i < stop ? 1 : value);

// --- LFOs ---

// an LFO as the main thread sends it: a sine of 0.2 s, retrig, by default
const lfo = (change: Partial<LfoWire> = {}): LfoWire => ({
  mode: RETRIG,
  delay: 0,
  rise: 0,
  smooth: 0,
  phase: 0,
  anchor: { time: 0, phase: 0, period: 0.2 },
  ...change,
});
// the first state of a node: LFO 1–4 of `lfos`, at once, with their tables (sines by default)
const lfosAtOnce = (lfos: Partial<LfoWire>[]): LfosState => ({
  at: 0,
  instantly: true,
  lfos: [0, 1, 2, 3].map((i) => lfo({ table: lfoTable('sine'), ...lfos[i] })),
});
const lfosFrom = (at: number, lfos: Partial<LfoWire>[]): LfosState => ({
  at,
  lfos: [0, 1, 2, 3].map((i) => lfo(lfos[i])),
});
const POINTS: LfoPoints = [
  [0, 0, 0],
  [0.1, 1, 4],
  [0.5, 0.6, -2],
  [0.5, 0.2, 0],
  [0.8, 0.9, 0],
];
const lfoRoute = (
  source: number,
  param: string,
  amount: number,
  change: Partial<VoiceRoute> = {}
): VoiceRoute => ({
  source,
  param,
  amount,
  min: 0,
  max: 1,
  ...change,
});

// S&H free (its steps the turns of the clock, not those since its note: a chord at 62.5 ms, two turns on), Phase and
// Smooth: a cycle of 35 ms from 0.45 of it
const FREE_SH: Partial<LfoWire> = { random: true, mode: FREE, phase: 0.2, smooth: 0.01 };
const FREE_SH_ANCHOR = { time: 0, phase: 0.45, period: 0.035 };

const LFO_GOLDEN: [string, Scenario][] = [
  [
    'LFO 1 on the gain: a new period, a new Phase, a new shape on the way',
    {
      rate: RATE,
      blocks: quanta(0.4),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({ routes: [lfoRoute(4, 'gain1', 0.5)] }),
          params: { frequency: constant(220), gain1: constant(0.25) },
        },
      ],
      lfos: {
        0: lfosAtOnce([]),
        40: lfosFrom((40 * 128 + 50) / RATE, [
          { anchor: nextAnchor([lfo().anchor], (40 * 128 + 50) / RATE, 0.05) },
        ]),
        80: lfosFrom((80 * 128 + 10) / RATE, [
          {
            anchor: nextAnchor([lfo().anchor], (40 * 128 + 50) / RATE, 0.05),
            phase: 0.3,
            table: lfoTable('triangle'),
          },
        ]),
      },
      seed: 21,
    },
  ],
  [
    'LFO 2 on the wave, ENV 2 on its Rate',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SINE, SAW, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [ENV, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.5, release: 0.1 }, FLAT],
            routes: [
              lfoRoute(5, 'position1', 1),
              lfoRoute(1, 'lfo2.rate', 2, { min: 1 / 32, max: 100, scale: 'log' }),
            ],
          }),
          params: { frequency: constant(110), gate: gateAt(10000, RELEASE_GATE + 0.2) },
        },
      ],
      lfos: { 0: lfosAtOnce([{}, { anchor: { time: 0, phase: 0.25, period: 0.15 } }]) },
      seed: 22,
    },
  ],
  [
    'a free LFO 3 on two notes, its Delay and Rise from each, on the spread',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      voices: [0, 30].map((at): ScenarioVoice => ({
        at,
        options: note({
          osc: [osc({ unison: 3 }), null],
          start: (at * 128) / RATE,
          envStart: (at * 128) / RATE,
          phrase: at,
          routes: [lfoRoute(6, 'spread1', 60, { max: 100 })],
        }),
        params: { frequency: constant(at === 0 ? 220 : 330) },
      })),
      lfos: {
        0: lfosAtOnce([
          {},
          {},
          { mode: FREE, delay: 0.03, rise: 0.05, anchor: { time: 0, phase: 0.6, period: 0.1 } },
        ]),
      },
      seed: 23,
    },
  ],
  [
    'a bipolar LFO 4 on the cutoff, smoothed, a shape of its own',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            filter: { type: 'lowpass', cutoff: 1200, resonance: 8, gain: 0 },
            routes: [lfoRoute(7, 'cutoff', 3, { min: 20, max: 20000, scale: 'log', bipolar: true })],
          }),
          params: { frequency: constant(110) },
        },
      ],
      lfos: { 0: lfosAtOnce([{}, {}, {}, { smooth: 0.01, table: lfoTable('sine', POINTS) }]) },
      seed: 24,
    },
  ],
  [
    'an LFO started again with the envelopes (mono), the velocity on its Delay',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [ENV, FLAT, FLAT],
            routes: [lfoRoute(4, 'gain1', -0.4), lfoRoute(3, 'lfo1.delay', 0.3, { max: 32, scale: 'pow' })],
            velocity: { level: 0.5, amp: 1 },
          }),
          params: {
            gate: (frame, n) => (frame + n <= 5000 ? 1 : (i) => (i < 5000 ? 1 : HELD_AGAIN_GATE)),
          },
        },
      ],
      lfos: { 0: lfosAtOnce([{ delay: 0.02, anchor: { time: 0, phase: 0, period: 0.05 } }]) },
      seed: 25,
    },
  ],
  [
    'S&H: LFO 1 on the cutoff smoothed, a free LFO 2 on the gain, started again (mono) on the next seed',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [ENV, FLAT, FLAT],
            seed: noteSeed(1),
            filter: { type: 'lowpass', cutoff: 1200, resonance: 8, gain: 0 },
            routes: [
              lfoRoute(4, 'cutoff', 3, { min: 20, max: 20000, scale: 'log', bipolar: true }),
              lfoRoute(5, 'gain1', -0.4),
            ],
          }),
          params: {
            frequency: constant(110),
            gate: (frame, n) => (frame + n <= 7000 ? 1 : (i) => (i < 7000 ? 1 : HELD_AGAIN_GATE)),
          },
        },
      ],
      lfos: {
        0: lfosAtOnce([
          {
            random: true,
            table: lfoTable('random'),
            smooth: 0.02,
            anchor: { time: 0, phase: 0, period: 0.04 },
          },
          {
            random: true,
            table: lfoTable('random'),
            mode: FREE,
            anchor: { time: 0, phase: 0.3, period: 0.03 },
          },
        ]),
      },
      seed: 26,
    },
  ],
  [
    'S&H: a free LFO 1 on a chord that starts late, one of its voices started again (a steal), across a new Rate',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      voices: [
        {
          at: 23,
          options: note({
            start: 3000 / RATE,
            envStart: 3000 / RATE,
            seed: noteSeed(2),
            routes: [lfoRoute(4, 'gain1', -0.5)],
          }),
          params: {
            frequency: constant(220),
            gate: (frame, n) => (frame + n <= 9000 ? 1 : (i) => (i < 9000 ? 1 : HELD_AGAIN_GATE)),
          },
        },
        {
          at: 23,
          options: note({
            start: 3000 / RATE,
            envStart: 3000 / RATE,
            seed: noteSeed(3),
            filter: { type: 'lowpass', cutoff: 1500, resonance: 4, gain: 0 },
            routes: [lfoRoute(4, 'cutoff', 2, { min: 20, max: 20000, scale: 'log', bipolar: true })],
          }),
          params: { frequency: constant(330) },
        },
      ],
      lfos: {
        0: lfosAtOnce([{ ...FREE_SH, table: lfoTable('random'), anchor: FREE_SH_ANCHOR }]),
        40: lfosFrom((40 * 128 + 50) / RATE, [
          { ...FREE_SH, anchor: nextAnchor([FREE_SH_ANCHOR], (40 * 128 + 50) / RATE, 0.021) },
        ]),
      },
      seed: 27,
    },
  ],
];

const GOLDEN: [string, Scenario][] = [
  ...[1, 2, 5, 8].flatMap((unison) =>
    [0, 1].map((phaseRand): [string, Scenario] => [
      `unison ${unison}, phase rand ${phaseRand}`,
      {
        rate: RATE,
        blocks: quanta(0.1),
        tables: { a: [SAW] },
        voices: [
          {
            at: 0,
            options: note({ osc: [osc({ unison, phaseRand }), null] }),
            params: { spread1: constant(30) },
          },
        ],
        seed: unison,
      },
    ])
  ),
  [
    'a position that moves, down across the frames, then stays',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SINE, SAW, SQUARE, SAW.map((v) => -v)] },
      voices: [
        {
          at: 0,
          options: note(),
          params: {
            frequency: constant(110),
            position1: (frame) => (frame < 6000 ? perSample((f) => 1 - f / 6000)() : 0.4),
          },
        },
      ],
      seed: 1,
    },
  ],
  [
    'a glide, above the nyquist and back',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      voices: [{ at: 0, options: note(), params: { frequency: perSample((f) => 50 * 2 ** (f / 900)) } }],
      seed: 1,
    },
  ],
  [
    'released, its envelope to 0',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({ envelopes: [ENV, FLAT, FLAT] }),
          params: { gate: gateAt(3000, RELEASE_GATE + 0.04) },
        },
      ],
      seed: 1,
    },
  ],
  [
    'started again (mono), then stolen',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({ envelopes: [ENV, ENV, FLAT] }),
          params: {
            gate: (frame, n) =>
              frame + n <= 2000 ? 1 : (i) => (i < 2000 ? 1 : i < 4500 ? HELD_AGAIN_GATE : i < 7000 ? 1 : -1),
          },
        },
      ],
      seed: 1,
    },
  ],
  [
    'a legato phrase and a voice that came late',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW], b: [SQUARE] },
      voices: [
        {
          at: 0,
          options: note({ envelopes: [ENV, FLAT, FLAT], phrase: 1 }),
          params: { gate: gateAt(6000, RELEASE_GATE + 0.12) },
        },
        {
          at: 20,
          options: note({
            osc: [osc({ table: 'b', unison: 3, phaseRand: 0.5 }), null],
            start: 2560 / RATE,
            envStart: 0,
            envelopes: [ENV, FLAT, FLAT],
            phrase: 1,
          }),
          params: { frequency: constant(330), spread1: constant(12) },
        },
        {
          at: 30,
          options: note({ start: 3000 / RATE, envStart: 3000 / RATE, phrase: 2 }),
          params: { frequency: constant(550) },
        },
      ],
      seed: 4,
    },
  ],
  ...(
    ['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass'] as const
  ).map((type): [string, Scenario] => [
    `the ${type} filter with its cutoff moved by ENV 2`,
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [FLAT, { attack: 0.03, hold: 0, decay: 0.05, sustain: 0.3, release: 0.1 }, FLAT],
            filter: { type, cutoff: 800, resonance: 6, gain: 6 },
            routes: [{ source: 1, param: 'cutoff', amount: 3, min: 20, max: 20000, scale: 'log' }],
          }),
          params: { frequency: constant(110) },
          filters: { 20: { type, cutoff: 3000, resonance: 3, gain: -6 } },
        },
      ],
      seed: 1,
    },
  ]),
  ...MODEL_FILTER_TYPES.map((type, k): [string, Scenario] => [
    `the ${type} filter with its cutoff moved by ENV 2, its Drive and Var by LFO 1`,
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [FLAT, { attack: 0.03, hold: 0, decay: 0.05, sustain: 0.3, release: 0.1 }, FLAT],
            filter: { type, cutoff: 800, resonance: 60, gain: 0, drive: 30, variation: 40 },
            routes: [
              { source: 1, param: 'cutoff', amount: 3, min: 20, max: 20000, scale: 'log' },
              { source: 4, param: 'drive', amount: 40, min: 0, max: 100 },
              { source: 4, param: 'variation', amount: -30, min: 0, max: 100 },
            ],
          }),
          params: { frequency: constant(110) },
          filters: { 20: { type, cutoff: 3000, resonance: 20 + k, gain: 0, drive: 70, variation: 90 } },
        },
      ],
      seed: 1,
    },
  ]),
  // a cutoff that moves alone: between the designs of the cells of its grid (ENV 2 sweeping it of one voice, LFO 1
  // of the other, whose knob then glides up: two in the lanes of one), from 300 Hz past 10 kHz
  ...MODEL_FILTER_TYPES.map((type, k): [string, Scenario] => [
    `the ${type} filter with its cutoff alone moved by ENV 2 and LFO 1, its knob gliding`,
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW] },
      voices: [0, 1].map((voice) => ({
        at: voice * 0.004,
        options: note({
          envelopes: [FLAT, { attack: 0.04, hold: 0, decay: 0.06, sustain: 0.2, release: 0.1 }, FLAT],
          filter: { type, cutoff: 300, resonance: 50 + k, gain: 0, drive: 0, variation: 40 },
          routes: [
            voice
              ? { source: 4, param: 'cutoff', amount: 4, min: 20, max: 20000, scale: 'log', bipolar: true }
              : { source: 1, param: 'cutoff', amount: 5, min: 20, max: 20000, scale: 'log' },
          ],
        }),
        params: { frequency: constant(110 * (voice + 1)) },
        filters: { 25: { type, cutoff: 2400, resonance: 50 + k, gain: 0, drive: 0, variation: 40 } },
      })),
      lfos: { 0: lfosAtOnce([{ anchor: { time: 0, phase: 0, period: 0.06 } }]) },
      seed: 3,
    },
  ]),
  // nearly without resonance the poles of a prototype are real: ENV 2 sweeps the cutoff down from the top through
  // where its second pole meets the root of the delay and, with a little resonance, where the pair lands (Res in %)
  ...(
    [
      ['low12', 0],
      ['low24', 0],
      ['low18', 0.05],
      ['high24', 0.1],
      ['band12', 0.3],
      ['peak24', 0],
      ['notch12', 0.6],
      ['loweq12', 0],
      // (with some resonance: through where the real root of the prototype passes its pair)
      ['low12', 2],
      ['low24', 5],
      ['notch24', 3],
      ['peak24', 50],
    ] as const
  ).map(([type, resonance]): [string, Scenario] => [
    `the ${type} filter at Res ${resonance} % with its cutoff swept down from the top by ENV 2`,
    {
      rate: RATE,
      blocks: quanta(0.12),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            envelopes: [FLAT, { attack: 0, hold: 0, decay: 0.1, sustain: 0, release: 0.1 }, FLAT],
            filter: { type, cutoff: 284, resonance, gain: 0, drive: 0, variation: 50 },
            routes: [{ source: 1, param: 'cutoff', amount: 6.3, min: 20, max: 22050, scale: 'log' }],
          }),
          params: { frequency: constant(110) },
        },
      ],
      seed: 5,
    },
  ]),
  ...(
    [
      ['lowpass', 'ladder24'],
      ['ladder12', 'high18'],
      ['low24', 'bandpass'],
      ['loweq6', 'peak12'],
    ] as const
  ).map(([from, to]): [string, Scenario] => [
    `a change of the filter from ${from} to ${to} on a playing note: a crossfade`,
    {
      rate: RATE,
      blocks: quanta(0.12),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            filter: {
              type: from,
              cutoff: 1200,
              resonance: isWebFilterType(from) ? 6 : 50,
              gain: 3,
              drive: 10,
            },
          }),
          params: { frequency: constant(147) },
          filters: {
            18: { type: to, cutoff: 1800, resonance: isWebFilterType(to) ? 4 : 70, gain: 3, variation: 50 },
          },
        },
      ],
      seed: 2,
    },
  ]),
  [
    'routes to the wave, the gain and the spread, changed on the note',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SINE, SAW, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 4 }), osc({ unison: 2, phase: 0.3 })],
            envelopes: [ENV, { attack: 0.05, hold: 0, decay: 0.1, sustain: 0.2, release: 0.2 }, ENV],
            routes: [
              { source: 1, param: 'position1', amount: 1, min: 0, max: 1 },
              { source: 2, param: 'gain2', amount: -0.5, min: 0, max: 1 },
              { source: 1, param: 'spread1', amount: 40, min: 0, max: 100 },
            ],
          }),
          params: { spread1: constant(10), detune2: constant(-1200) },
          routes: { 30: [{ source: 2, param: 'position1', amount: -0.5, min: 0, max: 1 }] },
        },
      ],
      seed: 2,
    },
  ],
  [
    'pitch env: ENV 2 on the detune of osc 1, 36 semitones down to the note in 80 ms; osc 2 a fifth up, -7 cents',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SINE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc(), osc({ unison: 3 })],
            envelopes: [ENV, { attack: 0, hold: 0, decay: 0.08, sustain: 0, release: 0.1 }, FLAT],
            routes: [{ source: 1, param: 'pitch1', amount: 3600, min: -12000, max: 12000 }],
          }),
          params: { frequency: constant(55), detune2: constant(693), spread2: constant(15) },
        },
      ],
      seed: 6,
    },
  ],
  [
    'a new version of the table, crossfaded; the table removed',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      versions: { 10: [['a', [SQUARE]]], 40: [['a', null]] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 3, phaseRand: 1 }), null] }),
          params: { spread1: constant(20) },
        },
        {
          at: 45,
          options: note({ start: (45 * 128) / RATE, envStart: (45 * 128) / RATE, phrase: 3 }),
          params: {},
        },
      ],
      seed: 5,
    },
  ],
  [
    'a table of one frame, a silent table',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW], z: [[0, 0]] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc(), osc({ table: 'z', unison: 2 })] }),
          params: { position1: perSample((f) => (f % 500) / 500) },
        },
      ],
      seed: 1,
    },
  ],
  [
    'a chord over the mix budget',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW, SQUARE], b: [SQUARE] },
      voices: Array.from({ length: 12 }, (_, i) => ({
        at: 0,
        options: note({
          osc: [osc({ unison: 8, phaseRand: 1, phase: 0.5 }), osc({ table: 'b', unison: 8, phaseRand: 1 })],
          phrase: 10 + i,
        }),
        params: {
          frequency: constant(110 * 2 ** (i / 12)),
          position1: constant(0.5),
          spread1: constant(25),
          spread2: constant(35),
          detune2: constant(-1200),
        },
      })),
      seed: 6,
    },
  ],
  [
    '96 kHz, blocks of 256',
    {
      rate: 96000,
      blocks: Array<number>(40).fill(256),
      tables: { a: [SAW, SINE] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 6, phaseRand: 1 }), null] }),
          params: { spread1: constant(15), position1: constant(0.3) },
        },
      ],
      seed: 7,
    },
  ],
  [
    'a table played expanded (a morph mark) under a moving position: its 256 frames one by one',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: expandFrames([SINE, SAW, SQUARE]).map((frame) => Array.from(frame)) },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 3 }), null] }),
          params: {
            spread1: constant(20),
            position1: perSample((frame) => 0.5 + 0.5 * Math.sin(frame / 1500)),
          },
        },
      ],
      seed: 9,
    },
  ],
  [
    'a shaped unison: blend, width, a stack, a random detune, a position spread; into a new version',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW, SQUARE, SINE] },
      versions: { 20: [['a', [SQUARE, SAW, SINE]]] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [
              osc({
                unison: 7,
                phaseRand: 1,
                unisonShape: {
                  width: 0.4,
                  stack: '12+7x2',
                  detune: 'random',
                  positionSpread: 0.6,
                },
              }),
              osc({ unison: 4, unisonShape: { ...UNISON_SHAPE, stack: 'center-12' } }),
            ],
          }),
          params: {
            spread1: constant(40),
            spread2: constant(0),
            position1: perSample((frame) => 0.5 + 0.4 * Math.sin(frame / 2000)),
            gain2: perSample((frame) => 0.5 + 0.5 * Math.cos(frame / 700)),
            blend1: constant(0.8),
            blend2: constant(0.1),
          },
        },
      ],
      seed: 8,
    },
  ],
  [
    'a blend that moves: the knob glides (u5), ENV 2 moves it (u4 at a width); into a new version',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW, SQUARE] },
      versions: { 25: [['a', [SQUARE, SAW]]] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [
              osc({ unison: 5, phaseRand: 1 }),
              osc({ unison: 4, unisonShape: { ...UNISON_SHAPE, width: 0.5 } }),
            ],
            envelopes: [ENV, { attack: 0.02, hold: 0, decay: 0.08, sustain: 0.3, release: 0.1 }, FLAT],
            routes: [{ source: 1, param: 'blend2', amount: -0.8, min: 0, max: 1 }],
          }),
          params: {
            spread1: constant(30),
            spread2: constant(20),
            detune2: constant(-1200),
            // the knob from 0.5 to 0.9 as the synth glides it (a target of 3.3 ms, then set there)
            blend1: perSample((frame) =>
              frame < 2048 ? 0.5 : frame < 3008 ? 0.9 - 0.4 * Math.exp(-(frame - 2048) / 160) : 0.9
            ),
            blend2: constant(0.9),
          },
        },
      ],
      seed: 26,
    },
  ],
  [
    'the amp of a velocity under ENV 1, two notes of their own',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW, SQUARE] },
      voices: [0, 6].map((at, k) => ({
        at,
        options: note({
          osc: [osc({ unison: 3, phaseRand: 1 }), null],
          envelopes: [ENV, FLAT, FLAT],
          velocity: { level: [0.3, 0.8][k], amp: [0.35, 0.9][k] },
        }),
        params: {
          frequency: constant([220, 330][k]),
          spread1: constant(12),
          position1: constant(0.4),
          gate: gateAt(4096 + 1024 * k),
        },
      })),
      seed: 10,
    },
  ],
  [
    'VELO on the cutoff, the wave and the gain: one value for the note',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW, SQUARE, SINE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 2 }), null],
            envelopes: [ENV, ENV, FLAT],
            filter: { type: 'lowpass', cutoff: 400, resonance: 6, gain: 0 },
            routes: [
              { source: 3, param: 'cutoff', amount: 4, min: 20, max: 20000, scale: 'log' },
              { source: 3, param: 'position1', amount: 0.5, min: 0, max: 1 },
              { source: 1, param: 'gain1', amount: -0.3, min: 0, max: 1 },
              { source: 3, param: 'gain1', amount: 0.2, min: 0, max: 1 },
            ],
            velocity: { level: 0.7, amp: 0.85 },
          }),
          params: { frequency: constant(110), spread1: constant(8), position1: constant(0.2) },
        },
      ],
      seed: 11,
    },
  ],
  [
    'a note takes the voice over (mono): its VELO and its amp glide to its velocity',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW, SINE, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 4, phaseRand: 1 }), null],
            envelopes: [ENV, FLAT, FLAT],
            routes: [{ source: 3, param: 'position1', amount: 0.8, min: 0, max: 1 }],
            velocity: { level: 0.2, amp: 0.4 },
          }),
          params: {
            frequency: (frame) => (frame < 3000 ? 220 : frame < 6000 ? 330 : 247),
            spread1: constant(20),
          },
          velocities: { 23: { level: 0.9, amp: 1 }, 47: { level: 0.5, amp: 0.6 } },
        },
      ],
      seed: 12,
    },
  ],
  [
    'the pitch bend of the node: every voice, gliding to each value, a voice made later bent too',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 3 }), osc({ unison: 2 })] }),
          params: { frequency: constant(220), spread1: constant(12), detune2: constant(-1200) },
        },
        {
          at: 20,
          options: note({ start: (20 * 128) / RATE }),
          params: { frequency: constant(330), position1: constant(0.6) },
        },
      ],
      bends: { 4: 200, 12: -1200, 16: -700, 30: 0 },
      seed: 10,
    },
  ],
];

// --- random scenarios ---

const between = (random: Random, min: number, max: number) => min + random() * (max - min);
const KNOBS: [string, number, number, ('log' | 'pow')?][] = [
  ['position1', 0, 1],
  ['spread1', 0, 100],
  ['gain1', 0, 1],
  ['position2', 0, 1],
  ['spread2', 0, 100],
  ['gain2', 0, 1],
  ['blend1', 0, 1],
  ['blend2', 0, 1],
  ['cutoff', 20, 20000, 'log'],
  ['resonance', -12, 24],
  ['gain', -24, 24],
  ['drive', 0, 100],
  ['variation', 0, 100],
  ['pitch1', -1200, 1200],
  ['fine2', -100, 100],
  ['lfo1.rate', 1 / 32, 100, 'log'],
  ['lfo2.delay', 0, 32, 'pow'],
  ['lfo3.rise', 0, 32, 'pow'],
  ['lfo4.smooth', 0, 0.5, 'pow'],
  ['lfo1.phase', 0, 1],
  ['noise.level', 0, 1],
  ['noise.pan', -1, 1],
  ['noise.pitch', -4800, 4800],
  ['noise.fine', -100, 100],
];

const randomEnvelope = (random: Random): EnvelopeParams => {
  const time = () =>
    random() < 0.3 ? 0 : random() < 0.7 ? between(random, 0, 0.05) : between(random, 0, 0.5);
  return {
    attack: time(),
    hold: time(),
    decay: time(),
    sustain: random() < 0.2 ? pick(random, [0, 1]) : random(),
    release: time(),
  };
};
const randomRoutes = (random: Random): VoiceRoute[] =>
  Array.from({ length: Math.floor(random() * 4) }, () => {
    const [param, min, max, scale] = pick(random, KNOBS);
    return {
      // ENV 1–3, VELO or LFO 1–4 (an LFO on a knob of an LFO: left out)
      source: Math.floor(random() * 8),
      param,
      amount: (random() * 2 - 1) * (scale === 'log' ? 4 : scale === 'pow' ? 1 : max - min),
      min,
      max,
      ...(scale && { scale }),
      ...(random() < 0.3 && { bipolar: true }),
    };
  });
// random LFOs: their shapes, modes and knobs, periods of 10 ms to 2 s
const randomLfo = (random: Random, at: number): LfoWire => ({
  mode: random() < 0.5 ? RETRIG : FREE,
  delay: random() < 0.6 ? 0 : between(random, 0, 0.1),
  rise: random() < 0.6 ? 0 : between(random, 0, 0.2),
  smooth: random() < 0.6 ? 0 : between(random, 0, 0.1),
  phase: random() < 0.5 ? 0 : random(),
  anchor: { time: at, phase: random(), period: 0.01 * 200 ** random() },
  ...(random() < 0.7 && {
    table:
      random() < 0.8
        ? lfoTable(pick(random, ['sine', 'triangle', 'saw-up', 'saw-down', 'square'] as const))
        : lfoTable('sine', [
            [0, random(), between(random, -10, 10)],
            [random(), random(), 0],
          ]),
  }),
});
const randomLfos = (random: Random, blocks: number[], rate: number): Record<number, LfosState> => {
  const lfos: Record<number, LfosState> = {
    0: {
      at: 0,
      instantly: true,
      lfos: [0, 1, 2, 3].map(() => ({ table: lfoTable('sine'), ...randomLfo(random, 0) })),
    },
  };
  if (random() < 0.5) {
    const block = Math.floor(random() * blocks.length);
    const at = (blocks.slice(0, block).reduce((a, b) => a + b, 0) + random() * 200) / rate;
    lfos[block] = { at, lfos: [0, 1, 2, 3].map(() => randomLfo(random, at)) };
  }
  return lfos;
};
const randomFilter = (random: Random): VoiceFilterOptions | null => {
  if (random() < 0.4) return null;
  // a model type half of the time: its Res, Drive and Var in %
  if (random() < 0.5)
    return {
      type: pick(random, MODEL_FILTER_TYPES),
      cutoff: 20 * 2 ** (random() * 10),
      resonance: between(random, 0, 100),
      gain: 0,
      drive: random() < 0.5 ? 0 : between(random, 0, 100),
      variation: between(random, 0, 100),
    };
  return {
    type: pick(random, WEB_FILTER_TYPES),
    cutoff: 20 * 2 ** (random() * 10),
    resonance: between(random, -6, 20),
    gain: between(random, -18, 18),
  };
};
const randomFrames = (random: Random) =>
  Array.from({ length: 1 + Math.floor(random() * (random() < 0.5 ? 1 : 6)) }, (_, k) => {
    const size = pick(random, [2048, 2048, 1024, 256, 64, 16]);
    return sawFrame(size, Math.max(1, Math.floor(random() * (size / 2 - 1))), k * random());
  });
// a param of the blocks: constant, a ramp, or an LFO over the samples
const randomParam = (random: Random, min: number, max: number, log = false): ParamBlock => {
  const value = () => (log ? min * (max / min) ** random() : between(random, min, max));
  const kind = random();
  if (kind < 0.6) {
    const v = value();
    return () => v;
  }
  const [a, b] = [value(), value()];
  const period = between(random, 200, 20000);
  if (kind < 0.8) return () => (f) => a + (b - a) * (0.5 + 0.5 * Math.sin(f / period));
  // a value that steps once in a while (the voice is steady between)
  return (frame) => (Math.floor(frame / period) % 2 ? a : b);
};
const randomGate = (random: Random, frames: number): ParamBlock => {
  const events: [number, number][] = [];
  let at = Math.floor(random() * frames);
  while (at < frames && events.length < 4) {
    const kind = random();
    const value =
      kind < 0.3
        ? RELEASE_GATE + random() * 0.2
        : kind < 0.45
          ? 0
          : kind < 0.65
            ? HELD_AGAIN_GATE
            : kind < 0.8
              ? 1
              : -1;
    events.push([at, value]);
    at += Math.floor(random() * frames);
  }
  const valueAt = (i: number) => {
    let value = 1;
    for (const [frame, v] of events) if (i >= frame) value = v;
    return value;
  };
  return (frame, n) => {
    const first = valueAt(frame);
    for (let i = 1; i < n; i++) if (valueAt(frame + i) !== first) return valueAt;
    return first;
  };
};

// the knobs of a noise (the cents past the range of Pitch now and then: Pitch Track on a high note)
const randomNoiseKnobs = (random: Random): VoiceNoiseKnobs => ({
  level: random(),
  pan: between(random, -1, 1),
  cents: random() < 0.1 ? between(random, -12000, 12000) : between(random, -4800, 4800),
});
// a noise of a voice: the sample of the scope, or one the store hasn't (silent)
const randomNoise = (random: Random): VoiceNoiseOptions => ({
  sample: random() < 0.9 ? 'n' : 'm',
  loop: random() < 0.6,
  keytrack: random() < 0.3,
  start: random() < 0.5 ? 0 : random(),
  rand: random() < 0.5 ? 0 : random(),
  ...randomNoiseKnobs(random),
});

// the knobs of a sub (Octave and Coarse together)
const randomSubKnobs = (random: Random): VoiceSubKnobs => ({
  level: random(),
  pan: random() < 0.4 ? 0 : between(random, -1, 1),
  cents: random() < 0.3 ? 0 : between(random, -11200, 11200),
});
// a sub of a voice: a shape of the scope, the sine of the store, or a table the store hasn't (silent); its routes
const randomSub = (random: Random): { sub: VoiceSubOptions; routes: VoiceRoute[] } => ({
  sub: {
    table: pick(random, [null, 'sub:saw', 'sub:pulse', 'sub:triangle', 'sub:none']),
    phase: random(),
    contiguous: random() < 0.4,
    ...randomSubKnobs(random),
  },
  // each knob in a route now and then: [its param, the range of its amount, its bounds]
  routes: (
    [
      ['sub.crs', 2400, -6400, 6400],
      ['sub.pan', 1, -1, 1],
      ['sub.level', 1, 0, 1],
    ] as const
  ).flatMap(([param, amount, min, max]) =>
    random() < 0.3
      ? [{ source: Math.floor(random() * 8), param, amount: between(random, -amount, amount), min, max }]
      : []
  ),
});
// the tables of shapes of the sub (`sub:<shape>`)
const subShapes = (...shapes: Exclude<SubShape, 'sine'>[]): Record<string, number[][]> =>
  Object.fromEntries(shapes.map((shape) => [`sub:${shape}`, [Array.from(subShapeFrame(shape))]]));
// the shapes of the sub a scenario may play
const SUB_TABLES = subShapes('saw', 'pulse', 'triangle');

// the Warp of an oscillator now and then (a mode, Off too, and a knob), of the stream of the warp; PD (the last mode)
// now and then in place of the one drawn, of a stream of its own (the modes before it drawn as they were)
const PD_MODE = WARP_MODES.indexOf('pd-osc');
const modeOf = (random: Random, pd: Random) => {
  const mode = Math.floor(random() * PD_MODE);
  return pd() < 0.15 ? PD_MODE : mode;
};
const randomWarp = (random: Random, pd: Random) =>
  random() < 0.4
    ? {
        warpMode: modeOf(random, pd),
        warp: random() < 0.1 ? pick(random, [0, 0.5, 1]) : random(),
      }
    : {};
const randomWarpKnobs = (random: Random, pd: Random): VoiceWarpKnobs => ({
  mode1: modeOf(random, pd),
  warp1: random(),
  mode2: modeOf(random, pd),
  warp2: random(),
});

// the pan of an oscillator now and then (a side too), of the stream of the pan
const randomPan = (random: Random) =>
  random() < 0.4 ? { pan: random() < 0.1 ? pick(random, [-1, 1]) : between(random, -1, 1) } : {};

const randomScenario = (random: Random, seed: number): Scenario => {
  // (the subs, the warp and the pan from streams of their own: the scenarios of before draw as they did)
  const subRandom = seeded(seed * 6151 + 1);
  const warpRandom = seeded(seed * 7919 + 3);
  const panRandom = seeded(seed * 7919 + 5);
  const pdRandom = seeded(seed * 7919 + 7);
  const rate = pick(random, [44100, 48000, 48000, 96000]);
  const blocks = Array.from({ length: 8 + Math.floor(random() * 40) }, () =>
    random() < 0.95 ? 128 : pick(random, [64, 256, 512])
  );
  const frames = blocks.reduce((a, b) => a + b, 0);
  const tables: Record<string, number[][]> = {
    a: randomFrames(random),
    b: randomFrames(random),
    ...SUB_TABLES,
  };
  // a sample of noise, mono or stereo, from a few frames (a level or two) to 0.3 s
  const length = random() < 0.2 ? 1 + Math.floor(random() * 300) : 300 + Math.floor(random() * 13000);
  const samples = {
    n: Array.from({ length: random() < 0.5 ? 1 : 2 }, () =>
      Array.from({ length }, () => (random() < 0.01 ? pick(random, [1, -1, 0]) : random() - 0.5))
    ),
  };
  const versions: Scenario['versions'] = {};
  if (random() < 0.3)
    versions[Math.floor(random() * blocks.length)] = [
      [pick(random, ['a', 'b', 'c']), random() < 0.8 ? randomFrames(random) : null],
    ];
  const bends: Record<number, number> = {};
  if (random() < 0.3) bends[Math.floor(random() * blocks.length)] = between(random, -2400, 2400);
  const voices = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, index): ScenarioVoice => {
    const at = Math.floor(random() * blocks.length * 0.6);
    const atFrame = blocks.slice(0, at).reduce((a, b) => a + b, 0);
    // on time, a little later, or late (its node came after its start)
    const start = Math.max(0, atFrame + Math.floor((random() - 0.3) * 400)) / rate;
    const legato = index > 0 && random() < 0.25;
    const oscOf = (): VoiceOscOptions | null =>
      random() < 0.2
        ? null
        : {
            table: pick(random, ['a', 'b', 'c']),
            unison: 1 + Math.floor(random() * 8),
            phase: random(),
            phaseRand: random() < 0.5 ? 0 : random(),
            ...(random() < 0.3 && {
              unisonShape: {
                width: random(),
                stack: pick(random, [...UNISON_STACKS]),
                detune: pick(random, [...UNISON_DETUNES]),
                positionSpread: random() < 0.5 ? 0 : between(random, -1, 1),
              },
            }),
          };
    const routes = randomRoutes(random);
    const message: Record<number, VoiceRoute[]> = {};
    if (random() < 0.3) message[at + Math.floor(random() * 10)] = randomRoutes(random);
    const filters: Record<number, VoiceFilterOptions | null> = {};
    if (random() < 0.3) filters[at + Math.floor(random() * 10)] = randomFilter(random);
    const randomVelocity = (): VoiceVelocity => ({ level: random(), amp: random() < 0.3 ? 1 : random() });
    const velocity = random() < 0.6 ? randomVelocity() : undefined;
    const velocities: Record<number, VoiceVelocity> = {};
    if (random() < 0.3) velocities[at + Math.floor(random() * 10)] = randomVelocity();
    const noise = random() < 0.4 ? randomNoise(random) : null;
    const noises: Record<number, VoiceNoiseKnobs> = {};
    if (noise && random() < 0.4) noises[at + Math.floor(random() * 10)] = randomNoiseKnobs(random);
    const sub = subRandom() < 0.4 ? randomSub(subRandom) : null;
    const subs: Record<number, VoiceSubKnobs> = {};
    if (sub && subRandom() < 0.4) subs[at + Math.floor(subRandom() * 10)] = randomSubKnobs(subRandom);
    const oscs = [oscOf(), oscOf()].map(
      (osc) => osc && { ...osc, ...randomWarp(warpRandom, pdRandom), ...randomPan(panRandom) }
    );
    const warps: Record<number, VoiceWarpKnobs> = {};
    if (warpRandom() < 0.3) warps[at + Math.floor(warpRandom() * 10)] = randomWarpKnobs(warpRandom, pdRandom);
    const warpRoutes = (['warp1', 'warp2'] as const).flatMap((param) =>
      warpRandom() < 0.3
        ? [
            {
              source: Math.floor(warpRandom() * 8),
              param,
              amount: between(warpRandom, -1, 1),
              min: 0,
              max: 1,
            },
          ]
        : []
    );
    const pans: Record<number, VoiceOscPanKnobs> = {};
    if (panRandom() < 0.3)
      pans[at + Math.floor(panRandom() * 10)] = {
        pan1: between(panRandom, -1, 1),
        pan2: between(panRandom, -1, 1),
      };
    const panRoutes = (['pan1', 'pan2'] as const).flatMap((param) =>
      panRandom() < 0.3
        ? [
            {
              source: Math.floor(panRandom() * 8),
              param,
              amount: between(panRandom, -2, 2),
              min: -1,
              max: 1,
              ...(panRandom() < 0.5 && { bipolar: true }),
            },
          ]
        : []
    );
    return {
      at,
      options: {
        osc: oscs,
        noise,
        sub: sub?.sub ?? null,
        start,
        envelopes: [randomEnvelope(random), randomEnvelope(random), randomEnvelope(random)],
        envStart: legato ? Math.max(0, start - random() * 0.05) : start,
        phrase: legato ? 0 : index,
        routes: [...routes, ...(sub?.routes ?? []), ...warpRoutes, ...panRoutes],
        filter: randomFilter(random),
        ...(velocity && { velocity }),
      },
      params: {
        frequency: randomParam(random, 20, random() < 0.1 ? 40000 : 8000, true),
        gate: randomGate(random, frames),
        position1: randomParam(random, 0, 1),
        position2: randomParam(random, 0, 1),
        detune1: randomParam(random, -1200, 1200),
        detune2: randomParam(random, -2400, 0),
        spread1: randomParam(random, 0, random() < 0.2 ? 0 : 60),
        spread2: randomParam(random, 0, 60),
        gain1: randomParam(random, 0, 1),
        gain2: randomParam(random, 0, 1),
        blend1: randomParam(random, 0, 1),
        blend2: randomParam(random, 0, 1),
      },
      routes: message,
      filters,
      velocities,
      noises,
      subs,
      warps,
      pans,
    };
  });
  return {
    rate,
    blocks,
    tables,
    samples,
    versions,
    voices,
    bends,
    lfos: randomLfos(random, blocks, rate),
    seed,
  };
};

// --- noise ---

// a sample of noise at 44.1 kHz (seeded white noise over a sine), `channels` of `seconds`
const noiseSample = (seed: number, seconds: number, channels = 1) => {
  const random = seeded(seed);
  return Array.from({ length: channels }, (_, c) =>
    Array.from(
      { length: Math.round(seconds * 44100) },
      (_, i) => 0.4 * (random() - 0.5) + 0.3 * Math.sin((2 * Math.PI * (220 + 110 * c) * i) / 44100)
    )
  );
};
const NOISE: VoiceNoiseOptions = {
  sample: 'n',
  loop: true,
  keytrack: false,
  start: 0,
  rand: 0,
  level: 0.8,
  pan: 0,
  cents: 0,
};
const noisy = (noise: Partial<VoiceNoiseOptions>, options: Partial<VoiceOptions> = {}) =>
  note({ osc: [null, null], noise: { ...NOISE, ...noise }, ...options });

const NOISE_GOLDEN: [string, Scenario][] = [
  [
    'noise: a stereo loop from a random start, panned, through a lowpass, with osc 1',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW] },
      samples: { n: noiseSample(1, 0.12, 2) },
      voices: [
        {
          at: 0,
          options: noisy(
            { start: 0.3, rand: 0.7, pan: 0.4 },
            {
              osc: [osc(), null],
              filter: { type: 'lowpass', cutoff: 3000, resonance: 6, gain: 0 },
            }
          ),
          params: { frequency: constant(110) },
        },
      ],
      seed: 21,
    },
  ],
  [
    'noise: a mono one-shot up an octave and a half (its levels) and down two at 44.1 kHz, released',
    {
      rate: 44100,
      blocks: quanta(0.25, 44100),
      tables: {},
      samples: { n: noiseSample(2, 0.05) },
      voices: [
        {
          at: 0,
          options: noisy({ loop: false, cents: 1800 }, { envelopes: [ENV, FLAT, FLAT] }),
          params: { gate: gateAt(4000) },
        },
        {
          at: 3,
          options: noisy({ loop: false, cents: -2400, level: 1 }, { start: (3 * 128) / 44100, phrase: 1 }),
          params: {},
        },
      ],
      seed: 22,
    },
  ],
  [
    'noise: Pitch Track under a glide and a bend, its pitch and level moved by ENV 2 and VELO',
    {
      rate: RATE,
      blocks: quanta(0.4),
      tables: {},
      samples: { n: noiseSample(3, 0.2, 2) },
      voices: [
        {
          at: 0,
          options: noisy(
            { keytrack: true, rand: 1 },
            {
              envelopes: [FLAT, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.3, release: 0 }, FLAT],
              velocity: { level: 0.7, amp: 1 },
              routes: [
                { source: 1, param: 'noise.pitch', amount: 700, min: -4800, max: 4800 },
                { source: 3, param: 'noise.level', amount: -0.4, min: 0, max: 1 },
                { source: 1, param: 'noise.pan', amount: 1, min: -1, max: 1, bipolar: true },
              ],
            }
          ),
          params: { frequency: perSample((frame) => 220 * 2 ** Math.min(1, frame / 9600)) },
        },
      ],
      bends: { 30: 200, 70: -100 },
      seed: 23,
    },
  ],
  [
    'noise: its knobs on a playing note, a new route of an LFO, a legato note fading in',
    {
      rate: RATE,
      blocks: quanta(0.35),
      tables: { a: [SINE] },
      samples: { n: noiseSample(4, 0.3) },
      voices: [
        {
          at: 0,
          options: noisy({ cents: 300 }),
          params: {},
          noises: { 20: { level: 0.3, pan: -0.8, cents: -700 }, 60: { level: 1, pan: 0.2, cents: 1250 } },
          routes: { 40: [lfoRoute(4, 'noise.fine', 100, { min: -100, max: 100, bipolar: true })] },
        },
        {
          at: 50,
          options: noisy({ start: 0.5 }, { osc: [osc(), null], start: (50 * 128) / RATE, envStart: 0 }),
          params: { frequency: constant(330) },
        },
      ],
      lfos: { 0: lfosAtOnce([]) },
      seed: 24,
    },
  ],
];

// --- sub ---

const SUB: VoiceSubOptions = { table: null, phase: 0, contiguous: false, level: 0.8, pan: 0, cents: 0 };
const subbed = (sub: Partial<VoiceSubOptions>, options: Partial<VoiceOptions> = {}) =>
  note({ osc: [null, null], sub: { ...SUB, ...sub }, ...options });

const SUB_GOLDEN: [string, Scenario][] = [
  [
    'sub: every shape a note, panned, an octave and a coarse apart, released',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: subShapes('round-rect', 'triangle', 'saw', 'square', 'pulse'),
      voices: (
        [
          [null, 0, 0],
          ['sub:round-rect', -1200, 0.3],
          ['sub:triangle', 700, -0.5],
          ['sub:saw', -2400, 0],
          ['sub:square', 1250, 1],
          ['sub:pulse', -500, -1],
        ] as const
      ).map(([table, cents, pan], k) => ({
        at: 4 * k,
        options: subbed(
          { table, cents, pan, phase: k / 6 },
          { start: (4 * k * 128) / RATE, envelopes: [ENV, FLAT, FLAT], phrase: k }
        ),
        params: { frequency: constant(110 * (k + 1)), gate: gateAt(4 * k * 128 + 6000) },
      })),
      seed: 31,
    },
  ],
  [
    'sub: a glide and a bend, Coarse moved by ENV 2 and LFO 1, its level by VELO, high up to the nyquist',
    {
      rate: 44100,
      blocks: quanta(0.4, 44100),
      tables: subShapes('saw'),
      voices: [
        {
          at: 0,
          options: subbed(
            { table: 'sub:saw' },
            {
              envelopes: [FLAT, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.3, release: 0 }, FLAT],
              velocity: { level: 0.6, amp: 1 },
              routes: [
                { source: 1, param: 'sub.crs', amount: 1900, min: -6400, max: 6400 },
                lfoRoute(4, 'sub.crs', 300, { min: -6400, max: 6400, bipolar: true }),
                { source: 3, param: 'sub.level', amount: -0.5, min: 0, max: 1 },
              ],
            }
          ),
          params: { frequency: perSample((frame) => 55 * 2 ** Math.min(7.5, frame / 2000)) },
        },
      ],
      bends: { 20: 700, 60: -1200 },
      lfos: { 0: lfosAtOnce([]) },
      seed: 32,
    },
  ],
  [
    'sub: its knobs on a playing note (the level and the pan glide), a route of its pan, through a lowpass with osc 1',
    {
      rate: RATE,
      blocks: quanta(0.3),
      tables: { a: [SAW], ...subShapes('square') },
      voices: [
        {
          at: 0,
          options: subbed(
            { table: 'sub:square', cents: -1200 },
            {
              osc: [osc(), null],
              filter: { type: 'lowpass', cutoff: 2000, resonance: 4, gain: 0 },
            }
          ),
          params: { frequency: constant(220) },
          subs: { 15: { level: 0.4, pan: -0.7, cents: 700 }, 50: { level: 1, pan: 0, cents: -2400 } },
          routes: { 30: [lfoRoute(4, 'sub.pan', 0.8, { min: -1, max: 1, bipolar: true })] },
        },
      ],
      lfos: { 0: lfosAtOnce([]) },
      seed: 33,
    },
  ],
  [
    'sub: Contiguous notes apart, overlapping and of other pitches, a legato note fading in',
    {
      rate: RATE,
      blocks: quanta(0.5),
      tables: subShapes('triangle'),
      voices: [
        {
          at: 0,
          options: subbed(
            { table: 'sub:triangle', contiguous: true, phase: 0.3 },
            { envelopes: [ENV, FLAT, FLAT] }
          ),
          params: { frequency: constant(330), gate: gateAt(5000) },
        },
        {
          at: 50,
          options: subbed(
            { contiguous: true },
            { start: (50 * 128) / RATE, envelopes: [ENV, FLAT, FLAT], phrase: 1 }
          ),
          params: { frequency: constant(440), gate: gateAt(50 * 128 + 6000) },
        },
        {
          at: 70,
          options: subbed(
            { table: 'sub:triangle', contiguous: true, pan: 0.5 },
            { start: (70 * 128 + 37) / RATE, envStart: (50 * 128) / RATE, phrase: 1 }
          ),
          params: { frequency: constant(550) },
        },
      ],
      seed: 34,
    },
  ],
  [
    'sub: a shape whose table comes late (silent until then), then replaced, under a mono start again',
    {
      rate: RATE,
      blocks: quanta(0.25),
      tables: {},
      versions: {
        10: [['sub:pulse', subShapes('pulse')['sub:pulse']]],
        40: [['sub:pulse', subShapes('saw')['sub:saw']]],
      },
      voices: [
        {
          at: 0,
          options: subbed({ table: 'sub:pulse', phase: 0.75 }, { mono: true }),
          params: {
            frequency: (frame) => (frame < 4000 ? 196 : 262),
            gate: (frame, n) => (frame + n <= 4000 ? 1 : (i: number) => (i < 4000 ? 1 : HELD_AGAIN_GATE)),
          },
        },
      ],
      seed: 35,
    },
  ],
];

// --- the warp (warp.rs) ---

// the modes of the core (WARP_MODES of the presets but Off)
const WARPS: [number, string][] = [
  [1, 'Bend +'],
  [2, 'Bend -'],
  [3, 'Bend +/-'],
  [4, 'PWM'],
  [5, 'Quantize'],
  [6, 'Sync'],
];
const WARP_GOLDEN: [string, Scenario][] = [
  ...WARPS.map(([mode, label]): [string, Scenario] => [
    `warp: ${label} on a saw, a note gliding up two octaves, its knob moved by an event`,
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ warpMode: mode, warp: 0.35 }), null] }),
          params: { frequency: perSample((f) => 110 * 2 ** ((2 * f) / (0.2 * RATE))) },
          warps: { 30: { mode1: mode, warp1: 0.9, mode2: 0, warp2: 0 } },
        },
      ],
      seed: 1,
    },
  ]),
  ...WARPS.map(([mode, label]): [string, Scenario] => [
    `warp: ${label} moved by LFO 1 over a unison of 4, its position moving`,
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SINE, SAW, SQUARE, SAW.map((v) => -v)] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 4, warpMode: mode, warp: 0.5 }), null],
            routes: [lfoRoute(4, 'warp1', 0.5, { bipolar: true })],
          }),
          params: {
            frequency: constant(220),
            spread1: constant(20),
            position1: perSample((f) => 0.5 + 0.5 * Math.sin(f / 2000)),
          },
        },
      ],
      lfos: { 0: lfosAtOnce([{ anchor: { time: 0, phase: 0, period: 0.05 } }]) },
      seed: 2,
    },
  ]),
  [
    'warp: a new mode on a playing note crossfades, a new version of its table meanwhile, both oscillators',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW], b: [SQUARE] },
      versions: { 24: [['a', [SAW.map((v) => 0.5 * v)]]] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ warpMode: 1, warp: 0.7 }), osc({ table: 'b', unison: 3, warpMode: 4, warp: 0.4 })],
          }),
          params: { frequency: constant(330), spread2: constant(15), detune2: constant(-1200) },
          warps: {
            20: { mode1: 4, warp1: 0.7, mode2: 3, warp2: 0.1 },
            26: { mode1: 2, warp1: 0.7, mode2: 3, warp2: 0.1 },
          },
        },
      ],
      seed: 3,
    },
  ],
  [
    'warp: the ends of its knobs (PWM at 1, Bend +/- at 0.5: none) and high notes it reads the top level of',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW] },
      voices: [
        { mode: 4, warp: 1, frequency: 220 },
        { mode: 3, warp: 0.5, frequency: 220 },
        { mode: 2, warp: 1, frequency: 3500 },
        { mode: 4, warp: 0.95, frequency: 9000 },
      ].map(({ mode, warp, frequency }) => ({
        at: 0,
        options: note({ osc: [osc({ unison: 2, warpMode: mode, warp }), null] }),
        params: { frequency: constant(frequency), spread1: constant(10) },
      })),
      seed: 4,
    },
  ],
  [
    'warp: Quantize at a still knob, its fine steps at high notes, its knob from 0 by an event, into it on a note',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW] },
      voices: [
        // (two steps a cycle and three; 1024 at C7, many a sample: none smoothed; from off to 300 steps a cycle)
        { mode: 5, warp: 1, frequency: 110, warps: {} },
        { mode: 5, warp: 0.75, frequency: 330, warps: {} },
        { mode: 5, warp: 0.001, frequency: 2093, warps: {} },
        { mode: 5, warp: 0, frequency: 523, warps: { 12: { mode1: 5, warp1: 0.25, mode2: 0, warp2: 0 } } },
        { mode: 1, warp: 0.5, frequency: 262, warps: { 12: { mode1: 5, warp1: 0.6, mode2: 0, warp2: 0 } } },
      ].map(({ mode, warp, frequency, warps }) => ({
        at: 0,
        options: note({ osc: [osc({ unison: 2, warpMode: mode, warp }), null] }),
        params: { frequency: constant(frequency), spread1: constant(10) },
        warps,
      })),
      seed: 5,
    },
  ],
  [
    'warp: Sync at still knobs, a high note past its levels, its knob jumped on a note, into it and back to 0 on a note',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW] },
      voices: [
        // (16 times a cycle and 2.9; 11.9 at C7: silent; its slave running from a jump of the knob to the next wrap
        // of the note, at 0 too; from PWM into it, a crossfade)
        { mode: 6, warp: 1, frequency: 110, warps: {} },
        { mode: 6, warp: 0.5, frequency: 330, warps: {} },
        { mode: 6, warp: 0.9, frequency: 2093, warps: {} },
        { mode: 6, warp: 0.2, frequency: 262, warps: { 12: { mode1: 6, warp1: 0.7, mode2: 0, warp2: 0 } } },
        { mode: 4, warp: 0.5, frequency: 196, warps: { 12: { mode1: 6, warp1: 0.5, mode2: 0, warp2: 0 } } },
        { mode: 6, warp: 0.6, frequency: 147, warps: { 12: { mode1: 6, warp1: 0, mode2: 0, warp2: 0 } } },
      ].map(({ mode, warp, frequency, warps }) => ({
        at: 0,
        options: note({ osc: [osc({ unison: 2, warpMode: mode, warp }), null] }),
        params: { frequency: constant(frequency), spread1: constant(10) },
        warps,
      })),
      seed: 6,
    },
  ],
  // PD (7): OSC 1 read at its phase moved by the signal of OSC 2 (or OSC 2 by OSC 1), OSC 2 heard too
  [
    'warp: PD of OSC 1 by OSC 2 at still knobs, a saw by a sine a fifth over it and by a saw, high notes too',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW], b: [SINE], c: [SAW] },
      voices: [
        { warp: 0.25, table: 'b', frequency: 110 },
        { warp: 0.5, table: 'b', frequency: 220 },
        { warp: 1, table: 'c', frequency: 147 },
        { warp: 0.5, table: 'b', frequency: 2093 },
        { warp: 0.4, table: 'c', frequency: 7000 },
      ].map(({ warp, table, frequency }) => ({
        at: 0,
        options: note({ osc: [osc({ warpMode: 7, warp }), osc({ table })] }),
        params: { frequency: constant(frequency), detune2: constant(700), gain2: constant(0.3) },
      })),
      seed: 7,
    },
  ],
  [
    'warp: PD under ENV 2 from 0, OSC 2 an octave up, its knob moved by an event, a new version of the table of OSC 2',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW, SQUARE], b: [SINE] },
      versions: { 24: [['b', [SINE.map((v) => 0.5 * v)]]] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ warpMode: 7, warp: 0 }), osc({ table: 'b' })],
            envelopes: [ENV, { attack: 0.002, hold: 0, decay: 0.08, sustain: 0.1, release: 0.05 }, ENV],
            routes: [{ source: 1, param: 'warp1', amount: 0.8, min: 0, max: 1 }],
          }),
          params: {
            frequency: constant(98),
            detune2: constant(1200),
            gain2: constant(0),
            position1: constant(0.4),
          },
          warps: { 30: { mode1: 7, warp1: 0.2, mode2: 0, warp2: 0 } },
        },
      ],
      seed: 8,
    },
  ],
  [
    'warp: PD of OSC 2 by OSC 1 moved by LFO 1, OSC 1 warped by Bend + and moved by the pitch, a gliding note',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SINE, SAW], b: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ warpMode: 1, warp: 0.6 }), osc({ table: 'b', warpMode: 7, warp: 0.45 })],
            routes: [lfoRoute(4, 'warp2', 0.5, { bipolar: true })],
          }),
          params: {
            frequency: perSample((f) => 196 * 2 ** (f / (0.15 * RATE))),
            detune1: constant(-500),
            position1: perSample((f) => 0.5 + 0.5 * Math.sin(f / 1500)),
          },
        },
      ],
      lfos: { 0: lfosAtOnce([{ anchor: { time: 0, phase: 0, period: 0.03 } }]) },
      seed: 9,
    },
  ],
  [
    'warp: PD over unisons of 3 by 2 and 2 by 3, of each other (the second reads the first), into it and to Off on a note',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW], b: [SINE, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 3, warpMode: 7, warp: 0.4 }), osc({ table: 'b', unison: 2 })],
          }),
          params: {
            frequency: constant(165),
            spread1: constant(20),
            spread2: constant(12),
            detune2: constant(1900),
          },
          warps: {
            20: { mode1: 7, warp1: 0.4, mode2: 7, warp2: 0.3 },
            40: { mode1: 0, warp1: 0.4, mode2: 0, warp2: 0.3 },
          },
        },
        {
          at: 4,
          options: note({
            osc: [osc({ unison: 2, warpMode: 1, warp: 0.5 }), osc({ table: 'b', unison: 3 })],
          }),
          params: {
            frequency: constant(247),
            spread1: constant(15),
            spread2: constant(25),
            position2: constant(1),
          },
          warps: { 16: { mode1: 7, warp1: 0.6, mode2: 0, warp2: 0 } },
        },
      ],
      seed: 10,
    },
  ],
];

// --- the pan of an oscillator (a balance of its channels: pan_gains of noise.rs) ---

const PAN_GOLDEN: [string, Scenario][] = [
  [
    'pan: still to the sides, a unison of 1, 2, 3 and 8 of both oscillators',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW], b: [SQUARE] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ pan: -0.6 }), osc({ table: 'b', unison: 3, pan: 0.4 })] }),
          params: { frequency: constant(220), spread2: constant(10) },
        },
        {
          at: 2,
          options: note({ osc: [osc({ unison: 8, pan: 1 }), osc({ table: 'b', unison: 2, pan: -1 })] }),
          params: { frequency: constant(330), spread1: constant(20), spread2: constant(15) },
        },
      ],
      seed: 1,
    },
  ],
  [
    'pan: glides to an event of both, LFO 1 on it over a unison of 4 at width 0.5, a blend moving',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SAW], b: [SINE, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [
              osc({ unison: 4, pan: -0.3, unisonShape: { ...UNISON_SHAPE, width: 0.5 } }),
              osc({ table: 'b', unison: 5, pan: 0.2 }),
            ],
            routes: [
              lfoRoute(4, 'pan1', 1, { min: -1, max: 1, bipolar: true }),
              lfoRoute(5, 'blend2', 0.5, { bipolar: true }),
            ],
          }),
          params: { frequency: constant(196), spread1: constant(25), spread2: constant(30) },
          pans: { 15: { pan1: 0.8, pan2: -0.5 } },
        },
      ],
      lfos: {
        0: lfosAtOnce([
          { anchor: { time: 0, phase: 0, period: 0.05 } },
          { anchor: { time: 0, phase: 0.25, period: 0.08 } },
        ]),
      },
      seed: 2,
    },
  ],
  [
    'pan: a new version crossfades under it, warped, its gain moving; back in the centre at an event',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW] },
      versions: { 12: [['a', [SAW.map((v) => 0.5 * v)]]] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 3, warpMode: 1, warp: 0.5, pan: 0.7 }), null] }),
          params: {
            frequency: constant(262),
            spread1: constant(12),
            gain1: perSample((f) => 0.6 + 0.3 * Math.sin(f / 1500)),
          },
          pans: { 30: { pan1: 0, pan2: 0 } },
        },
      ],
      seed: 3,
    },
  ],
  [
    'pan: ENV 2 past the side (clamped), a note gliding up, its position moving',
    {
      rate: RATE,
      blocks: quanta(0.15),
      tables: { a: [SINE, SAW, SQUARE] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 2, pan: 0.5 }), null],
            envelopes: [FLAT, { attack: 0.05, hold: 0, decay: 0.05, sustain: 0.3, release: 0.1 }, FLAT],
            routes: [lfoRoute(1, 'pan1', 2, { min: -1, max: 1 })],
          }),
          params: {
            frequency: perSample((f) => 110 * 2 ** (f / (0.15 * RATE))),
            spread1: constant(8),
            position1: perSample((f) => 0.5 + 0.5 * Math.sin(f / 2500)),
          },
        },
      ],
      seed: 4,
    },
  ],
  // (at a side the voices of the other one have a gain of 0: their phases go on as they render, an event brings
  // them back)
  [
    'pan: at the sides, every path of the voices, back from them at events',
    {
      rate: RATE,
      blocks: quanta(0.25),
      tables: { a: [SINE, SAW, SQUARE, SAW.map((v) => -v)], b: [SAW] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 8, pan: 1 }), osc({ table: 'b', unison: 3, pan: -1 })],
            envelopes: [ENV, FLAT, FLAT],
            phrase: 1,
          }),
          params: {
            // the frames fading, then still (its mixes); then gliding up (the levels crossfading)
            frequency: (frame) => (frame < 6000 ? 220 : (i) => 220 * 2 ** ((i - 6000) / 9600)),
            spread1: constant(20),
            position1: (frame) => (frame >= 3072 ? 0.8 : (i) => 0.5 + 0.5 * Math.sin(i / 500)),
            // (a gain of 0 for a while: the oscillator too)
            gain2: (frame) => (frame < 4000 ? 0 : 0.5),
          },
          pans: { 40: { pan1: 0, pan2: 0 } },
        },
        {
          at: 0,
          options: note({
            osc: [
              osc({ unison: 4, pan: -1, warpMode: 1, warp: 0.5 }),
              osc({ table: 'b', unison: 2, pan: 1, warpMode: 4, warp: 0.4 }),
            ],
            routes: [lfoRoute(4, 'warp2', 0.4, { bipolar: true })],
          }),
          params: { frequency: constant(330), spread1: constant(10), spread2: constant(15) },
          pans: { 50: { pan1: 0.3, pan2: -0.2 } },
        },
        {
          at: 0,
          options: note({ osc: [osc({ unison: 3, pan: 1, warpMode: 2, warp: 0.7 }), null] }),
          params: { frequency: perSample((f) => 147 * 2 ** (f / 8000)), spread1: constant(12) },
          pans: { 35: { pan1: -0.5, pan2: 0 } },
        },
        {
          // a note of the phrase of the first: it fades in
          at: 20,
          options: note({
            osc: [osc({ table: 'b', unison: 8, pan: -1, phaseRand: 0.5 }), null],
            start: 2560 / RATE,
            envStart: 0,
            envelopes: [ENV, FLAT, FLAT],
            phrase: 1,
          }),
          params: { frequency: constant(440), spread1: constant(25) },
          pans: { 60: { pan1: 0, pan2: 0 } },
        },
      ],
      lfos: { 0: lfosAtOnce([{ anchor: { time: 0, phase: 0, period: 0.05 } }]) },
      seed: 5,
    },
  ],
  [
    'pan: at the sides, the oscillator mixed (its gain moving, a new version, a blend moving, a width)',
    {
      rate: RATE,
      blocks: quanta(0.2),
      tables: { a: [SAW], b: [SINE, SQUARE] },
      versions: { 12: [['a', [SAW.map((v) => 0.5 * v)]]] },
      voices: [
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 5, pan: 1 }), osc({ table: 'b', unison: 4, pan: -1 })],
            routes: [lfoRoute(5, 'blend2', 0.5, { bipolar: true })],
          }),
          params: {
            frequency: constant(196),
            spread1: constant(20),
            spread2: constant(30),
            gain1: perSample((f) => 0.6 + 0.3 * Math.sin(f / 1500)),
          },
          pans: { 45: { pan1: 0, pan2: 0 } },
        },
        {
          at: 0,
          options: note({
            osc: [osc({ unison: 4, pan: 1, unisonShape: { ...UNISON_SHAPE, width: 0.5 } }), null],
          }),
          params: {
            frequency: constant(262),
            spread1: constant(18),
            gain1: perSample((f) => 0.5 + 0.2 * Math.sin(f / 900)),
          },
        },
      ],
      lfos: {
        0: lfosAtOnce([
          { anchor: { time: 0, phase: 0, period: 0.05 } },
          { anchor: { time: 0, phase: 0.25, period: 0.08 } },
        ]),
      },
      seed: 6,
    },
  ],
  [
    'pan: at a side, a sub at a level of 0 brought up by an event',
    {
      rate: RATE,
      blocks: quanta(0.1),
      tables: { a: [SAW] },
      voices: [
        {
          at: 0,
          options: note({ osc: [osc({ unison: 2, pan: 1 }), null], sub: { ...SUB, level: 0 } }),
          params: { frequency: constant(220), spread1: constant(10) },
          subs: { 20: { level: 0.6, pan: 0, cents: 0 } },
        },
      ],
      seed: 7,
    },
  ],
];

describe('wavetable oscillator wasm core', () => {
  it.each([...GOLDEN, ...LFO_GOLDEN, ...NOISE_GOLDEN, ...SUB_GOLDEN, ...WARP_GOLDEN, ...PAN_GOLDEN])(
    '%s: its golden',
    (name, scenario) => {
      const golden = run(name, scenario);
      goldens.check(name, golden);
      // the voices of one node: the same bits, and the golden of their sum
      const { voices, sum } = runScope(name, scenario);
      expect(voices.sha256).toBe(golden.sha256);
      goldens.check(`${name}: the sum of one node`, sum);
    }
  );

  const traps = 50 * FUZZ_SCALE;
  it(`renders ${traps} random scopes whose voices trap: each ends alone, the others play on`, () => {
    for (const seed of fuzzSeeds(traps)) {
      const name = `trap ${seed}`;
      const random = seeded(seed * 104729);
      const scenario = randomScenario(random, seed);
      // a voice at a block it plays in (it may have ended by then: no trap)
      const voice = Math.floor(random() * scenario.voices.length);
      const from = scenario.voices[voice].at;
      const block = from + Math.floor(random() * (scenario.blocks.length - from));
      runScope(name, scenario, { block, voice });
    }
  });

  const count = 150 * FUZZ_SCALE;
  it(`renders ${count} random scopes, finite, every voice ending, the same as the voices of one node`, () => {
    for (const seed of fuzzSeeds(count)) {
      const name = `seed ${seed}`;
      try {
        const scenario = randomScenario(seeded(seed * 7919), seed);
        expect(runScope(name, scenario).voices.sha256).toBe(run(name, scenario).sha256);
      } catch (error) {
        // (a trap of the core says nothing of its scenario)
        throw new Error(`${name}: ${(error as Error).message}`);
      }
    }
  });
});
