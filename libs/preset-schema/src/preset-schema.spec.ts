import { normalizePreset } from './normalize';
import { presetHash } from './hash';
import { isProfane, profaneDescription, profaneWord } from './profanity';
import { divisionIndex } from './tempo';
import {
  cutName,
  ENVELOPE_CURVES,
  ENVELOPE_DIVISIONS,
  fxSnapSchema,
  LFO_DEFAULTS,
  LFO_SHAPES,
  listPresetsQuerySchema,
  MACRO_CC,
  MACRO_KEYS,
  MACRO_NAME_KEYS,
  MACROS,
  MOD_SOURCES,
  nameKey,
  NOTE_DEFAULTS,
  noteKnobsOf,
  noteSection,
  NotePoint,
  presetDataSchema,
  presetIdSchema,
  presetOpenedRequestSchema,
  PRESET_DEFAULTS,
  profaneMacroName,
  savedPresetInfoSchema,
  savePresetRequestSchema,
  presetVisibilityRequestSchema,
  deletePresetsRequestSchema,
  claimRequestSchema,
  OWN_IDS_MAX,
  updatePresetInfoRequestSchema,
  SUB_DEFAULTS,
  WARP_MODES,
  SUB_SHAPES,
  reportPresetRequestSchema,
  updatePresetRequestSchema,
  usageRequestSchema,
} from './schema';

const preset = {
  osc1: { a: true, p: ['A', 'B', 'A/B/c.wav'], w: 3, o: -1, d: 12.5, u: 4, ph: 0.25, pr: 0.5, g: 0.7 },
  osc2: { a: false, p: ['A', 'B', 'A/B/d.wav'], w: 0, o: 0, d: 5, u: 2, ph: 0, pr: 0, g: 0.5 },
  filter: { a: true, t: 'bandpass', cut: 1234.5, res: 2, gain: 1 },
  env: {
    e1: { attack: 0.005, hold: 0.1, decay: 0, sustain: 1, release: 0.005 },
    e2: { attack: 0.01, hold: 0, decay: 2.5, sustain: 0, release: 0.3 },
    e3: { attack: 0.005, hold: 0, decay: 0.5, sustain: 0, release: 0.3 },
  },
  mod: { 'env2:osc1.wave': 0.5, 'env1:filter.cutoff': -0.25, 'env3:delay.time': 0 },
  v: { leg: false, port: 0, max: 8 },
  fx: {
    o: ['reverb', 'delay'],
    delay: {
      a: true,
      on: true,
      mix: 0.5,
      time: 0.25,
      sync: 1,
      div: 37,
      trip: 0,
      dot: 1,
      fb: 0.3,
      mode: 1,
      pan: -0.01,
      freq: 800,
      q: 2,
    },
    reverb: {
      a: true,
      on: true,
      mix: 0.3,
      lowcut: 80,
      pre: 0.01,
      size: 0.4,
      decay: 1.5,
      damp: 5000,
      bass: 1.2,
      depth: 0.2,
      sep: 1,
      er: 0.5,
      era: 2,
    },
  },
};

const DELAY_DEFAULTS = {
  a: false,
  on: true,
  mix: 0.3,
  time: 0.2,
  // MS, its division in BPM 1/8
  sync: 0,
  div: 9,
  trip: 0,
  dot: 0,
  fb: 0.5,
  mode: 0,
  pan: 0,
  freq: 1000,
  q: 0.01,
};
const REVERB_DEFAULTS = {
  a: false,
  on: true,
  mix: 0.3,
  lowcut: 20,
  pre: 0.02,
  size: 0.5,
  decay: 2,
  damp: 6000,
  bass: 1,
  depth: 0.2,
  sep: 1,
  er: 0.5,
  era: 1,
};
// all wet, unlike the delay and the reverb
const DISTORTION_DEFAULTS = { a: false, on: true, mix: 1, mode: 0, drive: 8, tone: 20000, level: 0 };
// all wet too: one band, the knobs of a fresh one
const COMPRESSOR_DEFAULTS = {
  a: false,
  on: true,
  mix: 1,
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
};

// half of it wet: a fresh chorus, in Hz
const CHORUS_DEFAULTS = {
  a: false,
  on: true,
  mix: 0.5,
  rate: 0.078,
  sync: 0,
  div: divisionIndex('8 bar'),
  trip: 0,
  dot: 0,
  d1: 5,
  d2: 0,
  depth: 26,
  fb: 0.095,
  cut: 1000,
  hpf: 0,
  level: 0.5,
};
// all wet: the shelves of a fresh EQ at 0 dB (the sound as it is)
const EQ_DEFAULTS = {
  a: false,
  on: true,
  mix: 1,
  t1: 0,
  f1: 210,
  q1: 60,
  g1: 0,
  t2: 0,
  f2: 2040,
  q2: 60,
  g2: 0,
  level: 0.5,
};
const FXFILTER_DEFAULTS = {
  a: false,
  on: true,
  mix: 1,
  type: 0,
  cutoff: 425,
  res: 0,
  drive: 0,
  var: 0,
  pan: 50,
  level: 0.5,
};

const reversed = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, v]) => [key, v && typeof v === 'object' && !Array.isArray(v) ? reversed(v as any) : v])
  );

describe('presetHash', () => {
  it('gives the same hash for the same sound', () => {
    expect(presetHash(preset)).toBe(presetHash(JSON.parse(JSON.stringify(preset))));
  });

  it('ignores key order', () => {
    expect(presetHash(reversed(preset))).toBe(presetHash(preset));
  });

  it('ignores float noise below 4 significant digits', () => {
    const noisy = {
      ...preset,
      filter: { ...preset.filter, cut: 1234.50001 },
      env: { ...preset.env, e1: { ...preset.env.e1, attack: 0.0050000001 } },
    };
    expect(presetHash(noisy)).toBe(presetHash(preset));
  });

  it('ignores unknown fields and name', () => {
    const extra = { ...preset, name: 'Other name', osc1: { ...preset.osc1, unknown: 1 } };
    expect(presetHash(extra)).toBe(presetHash(preset));
  });

  it('fills defaults, so an explicit default equals a missing field', () => {
    const { v, ...withoutVoicing } = preset;
    expect(v).toBeDefined();
    expect(presetHash(withoutVoicing)).toBe(presetHash(preset));
  });

  it('gives a different hash for a different sound', () => {
    expect(presetHash({ ...preset, osc1: { ...preset.osc1, w: 4 } })).not.toBe(presetHash(preset));
  });
});

describe('normalizePreset', () => {
  it('rounds numbers and sorts keys', () => {
    const normalized = normalizePreset({ ...preset, filter: { ...preset.filter, cut: 1234.5678 } });
    expect(normalized.filter.cut).toBe(1235);
    expect(Object.keys(normalized)).toEqual([
      'env',
      'filter',
      'fx',
      'lfo',
      'mod',
      'noise',
      'osc1',
      'osc2',
      'sub',
      'v',
    ]);
    expect(Object.keys(normalized.osc1)).toEqual([
      'a',
      'b',
      'd',
      'f',
      'g',
      'o',
      'p',
      'ph',
      'pr',
      's',
      'u',
      'w',
      'wa',
      'wm',
    ]);
  });

  it('gives an oscillator its Warp Off at 0, keeps a mode of WARP_MODES and a knob of 0..1', () => {
    expect(PRESET_DEFAULTS.osc1).toMatchObject({ wm: 0, wa: 0 });
    expect(WARP_MODES[0]).toBe('off');
    const { osc1, osc2 } = normalizePreset({ osc1: { wm: 3, wa: 0.25 }, osc2: { wm: 0, wa: 0 } });
    expect(osc1).toMatchObject({ wm: 3, wa: 0.25 });
    expect(osc2).toMatchObject({ wm: 0, wa: 0 });
    expect(normalizePreset({ osc1: { wm: WARP_MODES.length - 1, wa: 1 } }).osc1).toMatchObject({
      wm: 7,
      wa: 1,
    });
    expect(() => normalizePreset({ osc1: { wm: WARP_MODES.length } })).toThrow();
    expect(() => normalizePreset({ osc1: { wa: -0.1 } })).toThrow();
  });

  it('keeps the pan of an oscillator off the centre only, from -1 to 1', () => {
    expect(PRESET_DEFAULTS.osc1).not.toHaveProperty('pn');
    const { osc1, osc2 } = normalizePreset({ osc1: { pn: -0.25 }, osc2: { pn: 1 } });
    expect(osc1).toMatchObject({ pn: -0.25 });
    expect(osc2).toMatchObject({ pn: 1 });
    const centred = normalizePreset({ osc1: { pn: 0 }, osc2: { pn: -0 } });
    expect(centred.osc1).not.toHaveProperty('pn');
    expect(centred.osc2).not.toHaveProperty('pn');
    expect(normalizePreset({ osc1: { pn: -1 } }).osc1).toMatchObject({ pn: -1 });
    expect(() => normalizePreset({ osc1: { pn: 1.01 } })).toThrow();
    expect(() => normalizePreset({ osc2: { pn: -1.01 } })).toThrow();
  });

  it('fills each envelope with its own defaults, takes stages up to 32 s and drops the old adsr', () => {
    const { env } = normalizePreset({ adsr: { attack: 0.5 }, env: { e2: { decay: 32, release: 0 } } });
    const curves = { attack: 0, decay: 3.49, release: 3.49 };
    // in MS, the divisions of BPM nearest to the seconds of a fresh one at 120
    const ms = (id: 'env1' | 'env2' | 'env3') => ({ bpm: false, divs: ENVELOPE_DIVISIONS[id] });
    expect(env).toEqual({
      e1: { attack: 0.005, hold: 0.1, decay: 0, sustain: 1, release: 0.005, curves, ...ms('env1') },
      e2: { attack: 0.005, hold: 0, decay: 32, sustain: 0, release: 0, curves, ...ms('env2') },
      e3: { attack: 0.005, hold: 0, decay: 0.5, sustain: 0, release: 0.3, curves, ...ms('env3') },
      vel: { amp: 1, k: 0 },
    });
    expect(normalizePreset({ adsr: { attack: 0.5 } })).not.toHaveProperty('adsr');
  });

  it('keeps the tempo of an envelope: its divisions Off and 1/512 … 32 bar', () => {
    const divs = { attack: 0, hold: divisionIndex('32 bar'), decay: divisionIndex('1/4'), release: 43 };
    expect(normalizePreset({ env: { e3: { bpm: true, divs } } }).env.e3).toMatchObject({ bpm: true, divs });
    // a triplet: its straight one
    expect(
      normalizePreset({ env: { e1: { divs: { decay: divisionIndex('1/4T') } } } }).env.e1.divs.decay
    ).toBe(divisionIndex('1/4'));
    // a fresh one: 5 ms at 120 is a 1/512
    expect(ENVELOPE_DIVISIONS.env2).toEqual({ attack: 43, hold: 0, decay: divisionIndex('1/4'), release: 9 });
  });

  it('curves the stages of an envelope by default, keeps its own up to ±10, 0 too', () => {
    expect(normalizePreset({}).env.e2.curves).toEqual(ENVELOPE_CURVES);
    const { env } = normalizePreset({ env: { e2: { curves: { attack: -10, release: 0 } } } });
    expect(env.e2.curves).toEqual({ attack: -10, decay: 3.49, release: 0 });
    expect(env.e1.curves).toEqual(ENVELOPE_CURVES);
  });

  it('puts the curves on the grid of the points of the chart: a k near 0 is a line (its shape would be 0/0)', () => {
    const { env } = normalizePreset({
      env: { e1: { curves: { attack: 0.004, decay: 1e-17, release: 2.346 } } },
    });
    expect(env.e1.curves).toEqual({ attack: 0, decay: 0, release: 2.35 });
    expect(presetHash({ env: { e1: { curves: { decay: 1e-17 } } } })).toBe(
      presetHash({ env: { e1: { curves: { decay: 0 } } } })
    );
  });

  it('keeps the routes of the modulation with their amounts, 0 too; none by default', () => {
    expect(normalizePreset(preset).mod).toEqual(preset.mod);
    expect(normalizePreset({}).mod).toEqual({});
    expect(
      Object.keys(normalizePreset({ mod: { 'env3:osc2.gain': 1, 'env1:osc1.detune': -1 } }).mod)
    ).toEqual(['env1:osc1.detune', 'env3:osc2.gain']);
  });

  it('gives the velocity a line and Amp 1 by default, keeps Amp 0 and a curve on the grid within ±10', () => {
    expect(normalizePreset({}).env.vel).toEqual({ amp: 1, k: 0 });
    expect(normalizePreset({ env: { vel: { amp: 0 } } }).env.vel).toEqual({ amp: 0, k: 0 });
    expect(normalizePreset({ env: { vel: { amp: 0.5, k: -3.456 } } }).env.vel).toEqual({
      amp: 0.5,
      k: -3.46,
    });
  });

  it('takes routes of the velocity (VELO) as those of an envelope', () => {
    const mod = { 'velo:filter.cutoff': 0.5, 'env2:filter.cutoff': -0.25, 'velo:delay.mix': 1 };
    expect(normalizePreset({ mod }).mod).toEqual(mod);
  });

  it('fills the four LFOs with their defaults: a sine of 0.5 s, retrig, no delay, rise, smooth or phase, in HZ', () => {
    const { lfo } = normalizePreset({});
    expect(Object.keys(lfo)).toEqual(['l1', 'l2', 'l3', 'l4']);
    expect(lfo.l3).toEqual(LFO_DEFAULTS);
    expect(lfo.l1).toEqual({
      rate: 0.5,
      delay: 0,
      rise: 0,
      smooth: 0,
      phase: 0,
      shape: 'sine',
      mode: 'retrig',
      // HZ, its divisions in BPM 1/4, Off and Off, HOST
      bpm: false,
      div: divisionIndex('1/4'),
      trip: false,
      dot: false,
      host: true,
      delayDiv: 0,
      riseDiv: 0,
    });
  });

  it('keeps the tempo of an LFO: its divisions within the steps of their knobs', () => {
    const l1 = {
      bpm: true,
      div: divisionIndex('1/8T'),
      trip: true,
      dot: false,
      host: false,
      delayDiv: 9,
      riseDiv: 14,
    };
    expect(normalizePreset({ lfo: { l1 } }).lfo.l1).toMatchObject(l1);
    // a triplet without TRIP: its straight one; Off is no Rate; a dotted one is no Delay or Rise
    const l2 = { div: divisionIndex('1/8T'), delayDiv: divisionIndex('1/8D') };
    expect(normalizePreset({ lfo: { l2 } }).lfo.l2).toMatchObject({ div: divisionIndex('1/8'), delayDiv: 9 });
    expect(normalizePreset({ lfo: { l3: { div: 0 } } }).lfo.l3.div).toBe(divisionIndex('1/256'));
    // 1/512 is a step of the envelopes only: 1/256 here
    const l4 = {
      div: divisionIndex('1/512'),
      delayDiv: divisionIndex('1/512'),
      riseDiv: divisionIndex('1/512'),
    };
    expect(normalizePreset({ lfo: { l4 } }).lfo.l4).toMatchObject({ div: 14, delayDiv: 14, riseDiv: 14 });
  });

  it('keeps the knobs of an LFO within their ranges: a period of 10 ms to 32 s, times up to 32 s, Smooth 0.5 s', () => {
    const l2 = { rate: 0.01, delay: 32, rise: 1.5, smooth: 0.5, phase: 1, shape: 'square', mode: 'free' };
    expect(normalizePreset({ lfo: { l2, l4: { rate: 32 } } }).lfo).toMatchObject({
      l2,
      l4: { ...LFO_DEFAULTS, rate: 32 },
    });
  });

  it('keeps S&H (random), the last of the shapes (the list only grows), a sound of its own; no shape it does not know', () => {
    expect(LFO_SHAPES).toEqual(['sine', 'triangle', 'saw-up', 'saw-down', 'square', 'random']);
    const l1 = { shape: 'random', mode: 'env', smooth: 0 };
    expect(normalizePreset({ lfo: { l1 } }).lfo.l1).toEqual({ ...LFO_DEFAULTS, ...l1 });
    expect(presetHash({ lfo: { l1 } })).not.toBe(presetHash({ lfo: { l1: { ...l1, shape: 'square' } } }));
    expect(presetDataSchema.safeParse({ lfo: { l1: { shape: 'noise' } } }).success).toBe(false);
  });

  it('keeps the points of a shape of its own, from 0 up (a step: two at one x), their curves on the grid', () => {
    const points = [
      [0, 0, 0],
      [0.5, 1, 3.456],
      [0.5, 0.25, -10],
      [1, 0, 0],
    ];
    expect(normalizePreset({ lfo: { l1: { points } } }).lfo.l1.points).toEqual([
      [0, 0, 0],
      [0.5, 1, 3.46],
      [0.5, 0.25, -10],
      [1, 0, 0],
    ]);
    expect(normalizePreset({}).lfo.l1).not.toHaveProperty('points');
  });

  it('keeps an LFO in env and its loopback point, one of its points (0 too), none without them', () => {
    const points = [
      [0, 0, 0],
      [0.25, 1, 0],
      [1, 0.8, 0],
    ];
    expect(normalizePreset({ lfo: { l1: { mode: 'env', points, loop: 1 } } }).lfo.l1).toMatchObject({
      mode: 'env',
      points,
      loop: 1,
    });
    expect(normalizePreset({ lfo: { l1: { points, loop: 0 } } }).lfo.l1.loop).toBe(0);
    // out of the points, without points: none, not written
    expect(normalizePreset({ lfo: { l1: { points, loop: 3 } } }).lfo.l1).not.toHaveProperty('loop');
    expect(normalizePreset({ lfo: { l2: { mode: 'env', loop: 1 } } }).lfo.l2).not.toHaveProperty('loop');
    expect(normalizePreset({}).lfo.l1).not.toHaveProperty('loop');
  });

  it('keeps a bipolar route as an object, a uni one as its amount', () => {
    const mod = { 'lfo1:filter.gain': { a: 0.5, bi: true }, 'lfo2:osc1.wave': -0.25, 'env2:lfo1.rate': 1 };
    expect(normalizePreset({ mod }).mod).toEqual(mod);
  });

  it('keeps a route switched off with its flag, a bipolar one too', () => {
    const mod = {
      'lfo1:filter.gain': { a: 0.5, bi: true, off: true },
      'env2:osc1.wave': { a: -0.25, off: true },
    };
    expect(normalizePreset({ mod }).mod).toEqual(mod);
  });

  it('keeps the units of Res and Var of a filter of a type without them only in a preset that has them', () => {
    expect(PRESET_DEFAULTS.filter).not.toHaveProperty('rt');
    expect(PRESET_DEFAULTS.filter).not.toHaveProperty('vk');
    const without = { a: true, t: 'lowshelf', cut: 500, res: 80, gain: 3, dr: 0, v: 70 };
    const filter = { ...without, rt: 'ladder12', vk: 'eq' };
    expect(normalizePreset({ filter }).filter).toEqual(filter);
    // (of a newer client: as if not there, the hash too)
    const newer = normalizePreset({ filter: { ...filter, rt: 'comb', vk: 'gain' } }).filter;
    expect(newer.rt).toBeUndefined();
    expect(newer.vk).toBeUndefined();
    expect(presetHash({ filter: { ...filter, rt: 'comb', vk: 'gain' } })).toBe(
      presetHash({ filter: without })
    );
  });

  it('opens a filter of a type of a newer client as the default type at its cutoff: its knobs are in other units', () => {
    // (a Res of 80 % would be a lowpass of 80 dB)
    const newer = {
      a: true,
      t: 'comb',
      cut: 880,
      res: 80,
      gain: 12,
      dr: 30,
      v: 70,
      rt: 'ladder12',
      vk: 'eq',
    };
    expect(normalizePreset({ filter: newer }).filter).toEqual({
      ...PRESET_DEFAULTS.filter,
      a: true,
      cut: 880,
    });
    expect(normalizePreset({ filter: { ...newer, t: 5 } }).filter).toEqual(
      normalizePreset({ filter: newer }).filter
    );
    // (its cutoff still one of the schema)
    expect(() => normalizePreset({ filter: { ...newer, cut: 5 } })).toThrow();
    // a type it knows keeps them
    const known = { a: true, t: 'ladder12', cut: 880, res: 80, gain: 12, dr: 30, v: 70 };
    expect(normalizePreset({ filter: known }).filter).toEqual(known);
  });

  it('gives the defaults of an empty preset', () => {
    expect(PRESET_DEFAULTS).toEqual(normalizePreset({}));
    expect(PRESET_DEFAULTS.osc1).toMatchObject({ g: 0.5, w: 0, d: 5, b: 0.75, u: 2, o: 0, s: 0, f: 0 });
    expect(PRESET_DEFAULTS.filter).toMatchObject({ cut: 440, res: 0, gain: 1 });
    expect(PRESET_DEFAULTS.v).toMatchObject({ port: 0, max: 8 });
  });

  it('fills the noise: off, a white noise looped from its start, Pitch Track off, at -24 dB in the centre', () => {
    expect(normalizePreset({}).noise).toEqual({
      a: false,
      p: ['Analog', 'Analog/White.wav'],
      lp: true,
      kt: false,
      st: 0,
      rd: 0,
      s: 0,
      f: 0,
      pn: 0,
      g: 0.25,
    });
  });

  it('keeps the falsy values of the noise and its ranges: Pitch whole within ±48, Fine ±100, the pan ±1', () => {
    const falsy = { a: false, lp: false, kt: false, st: 0, rd: 0, s: 0, f: 0, pn: 0, g: 0 };
    expect(normalizePreset({ noise: falsy }).noise).toMatchObject(falsy);
    expect(normalizePreset({ noise: { a: true, s: -48, f: 100, pn: -1, st: 1, rd: 1 } }).noise).toMatchObject(
      {
        a: true,
        s: -48,
        f: 100,
        pn: -1,
        st: 1,
        rd: 1,
      }
    );
    const noise = (value: object) => presetDataSchema.safeParse({ noise: value }).success;
    expect([
      noise({ s: 49 }),
      noise({ s: 1.5 }),
      noise({ f: 101 }),
      noise({ pn: -1.01 }),
      noise({ g: 2 }),
    ]).toEqual([false, false, false, false, false]);
    expect(presetHash({ noise: { a: true } })).not.toBe(presetHash({}));
  });

  it('fills the sub: off, a sine at the note from its phase 0, not contiguous, at 75% in the centre', () => {
    expect(normalizePreset({}).sub).toEqual({
      a: false,
      sh: 'sine',
      o: 0,
      c: 0,
      ph: 0,
      ct: false,
      pn: 0,
      g: 0.75,
    });
    expect(SUB_DEFAULTS).toEqual(PRESET_DEFAULTS.sub);
  });

  it('keeps the falsy values of the sub and its ranges: Octave whole within ±4, Coarse ±64, Phase a cycle', () => {
    const falsy = { a: false, o: 0, c: 0, ph: 0, ct: false, pn: 0, g: 0 };
    expect(normalizePreset({ sub: falsy }).sub).toMatchObject(falsy);
    const edges = { a: true, sh: 'round-rect', o: -4, c: 63.75, ph: 1, ct: true, pn: -1, g: 1 };
    expect(normalizePreset({ sub: edges }).sub).toEqual(edges);
    expect(SUB_SHAPES.map((sh) => normalizePreset({ sub: { sh } }).sub.sh)).toEqual([...SUB_SHAPES]);
    const sub = (value: object) => presetDataSchema.safeParse({ sub: value }).success;
    expect([
      sub({ o: 5 }),
      sub({ o: 1.5 }),
      sub({ c: 64.01 }),
      sub({ ph: -0.1 }),
      sub({ pn: 1.01 }),
      sub({ g: 1.5 }),
      sub({ sh: 'ramp' }),
      sub({ ct: 1 }),
    ]).toEqual([false, false, false, false, false, false, false, false]);
    expect(presetHash({ sub: { a: true } })).not.toBe(presetHash({}));
    expect(presetHash({ sub: { a: false, g: 0.75 } })).toBe(presetHash({}));
  });

  it('fills the range of the pitch bend with 2 semitones down and up, keeps 0..24', () => {
    expect(normalizePreset({}).v).toMatchObject({ bd: 2, bu: 2 });
    expect(normalizePreset({ v: { bd: 0, bu: 24 } }).v).toMatchObject({ bd: 0, bu: 24 });
  });

  it('fills Semi and Fine with 0 (a preset saved before them plays as it did), whole within ±24 and ±100', () => {
    expect(normalizePreset(preset).osc1).toMatchObject({ o: -1, s: 0, f: 0 });
    expect(normalizePreset({ osc2: { s: 7, f: -7 } }).osc2).toMatchObject({ s: 7, f: -7 });
    expect(normalizePreset({ osc1: { s: -24, f: 100 } }).osc1).toMatchObject({ s: -24, f: 100 });
    expect(normalizePreset({ osc1: { s: 24 } }).osc1).toMatchObject({ s: 24 });
    const osc = (value: object) => presetDataSchema.safeParse({ osc1: { ...preset.osc1, ...value } }).success;
    expect([osc({ s: 25 }), osc({ s: -25 }), osc({ s: 0.5 })]).toEqual([false, false, false]);
    expect([osc({ f: 101 }), osc({ f: -101 }), osc({ f: 2.5 })]).toEqual([false, false, false]);
    expect(presetHash({ ...preset, osc1: { ...preset.osc1, s: 0, f: 0 } })).toBe(presetHash(preset));
    expect(presetHash({ ...preset, osc1: { ...preset.osc1, s: 7 } })).not.toBe(presetHash(preset));
  });

  it('keeps small values', () => {
    expect(normalizePreset({ ...preset, osc1: { ...preset.osc1, pr: 0.00012346 } }).osc1.pr).toBe(0.0001235);
  });

  it('fills Phase with 0.5 (180°) and Phase rand with 1, keeps 0 and accepts 0..1', () => {
    const { osc1, osc2 } = normalizePreset({
      ...preset,
      osc1: { ...preset.osc1, ph: undefined, pr: undefined },
      osc2: { ...preset.osc2, ph: 1, pr: 1 },
    });
    expect([osc1.ph, osc1.pr, osc2.ph, osc2.pr]).toEqual([0.5, 1, 1, 1]);
    expect(normalizePreset({}).osc1).toMatchObject({ ph: 0.5, pr: 1 });
    expect(normalizePreset(preset).osc2).toMatchObject({ ph: 0, pr: 0 });
  });

  it('reads the Phase rand of a legacy preset from r (seconds up to 2 ms), writes only pr', () => {
    const legacy = { ...preset, osc1: { ...preset.osc1, pr: undefined, r: 0.0005 } };
    const { osc1, osc2 } = normalizePreset({ ...legacy, osc2: { ...preset.osc2, pr: undefined, r: 0 } });
    expect(osc1.pr).toBe(0.25);
    expect(osc2.pr).toBe(0);
    expect(osc1).not.toHaveProperty('r');
    // pr wins over r
    expect(normalizePreset({ ...preset, osc1: { ...preset.osc1, r: 0.002 } }).osc1.pr).toBe(0.5);
    expect(presetDataSchema.safeParse({ ...legacy, osc1: { ...legacy.osc1, r: 0.003 } }).success).toBe(false);
  });

  it('keeps a legacy preset (r without pr) at the phase it played from, 0, not the default', () => {
    const legacy = { ...preset, osc1: { ...preset.osc1, ph: undefined, pr: undefined, r: 0 } };
    expect(normalizePreset(legacy).osc1.ph).toBe(0);
    expect(normalizePreset({ ...legacy, osc1: { ...legacy.osc1, ph: 0.25 } }).osc1.ph).toBe(0.25);
    // with pr it is not legacy
    expect(normalizePreset({ ...legacy, osc1: { ...legacy.osc1, pr: 0 } }).osc1.ph).toBe(0.5);
  });

  it('keeps a position between two frames, with 4 significant digits', () => {
    expect(normalizePreset({ ...preset, osc1: { ...preset.osc1, w: 12.4 } }).osc1.w).toBe(12.4);
    expect(normalizePreset({ ...preset, osc1: { ...preset.osc1, w: 123.45 } }).osc1.w).toBe(123.5);
    expect(presetHash({ ...preset, osc1: { ...preset.osc1, w: 3 } })).toBe(presetHash(preset));
  });

  it('fills fx defaults: every effect in the order, none in the chain', () => {
    const { fx } = normalizePreset({ ...preset, fx: undefined });
    expect(fx).toEqual({
      o: ['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq'],
      distortion: DISTORTION_DEFAULTS,
      chorus: CHORUS_DEFAULTS,
      delay: DELAY_DEFAULTS,
      compressor: COMPRESSOR_DEFAULTS,
      reverb: REVERB_DEFAULTS,
      eq: EQ_DEFAULTS,
      fxfilter: FXFILTER_DEFAULTS,
    });
  });

  it('fills filter defaults for a preset saved before the filter, puts it after the distortion', () => {
    expect(preset.fx).not.toHaveProperty('fxfilter');
    const normalized = normalizePreset(preset).fx;
    expect(normalized.fxfilter).toEqual(FXFILTER_DEFAULTS);
    expect(normalized.o.indexOf('fxfilter')).toBe(normalized.o.indexOf('distortion') + 1);
  });

  it('keeps the filter params and accepts their limits, falsy ones included', () => {
    [
      { a: true, on: false, mix: 0, type: 0, cutoff: 8.176, res: 0, drive: 0, var: 0, pan: 0, level: 0 },
      {
        a: true,
        on: true,
        mix: 1,
        type: 17,
        cutoff: 22050,
        res: 100,
        drive: 100,
        var: 100,
        pan: 100,
        level: 1,
      },
    ].forEach((fxfilter) =>
      expect(normalizePreset({ ...preset, fx: { ...preset.fx, fxfilter } }).fx.fxfilter).toEqual(fxfilter)
    );
  });

  it.each([
    ['a type that is none', { type: 18 }],
    ['a fractional type', { type: 0.5 }],
    ['a cutoff under 8.176 Hz', { cutoff: 8 }],
    ['a cutoff over 22.05 kHz', { cutoff: 22051 }],
    ['a resonance past 100 %', { res: 101 }],
    ['a negative Drive', { drive: -1 }],
    ['Pan past its knob', { pan: 100.5 }],
    ['a level past its knob', { level: 1.1 }],
  ])('rejects a filter with %s', (_, fxfilter) => {
    expect(() => normalizePreset({ ...preset, fx: { ...preset.fx, fxfilter } })).toThrow();
  });

  it('fills EQ defaults for a preset saved before the EQ, puts it last', () => {
    expect(preset.fx).not.toHaveProperty('eq');
    const normalized = normalizePreset(preset).fx;
    expect(normalized.eq).toEqual(EQ_DEFAULTS);
    expect(normalized.o.at(-1)).toBe('eq');
  });

  it('keeps the EQ params and accepts their limits, falsy ones included', () => {
    [
      {
        a: true,
        on: false,
        mix: 0,
        t1: 0,
        f1: 21.53,
        q1: 0,
        g1: -24,
        t2: 0,
        f2: 21.53,
        q2: 0,
        g2: 0,
        level: 0,
      },
      {
        a: true,
        on: true,
        mix: 1,
        t1: 2,
        f1: 20000,
        q1: 100,
        g1: 24,
        t2: 2,
        f2: 20000,
        q2: 100,
        g2: 24,
        level: 1,
      },
    ].forEach((eq) => expect(normalizePreset({ ...preset, fx: { ...preset.fx, eq } }).fx.eq).toEqual(eq));
  });

  it.each([
    ['a type that is none', { t1: 3 }],
    ['a fractional type', { t2: 0.5 }],
    ['a frequency under 21.53 Hz', { f1: 21.5 }],
    ['a frequency over 20 kHz', { f2: 20001 }],
    ['a negative resonance', { q1: -1 }],
    ['a resonance past 100 %', { q2: 101 }],
    ['a gain past its range', { g1: 25 }],
    ['a level past its knob', { level: 1.1 }],
  ])('rejects an EQ with %s', (_, eq) => {
    expect(() => normalizePreset({ ...preset, fx: { ...preset.fx, eq } })).toThrow();
  });

  it('fills chorus defaults for a preset saved before the chorus, puts it after the distortion', () => {
    expect(preset.fx).not.toHaveProperty('chorus');
    const normalized = normalizePreset(preset).fx;
    expect(normalized.chorus).toEqual(CHORUS_DEFAULTS);
    expect(normalized.o).toEqual(['distortion', 'fxfilter', 'chorus', 'compressor', 'reverb', 'delay', 'eq']);
  });

  it('keeps the chorus params and accepts their limits, falsy ones included', () => {
    const least = { rate: 0, sync: 0, div: 0, trip: 0, dot: 0, d1: 0, d2: 0, depth: 0, fb: 0 };
    const most = {
      rate: 20,
      sync: 1,
      div: divisionIndex('1/32'),
      trip: 1,
      dot: 1,
      d1: 20,
      d2: 20,
      depth: 26,
    };
    [
      { a: true, on: false, mix: 0, ...least, cut: 20, hpf: 0, level: 0 },
      { a: true, on: true, mix: 1, ...most, fb: 0.95, cut: 20000, hpf: 1, level: 1 },
    ].forEach((chorus) =>
      expect(normalizePreset({ ...preset, fx: { ...preset.fx, chorus } }).fx.chorus).toEqual(chorus)
    );
  });

  it.each([
    ['a rate past its top', { rate: 21 }],
    ['a negative rate', { rate: -1 }],
    ['a delay past 20 ms', { d1: 20.5 }],
    ['a negative delay', { d2: -1 }],
    ['a depth past its top', { depth: 27 }],
    ['a feedback past its top', { fb: 0.96 }],
    ['a cutoff under its range', { cut: 10 }],
    ['a filter that is neither', { hpf: 2 }],
    ['a fractional BPM', { sync: 0.5 }],
    ['a division that is none', { div: 999 }],
    ['a level past its knob', { level: 1.1 }],
  ])('rejects a chorus with %s', (_, chorus) => {
    expect(() => normalizePreset({ ...preset, fx: { ...preset.fx, chorus } })).toThrow();
  });

  it('fills compressor defaults for a preset saved before the compressor, puts it before the reverb', () => {
    expect(preset.fx).not.toHaveProperty('compressor');
    const normalized = normalizePreset(preset).fx;
    expect(normalized.compressor).toEqual(COMPRESSOR_DEFAULTS);
    expect(normalized.o).toEqual(['distortion', 'fxfilter', 'chorus', 'compressor', 'reverb', 'delay', 'eq']);
  });

  it('keeps the compressor params and accepts their limits, falsy ones included', () => {
    const least = { multi: 0, thresh: 0, ratio: 1, attack: 0.1, release: 0.1, gain: 0, xlow: 20, xhigh: 300 };
    const most = {
      multi: 1,
      thresh: 1,
      ratio: 30,
      attack: 1000,
      release: 1000,
      gain: 1,
      xlow: 5000,
      xhigh: 16000,
    };
    [
      { a: true, on: false, mix: 0, ...least, below: 0, low: -24, mid: -24, high: -24, level: 0 },
      { a: true, on: true, mix: 1, ...most, below: 1, low: 24, mid: 24, high: 24, level: 1 },
    ].forEach((compressor) =>
      expect(normalizePreset({ ...preset, fx: { ...preset.fx, compressor } }).fx.compressor).toEqual(
        compressor
      )
    );
  });

  it.each([
    ['a mode that is not one', { multi: 2 }],
    ['a fractional mode', { multi: 0.5 }],
    ['a threshold past its knob', { thresh: 1.1 }],
    ['a ratio under 1', { ratio: 0.5 }],
    ['an attack of 0', { attack: 0 }],
    ['a release past a second', { release: 1001 }],
    ['a crossover under its range', { xlow: 10 }],
    ['a band gain past its range', { mid: 25 }],
    ['a ratio below past 1', { below: 1.5 }],
  ])('rejects a compressor with %s', (_, compressor) => {
    expect(() => normalizePreset({ ...preset, fx: { ...preset.fx, compressor } })).toThrow();
  });

  it('fills reverb defaults for a preset saved before the reverb', () => {
    const { reverb, ...fx } = preset.fx;
    expect(reverb).toBeDefined();
    const normalized = normalizePreset({ ...preset, fx: { ...fx, o: ['delay'] } }).fx;
    expect(normalized.o).toEqual(['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq']);
    expect(normalized.reverb).toEqual(REVERB_DEFAULTS);
    expect(normalized.delay).toEqual(preset.fx.delay);
  });

  it('fills distortion defaults for a preset saved before the distortion, puts it first in the order', () => {
    expect(preset.fx).not.toHaveProperty('distortion');
    const normalized = normalizePreset(preset).fx;
    expect(normalized.distortion).toEqual(DISTORTION_DEFAULTS);
    expect(normalized.o).toEqual(['distortion', 'fxfilter', 'chorus', 'compressor', 'reverb', 'delay', 'eq']);
    expect(normalized.delay).toEqual(preset.fx.delay);
    expect(normalized.reverb).toEqual(preset.fx.reverb);
  });

  it('keeps the distortion params and accepts their limits', () => {
    [
      { a: true, on: false, mix: 0, mode: 0, drive: 0, tone: 500, level: -24 },
      { a: true, on: true, mix: 1, mode: 1, drive: 12, tone: 20000, level: 12 },
      // the last mode (the tube)
      { a: true, on: true, mix: 0.5, mode: 2, drive: 8, tone: 20000, level: 0 },
    ].forEach((distortion) =>
      expect(normalizePreset({ ...preset, fx: { ...preset.fx, distortion } }).fx.distortion).toEqual(
        distortion
      )
    );
  });

  it.each([
    ['a mode out of range', { mode: 3 }],
    ['a fractional mode', { mode: 0.5 }],
    ['too much drive', { drive: 13 }],
    ['a tone below its range', { tone: 400 }],
    ['a level above its range', { level: 13 }],
  ])('rejects %s', (_, distortion) => {
    expect(() => normalizePreset({ ...preset, fx: { ...preset.fx, distortion } })).toThrow();
  });

  it('strips the reverb params removed later (high cut, diffusion, crossover, mod speed)', () => {
    const reverb = { ...preset.fx.reverb, highcut: 8000, diff: 0.2, xover: 500, speed: 2 };
    expect(normalizePreset({ ...preset, fx: { ...preset.fx, reverb } }).fx.reverb).toEqual(preset.fx.reverb);
  });

  it('keeps the reverb params and accepts their limits', () => {
    expect(normalizePreset(preset).fx.reverb).toEqual(preset.fx.reverb);
    const min = { lowcut: 20, pre: 0, size: 0, decay: 0.1, damp: 500, bass: 0.25 };
    const max = { lowcut: 1000, pre: 0.3, size: 1, decay: 20, damp: 20000, bass: 4 };
    const more = { depth: 0, sep: 0, er: 0, era: 0, mix: 0 };
    const most = { depth: 1, sep: 2, er: 1, era: 2, mix: 1 };
    [
      { ...min, ...more },
      { ...max, ...most },
    ].forEach((limits) => {
      const reverb = { ...preset.fx.reverb, ...limits };
      expect(normalizePreset({ ...preset, fx: { ...preset.fx, reverb } }).fx.reverb).toEqual(reverb);
    });
  });

  it('accepts the delay time and pan limits', () => {
    const delay = { ...preset.fx.delay, time: 1, pan: -0.05 };
    expect(normalizePreset({ ...preset, fx: { ...preset.fx, delay } }).fx.delay).toMatchObject({
      time: 1,
      pan: -0.05,
    });
  });

  it('drops unknown and duplicate effects from the order, a missing one takes its default place', () => {
    const order = (o: string[]) => normalizePreset({ ...preset, fx: { ...preset.fx, o } }).fx.o;
    // (the filter where a preset has it, last too)
    expect(order(['reverb', 'distortion', 'fxfilter'])).toEqual([
      'chorus',
      'delay',
      'compressor',
      'reverb',
      'distortion',
      'fxfilter',
      'eq',
    ]);
    // e.g. a preset saved by a newer client with more effect types
    expect(order(['phaser', 'reverb', 'delay', 'delay'])).toEqual([
      'distortion',
      'fxfilter',
      'chorus',
      'compressor',
      'reverb',
      'delay',
      'eq',
    ]);
    expect(order([])).toEqual(['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq']);
    // before the first effect that comes after it by default, at the end if none does
    expect(order(['reverb'])).toEqual([
      'distortion',
      'fxfilter',
      'chorus',
      'delay',
      'compressor',
      'reverb',
      'eq',
    ]);
    expect(order(['delay', 'distortion'])).toEqual([
      'fxfilter',
      'chorus',
      'delay',
      'distortion',
      'compressor',
      'reverb',
      'eq',
    ]);
    expect(order(['reverb', 'distortion'])).toEqual([
      'fxfilter',
      'chorus',
      'delay',
      'compressor',
      'reverb',
      'distortion',
      'eq',
    ]);
    expect(order(['reverb', 'compressor', 'chorus', 'delay', 'distortion'])).toEqual([
      'fxfilter',
      'reverb',
      'compressor',
      'chorus',
      'delay',
      'distortion',
      'eq',
    ]);
    // (the EQ where a preset has it, first too)
    expect(order(['eq', 'reverb', 'compressor', 'chorus', 'delay', 'distortion'])).toEqual([
      'fxfilter',
      'eq',
      'reverb',
      'compressor',
      'chorus',
      'delay',
      'distortion',
    ]);
  });

  it.each([
    ['out of range', { ...preset, osc1: { ...preset.osc1, u: 9 } }],
    ['phase out of range', { ...preset, osc1: { ...preset.osc1, ph: 1.1 } }],
    ['phase rand out of range', { ...preset, osc2: { ...preset.osc2, pr: -0.1 } }],
    ['position out of range', { ...preset, osc1: { ...preset.osc1, w: 1024 } }],
    ['not integer', { ...preset, osc1: { ...preset.osc1, o: 1.5 } }],
    ['wrong type', { ...preset, filter: { ...preset.filter, cut: '440' } }],
    ['filter drive out of range', { ...preset, filter: { ...preset.filter, dr: 120 } }],
    ['empty wavetable path', { ...preset, osc1: { ...preset.osc1, p: [] } }],
    ['NaN', { ...preset, env: { ...preset.env, e1: { ...preset.env.e1, attack: NaN } } }],
    ['envelope time over 32 s', { ...preset, env: { ...preset.env, e2: { ...preset.env.e2, release: 33 } } }],
    ['sustain over 1', { ...preset, env: { ...preset.env, e3: { ...preset.env.e3, sustain: 1.5 } } }],
    [
      'curve over 10',
      { ...preset, env: { ...preset.env, e3: { ...preset.env.e3, curves: { decay: 10.5 } } } },
    ],
    ['pitch bend range over 24', { ...preset, v: { ...preset.v, bu: 25 } }],
    ['pitch bend range not integer', { ...preset, v: { ...preset.v, bd: 1.5 } }],
    ['mod amount over 1', { ...preset, mod: { 'env2:osc1.wave': 1.5 } }],
    ['mod source unknown', { ...preset, mod: { 'lfo5:osc1.wave': 0.5 } }],
    ['an LFO on a knob of an LFO', { ...preset, mod: { 'lfo1:lfo2.rate': 0.5 } }],
    ['a bipolar route without its flag', { ...preset, mod: { 'lfo1:osc1.wave': { a: 0.5 } } }],
    ['a bipolar amount over 1', { ...preset, mod: { 'lfo1:osc1.wave': { a: 1.5, bi: true } } }],
    ['a route on with its flag', { ...preset, mod: { 'lfo1:osc1.wave': { a: 0.5, off: false } } }],
    ['an LFO period under 10 ms', { ...preset, lfo: { l1: { rate: 0.005 } } }],
    ['an LFO smooth over 0.5 s', { ...preset, lfo: { l2: { smooth: 0.6 } } }],
    ['an LFO phase over 1', { ...preset, lfo: { l2: { phase: 1.1 } } }],
    ['an unknown LFO shape', { ...preset, lfo: { l3: { shape: 'noise' } } }],
    ['an unknown LFO mode', { ...preset, lfo: { l3: { mode: 'sync' } } }],
    ['an LFO division out of the list', { ...preset, lfo: { l1: { div: 44 } } }],
    ['an LFO division not whole', { ...preset, lfo: { l1: { delayDiv: 1.5 } } }],
    ['an LFO BPM not a flag', { ...preset, lfo: { l1: { bpm: 1 } } }],
    ['an envelope division out of the list', { ...preset, env: { e1: { divs: { attack: 44 } } } }],
    ['an envelope BPM not a flag', { ...preset, env: { e1: { bpm: 'yes' } } }],
    [
      'LFO points not from 0',
      {
        ...preset,
        lfo: {
          l1: {
            points: [
              [0.1, 0, 0],
              [1, 1, 0],
            ],
          },
        },
      },
    ],
    [
      'LFO points going down',
      {
        ...preset,
        lfo: {
          l1: {
            points: [
              [0, 0, 0],
              [0.5, 1, 0],
              [0.4, 0, 0],
            ],
          },
        },
      },
    ],
    ['one LFO point', { ...preset, lfo: { l1: { points: [[0, 0, 0]] } } }],
    [
      'more than 64 LFO points',
      { ...preset, lfo: { l1: { points: Array.from({ length: 65 }, (_, i) => [i / 64, 0, 0]) } } },
    ],
    [
      'an LFO point over 1',
      {
        ...preset,
        lfo: {
          l1: {
            points: [
              [0, 0, 0],
              [0.5, 1.5, 0],
            ],
          },
        },
      },
    ],
    ['velocity amp over 1', { ...preset, env: { ...preset.env, vel: { amp: 1.5 } } }],
    ['velocity curve over 10', { ...preset, env: { ...preset.env, vel: { k: -11 } } }],
    ['mod key without a target', { ...preset, mod: { env2: 0.5 } }],
    ['mod amount not a number', { ...preset, mod: { 'env2:osc1.wave': '0.5' } }],
    [
      'more than 64 routes',
      { ...preset, mod: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`env2:fx.p${i}`, 0.1])) },
    ],
    ['effect type not a string', { ...preset, fx: { ...preset.fx, o: [1] } }],
    [
      'delay feedback out of range',
      { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, fb: 1 } } },
    ],
    ['delay mode out of range', { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, mode: 2 } } }],
    ['delay mode not integer', { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, mode: 0.5 } } }],
    [
      'delay time out of range',
      { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, time: 1.1 } } },
    ],
    ['delay pan out of range', { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, pan: 0.06 } } }],
    ['delay BPM not 0 or 1', { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, sync: 2 } } }],
    [
      'delay division out of the list',
      { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, div: 44 } } },
    ],
    ['delay q out of range', { ...preset, fx: { ...preset.fx, delay: { ...preset.fx.delay, q: 0.001 } } }],
    ['not an object', 'preset'],
  ])('rejects %s', (_, data) => {
    expect(() => normalizePreset(data)).toThrow();
    expect(presetDataSchema.safeParse(data).success).toBe(false);
  });

  it.each([
    ['lowcut', 19],
    ['pre', 0.31],
    ['size', -0.1],
    ['decay', 0.05],
    ['damp', 400],
    ['bass', 4.1],
    ['depth', 1.5],
    ['sep', 2.5],
    ['er', -1],
    ['era', 3],
    ['era', -1],
    ['era', 0.5],
  ])('rejects reverb %s out of range or not integer (%p)', (key, value) => {
    const data = { ...preset, fx: { ...preset.fx, reverb: { ...preset.fx.reverb, [key]: value } } };
    expect(presetDataSchema.safeParse(data).success).toBe(false);
  });
});

describe('NOTE', () => {
  it('is the source after the macros (its index is the one of the cores), routed as note:<knob>', () => {
    expect(MOD_SOURCES.indexOf('note')).toBe(12);
    expect(MOD_SOURCES).toHaveLength(13);
    expect(normalizePreset({ mod: { 'note:filter.cutoff': -0.5 } }).mod).toEqual({
      'note:filter.cutoff': -0.5,
    });
  });

  it('saves its points on the grid of the chart from x 0 to x 1 and legato off, its defaults left out', () => {
    const note = {
      points: [
        [0, 0.123456, 3.4567],
        [0.25, 1, -20],
        [0.25, 0.5, 0],
        [1, 0.6, 2],
      ],
      legato: false,
    };
    expect(presetDataSchema.safeParse({ env: { note } }).success).toBe(false);
    note.points[1][2] = -11.999;
    expect(normalizePreset({ env: { note } }).env.note).toEqual({
      points: [
        [0, 0.1235, 3.46],
        [0.25, 1, -12],
        [0.25, 0.5, 0],
        [1, 0.6, 0],
      ],
      legato: false,
    });
    expect(normalizePreset({ env: { note: { legato: true } } }).env.note).toBeUndefined();
    expect(normalizePreset({ env: { note: { legato: false } } }).env.note).toEqual({ legato: false });
  });

  it.each([
    ['one point', [[0, 0, 0]]],
    [
      'a first point past 0',
      [
        [0.1, 0, 0],
        [1, 1, 0],
      ],
    ],
    [
      'a last point before 1',
      [
        [0, 0, 0],
        [0.9, 1, 0],
      ],
    ],
    [
      'points going back',
      [
        [0, 0, 0],
        [0.6, 1, 0],
        [0.5, 1, 0],
        [1, 1, 0],
      ],
    ],
    [
      'a level over 1',
      [
        [0, 0, 0],
        [1, 1.5, 0],
      ],
    ],
    ['65 points', Array.from({ length: 65 }, (_, i) => [i / 64, 0, 0])],
  ])('rejects %s', (_, points) => {
    expect(presetDataSchema.safeParse({ env: { note: { points } } }).success).toBe(false);
  });

  it('takes its knobs of anything (a url snapshot), the defaults where it is no section', () => {
    expect(noteKnobsOf(undefined)).toEqual(NOTE_DEFAULTS);
    expect(noteKnobsOf(null)).toEqual(NOTE_DEFAULTS);
    // (each knob alone: points that are none leave Legato off)
    expect(noteKnobsOf({ points: 'abc', legato: false })).toEqual({ ...NOTE_DEFAULTS, legato: false });
    expect(
      noteKnobsOf({
        points: [
          [0, 0, 0],
          [0.9, 1, 0],
        ],
        legato: false,
      })
    ).toEqual({ ...NOTE_DEFAULTS, legato: false });
    expect(noteKnobsOf({ legato: 'x' })).toEqual(NOTE_DEFAULTS);
    expect(noteKnobsOf([1, 2])).toEqual(NOTE_DEFAULTS);
    expect(noteKnobsOf({ legato: false })).toEqual({ ...NOTE_DEFAULTS, legato: false });
    const points: NotePoint[] = [
      [0, 1, 2],
      [1, 0, 0],
    ];
    expect(noteKnobsOf({ points })).toEqual({ points, legato: true });
    expect(noteSection({ points, legato: true })).toEqual({ points });
    expect(noteSection(NOTE_DEFAULTS)).toBeUndefined();
  });
});

describe('the macros', () => {
  it('are sources after the LFOs (their index is the one of the cores), saved as m1–m4 within 0..1', () => {
    expect(MOD_SOURCES.indexOf('macro1')).toBe(8);
    expect(MOD_SOURCES.slice(8, 12)).toEqual([...MACROS]);
    expect(Object.values(MACRO_KEYS)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(
      normalizePreset({ mac: { m2: 0.123456, m4: 1 }, mod: { 'macro3:filter.cutoff': -0.5 } })
    ).toMatchObject({
      mac: { m2: 0.1235, m4: 1 },
      mod: { 'macro3:filter.cutoff': -0.5 },
    });
  });

  it('have names saved as n1–n4: trimmed, whitespace collapsed, 20 characters at most, an empty one left out', () => {
    // (a name is saved of a macro with routes)
    const mod = { 'macro1:osc1.wave': 0.5, 'macro2:osc1.gain': 0.5, 'macro3:filter.cutoff': 0.5 };
    expect(Object.values(MACRO_NAME_KEYS)).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(
      normalizePreset({ mod, mac: { n1: ' Bright ', n2: 'Wobble \t Depth', n3: '', n4: '  ' } }).mac
    ).toEqual({
      n1: 'Bright',
      n2: 'Wobble Depth',
    });
    // a section of names alone, the levels of 0 left out beside them
    expect(normalizePreset({ mod, mac: { m1: 0, n3: 'Air' } }).mac).toEqual({ n3: 'Air' });
    // twenty characters once trimmed
    expect(normalizePreset({ mod, mac: { n2: ` ${'x'.repeat(20)} ` } }).mac).toEqual({ n2: 'x'.repeat(20) });
    expect(presetDataSchema.safeParse({ mac: { n2: 'x'.repeat(21) } }).success).toBe(false);
    expect(presetDataSchema.safeParse({ mac: { n1: 1 } }).success).toBe(false);
    expect(presetDataSchema.safeParse({ mac: { n1: null } }).success).toBe(false);
  });

  it('keep the name of a macro with routes only, one switched off too; without names nor levels no section', () => {
    expect(
      normalizePreset({
        mod: { 'macro2:osc1.wave': { a: 0.5, off: true } },
        mac: { m1: 0.5, n1: 'Bright', n2: 'Wobble', n4: 'Air' },
      }).mac
    ).toEqual({ m1: 0.5, n2: 'Wobble' });
    expect(normalizePreset({ mod: { 'env1:osc1.wave': 0.5 }, mac: { n1: 'Bright' } }).mac).toBeUndefined();
  });

  it('a name of the snapshot is cut to its length, not after half of a character of two code units', () => {
    expect(cutName('  Wobble \t Depth  ', 20)).toBe('Wobble Depth');
    expect(cutName(`${'x'.repeat(18)}🎹`, 20)).toBe(`${'x'.repeat(18)}🎹`);
    expect(cutName(`${'x'.repeat(19)}🎹`, 20)).toBe('x'.repeat(19));
  });

  it('a name of a macro the profanity filter refuses is told', () => {
    const mod = { 'macro1:osc1.wave': 0.5, 'macro3:filter.cutoff': 0.5 };
    expect(profaneMacroName(normalizePreset({ mod, mac: { n1: 'Bright', n3: 'Assorted shit' } }))).toBe(true);
    expect(profaneMacroName(normalizePreset({ mod, mac: { n1: 'Bright', m2: 0.5 } }))).toBe(false);
    // (a name of a macro without routes is not in the preset: no one sees it)
    expect(profaneMacroName(normalizePreset({ mod, mac: { n2: 'Assorted shit' } }))).toBe(false);
    expect(profaneMacroName(normalizePreset({}))).toBe(false);
  });

  it('have CC 20–23 of MIDI, 14 bits with the LSB 32 after', () => {
    expect(MACROS.map((id) => MACRO_CC[id])).toEqual([
      { msb: 20, lsb: 52 },
      { msb: 21, lsb: 53 },
      { msb: 22, lsb: 54 },
      { msb: 23, lsb: 55 },
    ]);
  });
});

describe('requests', () => {
  it('validates preset name', () => {
    const base = { data: preset, turnstileToken: 'token' };
    expect(savePresetRequestSchema.parse({ ...base, name: '  Pad  ' }).name).toBe('Pad');
    expect(savePresetRequestSchema.safeParse({ ...base, name: '   ' }).success).toBe(false);
    expect(savePresetRequestSchema.safeParse({ ...base, name: 'x'.repeat(41) }).success).toBe(false);
    expect(savePresetRequestSchema.parse({ ...base, name: ' Deep \t  Pad ' }).name).toBe('Deep Pad');
    expect(
      savePresetRequestSchema.safeParse({ ...base, name: ` ${'x'.repeat(20)}   ${'x'.repeat(19)} ` }).success
    ).toBe(true);
    expect(
      savePresetRequestSchema.safeParse({ ...base, name: `${'x'.repeat(20)}   ${'x'.repeat(20)}` }).success
    ).toBe(false);
  });

  it('builds case-insensitive name key', () => {
    expect(nameKey('  Deep   PAD ')).toBe(nameKey('deep pad'));
  });

  it('validates update request', () => {
    const editToken = 'x'.repeat(43);
    expect(updatePresetRequestSchema.safeParse({ name: 'Pad', data: preset, editToken }).success).toBe(true);
    expect(
      updatePresetRequestSchema.safeParse({ name: 'Pad', data: preset, editToken: 'short' }).success
    ).toBe(false);
    // no secret: the owner of the session edits it
    expect(updatePresetRequestSchema.safeParse({ name: 'Pad', data: preset }).success).toBe(true);
  });

  it('takes who sees a preset: at a save, in an Edit info with its name', () => {
    const save = { name: 'Pad', data: preset, turnstileToken: 't' };
    expect(savePresetRequestSchema.parse({ ...save, private: true }).private).toBe(true);
    expect(savePresetRequestSchema.parse(save).private).toBeUndefined();
    expect(savePresetRequestSchema.safeParse({ ...save, private: 'yes' }).success).toBe(false);
    expect(updatePresetInfoRequestSchema.parse({ name: ' Deep  Pad ', private: false })).toEqual({
      name: 'Deep Pad',
      private: false,
    });
    expect(updatePresetInfoRequestSchema.safeParse({ name: '  ' }).success).toBe(false);
  });

  it('takes own presets made private, public or deleted: 1 to OWN_IDS_MAX ids', () => {
    const id = '5b6a2f2e-4f7c-4c2a-9a39-6f1f3f0b2a11';
    expect(presetVisibilityRequestSchema.parse({ ids: [id], private: true })).toEqual({
      ids: [id],
      private: true,
    });
    expect(presetVisibilityRequestSchema.safeParse({ ids: [], private: true }).success).toBe(false);
    expect(presetVisibilityRequestSchema.safeParse({ ids: ['x'], private: true }).success).toBe(false);
    expect(presetVisibilityRequestSchema.safeParse({ ids: [id] }).success).toBe(false);
    expect(
      deletePresetsRequestSchema.safeParse({ ids: Array.from({ length: OWN_IDS_MAX + 1 }, () => id) }).success
    ).toBe(false);
  });

  it('takes what a browser kept before its first sign-in: secrets by the ids of their presets and clips', () => {
    const id = '5b6a2f2e-4f7c-4c2a-9a39-6f1f3f0b2a11';
    const token = 'x'.repeat(43);
    const claim = {
      presetEditTokens: { [id]: token },
      clipEditTokens: { [id]: token },
      presetFavorites: [id],
    };
    expect(claimRequestSchema.parse(claim)).toEqual(claim);
    expect(claimRequestSchema.parse({})).toEqual({});
    expect(claimRequestSchema.safeParse({ presetEditTokens: { x: token } }).success).toBe(false);
    expect(claimRequestSchema.safeParse({ clipEditTokens: { [id]: 'short' } }).success).toBe(false);
    expect(claimRequestSchema.safeParse({ presetFavorites: ['x'] }).success).toBe(false);
  });

  it('refuses to save a filter of a type or of units it does not know (opened, they are the defaults)', () => {
    const save = { name: 'Pad', turnstileToken: 't' };
    const update = { name: 'Pad', editToken: 'x'.repeat(43) };
    const model = {
      a: true,
      t: 'lowshelf',
      cut: 500,
      res: 80,
      gain: 3,
      dr: 0,
      v: 70,
      rt: 'ladder12',
      vk: 'eq',
    };
    (
      [
        [savePresetRequestSchema, save],
        [updatePresetRequestSchema, update],
      ] as const
    ).forEach(([schema, base]) => {
      const saved = (filter: unknown) => schema.safeParse({ ...base, data: { ...preset, filter } });
      expect(saved(model).data?.data.filter).toEqual(model);
      expect(saved({ ...model, t: 'comb' }).success).toBe(false);
      expect(saved({ ...model, rt: 'comb' }).success).toBe(false);
      expect(saved({ ...model, vk: 'gain' }).success).toBe(false);
      expect(presetDataSchema.safeParse({ ...preset, filter: { ...model, t: 'comb' } }).success).toBe(true);
      // (no filter: its defaults)
      const data = { ...preset, filter: undefined };
      expect(schema.parse({ ...base, data }).data.filter).toEqual(PRESET_DEFAULTS.filter);
    });
  });

  it('takes the clip a preset opens with: a uuid, null for none, missing in an update keeps it', () => {
    const clipId = '5b6a2f2e-4f7c-4c2a-9a39-6f1f3f0b2a11';
    const save = { name: 'Pad', data: preset, turnstileToken: 't' };
    const update = { name: 'Pad', data: preset, editToken: 'x'.repeat(43) };
    (
      [
        [savePresetRequestSchema, save],
        [updatePresetRequestSchema, update],
      ] as const
    ).forEach(([schema, base]) => {
      expect(schema.parse({ ...base, clipId }).clipId).toBe(clipId);
      expect(schema.parse({ ...base, clipId: null }).clipId).toBeNull();
      expect(schema.parse(base).clipId).toBeUndefined();
      expect(schema.safeParse({ ...base, clipId: 'clip' }).success).toBe(false);
      expect(schema.safeParse({ ...base, clipId: 42 }).success).toBe(false);
    });
  });

  it('validates opened request', () => {
    expect(presetOpenedRequestSchema.parse({ editToken: 'x'.repeat(43), extra: 1 })).toEqual({
      editToken: 'x'.repeat(43),
    });
    expect(presetOpenedRequestSchema.safeParse({ editToken: 'short' }).success).toBe(false);
    expect(presetOpenedRequestSchema.safeParse({ editToken: 'x'.repeat(129) }).success).toBe(false);
    expect(presetOpenedRequestSchema.safeParse({}).success).toBe(false);
  });

  it('takes a report of a preset with a captcha token only', () => {
    expect(reportPresetRequestSchema.parse({ turnstileToken: 'token' })).toEqual({ turnstileToken: 'token' });
    expect(reportPresetRequestSchema.safeParse({}).success).toBe(false);
    expect(reportPresetRequestSchema.safeParse(undefined).success).toBe(false);
    expect(reportPresetRequestSchema.safeParse({ turnstileToken: '' }).success).toBe(false);
    expect(reportPresetRequestSchema.safeParse({ turnstileToken: 'x'.repeat(4097) }).success).toBe(false);
  });

  it('takes a listen or a stay of a preset with a captcha token', () => {
    const presetId = '5b6a2f2e-4f7c-4c2a-9a39-6f1f3f0b2a11';
    const turnstileToken = 'token';
    const listen = { presetId, event: 'listen', turnstileToken };
    const stay = { presetId, event: 'stay', turnstileToken };
    expect(usageRequestSchema.parse(listen)).toEqual(listen);
    expect(usageRequestSchema.parse(stay)).toEqual(stay);
    expect(usageRequestSchema.safeParse({ ...stay, presetId: 'x' }).success).toBe(false);
    expect(usageRequestSchema.safeParse({ ...stay, event: 'open' }).success).toBe(false);
    expect(usageRequestSchema.safeParse({ presetId, turnstileToken }).success).toBe(false);
    expect(usageRequestSchema.safeParse({}).success).toBe(false);
    // without a captcha (older clients)
    expect(usageRequestSchema.safeParse({ presetId, event: 'listen' }).success).toBe(false);
    expect(usageRequestSchema.safeParse({ ...listen, turnstileToken: '' }).success).toBe(false);
    expect(usageRequestSchema.safeParse({ ...listen, turnstileToken: 'x'.repeat(4097) }).success).toBe(false);
    // the batch of seconds of older clients
    expect(usageRequestSchema.safeParse({ clientId: 'c', items: [{ presetId, seconds: 60 }] }).success).toBe(
      false
    );
  });

  it('accepts only uuid preset ids', () => {
    expect(presetIdSchema.safeParse('5b6a2f2e-4f7c-4c2a-9a39-6f1f3f0b2a11').success).toBe(true);
    expect(presetIdSchema.safeParse('42').success).toBe(false);
    expect(presetIdSchema.safeParse("1' or 1=1").success).toBe(false);
  });

  it('fills defaults for missing data and requires a captcha token', () => {
    const parsed = savePresetRequestSchema.parse({ name: 'Pad', data: {}, turnstileToken: 't' });
    expect(parsed.data).toEqual(presetDataSchema.parse({}));
    expect(savePresetRequestSchema.safeParse({ name: 'Pad', data: preset, turnstileToken: '' }).success).toBe(
      false
    );
    expect(savePresetRequestSchema.safeParse({ name: 'Pad', data: preset }).success).toBe(false);
  });

  it('parses list query with default sort and trimmed search', () => {
    expect(listPresetsQuerySchema.parse({})).toEqual({ sort: 'new' });
    expect(listPresetsQuerySchema.parse({ q: '  pad ', sort: 'popular', cursor: 'abc' })).toEqual({
      q: 'pad',
      sort: 'popular',
      cursor: 'abc',
    });
    expect(listPresetsQuerySchema.safeParse({ sort: 'random' }).success).toBe(false);
    expect(listPresetsQuerySchema.safeParse({ cursor: 'x'.repeat(513) }).success).toBe(false);
  });
});

describe('isProfane', () => {
  it.each(['fuck pad', 'Shit bass', 'хуевый бас', 'пиздец', 'ебаный лид', 'блядь', 'сука'])(
    'detects %s',
    (name) => {
      expect(isProfane(name)).toBe(true);
    }
  );

  it.each([
    'Deep Pad Night',
    'Hula lead',
    'Небесный пэд',
    'хлебами',
    'себе бас',
    'Худой бас',
    'Сукно',
    'Glass bells',
    // words a part of which the English list refuses, of sounds and instruments
    'Assorted percussion hits',
    'An assortment',
    'Assonance',
    'Cockpit alarm',
    'Shiitake',
    'Fagott',
  ])('allows %s', (name) => {
    expect(isProfane(name)).toBe(false);
  });

  it('still refuses those words next to one it refuses', () => {
    expect(isProfane('Assorted shit')).toBe(true);
    expect(isProfane('cock in the cockpit')).toBe(true);
  });
});

describe('profaneWord', () => {
  it('is the first word refused, without the marks around it', () => {
    expect(profaneWord('A warm pad, shit!')).toBe('shit');
    expect(profaneWord('(fuck) and shit')).toBe('fuck');
    expect(profaneWord('Злой бас, сука.')).toBe('сука');
  });

  it('is null without one', () => {
    expect(profaneWord('Assorted percussion hits')).toBeNull();
    expect(profaneWord('')).toBeNull();
  });
});

describe('profaneDescription', () => {
  it('names the word a description is refused for', () => {
    expect(profaneDescription('A shitty lead')).toBe('Please leave “shitty” out of the description');
  });

  it('is null for a description it allows', () => {
    expect(profaneDescription('Assorted hits from a cockpit')).toBeNull();
  });
});

describe('savedPresetInfoSchema', () => {
  it('refuses a profane description naming its word, on the description', () => {
    const parsed = savedPresetInfoSchema.safeParse({ description: '  a  fucking bass ' });
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        code: 'custom',
        path: ['description'],
        message: 'Please leave “fucking” out of the description',
      }),
    ]);
  });

  it('takes any other description, none and an empty one', () => {
    expect(savedPresetInfoSchema.parse({ description: 'Assorted hits' }).description).toBe('Assorted hits');
    expect(savedPresetInfoSchema.parse({}).description).toBeNull();
    expect(savedPresetInfoSchema.parse({ description: '' }).description).toBeNull();
  });
});

describe('fxSnapSchema', () => {
  const defaults = DELAY_DEFAULTS;

  it.each([undefined, null, 'x', [], {}])('falls back to the defaults for %p', (snap) => {
    expect(fxSnapSchema.parse(snap)).toEqual({
      o: ['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq'],
      distortion: DISTORTION_DEFAULTS,
      chorus: CHORUS_DEFAULTS,
      delay: defaults,
      compressor: COMPRESSOR_DEFAULTS,
      reverb: REVERB_DEFAULTS,
      eq: EQ_DEFAULTS,
      fxfilter: FXFILTER_DEFAULTS,
    });
  });

  it('keeps valid values, falsy ones included', () => {
    const delay = {
      a: true,
      on: false,
      mix: 0,
      time: 0.5,
      sync: 0,
      div: 0,
      trip: 0,
      dot: 0,
      fb: 0,
      mode: 1,
      pan: 0,
      freq: 50,
      q: 3,
    };
    const reverb = {
      ...REVERB_DEFAULTS,
      a: true,
      on: false,
      mix: 0,
      pre: 0,
      size: 0,
      depth: 0,
      sep: 0,
      era: 0,
    };
    const distortion = { a: true, on: false, mix: 0, mode: 0, drive: 0, tone: 500, level: 0 };
    const compressor = { ...COMPRESSOR_DEFAULTS, a: true, on: false, mix: 0, thresh: 0, gain: 0, level: 0 };
    const chorus = {
      ...CHORUS_DEFAULTS,
      a: true,
      on: false,
      mix: 0,
      rate: 0,
      d1: 0,
      depth: 0,
      fb: 0,
      level: 0,
    };
    const eq = {
      ...EQ_DEFAULTS,
      a: true,
      on: false,
      mix: 0,
      t1: 0,
      f1: 21.53,
      q1: 0,
      g1: 0,
      t2: 2,
      level: 0,
    };
    const fxfilter = {
      a: true,
      on: false,
      mix: 0,
      type: 0,
      cutoff: 8.176,
      res: 0,
      drive: 0,
      var: 0,
      pan: 0,
      level: 0,
    };
    const o = ['eq', 'reverb', 'compressor', 'fxfilter', 'delay', 'chorus', 'distortion'];
    expect(fxSnapSchema.parse({ o, distortion, chorus, delay, compressor, reverb, eq, fxfilter })).toEqual({
      o,
      distortion,
      chorus,
      delay,
      compressor,
      reverb,
      eq,
      fxfilter,
    });
  });

  it('replaces wrong types with defaults, clamps numbers and rounds int params', () => {
    const delay = { a: 'yes', on: 1, mix: Infinity, time: -1, fb: 1.5, mode: 0.6, pan: '0', q: 5, freq: NaN };
    const reverb = { decay: 100, damp: 'x', bass: 0, sep: -1, era: 1.6, tail: 1 };
    const distortion = { mode: 0.6, drive: 100, tone: 'x', level: -30 };
    const compressor = { multi: 0.6, thresh: 2, ratio: 0, attack: 'x', release: 5000, xlow: 1, low: -99 };
    const chorus = { rate: 99, sync: 0.6, d1: -3, d2: 'x', depth: 40, fb: 2, cut: 1, hpf: 7, level: NaN };
    const eq = { t1: 1.6, f1: 5, q1: 150, g1: -99, t2: 'x', f2: 30000, q2: -1, g2: 30, level: 2 };
    const fxfilter = { type: 18, cutoff: 1, res: 150, drive: 'x', var: -5, pan: 200, level: NaN };
    expect(
      fxSnapSchema.parse({
        o: 'delay',
        distortion,
        chorus,
        delay: { ...delay, extra: 1 },
        compressor,
        reverb,
        eq,
        fxfilter,
      })
    ).toEqual({
      o: ['distortion', 'fxfilter', 'chorus', 'delay', 'compressor', 'reverb', 'eq'],
      distortion: { ...DISTORTION_DEFAULTS, mode: 1, drive: 12, level: -24 },
      chorus: { ...CHORUS_DEFAULTS, rate: 20, sync: 1, d1: 0, depth: 26, fb: 0.95, cut: 20, hpf: 1 },
      compressor: {
        ...COMPRESSOR_DEFAULTS,
        multi: 1,
        thresh: 1,
        ratio: 1,
        release: 1000,
        xlow: 20,
        low: -24,
      },
      delay: { ...defaults, time: 0.01, fb: 0.9, mode: 1, q: 3 },
      reverb: { ...REVERB_DEFAULTS, decay: 20, bass: 0.25, sep: 0, era: 2 },
      eq: { ...EQ_DEFAULTS, t1: 2, f1: 21.53, q1: 100, g1: -24, f2: 20000, q2: 0, g2: 24, level: 1 },
      fxfilter: { ...FXFILTER_DEFAULTS, type: 0, cutoff: 8.176, res: 100, var: 0, pan: 100 },
    });
    // (a type no one has, of a newer client: the default type, as the core takes it: MG Low 6)
    expect(fxSnapSchema.parse({ fxfilter: { type: 40 } }).fxfilter.type).toBe(0);
    expect(fxSnapSchema.parse({ fxfilter: { type: 16.6 } }).fxfilter.type).toBe(17);
    expect(fxSnapSchema.parse({ fxfilter: { type: -0.4 } }).fxfilter.type).toBe(0);
    expect(fxSnapSchema.parse({ reverb: { era: 7 } }).reverb.era).toBe(2);
    expect(fxSnapSchema.parse({ reverb: { era: -3 } }).reverb.era).toBe(0);
    expect(fxSnapSchema.parse({ distortion: { mode: 5 } }).distortion.mode).toBe(2);
  });

  it('accepts every value the preset schema accepts', () => {
    const fx = presetDataSchema.shape.fx.parse({
      delay: { a: true, mix: 1, time: 1, mode: 1, pan: -0.05 },
      reverb: { a: true, decay: 20, bass: 0.25, sep: 2, era: 0 },
      distortion: { a: true, mode: 1, drive: 12, tone: 500, level: -24 },
      compressor: { a: true, multi: 1, thresh: 1, ratio: 30, attack: 0.1, below: 1, high: 24, level: 0 },
    });
    expect(fxSnapSchema.parse(fx)).toEqual(fx);
  });

  it('a non-object effect falls back to its defaults', () => {
    expect(fxSnapSchema.parse({ delay: 'on' }).delay).toEqual(defaults);
    expect(fxSnapSchema.parse({ reverb: 'on' }).reverb).toEqual(REVERB_DEFAULTS);
    expect(fxSnapSchema.parse({ distortion: 'on' }).distortion).toEqual(DISTORTION_DEFAULTS);
    expect(fxSnapSchema.parse({ compressor: 'on' }).compressor).toEqual(COMPRESSOR_DEFAULTS);
  });
});
