import { EnvelopeParams } from '../../common/envelope/envelope-curve';
import {
  createLfoGlobal,
  createLfoRunner,
  ENV as ENV_MODE,
  FREE,
  frac,
  lfoStream,
  lfoTable,
  LfoWire,
  nextSeed,
  NO_STEP,
  noteSeed,
  NOTELESS_SEED,
  RETRIG,
  stepValue,
} from '../../common/lfo/lfo-curve';
import { createFxModulator, createNoteLfos, FxNote, FxRoute, routedValue } from './fx-modulation';

const RATE = 48000;
const FLAT: EnvelopeParams = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
// ENV 2: up in 100 ms, down to half in the next 100 ms, released in 200 ms
const ENV: EnvelopeParams = { attack: 0.1, hold: 0, decay: 0.1, sustain: 0.5, release: 0.2 };
const note = (release: number | null = null): FxNote => ({ envelopes: [FLAT, ENV, FLAT], start: 1, release });
const drive: FxRoute = { param: 'drive', source: 1, amount: 6, min: 0, max: 12 };

describe('routedValue', () => {
  it('moves the knob by amount × the level of the envelope of the note', () => {
    expect(routedValue(2, [drive], note(), 0.5)).toBe(2);
    expect(routedValue(2, [drive], note(), 1.05)).toBeCloseTo(5);
    expect(routedValue(2, [drive], note(), 1.1)).toBeCloseTo(8);
    expect(routedValue(2, [drive], note(), 3)).toBeCloseTo(5);
    // released at 3 s from its sustain
    expect(routedValue(2, [drive], note(3), 3.1)).toBeCloseTo(3.5);
    expect(routedValue(2, [drive], note(3), 4)).toBe(2);
  });

  it('follows a note that started the envelopes again from their levels: no step at its start', () => {
    // ENV 2 started again at 1 from 0.5: up to 1 in its 100 ms
    const again: FxNote = { ...note(), from: [1, 0.5, 1] };
    expect(routedValue(2, [drive], again, 1)).toBeCloseTo(5);
    expect(routedValue(2, [drive], again, 1.05)).toBeCloseTo(6.5);
    expect(routedValue(2, [drive], again, 1.1)).toBeCloseTo(8);
  });

  it('sums the routes, clamps to the range, a log knob moves by octaves', () => {
    const both = [drive, { ...drive, source: 0, amount: 5 }];
    expect(routedValue(2, both, note(), 1.1)).toBe(12);
    expect(routedValue(2, [{ ...drive, amount: -6 }], note(), 1.1)).toBe(0);
    const tone: FxRoute = { param: 'tone', source: 1, amount: -2, min: 500, max: 20000, scale: 'log' };
    expect(routedValue(8000, [tone], note(), 1.1)).toBeCloseTo(2000);
    expect(routedValue(8000, [tone], note(), 3)).toBeCloseTo(4000);
  });
});

describe('routedValue of the velocity', () => {
  // VELO: the source after the envelopes
  const velo: FxRoute = { ...drive, source: 3 };

  it('moves the knob by amount × VELO of the note, the same all along it, released too', () => {
    const played: FxNote = { ...note(2), velo: 0.5, velocity: 0.5 };
    [0.5, 1, 1.05, 3, 10].forEach((t) => expect(routedValue(2, [velo], played, t)).toBe(5));
    expect(routedValue(2, [velo, drive], played, 1.1)).toBeCloseTo(11);
  });

  it('a note without one: no VELO', () => {
    expect(routedValue(2, [velo], note(), 1)).toBe(2);
  });
});

describe('routedValue of NOTE', () => {
  // NOTE: the source after the macros
  const noted: FxRoute = { ...drive, source: 12 };

  it('moves the knob by amount × NOTE of the last note, the same all along it; a note without one: none', () => {
    const played: FxNote = { ...note(2), note: 0.25 };
    [0.5, 1, 3, 10].forEach((t) => expect(routedValue(2, [noted], played, t)).toBe(2 + 0.25 * drive.amount));
    expect(routedValue(2, [noted], note(), 1)).toBe(2);
  });
});

describe('createFxModulator', () => {
  const frame = (seconds: number) => Math.round(seconds * RATE);

  it('computes nothing without routes, lets every knob through', () => {
    const modulator = createFxModulator(RATE, { drive: 2, tone: 8000 });
    expect(modulator.block(0)).toBeNull();
    expect(modulator.bases({ drive: 3 })).toEqual({ drive: 3 });
  });

  it('sets a moved knob once per block where its value changed, holds back its posted value', () => {
    const modulator = createFxModulator(RATE, { drive: 2, tone: 8000 });
    modulator.set({ note: note(), routes: [drive] });
    expect(modulator.block(frame(1.05))).toEqual({ drive: expect.closeTo(5, 3) });
    expect(modulator.block(frame(1.05))).toBeNull();
    // the sustain: once
    expect(modulator.block(frame(2))).toEqual({ drive: 5 });
    expect(modulator.block(frame(2.5))).toBeNull();
    // a knob turned: its routes move it from there
    expect(modulator.bases({ drive: 4, tone: 5000 })).toEqual({ tone: 5000 });
    expect(modulator.block(frame(2.5))).toEqual({ drive: 7 });
  });

  it('a knob that loses its route goes back to its value', () => {
    const modulator = createFxModulator(RATE, { drive: 2 });
    modulator.set({ note: note(), routes: [drive] });
    modulator.block(frame(2));
    modulator.set(null);
    expect(modulator.block(frame(2.1))).toEqual({ drive: 2 });
    expect(modulator.block(frame(2.2))).toBeNull();
  });

  it('a knob that loses its route goes back to its value, also when routes change again before the block', () => {
    const modulator = createFxModulator(RATE, { drive: 2, tone: 8000 });
    const tone: FxRoute = { param: 'tone', source: 1, amount: -1, min: 500, max: 20000, scale: 'log' };
    modulator.set({ note: note(), routes: [drive, tone] });
    modulator.block(frame(2));
    modulator.set({ note: note(), routes: [tone] });
    // a new note within the same block
    modulator.set({ note: { ...note(), start: 2 }, routes: [tone] });
    expect(modulator.block(frame(2))).toEqual({ drive: 2, tone: 8000 });
    expect(modulator.block(frame(2.1))).toEqual({ tone: expect.closeTo(4000, 6) });
  });

  it('a new note starts the envelope again', () => {
    const modulator = createFxModulator(RATE, { drive: 2 });
    modulator.set({ note: note(), routes: [drive] });
    expect(modulator.block(frame(2))).toEqual({ drive: 5 });
    modulator.set({ note: { ...note(), start: 2 }, routes: [drive] });
    expect(modulator.block(frame(2))).toEqual({ drive: 2 });
  });

  it('a note sent ahead of its time (the track): the note before until its start, from its block the new one', () => {
    const modulator = createFxModulator(RATE, { drive: 2 });
    modulator.set({ note: note(), routes: [drive] });
    expect(modulator.block(frame(2))).toEqual({ drive: 5 });
    modulator.set({ note: { ...note(), start: 2.5 }, routes: [drive] });
    // the blocks before it: the sustain of the note before (set again after the message), as it was
    expect(modulator.block(frame(2.5) - 256)).toEqual({ drive: 5 });
    expect(modulator.block(frame(2.5) - 128)).toBeNull();
    expect(modulator.block(frame(2.5))).toEqual({ drive: 2 });
  });

  it('a note sent ahead of its time keeps a free LFO on its clock until its start', () => {
    const wire: LfoWire = {
      mode: FREE,
      delay: 0,
      rise: 0,
      smooth: 0,
      phase: 0,
      anchor: { time: 0, phase: 0, period: 1 },
      table: lfoTable('saw-up'),
    };
    const saw: FxRoute = { param: 'drive', source: 4, amount: 6, min: 0, max: 12 };
    const modulator = createFxModulator(
      RATE,
      { drive: 2 },
      { at: 0, instantly: true, lfos: [wire, wire, wire, wire] }
    );
    modulator.set({ note: note(), routes: [saw] });
    modulator.block(frame(1.5));
    modulator.set({ note: { ...note(), start: 2.25 }, routes: [saw] });
    // a saw of 1 s, not its left point (0) ahead of the note
    const before = frame(2.25) - 128;
    expect(modulator.block(before)?.['drive']).toBeCloseTo(2 + 6 * frac(before / RATE), 5);
    expect(modulator.block(frame(2.25))?.['drive']).toBeCloseTo(2 + 6 * 0.25, 5);
  });
});

describe('routedValue of a bipolar route and a pow knob', () => {
  it('moves a knob around its value: amount × (level - ½)', () => {
    const bipolar: FxRoute = { ...drive, bipolar: true };
    // ENV 2 at 1 at 1.1 s, at its sustain (½) at 3 s
    expect(routedValue(6, [bipolar], note(), 1.1)).toBeCloseTo(9);
    expect(routedValue(6, [bipolar], note(), 3)).toBeCloseTo(6);
    expect(routedValue(6, [bipolar], note(), 0.5)).toBe(3);
  });

  it('moves a time by a share of its travel', () => {
    const delay: FxRoute = { param: 'lfo1.delay', source: 1, amount: 0.25, min: 0, max: 32, scale: 'pow' };
    // the share of 2 s of 32: ½, + ¼ × 1
    expect(routedValue(2, [delay], note(), 1.1)).toBeCloseTo(32 * 0.75 ** 4);
  });
});

describe('createNoteLfos', () => {
  const RATE_48 = 48000;
  const lfo = (change: Partial<LfoWire> = {}): LfoWire => ({
    mode: RETRIG,
    delay: 0,
    rise: 0,
    smooth: 0,
    phase: 0,
    anchor: { time: 0, phase: 0, period: 1 },
    table: lfoTable('saw-up'),
    ...change,
  });
  const setup = (first: Partial<LfoWire> = {}) => {
    const lfos = createNoteLfos(RATE_48);
    lfos.setLfos({ at: 0, instantly: true, lfos: [lfo(first), lfo(), lfo(), lfo()] });
    return lfos;
  };
  const at = (seconds: number) => seconds * RATE_48;

  it('runs on the clock without a note, its Delay and Rise passed', () => {
    const lfos = setup({ delay: 1, rise: 1, anchor: { time: 0, phase: 0.1, period: 1 } });
    expect(lfos.level(0, at(0.3))).toBeCloseTo(0.4, 5);
    expect(lfos.position(0)).toBeCloseTo(0.4, 5);
  });

  it('retrig from the start of the note, on after its release; free on the clock', () => {
    const lfos = setup({ delay: 0.1 });
    lfos.follow(note());
    expect(lfos.level(0, at(1.05))).toBe(0);
    expect(lfos.level(0, at(1.35))).toBeCloseTo(0.25, 5);
    // released: it goes on
    lfos.follow(note(1.4));
    expect(lfos.level(0, at(1.6))).toBeCloseTo(0.5, 5);
    const free = setup({ mode: FREE, anchor: { time: 0, phase: 0.5, period: 1 } });
    free.follow(note());
    expect(free.level(0, at(2.2))).toBeCloseTo(frac(0.5 + 2.2), 5);
  });

  it('a note started again on its voice (mono) starts it again, smoothed on', () => {
    const lfos = setup();
    lfos.follow(note());
    lfos.level(0, at(1.5));
    lfos.follow({ ...note(), start: 2, from: [1, 0.5, 1] });
    expect(lfos.level(0, at(2.25))).toBeCloseTo(0.25, 5);
  });

  it('a voice stolen in poly (started again while another voice played the last note) starts it again as mono does, smoothed on', () => {
    // a saw of 1 s smoothed over 0.2 s: A, B (another voice) at 1.5, at 2 a voice started again (`next`)
    const [a, b] = [noteSeed(1), noteSeed(2)];
    const run = (next: Partial<FxNote>) => {
      const lfos = setup({ smooth: 0.2 });
      lfos.follow({ ...note(), seed: a, origin: a });
      lfos.follow({ ...note(), start: 1.5, seed: b, origin: b });
      lfos.level(0, at(1.95));
      lfos.follow({ ...note(), start: 2, ...next });
      return [2.01, 2.1, 2.3].map((t) => lfos.level(0, at(t)));
    };
    const again = { from: [1, 0.5, 1] };
    // the voice of A (stolen), of B (as mono)
    const stolen = run({ ...again, seed: nextSeed(a), origin: a });
    expect(stolen).toEqual(run({ ...again, seed: nextSeed(b), origin: b }));
    // not from its start as a new note (the saw at 0 there; smoothed on, near the 0.1 it had)
    const fresh = run({ seed: noteSeed(3), origin: noteSeed(3) });
    expect(fresh[0]).toBe(0);
    expect(stolen[0]).toBeGreaterThan(0.05);
  });

  it('S&H steps on the streams of the seed of the note: a chord its last voice from now on, a start again the next seed', () => {
    const lfos = setup({
      random: true,
      table: lfoTable('random'),
      anchor: { time: 0, phase: 0, period: 0.1 },
    });
    const step = (seed: number, k: number) => stepValue(lfoStream(seed, 0), k);
    // without a note: a stream of its own, its steps the whole cycles of the clock
    expect(lfos.level(0, at(0.35))).toBe(step(NOTELESS_SEED, 3));
    expect(lfos.level(0, at(0.45))).toBe(step(NOTELESS_SEED, 4));
    const [a, b] = [noteSeed(1), noteSeed(2)];
    lfos.follow({ ...note(), seed: a });
    expect(lfos.level(0, at(1.05))).toBe(step(a, 0));
    expect(lfos.level(0, at(1.25))).toBe(step(a, 2));
    expect(lfos.step(0)).toEqual({
      from: step(a, 1),
      to: step(a, 2),
      share: 0,
      k: 2,
      stream: lfoStream(a, 0),
    });
    // another voice of the chord (the same start)
    lfos.follow({ ...note(), seed: b });
    expect(lfos.level(0, at(1.35))).toBe(step(b, 3));
    // started again (mono): from its start, the next seed
    lfos.follow({ ...note(), start: 2, from: [1, 0.5, 1], seed: nextSeed(b), origin: b });
    expect(lfos.level(0, at(2.05))).toBe(step(nextSeed(b), 0));
    expect(lfos.level(0, at(2.15))).toBe(step(nextSeed(b), 1));
    // its release (the same start and seed again): its steps go on
    lfos.follow({ ...note(2.2), start: 2, from: [1, 0.5, 1], seed: nextSeed(b), origin: b });
    expect(lfos.level(0, at(2.25))).toBe(step(nextSeed(b), 2));
  });

  it('S&H on the streams its voice plays: started again at its start (two notes in a block into mono) or before it is followed, Free on the seed it started with', () => {
    const sh = { random: true, table: lfoTable('random'), anchor: { time: 0, phase: 0, period: 0.1 } };
    const [retrig, free] = [setup(sh), setup({ ...sh, mode: FREE })];
    const step = (seed: number, k: number) => stepValue(lfoStream(seed, 0), k);
    const [seed, other] = [noteSeed(1), noteSeed(2)];
    for (const lfos of [retrig, free]) {
      lfos.follow({ ...note(), seed, origin: seed });
      lfos.follow({ ...note(), from: [0, 0, 0], seed: nextSeed(seed), origin: seed });
    }
    // (the clock from 0: Free on its turns, as its voice)
    expect(retrig.level(0, at(1.25))).toBe(step(nextSeed(seed), 2));
    expect(free.level(0, at(1.25))).toBe(step(seed, 12));
    // another voice started again at 3 before the fx took it (a steal; its note before replaced: they take the last
    // one): Retrig its next seed from there, Free the steps its voice plays on the seed it started with
    for (const lfos of [retrig, free])
      lfos.follow({ ...note(), start: 3, from: [0, 0, 0], seed: nextSeed(other), origin: other });
    expect(retrig.level(0, at(3.15))).toBe(step(nextSeed(other), 1));
    expect(free.level(0, at(3.15))).toBe(step(other, 31));
  });

  it('S&H has no step before the end of its Delay (a note, a start again): its level 0 there, not the step before', () => {
    const sh = {
      random: true,
      table: lfoTable('random'),
      delay: 0.5,
      anchor: { time: 0, phase: 0, period: 0.1 },
    };
    const [retrig, free] = [setup(sh), setup({ ...sh, mode: FREE })];
    const seed = noteSeed(1);
    const stream = lfoStream(seed, 0);
    // (Retrig its steps from the end of its Delay, Free the turns of the clock)
    for (const [lfos, k] of [
      [retrig, 2],
      [free, 17],
    ] as const) {
      lfos.follow({ ...note(), seed, origin: seed });
      expect(lfos.step(0)).toBe(NO_STEP);
      lfos.level(0, at(1.75));
      expect(lfos.step(0)).toEqual({
        from: stepValue(stream, k - 1),
        to: stepValue(stream, k),
        share: 0,
        k,
        stream,
      });
    }
    // a new note, its voice started again (mono, Free)
    retrig.follow({ ...note(), start: 2, seed: noteSeed(2), origin: noteSeed(2) });
    free.follow({ ...note(), start: 2, from: [1, 0.5, 1], seed: nextSeed(seed), origin: seed });
    for (const lfos of [retrig, free]) {
      expect(lfos.level(0, at(2.25))).toBe(0);
      expect(lfos.step(0)).toBe(NO_STEP);
    }
  });

  it('S&H without a note: the turns of the clock, the same however late it began and after a note (a preset switch)', () => {
    // a cycle of 0.1 s, its anchor 7 turns on (the chain has the same anchors: its steps the same)
    const sh = {
      random: true,
      table: lfoTable('random'),
      anchor: { time: 0, phase: 0.25, period: 0.1, turns: 7 },
    };
    const [early, late, paused] = [setup(sh), setup(sh), setup(sh)];
    const step = (k: number) => stepValue(lfoStream(NOTELESS_SEED, 0), k);
    expect(early.level(0, at(0.05))).toBe(step(7));
    paused.follow({ ...note(), seed: noteSeed(1) });
    expect(paused.level(0, at(1.05))).toBe(stepValue(lfoStream(noteSeed(1), 0), 0));
    paused.follow(null);
    for (const t of [1.33, 1.42, 2.08]) {
      const levels = [early, late, paused].map((lfos) => lfos.level(0, at(t)));
      expect(levels).toEqual(Array(3).fill(step(7 + Math.floor(0.25 + t / 0.1))));
    }
  });

  it('S&H free started again (mono) keeps the stream of its voice, its release too', () => {
    const lfos = setup({
      mode: FREE,
      random: true,
      table: lfoTable('random'),
      anchor: { time: 0, phase: 0, period: 0.1 },
    });
    const seed = noteSeed(1);
    const stream = lfoStream(seed, 0);
    lfos.follow({ ...note(), seed });
    // (the clock from 0: the turns of the clock)
    expect(lfos.level(0, at(1.05))).toBe(stepValue(stream, 10));
    lfos.follow({ ...note(), start: 2, from: [1, 0.5, 1], seed: nextSeed(seed), origin: seed });
    expect(lfos.level(0, at(2.05))).toBe(stepValue(stream, 20));
    lfos.follow({ ...note(2.2), start: 2, from: [1, 0.5, 1], seed: nextSeed(seed), origin: seed });
    expect(lfos.level(0, at(2.25))).toBe(stepValue(stream, 22));
  });

  it('S&H free on a voice stolen after its start (the fx never saw its note): the levels its voice plays, Smooth, Phase and a new Rate', () => {
    // a cycle of 0.1 s, 0.07 s from 1.5 s on (the anchor the main thread keeps: 15 turns on, the phase there), its
    // Rise from the start again
    const state = (at: number, anchor: LfoWire['anchor']) => ({
      at,
      instantly: at === 0,
      lfos: [
        lfo({
          mode: FREE,
          random: true,
          table: lfoTable('random'),
          phase: 0.3,
          smooth: 0.02,
          rise: 0.02,
          anchor,
        }),
        lfo(),
        lfo(),
        lfo(),
      ],
    });
    const states = [
      state(0, { time: 0, phase: 0.6, period: 0.1 }),
      state(1.5, { time: 1.5, phase: 0.6, period: 0.07, turns: 15 }),
    ];
    const lfos = createNoteLfos(RATE_48);
    const global = createLfoGlobal();
    for (const sent of states) {
      lfos.setLfos(sent);
      global.set(sent.at, sent.lfos[0], sent.instantly);
    }
    // its voice: a note at 0.4 s, stolen at 1.2 s by another key (the next seed: Free keeps its own)
    const seed = noteSeed(3);
    const voice = createLfoRunner(RATE_48);
    voice.seed(lfoStream(seed, 0));
    voice.start(at(0.4));
    voice.retrigger(at(1.2), lfoStream(nextSeed(seed), 0));
    // the fx take the note that stole it (the last one), from its start again
    lfos.follow({ ...note(), start: 1.2, from: [0, 0, 0], seed: nextSeed(seed), origin: seed });
    for (let frame = at(0.4); frame < at(2.5); frame += 32) {
      const played = voice.point(frame, global);
      if (frame >= at(1.2)) expect(lfos.level(0, frame)).toBe(played);
    }
  });

  it('a macro moves its knobs without a note too, at its level; without a note the routes of the note move none', () => {
    const levels = [0, 1, 0, 0];
    const lfos = createNoteLfos(RATE_48, undefined, () => levels);
    lfos.setLfos({ at: 0, instantly: true, lfos: [lfo(), lfo(), lfo(), lfo()] });
    const plain = setup();
    // MACRO 2 on Rate of LFO 1 (an octave at 1: twice as fast), ENV 2 on Rate of LFO 2
    lfos.setRoutes([
      { param: 'lfo1.rate', source: 9, amount: 1, min: 1 / 32, max: 100, scale: 'log' },
      { param: 'lfo2.rate', source: 1, amount: 1, min: 1 / 32, max: 100, scale: 'log' },
    ]);
    // (on its clock at its first point: no point before it, no step; from there 1 Hz faster)
    expect(lfos.level(0, at(0.2))).toBeCloseTo(0.2, 4);
    expect(lfos.level(0, at(0.3))).toBeCloseTo(0.4, 4);
    expect(lfos.level(1, at(0.3))).toBeCloseTo(plain.level(1, at(0.3)), 6);
    // a level of 0: at the rate of its knob again, from where it is
    levels[1] = 0;
    expect(lfos.level(0, at(0.4))).toBeCloseTo(0.5, 4);
  });

  it('a route moves Phase of Env on its pass within 0..1: past the end the pass over at once', () => {
    const env: Partial<LfoWire> = {
      mode: ENV_MODE,
      phase: 0.9,
      table: lfoTable('saw-up', undefined, undefined, true),
    };
    const flat = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
    // ENV 1 at 1 on Phase of a saw of 1 s, 10 ms after the note
    const levelAt = (first: Partial<LfoWire>, amount: number) => {
      const lfos = setup(first);
      lfos.follow({ envelopes: [flat, flat, flat], start: 1, release: null });
      lfos.setRoutes([{ param: 'lfo1.phase', source: 0, amount, min: 0, max: 1 }]);
      return lfos.level(0, at(1.01));
    };
    expect(levelAt(env, 0.15)).toBe(1);
    expect(levelAt(env, 0.05)).toBeCloseTo(0.96, 5);
    // retrig: around the cycle
    expect(levelAt({ phase: 0.9 }, 0.15)).toBeCloseTo(0.06, 5);
  });

  it('the routes of the note move its knobs: ENV 2 on Rate (an octave: twice as fast)', () => {
    const lfos = setup();
    const flat = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
    lfos.follow({ envelopes: [flat, flat, flat], start: 1, release: null });
    lfos.setRoutes([{ param: 'lfo1.rate', source: 1, amount: 1, min: 1 / 32, max: 100, scale: 'log' }]);
    expect(lfos.level(0, at(1.2))).toBeCloseTo(0.4, 4);
    // an LFO on a knob of an LFO is left out
    lfos.setRoutes([{ param: 'lfo1.rate', source: 5, amount: 1, min: 1 / 32, max: 100, scale: 'log' }]);
    const plain = setup();
    plain.follow({ envelopes: [flat, flat, flat], start: 1, release: null });
    expect(lfos.level(0, at(1.4))).toBeCloseTo(plain.level(0, at(1.4)) + 0.2, 4);
  });
});
