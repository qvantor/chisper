// the scenes of the browser parity (run.mjs): a processor of a worklet bundle, its node options and an input; the
// reference renders the same blocks with the wasm core in Node (tmp/wasm, the facade of the app bundled by esbuild)
import fs from 'node:fs';
import path from 'node:path';
import { loadApp } from '../bench-perf/util.mjs';
import { root } from '../bench-common.mjs';

const RATE = 48000;
const BLOCK = 128;
// the worklet bundle of every scene and its processor: the one node of the app, its core engine.wasm (the chain and
// the oscillator in one; `module` of a scene: the half it plays, a core of its own in a reference of the null test
// from before the engine)
const BUNDLE = 'engine';
export const PROCESSOR = 'chisper-engine';
const STEREO = {
  numberOfInputs: 1,
  numberOfOutputs: 1,
  outputChannelCount: [2],
  channelCount: 2,
  channelCountMode: 'explicit',
  channelInterpretation: 'speakers',
};

// a deterministic stereo input: a chord of sines (computed here, the page gets its bits) and noise
const signal = (frames, amplitude) => {
  let seed = 7;
  return [0, 1].map((channel) =>
    Float32Array.from({ length: frames }, (_, n) => {
      seed = (seed * 16807) % 2147483647;
      const noise = (seed / 2147483647) * 2 - 1;
      const tone = Math.sin(n / (7 + channel)) + 0.5 * Math.sin(n / 2.3) + 0.25 * Math.sin(n / 0.9);
      return amplitude * (n < frames * 0.6 ? 0.7 * tone + 0.1 * noise : 0);
    })
  );
};

// the chord under the ceiling, a silence the limiter rests in, the chord 12 dB over, its release into a silence it
// rests in too, the chord again: the blocks it skips and those it wakes in
const notesAndSilences = (frames) => {
  const [quiet, loud] = [signal(frames, 0.5), signal(frames, 2)];
  // (the chord is in the first 60% of a signal)
  const chord = (source, n) => source[n % Math.floor(0.6 * frames)];
  return [0, 1].map((channel) =>
    Float32Array.from({ length: frames }, (_, n) => {
      const share = n / frames;
      if (share < 0.1) return chord(quiet[channel], n);
      if (share < 0.2) return 0;
      if (share < 0.3) return chord(loud[channel], n);
      if (share < 0.85) return 0;
      return chord(quiet[channel], n);
    })
  );
};

const REVERB = {
  lowcut: 20,
  pre: 0.02,
  size: 0.6,
  decay: 2.5,
  damp: 7000,
  bass: 1.2,
  depth: 0.3,
  sep: 1,
  er: 0.5,
  drive: 0.15,
  bandwidth: 6500,
  body: 2,
};

// the voices of the wavetable oscillator: the tables and the samples of the noise posted to a node of the engine
// (the page waits for their acks: the store is the module's), then a node with the events of every voice (its options and initial
// params, the steps of the gate at frames exact in binary: a rate of 2^15). phaseRand 0 and the Rand of a noise 0:
// Math.random draws nothing that sounds (a node with a `seed` in its options draws alike everywhere)
const OSC_RATE = 32768;
const saw = (size, harmonics, shift = 0) =>
  Array.from({ length: size }, (_, n) => {
    let sum = 0;
    for (let k = 1; k <= harmonics; k++) sum += Math.sin((2 * Math.PI * k * n) / size + shift * k) / k;
    return sum;
  });
const FLAT = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
const ENV = { attack: 0.01, hold: 0.005, decay: 0.05, sustain: 0.6, release: 0.08 };
// (`warps`: the modes of the warp past those of its first version it plays, WARP_MODES of the presets: a reference
// without one renders its own scene of that name, the null test)
const oscScene = (name, { tables, samples = {}, voices, frames, lfos = null, warps = [] }) => ({
  name,
  module: 'wavetable-osc',
  bundle: BUNDLE,
  kind: 'osc',
  rate: OSC_RATE,
  frames,
  tables,
  samples,
  voices,
  lfos,
  warps,
});
// a sample of the noise at 44.1 kHz: seeded white noise over a sine, `channels` of `seconds`
const noiseSample = (seed, seconds, channels = 1) =>
  Array.from({ length: channels }, (_, c) =>
    Array.from({ length: Math.round(seconds * 44100) }, (_, n) => {
      seed = (seed * 16807) % 2147483647;
      return (
        0.4 * ((seed / 2147483647) * 2 - 1) + 0.3 * Math.sin((2 * Math.PI * (220 + 110 * c) * n) / 44100)
      );
    })
  );
// the LFOs of a scene: at once, the shapes as tables of 2049 levels (lfoTable of the app, built in Node: the page
// gets their bits; `points` of its own before the shape, in Env, mode 2, the last level the end of the cycle)
const lfo = (shape, change = {}) => ({
  mode: 0,
  delay: 0,
  rise: 0,
  smooth: 0,
  phase: 0,
  anchor: { time: 0, phase: 0, period: 0.1 },
  shape,
  ...change,
});
const note = (osc, params, gate = [], options = {}) => ({
  options: {
    osc,
    start: 0,
    envelopes: [FLAT, FLAT, FLAT],
    envStart: 0,
    phrase: 0,
    routes: [],
    filter: null,
    ...options,
  },
  params,
  gate,
});
const OSC_SCENES = [
  // a stereo loop up 17 semitones (a level of its own, a kernel below the nyquist), a mono one-shot under Pitch
  // Track with ENV 2 on its pitch (moving steps: the kernels and the levels crossfade), released
  oscScene('wavetable, noise: a stereo loop pitched up, a mono one-shot under Pitch Track and a route', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200)] },
    samples: { n: noiseSample(11, 0.3, 2), m: noiseSample(5, 0.08) },
    voices: [
      note([null, null], { frequency: 220 }, [], {
        noise: {
          sample: 'n',
          loop: true,
          keytrack: false,
          start: 0.25,
          rand: 0,
          level: 0.8,
          pan: -0.3,
          cents: 1700,
        },
      }),
      note(
        [{ table: 'a', unison: 1, phase: 0, phaseRand: 0 }, null],
        { frequency: 330, gain1: 0.3 },
        [[OSC_RATE / 4, 2.1]],
        {
          envelopes: [ENV, { attack: 0.05, hold: 0, decay: 0.1, sustain: 0.2, release: 0.05 }, FLAT],
          noise: {
            sample: 'm',
            loop: false,
            keytrack: true,
            start: 0,
            rand: 0,
            level: 1,
            pan: 0.5,
            cents: -500,
          },
          routes: [{ source: 1, param: 'noise.pitch', amount: 1200, min: -4800, max: 4800 }],
        }
      ),
    ],
  }),
  // the sub: the sine of the store an octave down in the centre (its steady loop), a shape of its own panned and
  // Contiguous, its Coarse moved by ENV 2 (its points, its levels read alone and blended), released
  oscScene('wavetable, sub: the sine of the store, a shape panned under a route of Coarse, Contiguous', {
    frames: OSC_RATE / 2,
    tables: { 'sub:saw': [saw(2048, 300)] },
    voices: [
      note([null, null], { frequency: 110 }, [], {
        sub: { table: null, phase: 0.25, contiguous: false, level: 0.8, pan: 0, cents: -1200 },
      }),
      note([null, null], { frequency: 165 }, [[OSC_RATE / 4, 2.1]], {
        envelopes: [ENV, { attack: 0.05, hold: 0, decay: 0.1, sustain: 0.2, release: 0.05 }, FLAT],
        sub: { table: 'sub:saw', phase: 0, contiguous: true, level: 1, pan: -0.4, cents: 700 },
        routes: [{ source: 1, param: 'sub.crs', amount: 1900, min: -6400, max: 6400 }],
      }),
    ],
  }),
  oscScene('wavetable, a chord of unisons', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 400), saw(2048, 60, 0.3)], b: [saw(2048, 900)] },
    voices: [110, 165, 220].map((frequency, i) =>
      note(
        [
          { table: 'a', unison: 4 + i, phase: 0.1 * i, phaseRand: 0 },
          { table: 'b', unison: 2, phase: 0.5, phaseRand: 0 },
        ],
        { frequency, spread1: 25, spread2: 10, position1: 0.4, detune2: -1200, gain1: 0.4, gain2: 0.3 }
      )
    ),
  }),
  // (a linear detune: the worklet draws the shares of a random one with Math.random; ENV 2 moves the blend of osc 2:
  // its middle two apart from the others)
  oscScene('wavetable, a shaped unison', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 400), saw(2048, 60, 0.3), saw(1024, 200, 0.6)] },
    voices: [
      note(
        [
          {
            table: 'a',
            unison: 7,
            phase: 0.2,
            phaseRand: 0,
            unisonShape: { width: 0.35, stack: '12+7x2', detune: 'super', positionSpread: 0.5 },
          },
          {
            table: 'a',
            unison: 4,
            phase: 0,
            phaseRand: 0,
            unisonShape: { width: 1, stack: 'center-12', detune: 'linear', positionSpread: 0 },
          },
        ],
        {
          frequency: 147,
          spread1: 30,
          spread2: 0,
          position1: 0.5,
          gain1: 0.4,
          gain2: 0.3,
          blend1: 0.8,
          blend2: 0.2,
        },
        [],
        {
          envelopes: [FLAT, ENV, FLAT],
          routes: [{ source: 1, param: 'blend2', amount: 0.6, min: 0, max: 1 }],
        }
      ),
    ],
  }),
  oscScene('wavetable, released, stolen, filtered and routed', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7), saw(2048, 50)] },
    voices: [
      note(
        [{ table: 'a', unison: 3, phase: 0, phaseRand: 0 }, null],
        { frequency: 330, spread1: 15 },
        [[4096, 2.12]],
        {
          envelopes: [ENV, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.2, release: 0.1 }, FLAT],
          routes: [{ source: 1, param: 'position1', amount: 1, min: 0, max: 1 }],
        }
      ),
      note(
        [{ table: 'a', unison: 1, phase: 0.25, phaseRand: 0 }, null],
        { frequency: 55, position1: 0.7 },
        [[8192, -1]],
        {
          filter: { type: 'lowpass', cutoff: 900, resonance: 8, gain: 0 },
          envelopes: [FLAT, { attack: 0.05, hold: 0, decay: 0.2, sustain: 0, release: 0 }, FLAT],
          routes: [{ source: 1, param: 'cutoff', amount: 3, min: 20, max: 16000, scale: 'log' }],
        }
      ),
    ],
  }),
  // a kick and a pluck, the routes of the pitch as the app gives them (within the range of Semi and Fine from their
  // values): ENV 2 on Semi of osc 1 at 100% (48 semitones up from 0: at the top, +24, until it falls under it,
  // down to the note in 80 ms); osc 2 a fifth up and -7 cents, ENV 3 on its Semi at 50% (at most +24, down to +7
  // in 0.2 s) and ENV 2 around its Fine at 100%
  oscScene('wavetable, pitch envelopes', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    voices: [
      note(
        [
          { table: 'a', unison: 1, phase: 0, phaseRand: 0 },
          { table: 'a', unison: 3, phase: 0.25, phaseRand: 0 },
        ],
        { frequency: 55, spread2: 12, detune2: 693, position2: 1, gain2: 0.3 },
        [],
        {
          envelopes: [
            FLAT,
            { attack: 0, hold: 0, decay: 0.08, sustain: 0, release: 0 },
            { attack: 0, hold: 0, decay: 0.2, sustain: 0, release: 0 },
          ],
          routes: [
            { source: 1, param: 'pitch1', amount: 4800, min: -2400, max: 2400 },
            { source: 2, param: 'pitch2', amount: 2400, min: -3100, max: 1700 },
            { source: 1, param: 'fine2', amount: 200, min: -93, max: 107, bipolar: true },
          ],
        }
      ),
    ],
  }),
  // the model types of the filter: two voices of one layout in the lanes of one (Ladder 24 with Drive and FAT, Ladder
  // 12: their resonance clipped), two others of another (Low 24 with FAT, Band 24: theirs saturating), a fifth alone
  // (High 18), their cutoffs moved; DB +/- of an EQ one moved by ENV 2; their designs (the Newton roots, the matched
  // numerators), the curve of Drive and the saturation of the resonance, in every browser the bits of Node
  oscScene('wavetable, the model types of the filter', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    voices: [
      ...[
        { type: 'ladder24', cutoff: 700, resonance: 70, gain: 0, drive: 60, variation: 50 },
        { type: 'ladder12', cutoff: 900, resonance: 95, gain: 0, drive: 10, variation: 0 },
        { type: 'low24', cutoff: 1200, resonance: 40, gain: 0, drive: 15, variation: 100 },
        { type: 'band24', cutoff: 600, resonance: 90, gain: 0, drive: 30, variation: 30 },
        { type: 'high18', cutoff: 400, resonance: 60, gain: 0, drive: 20, variation: 0 },
      ].map((filter, k) =>
        note(
          [{ table: 'a', unison: 2, phase: 0.1 * k, phaseRand: 0 }, null],
          { frequency: 55 * (k + 1), spread1: 10 },
          [],
          {
            filter,
            envelopes: [FLAT, { attack: 0.02, hold: 0, decay: 0.15, sustain: 0.2, release: 0 }, FLAT],
            routes: [{ source: 1, param: 'cutoff', amount: 3, min: 20, max: 20000, scale: 'log' }],
          }
        )
      ),
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0 }, null], { frequency: 330 }, [], {
        filter: { type: 'loweq12', cutoff: 500, resonance: 30, gain: 0, drive: 0, variation: 50 },
        envelopes: [FLAT, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.5, release: 0 }, FLAT],
        routes: [{ source: 1, param: 'variation', amount: 50, min: 0, max: 100 }],
      }),
    ],
  }),
  oscScene('wavetable, LFOs on the wave, the gain and the cutoff, ENV 2 on a Rate', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7), saw(2048, 50)] },
    lfos: [
      lfo('sine'),
      lfo('square', { mode: 1, smooth: 0.01, anchor: { time: 0, phase: 0.3, period: 0.13 } }),
      lfo('triangle', { delay: 0.05, rise: 0.1, phase: 0.25 }),
      lfo('saw-down'),
    ],
    voices: [
      note([{ table: 'a', unison: 3, phase: 0, phaseRand: 0 }, null], { frequency: 220, spread1: 12 }, [], {
        envelopes: [FLAT, { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.4, release: 0.1 }, FLAT],
        filter: { type: 'lowpass', cutoff: 1500, resonance: 4, gain: 0 },
        routes: [
          { source: 4, param: 'position1', amount: 1, min: 0, max: 1 },
          { source: 5, param: 'gain1', amount: 0.6, min: 0, max: 1, bipolar: true },
          { source: 6, param: 'cutoff', amount: 2, min: 20, max: 16000, scale: 'log' },
          { source: 1, param: 'lfo1.rate', amount: 1.5, min: 1 / 32, max: 100, scale: 'log' },
        ],
      }),
    ],
  }),
  // LFOs in Env (lfo.rs: one pass of the shape from the note, its cycles counted at the points, then its end held as
  // the pass left it, or the part from the loopback point on again and again): a pass on the wave, one of points of
  // its own with a loopback on the gain, one late, rising and smoothed on the cutoff
  oscScene('wavetable, LFOs in Env: a pass held, a loop', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7), saw(2048, 50)] },
    lfos: [
      lfo('saw-up', { mode: 2 }),
      lfo('sine', {
        mode: 2,
        loopback: 0.5,
        points: [
          [0, 0, 0],
          [0.25, 1, 2],
          [0.5, 0.3, 0],
          [1, 0.8, -1],
        ],
        anchor: { time: 0, phase: 0, period: 0.07 },
      }),
      lfo('triangle', { mode: 2, delay: 0.02, rise: 0.05, smooth: 0.01, phase: 0.25 }),
      lfo('saw-down'),
    ],
    voices: [
      note([{ table: 'a', unison: 3, phase: 0, phaseRand: 0 }, null], { frequency: 220, spread1: 12 }, [], {
        filter: { type: 'lowpass', cutoff: 1500, resonance: 4, gain: 0 },
        routes: [
          { source: 4, param: 'position1', amount: 1, min: 0, max: 1 },
          { source: 5, param: 'gain1', amount: 0.6, min: 0, max: 1, bipolar: true },
          { source: 6, param: 'cutoff', amount: 2, min: 20, max: 16000, scale: 'log' },
        ],
      }),
    ],
  }),
  // S&H (lfo.rs: a level a step by a hash of the stream of the seed of a voice and the step, Smooth a raised cosine
  // over a share of the cycle): retrig smoothed on the cutoff, free on the gain, two notes of seeds of their own, the
  // second started again (its next seed); in every browser the bits of Node
  oscScene('wavetable, LFOs S&H: retrig smoothed, free, two seeds', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    lfos: [
      lfo('random', { random: true, smooth: 0.05, anchor: { time: 0, phase: 0, period: 0.05 } }),
      lfo('random', { random: true, mode: 1, phase: 0.3, anchor: { time: 0, phase: 0, period: 0.07 } }),
      lfo('triangle'),
      lfo('saw-down'),
    ],
    voices: [0x6e4a1b2d, 0x9e3779b9].map((seed, k) =>
      note(
        [{ table: 'a', unison: 2, phase: 0.2 * k, phaseRand: 0 }, null],
        { frequency: 110 * (k + 2), spread1: 10 },
        // (HELD_AGAIN_GATE: held again, a start again of its envelopes and its LFOs)
        k === 1 ? [[OSC_RATE / 4, 1.5]] : [],
        {
          seed,
          envelopes: [ENV, FLAT, FLAT],
          filter: { type: 'lowpass', cutoff: 1500, resonance: 4, gain: 0 },
          routes: [
            { source: 4, param: 'cutoff', amount: 2, min: 20, max: 16000, scale: 'log', bipolar: true },
            { source: 5, param: 'gain1', amount: -0.5, min: 0, max: 1 },
          ],
        }
      )
    ),
  }),
  // the warp (warp.rs: a division a sample in f32 lanes, the phases through it in 0.32): every mode, LFO 1 on a knob
  // of Bend + (its param a line over a segment) and of PWM (its edge a line), PWM at a high note (its levels up to
  // the top one), Bend - (its levels sample by sample) as LFO 2 moves its frames (they fade), LFO 3 on Bend +/-
  // across 0.5 (a both ways); in every browser the bits of Node
  oscScene('wavetable, the modes of the warp, LFO 1 on one', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    lfos: [lfo('sine'), lfo('triangle'), lfo('saw-up'), lfo('square')],
    voices: [
      ...[
        [1, 0.7],
        [2, 0.6],
        [3, 0.15],
        [4, 0.4],
      ].map(([warpMode, warp], k) =>
        note([{ table: 'a', unison: 2, phase: 0.1 * k, phaseRand: 0, warpMode, warp }, null], {
          frequency: 110 * (k + 1),
          spread1: 10,
          position1: 0.5,
        })
      ),
      note(
        [{ table: 'a', unison: 3, phase: 0, phaseRand: 0, warpMode: 1, warp: 0.5 }, null],
        { frequency: 220 },
        [],
        {
          routes: [{ source: 4, param: 'warp1', amount: 0.4, min: 0, max: 1, bipolar: true }],
        }
      ),
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 4, warp: 0.9 }, null], {
        frequency: 3000,
      }),
      note(
        [{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 4, warp: 0.5 }, null],
        { frequency: 440 },
        [],
        { routes: [{ source: 4, param: 'warp1', amount: 0.4, min: 0, max: 1, bipolar: true }] }
      ),
      note(
        [{ table: 'a', unison: 2, phase: 0, phaseRand: 0, warpMode: 2, warp: 0.6 }, null],
        { frequency: 165, position1: 0.2 },
        [],
        { routes: [{ source: 5, param: 'position1', amount: 1, min: 0, max: 1 }] }
      ),
      note(
        [{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 3, warp: 0.6 }, null],
        { frequency: 330 },
        [],
        { routes: [{ source: 6, param: 'warp1', amount: 0.5, min: 0, max: 1, bipolar: true }] }
      ),
    ],
  }),
  // Quantize of the warp (warp.rs: the phases of a span in its steps, the jump of a step between two samples
  // smoothed in f32 lanes): still at a low note (a step over many samples), at a high one (its smoothing faded out:
  // many steps a sample), a unison on its levels as LFO 2 moves its frames, LFO 1 on its knob (the share of a step
  // a line over a segment); in every browser the bits of Node
  oscScene('wavetable, Quantize of the warp, LFO 1 on it', {
    frames: OSC_RATE / 2,
    warps: ['quantize'],
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    lfos: [lfo('sine'), lfo('triangle'), lfo('saw-up'), lfo('square')],
    voices: [
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 5, warp: 0.3 }, null], {
        frequency: 110,
      }),
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 5, warp: 0.3 }, null], {
        frequency: 3000,
      }),
      note(
        [{ table: 'a', unison: 2, phase: 0.2, phaseRand: 0, warpMode: 5, warp: 0.55 }, null],
        { frequency: 660, spread1: 10, position1: 0.2 },
        [],
        { routes: [{ source: 5, param: 'position1', amount: 1, min: 0, max: 1 }] }
      ),
      note(
        [{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 5, warp: 0.5 }, null],
        { frequency: 440 },
        [],
        { routes: [{ source: 4, param: 'warp1', amount: 0.4, min: 0, max: 1, bipolar: true }] }
      ),
    ],
  }),
  // Sync of the warp (warp.rs: frac(kφ), the drifts of a slave whose ratio moves summed in f32 lanes, a segmented
  // scan): still at a low note and at a high one past its levels (silent), a unison on its mixes as LFO 2 moves its
  // frames, LFO 1 on its knob (its slave running, carried from a block to the next); in every browser the bits of Node
  oscScene('wavetable, Sync of the warp, LFO 1 on it', {
    frames: OSC_RATE / 2,
    warps: ['sync'],
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    lfos: [lfo('sine'), lfo('triangle'), lfo('saw-up'), lfo('square')],
    voices: [
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 6, warp: 0.5 }, null], {
        frequency: 110,
      }),
      note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 6, warp: 0.9 }, null], {
        frequency: 3000,
      }),
      note(
        [{ table: 'a', unison: 2, phase: 0.2, phaseRand: 0, warpMode: 6, warp: 0.4 }, null],
        { frequency: 660, spread1: 10, position1: 0.2 },
        [],
        { routes: [{ source: 5, param: 'position1', amount: 1, min: 0, max: 1 }] }
      ),
      note(
        [{ table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 6, warp: 0.5 }, null],
        { frequency: 220 },
        [],
        { routes: [{ source: 4, param: 'warp1', amount: 0.4, min: 0, max: 1, bipolar: true }] }
      ),
    ],
  }),
  // PD of the other oscillator (warp.rs pd_phases: the phases of each sample moved by the signal of the other, their
  // levels by the step of each in f32 lanes, a log2 of their bits; the other into taps of its own first): still at a
  // low note and at a high one, a unison of 2 by 3 as LFO 2 moves its frames, LFO 1 on the knob of OSC 2 reading OSC 1;
  // in every browser the bits of Node
  oscScene('wavetable, PD of the other oscillator, LFO 1 on it', {
    frames: OSC_RATE / 2,
    warps: ['pd-osc'],
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)], b: [saw(2048, 1)] },
    lfos: [lfo('sine'), lfo('triangle'), lfo('saw-up'), lfo('square')],
    voices: [
      note(
        [
          { table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 7, warp: 0.4 },
          { table: 'b', unison: 1, phase: 0, phaseRand: 0 },
        ],
        { frequency: 110, detune2: 700, gain2: 0.3 }
      ),
      note(
        [
          { table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 7, warp: 0.6 },
          { table: 'b', unison: 1, phase: 0, phaseRand: 0 },
        ],
        { frequency: 3000, detune2: 1200, gain2: 0 }
      ),
      note(
        [
          { table: 'a', unison: 2, phase: 0.2, phaseRand: 0, warpMode: 7, warp: 0.5 },
          { table: 'a', unison: 3, phase: 0, phaseRand: 0 },
        ],
        { frequency: 660, spread1: 10, spread2: 20, position1: 0.2, detune2: -1200 },
        [],
        { routes: [{ source: 5, param: 'position1', amount: 1, min: 0, max: 1 }] }
      ),
      note(
        [
          { table: 'b', unison: 1, phase: 0, phaseRand: 0 },
          { table: 'a', unison: 1, phase: 0, phaseRand: 0, warpMode: 7, warp: 0.5 },
        ],
        { frequency: 220, detune1: 500 },
        [],
        { routes: [{ source: 4, param: 'warp2', amount: 0.4, min: 0, max: 1, bipolar: true }] }
      ),
    ],
  }),
  // the pan of the oscillators (a balance of their channels: f32 lanes and their tails): still on a unison of 1, 3
  // and 8 (the centre voice into the sides, the gains of the side voices), with a width and a blend that moves (the
  // mixes of the channels), moved by LFO 1 (its gains a sample), by ENV 2 past the side (clamped); in every browser
  // the bits of Node
  oscScene('wavetable, the pans of the oscillators, LFO 1 and ENV 2 on them', {
    frames: OSC_RATE / 2,
    tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
    lfos: [lfo('sine'), lfo('triangle'), lfo('saw-up'), lfo('square')],
    voices: [
      note(
        [
          { table: 'a', unison: 1, phase: 0, phaseRand: 0, pan: -0.6 },
          { table: 'a', unison: 3, phase: 0.2, phaseRand: 0, pan: 0.35 },
        ],
        { frequency: 110, spread2: 12, gain1: 0.5, gain2: 0.4 }
      ),
      note([{ table: 'a', unison: 8, phase: 0.1, phaseRand: 0, pan: 1 }, null], {
        frequency: 220,
        spread1: 20,
        position1: 0.5,
      }),
      note(
        [
          {
            table: 'a',
            unison: 5,
            phase: 0,
            phaseRand: 0,
            pan: -0.25,
            unisonShape: { width: 0.4, stack: 'off', detune: 'linear', positionSpread: 0 },
          },
          null,
        ],
        { frequency: 165, spread1: 15 },
        [],
        {
          envelopes: [FLAT, ENV, FLAT],
          routes: [{ source: 1, param: 'blend1', amount: 0.6, min: 0, max: 1 }],
        }
      ),
      note(
        [{ table: 'a', unison: 4, phase: 0, phaseRand: 0, pan: 0.2 }, null],
        { frequency: 330, spread1: 10 },
        [],
        { routes: [{ source: 4, param: 'pan1', amount: 0.8, min: -1, max: 1, bipolar: true }] }
      ),
      note(
        [{ table: 'a', unison: 3, phase: 0, phaseRand: 0, pan: 0.5 }, null],
        { frequency: 247, spread1: 8 },
        [[OSC_RATE / 4, 0]],
        {
          envelopes: [ENV, { attack: 0.05, hold: 0, decay: 0.1, sustain: 0.4, release: 0.05 }, FLAT],
          routes: [{ source: 1, param: 'pan1', amount: 2, min: -1, max: 1 }],
        }
      ),
    ],
  }),
];

// the knobs of a fresh compressor (FX_PARAMS.compressor and its mix)
const COMPRESSOR = {
  multi: 0,
  thresh: 0.5,
  ratio: 4,
  attack: 90,
  release: 90,
  gain: 0,
  xlow: 131,
  xhigh: 2500,
  below: 0,
  low: 0,
  mid: 0,
  high: 0,
  level: 0.5,
  mix: 1,
};

// the knobs of a fresh chorus (FX_PARAMS.chorus without its tempo, and its mix)
const CHORUS = { rate: 0.078, d1: 5, d2: 0, depth: 26, fb: 0.095, cut: 1000, hpf: 0, level: 0.5, mix: 0.5 };

// the knobs of a fresh distortion and of a fresh delay (FX_PARAMS, the time of the delay in seconds)
const DISTORTION = { mode: 0, drive: 8, tone: 20000, level: 0 };
const DELAY = { time: 0.2, fb: 0.5, mode: 0, pan: 0, freq: 1000, q: 0.01 };
// the knobs of a fresh EQ (FX_PARAMS.eq: its shelves at 0 dB)
const EQ = { t1: 0, f1: 210, q1: 60, g1: 0, t2: 0, f2: 2040, q2: 60, g2: 0, level: 0.5 };
// the knobs of a fresh filter (FX_PARAMS.fxfilter: MG Low 6 at 425 Hz, all wet), in the order of the core
const FXFILTER = { type: 0, cutoff: 425, res: 0, drive: 0, var: 0, pan: 50, level: 0.5, mix: 1 };
// the kinds of the chain by slot (FX_KINDS of chain-params.ts)
const KINDS = ['distortion', 'chorus', 'delay', 'compressor', 'reverb', 'eq', 'fxfilter'];
const NEUTRAL = {
  distortion: DISTORTION,
  chorus: CHORUS,
  delay: DELAY,
  compressor: COMPRESSOR,
  reverb: REVERB,
  eq: EQ,
  fxfilter: FXFILTER,
};

// the state a chain is made with (ChainState of chain-params.ts): `kinds` in the chain in this order, each playing
// at its mix (`slots`: the params and the mix of a kind over the fresh ones), `rest` over it (the routes, the note,
// the LFOs)
const chainState = (kinds, slots = {}, rest = {}) => ({
  slots: Object.fromEntries(
    KINDS.map((kind) => [
      kind,
      {
        params: { ...NEUTRAL[kind], ...slots[kind]?.params },
        mix: slots[kind]?.mix ?? 1,
        active: kinds.includes(kind),
      },
    ])
  ),
  order: kinds.map((kind) => KINDS.indexOf(kind)),
  masterGain: 1,
  muted: false,
  routes: [],
  note: null,
  lfos: null,
  meters: [],
  ...rest,
});

// a scene of the chain: the node of the worklet made with a state (its params go only there) and an input it plays
// in place of its voices (`fed`), the core in Node made with the same state; a block of the core at its frame. `alone`: its effects without the limiter after them,
// what the null test holds to a reference from before the chain (an effect was a core of its own then; a chain
// with no effect is its limiter)
const chainScene = (name, state, scene) => {
  const make = (limited) => (dsp, wasm) => {
    const chain = dsp.createChainWasm(wasm.chain, RATE, state, { limited });
    let frame = 0;
    return {
      process: (inL, inR, outL, outR) => {
        chain.process(inL, inR, outL, outR, frame);
        frame += outL.length;
      },
      free: chain.free,
    };
  };
  return {
    name,
    module: 'chain',
    bundle: BUNDLE,
    processor: PROCESSOR,
    options: { ...STEREO, processorOptions: { state, fed: true } },
    create: make(true),
    ...(state.order.length > 0 && { alone: make(false) }),
    ...scene,
  };
};

// a target of a route in the core (modulation.rs): slot · 32 + the key of a param in the order of its kind, 31 the
// mix of the slot
const target = (kind, key) =>
  KINDS.indexOf(kind) * 32 + (key === 'mix' ? 31 : Object.keys(NEUTRAL[kind]).indexOf(key));
const HELD = { attack: 0.05, hold: 0, decay: 0.2, sustain: 0.6, release: 0.3 };
// LFO 1 a free sine of 5 Hz, LFO 2 one of 0.7 Hz that starts with the note and rises
const LFOS = {
  at: 0,
  instantly: true,
  lfos: [
    { mode: 1, delay: 0, rise: 0, smooth: 0, phase: 0, anchor: { time: 0, phase: 0, period: 0.2 } },
    {
      mode: 0,
      delay: 0.05,
      rise: 0.2,
      smooth: 0.01,
      phase: 0.25,
      anchor: { time: 0, phase: 0, period: 1.4 },
    },
    { mode: 1, delay: 0, rise: 0, smooth: 0, phase: 0, anchor: { time: 0, phase: 0, period: 1 } },
    { mode: 1, delay: 0, rise: 0, smooth: 0, phase: 0, anchor: { time: 0, phase: 0, period: 1 } },
  ],
};

// the whole node: the voices of an oscillator scene summed into a chain of `kinds` (the engine: one block of both),
// what the app plays. `whole`: no tap, the output of the limiter
const engineScene = (name, kinds, scene) => ({
  ...scene,
  name,
  module: 'engine',
  whole: true,
  state: chainState(kinds),
});
// the macros of the node (MACRO 1–4, sources 8–11) at the levels it is made with: on the wave, the gain and the
// cutoff of a voice and on Rate of its LFO 1; on the level of the distortion, the time of the delay and on Rate of
// LFO 1 of the chain, which moves the mix of the reverb (no note there: the LFO runs free, a macro moves it)
const MACRO_VOICES = oscScene('macros', {
  frames: OSC_RATE / 2,
  tables: { a: [saw(2048, 200), saw(1024, 300, 0.7)] },
  lfos: [lfo('sine', { mode: 1 }), lfo('triangle'), lfo('saw-up'), lfo('square')],
  voices: [
    note([{ table: 'a', unison: 3, phase: 0, phaseRand: 0 }, null], { frequency: 220, spread1: 12 }, [], {
      filter: { type: 'lowpass', cutoff: 900, resonance: 4, gain: 0 },
      routes: [
        { source: 8, param: 'position1', amount: 1, min: 0, max: 1 },
        { source: 9, param: 'gain1', amount: 0.6, min: 0, max: 1, bipolar: true },
        { source: 10, param: 'cutoff', amount: 2, min: 20, max: 16000, scale: 'log' },
        { source: 4, param: 'detune1', amount: 30, min: -4800, max: 4800, bipolar: true },
        { source: 11, param: 'lfo1.rate', amount: 1.5, min: 1 / 32, max: 100, scale: 'log' },
      ],
    }),
  ],
});
const MACRO_KINDS = ['distortion', 'delay', 'reverb'];
// the pieces of an automation of the macros (MacrosState with `until`, as the track sends a line): MACRO 1 a ramp,
// MACRO 3 a curve in pieces, MACRO 2 a step that ends on the start of a second note, MACRO 4 a ramp down and up;
// their frames inside blocks (seconds at OSC_RATE)
const curvePieces = (from, to, at, until, k, count) =>
  Array.from({ length: count }, (_, i) => {
    const x = (i + 1) / count;
    const level = from + (to - from) * ((1 - Math.exp(-k * x)) / (1 - Math.exp(-k)));
    const span = (until - at) / count;
    return { levels: [null, null, level, null], at: at + i * span, until: at + (i + 1) * span };
  });
const STEP_AT = 0.3;
const AUTOMATION = [
  { levels: [1, null, null, null], at: 0.0501, until: 0.2003 },
  ...curvePieces(0.2, 0.95, 0.1, 0.32, 4, 12),
  { levels: [null, 0.9, null, null], at: STEP_AT - 0.0025, until: STEP_AT },
  { levels: [null, null, null, 0.1], at: 0.02, until: 0.15 },
  { levels: [null, null, null, 0.8], at: 0.15, until: 0.41 },
];
const AUTOMATED_VOICES = {
  ...MACRO_VOICES,
  voices: [
    ...MACRO_VOICES.voices,
    note([{ table: 'a', unison: 1, phase: 0, phaseRand: 0 }, null], { frequency: 330, gain1: 0.4 }, [], {
      start: STEP_AT,
      routes: [{ source: 9, param: 'gain1', amount: 0.6, min: 0, max: 1 }],
    }),
  ],
};

const ENGINE_SCENES = [
  {
    ...engineScene('engine: the macros on the voices and on the effects', MACRO_KINDS, MACRO_VOICES),
    state: chainState(
      MACRO_KINDS,
      { delay: { params: { time: 0.05 }, mix: 0.3 }, reverb: { mix: 0.3 } },
      {
        routes: [
          { target: target('distortion', 'level'), source: 8, amount: -9, min: -24, max: 12 },
          { target: target('delay', 'time'), source: 10, amount: 0.02, min: 0.01, max: 1 },
          { target: target('reverb', 'mix'), source: 4, amount: 0.5, min: 0, max: 1, bipolar: true },
          { target: KINDS.length * 32, source: 11, amount: 1, min: 0.01, max: 100, scale: 'log' },
        ],
      }
    ),
    macros: [0.7, 0.25, 1, 0.5],
  },
  {
    ...engineScene('engine: the pieces of an automation of the macros', MACRO_KINDS, AUTOMATED_VOICES),
    state: chainState(
      MACRO_KINDS,
      { delay: { params: { time: 0.05 }, mix: 0.3 }, reverb: { mix: 0.3 } },
      {
        routes: [
          { target: target('distortion', 'level'), source: 8, amount: -9, min: -24, max: 12 },
          { target: target('delay', 'time'), source: 10, amount: 0.02, min: 0.01, max: 1 },
          { target: target('reverb', 'mix'), source: 9, amount: 0.5, min: 0, max: 1 },
          { target: KINDS.length * 32, source: 11, amount: 1, min: 0.01, max: 100, scale: 'log' },
        ],
      }
    ),
    macros: [0, 0.25, 0.2, 0.5],
    automation: AUTOMATION,
  },
  engineScene(
    'engine: a chord through every effect',
    ['distortion', 'chorus', 'delay', 'compressor', 'reverb'],
    OSC_SCENES[0]
  ),
  engineScene('engine: voices into the limiter alone', [], OSC_SCENES[1]),
  // (the soft clip of the master in place of the limiter: Settings)
  {
    ...engineScene('engine: voices into the soft clip alone', [], OSC_SCENES[1]),
    state: chainState([], {}, { masterStage: 'clipper' }),
  },
  engineScene(
    'engine: a chord through every effect and the EQ',
    ['distortion', 'chorus', 'delay', 'compressor', 'reverb', 'eq'],
    OSC_SCENES[0]
  ),
  engineScene(
    'engine: a chord through every effect, the EQ and the filter',
    ['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq'],
    OSC_SCENES[0]
  ),
];

export const SCENES = [
  chainScene('limiter, a chord 12 dB over', chainState([]), { frames: RATE / 2, amplitude: 2 }),
  chainScene('limiter, notes and silences: idle and woken', chainState([]), {
    frames: 2 * RATE,
    input: () => notesAndSilences(2 * RATE),
  }),
  chainScene('soft clip, a chord 12 dB over', chainState([], {}, { masterStage: 'clipper' }), {
    frames: RATE / 2,
    amplitude: 2,
  }),
  chainScene(
    'soft clip after the distortion, the reverb',
    chainState(['distortion', 'reverb'], { reverb: { mix: 0.3 } }, { masterStage: 'clipper', masterGain: 2 }),
    { frames: RATE, amplitude: 0.6 }
  ),
  chainScene('reverb, the 70s era', chainState(['reverb']), { frames: RATE, amplitude: 0.5 }),
  ...[0, 1].map((mode) =>
    chainScene(
      `distortion, ${mode ? 'hard' : 'soft'} clip at 9 dB, tone 6 kHz`,
      chainState(['distortion'], { distortion: { params: { mode, drive: 9, tone: 6000, level: -2 } } }),
      { frames: RATE / 2, amplitude: 0.6 }
    )
  ),
  // the tube (`distortionModes`: a reference without the mode has no such scene, the null test)
  {
    ...chainScene(
      'distortion, tube at 9 dB, tone 6 kHz',
      chainState(['distortion'], { distortion: { params: { mode: 2, drive: 9, tone: 6000, level: -2 } } }),
      { frames: RATE / 2, amplitude: 0.6 }
    ),
    distortionModes: [2],
  },
  // one band deep under its threshold, then three bands pressed down and lifted: notes and silences (the gains
  // move, the core goes idle and wakes)
  ...[
    ['one band, fast and deep', { multi: 0, thresh: 0.75, ratio: 8, attack: 2, release: 60, gain: 0.1 }, 1],
    ['three bands, down and up', { multi: 1, ratio: 20, below: 0.75, low: 4, mid: -2, high: 6 }, 0.8],
  ].map(([name, params, mix]) =>
    chainScene(`compressor, ${name}`, chainState(['compressor'], { compressor: { params, mix } }), {
      frames: 2 * RATE,
      input: () => notesAndSilences(2 * RATE),
    })
  ),
  // a fresh chorus (a slow LFO over all of its depth), then a fast one with a high feedback through a high pass:
  // notes and silences (the taps move, the core goes idle and wakes)
  ...[
    ['fresh', {}],
    ['fast, a high feedback, a high pass', { rate: 7, d1: 18, d2: 9, depth: 3, fb: 0.9, cut: 700, hpf: 1 }],
  ].map(([name, params]) =>
    chainScene(`chorus, ${name}`, chainState(['chorus'], { chorus: { params, mix: 0.5 } }), {
      frames: 2 * RATE,
      input: () => notesAndSilences(2 * RATE),
    })
  ),
  // the echoes of a short time between two samples, then ping-pong with a channel late through a narrow bandpass
  ...[
    ['normal', { time: 0.0123, fb: 0.7 }],
    ['ping-pong, a channel late', { time: 0.031, fb: 0.8, mode: 1, pan: 0.011, freq: 2500, q: 2 }],
  ].map(([name, params]) =>
    chainScene(`delay, ${name}`, chainState(['delay'], { delay: { params, mix: 0.4 } }), {
      frames: 2 * RATE,
      input: () => notesAndSilences(2 * RATE),
    })
  ),
  // every effect in its slot, each mixed by its law, the knobs moved by the envelopes and the LFOs of a note: the
  // level of the distortion, the time and the feedback of the delay, the mix of the reverb, the rate of an LFO
  chainScene(
    'the whole chain, its knobs moved by a note',
    chainState(
      ['distortion', 'chorus', 'delay', 'compressor', 'reverb'],
      {
        distortion: { mix: 0.7 },
        chorus: { mix: 0.5 },
        delay: { params: { time: 0.05 }, mix: 0.3 },
        compressor: { mix: 1 },
        reverb: { mix: 0.3 },
      },
      {
        masterGain: 0.8,
        lfos: LFOS,
        note: { envelopes: [HELD, HELD, HELD], start: 0.1, release: 1.2, velo: 0.8 },
        routes: [
          { target: target('distortion', 'level'), source: 0, amount: -9, min: -24, max: 12 },
          { target: target('delay', 'time'), source: 4, amount: 0.004, min: 0.01, max: 1 },
          { target: target('delay', 'fb'), source: 3, amount: 0.3, min: 0, max: 0.9 },
          { target: target('reverb', 'mix'), source: 5, amount: 0.5, min: 0, max: 1 },
          { target: target('chorus', 'mix'), source: 1, amount: 0.4, min: 0, max: 1 },
          { target: target('compressor', 'thresh'), source: 4, amount: 0.3, min: 0, max: 1, bipolar: true },
          // (the note to the rate of LFO 2: the slots · 32 + lfo · 8 + the knob)
          { target: KINDS.length * 32 + 8, source: 0, amount: 1, min: 0.01, max: 100, scale: 'log' },
        ],
      }
    ),
    { frames: 2 * RATE, input: () => notesAndSilences(2 * RATE) }
  ),
  // the EQ: a peak and a lowpass (its bands at rest), then a resonant highpass and a high shelf moved by a note and
  // an LFO (its bands designed every 32 samples, their coefficients lines): notes and silences (it rests and wakes)
  chainScene(
    'eq, a peak and a lowpass',
    chainState(['eq'], { eq: { params: { t1: 1, f1: 400, q1: 70, g1: 9, t2: 2, f2: 5000, q2: 50 } } }),
    { frames: 2 * RATE, input: () => notesAndSilences(2 * RATE) }
  ),
  chainScene(
    'eq, its bands moved by a note',
    chainState(
      ['eq'],
      { eq: { params: { t1: 2, f1: 150, q1: 85, t2: 0, f2: 4000, q2: 60, g2: 6, level: 0.4 } } },
      {
        lfos: LFOS,
        note: { envelopes: [HELD, HELD, HELD], start: 0.1, release: 1.2, velo: 0.8 },
        routes: [
          { target: target('eq', 'f1'), source: 4, amount: 2, min: 21.53, max: 20000, scale: 'log' },
          { target: target('eq', 'g2'), source: 0, amount: -18, min: -24, max: 24 },
          { target: target('eq', 'q2'), source: 5, amount: 40, min: 0, max: 100, bipolar: true },
        ],
      }
    ),
    { frames: 2 * RATE, input: () => notesAndSilences(2 * RATE) }
  ),
  // the filter: MG Low 24 driven and resonant with Fat (its saturating sections, the curve of Drive), half wet; then
  // Low 12 with its channels apart (Pan) and its cutoff swept by an LFO and a note (the designs of its cells, its
  // coefficients lines), its resonance by another LFO, a change of type during the sound (its crossfade): notes and
  // silences (it rests and wakes)
  chainScene(
    'fxfilter, a driven ladder half wet',
    chainState(['fxfilter'], {
      fxfilter: { params: { type: 3, cutoff: 900, res: 75, drive: 40, var: 30, level: 0.6 }, mix: 0.5 },
    }),
    { frames: 2 * RATE, input: () => notesAndSilences(2 * RATE) }
  ),
  chainScene(
    'fxfilter, its cutoff swept apart in its channels',
    chainState(
      ['fxfilter'],
      { fxfilter: { params: { type: 5, cutoff: 1200, res: 45, pan: 30 } } },
      {
        lfos: LFOS,
        note: { envelopes: [HELD, HELD, HELD], start: 0.1, release: 1.2, velo: 0.8 },
        routes: [
          {
            target: target('fxfilter', 'cutoff'),
            source: 4,
            amount: 1.5,
            min: 8.176,
            max: 22050,
            scale: 'log',
          },
          {
            target: target('fxfilter', 'cutoff'),
            source: 0,
            amount: 1,
            min: 8.176,
            max: 22050,
            scale: 'log',
          },
          { target: target('fxfilter', 'res'), source: 5, amount: 30, min: 0, max: 100, bipolar: true },
          { target: target('fxfilter', 'pan'), source: 5, amount: 40, min: 0, max: 100, bipolar: true },
        ],
      }
    ),
    { frames: 2 * RATE, input: () => notesAndSilences(2 * RATE) }
  ),
]
  .map((scene) => ({ rate: RATE, ...scene }))
  .concat(OSC_SCENES)
  .concat(ENGINE_SCENES);

const ENTRY = `
export { createChainWasm } from './apps/chisper/src/app/synth/common/chain/chain-wasm';
export { createNodeEngine } from './apps/chisper/src/app/synth/common/engine/engine-messages';
export {
  createOscScope,
  createTableStoreWasm,
  createVoiceSharedWasm,
  createVoiceWasm,
} from './apps/chisper/src/app/synth/common/wavetable/wavetable-osc-wasm';
export { buildLevels } from './apps/chisper/src/app/synth/common/wavetable/wavetable-mipmap';
export { buildNoiseLevels } from './apps/chisper/src/app/synth/common/wavetable/noise-levels';
export { VOICE_PARAMETERS } from './apps/chisper/src/app/synth/common/wavetable/wavetable-osc-params';
export { lfoTable } from './apps/chisper/src/app/synth/common/lfo/lfo-curve';
`;
const CORES = 'tmp/wasm';
const loaded = new Map();
// the cores of a folder of .wasm: the ones it has (a reference of the null test from before a core has none of it).
// The file of a half: the engine in a folder that has it, else its own
const coreFile = (cores, name) =>
  [BUNDLE, name].map((file) => path.resolve(root, cores, `${file}.wasm`)).find((file) => fs.existsSync(file));
export const hasCore = (name, cores = CORES) => Boolean(coreFile(cores, name));
// the facades of the app and the cores of `cores` (a folder of .wasm, by default the build of this tree)
const load = async (cores = CORES) => {
  if (loaded.has(cores)) return loaded.get(cores);
  const dsp = loaded.get(CORES)?.dsp ?? (await loadApp({ contents: ENTRY, name: 'wasm-browsers' }));
  // (one instance a file: the halves of an engine in one memory, as in the worklet)
  const instances = new Map();
  const instance = (file) => {
    if (!instances.has(file))
      instances.set(file, new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file))).exports);
    return instances.get(file);
  };
  const wasm = Object.fromEntries(
    [...new Set(SCENES.map(({ module }) => module))]
      .filter((name) => hasCore(name, cores))
      .map((name) => [name, instance(coreFile(cores, name))])
  );
  loaded.set(cores, { dsp, wasm });
  return loaded.get(cores);
};

// the LFOs of an oscillator scene as a state at once (null: none), their tables as arrays (the page makes them
// Float32Arrays again)
export const sceneLfos = async (scene) => {
  if (!scene.lfos) return null;
  const { dsp } = await load();
  return {
    at: 0,
    instantly: true,
    lfos: scene.lfos.map(({ shape, points, ...wire }) => ({
      ...wire,
      table: Array.from(dsp.lfoTable(shape, points, undefined, wire.mode === 2)),
    })),
  };
};

// the levels of the tables and the samples of an oscillator scene (the page gets them as they are)
export const sceneLevels = async (scene) => {
  const { dsp } = await load();
  return Object.fromEntries([
    ...Object.entries(scene.tables).map(([table, frames]) => [table, dsp.buildLevels(frames)]),
    ...Object.entries(scene.samples ?? {}).map(([sample, channels]) => [
      sample,
      dsp.buildNoiseLevels(
        channels.map((channel) => Float32Array.from(channel)),
        44100
      ),
    ]),
  ]);
};

// the voices of an oscillator scene in Node: the params of a block as the browser gives them (one value, or 128
// where the gate changes in the block)
const nodeOscRender = async (scene, cores) => {
  const { dsp, wasm } = await load(cores);
  const scope = dsp.createOscScope(wasm['wavetable-osc']);
  const store = dsp.createTableStoreWasm(scope);
  Object.entries(await sceneLevels(scene)).forEach(([table, levels]) => store.set(table, 1, levels));
  const shared = dsp.createVoiceSharedWasm(scope);
  const lfos = await sceneLfos(scene);
  if (lfos)
    shared.setLfos({
      ...lfos,
      lfos: lfos.lfos.map((wire) => ({ ...wire, table: Float32Array.from(wire.table) })),
    });
  const voices = scene.voices.map((voice) => ({
    ...voice,
    dsp: dsp.createVoiceWasm(scope, scene.rate, voice.options, store, Math.random, shared),
    ended: false,
  }));
  // the channels of each voice apart (the page splits them so too: no sum of the voices to compare)
  const output = voices.flatMap(() => [new Float32Array(scene.frames), new Float32Array(scene.frames)]);
  const [outL, outR] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let at = 0; at < scene.frames; at += BLOCK) {
    voices.forEach((voice, v) => {
      if (voice.ended) return;
      const params = Object.fromEntries(
        dsp.VOICE_PARAMETERS.map(({ name, defaultValue }) => [
          name,
          Float32Array.of(voice.params[name] ?? defaultValue),
        ])
      );
      const gateAt = (frame) => voice.gate.reduce((value, [from, v]) => (frame >= from ? v : value), 1);
      if (voice.gate.some(([from]) => from > at && from < at + BLOCK))
        params.gate = Float32Array.from({ length: BLOCK }, (_, i) => gateAt(at + i));
      else params.gate = Float32Array.of(gateAt(at));
      voice.ended = !voice.dsp.process(at, params, outL, outR);
      output[2 * v].set(outL, at);
      output[2 * v + 1].set(outR, at);
    });
  }
  return { output };
};

// the events of the voices of an oscillator scene as the node takes them: each voice, its params at the note on,
// the steps of its gate
export const sceneEvents = (scene) =>
  scene.voices.flatMap(({ options, params, gate }, voice) => [
    { kind: 'on', voice, options, params },
    ...gate.map(([frame, value]) => ({
      kind: 'set',
      voice,
      param: 'gate',
      value,
      time: frame / scene.rate,
    })),
  ]);

// the whole node of a scene in Node: the engine of its events and its state, block by block
const nodeEngineRender = async (scene, cores) => {
  const { dsp, wasm } = await load(cores);
  const scope = dsp.createOscScope(wasm.engine);
  const store = dsp.createTableStoreWasm(scope);
  Object.entries(await sceneLevels(scene)).forEach(([table, levels]) => store.set(table, 1, levels));
  const shared = dsp.createVoiceSharedWasm(scope);
  const lfos = await sceneLfos(scene);
  const state = lfos
    ? { ...lfos, lfos: lfos.lfos.map((wire) => ({ ...wire, table: Float32Array.from(wire.table) })) }
    : null;
  // (the engine of the options of the node, as its processor makes it)
  const options = {
    state: scene.state,
    ...(state && { lfos: state }),
    ...(scene.macros && { macros: scene.macros }),
    ...(scene.automation && { automation: scene.automation }),
    events: sceneEvents(scene),
  };
  const { engine } = dsp.createNodeEngine(scope, scene.rate, options, store, shared);
  const output = [new Float32Array(scene.frames), new Float32Array(scene.frames)];
  for (let at = 0; at < scene.frames; at += BLOCK)
    engine.process(at, output[0].subarray(at, at + BLOCK), output[1].subarray(at, at + BLOCK));
  engine.free();
  return { output };
};

// the input of a scene and the output of its wasm core in Node, block by block (`cores`: the cores of another
// folder, the null test)
export const nodeRender = async (scene, cores) => {
  if (scene.whole) return nodeEngineRender(scene, cores);
  if (scene.kind === 'osc') return nodeOscRender(scene, cores);
  const { dsp, wasm } = await load(cores);
  const input = scene.input?.() ?? signal(scene.frames, scene.amplitude);
  const core = scene.create(dsp, wasm);
  const output = [new Float32Array(scene.frames), new Float32Array(scene.frames)];
  for (let at = 0; at < scene.frames; at += BLOCK) {
    const block = (data) => data.subarray(at, at + BLOCK);
    core.process(block(input[0]), block(input[1]), block(output[0]), block(output[1]));
  }
  core.free?.();
  return { input, output };
};
