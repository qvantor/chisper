import { LFO_SMOOTH_MAX } from '@chisper/preset-schema';
import {
  AROUND,
  createLfoGlobal,
  createLfoRunner,
  ENV,
  FREE,
  LFO_GLIDE,
  LFO_SEGMENT,
  LFO_SMOOTH_TOP,
  lfoStream,
  lfoTable,
  LfoWire,
  mixBits,
  movedPhase,
  nextSeed,
  noteSeed,
  NOTELESS_SEED,
  onPass,
  RETRIG,
  UNWRAPPED,
  stepLevel,
  stepShare,
  stepValue,
} from './lfo-curve';

const RATE = 48000;
const SEED = noteSeed(1);
const STREAM = lfoStream(SEED, 0);

// S&H as the main thread sends it: its table (0) and its flag, retrig, a cycle of 0.1 s
const wire = (change: Partial<LfoWire> = {}): LfoWire => ({
  mode: RETRIG,
  delay: 0,
  rise: 0,
  smooth: 0,
  phase: 0,
  random: true,
  table: lfoTable('random'),
  anchor: { time: 0, phase: 0, period: 0.1 },
  ...change,
});

const lfoOf = (change: Partial<LfoWire> = {}) => {
  const lfo = createLfoGlobal();
  lfo.set(0, wire(change), true);
  return lfo;
};

// a runner of a note from `start` on the stream of SEED
const runnerOf = (start = 0, stream = STREAM) => {
  const runner = createLfoRunner(RATE);
  runner.seed(stream);
  runner.start(start);
  return runner;
};

// the step of a share of the cycle from the note (none within a rounding of a whole one: either step)
const stepAt = (share: number) => (Math.abs(share - Math.round(share)) < 1e-9 ? null : Math.floor(share));

// the levels at the points of blocks of 128 from `from` to `to`, as a voice works them out
const levelsOf = (
  lfo: ReturnType<typeof createLfoGlobal>,
  runner: ReturnType<typeof createLfoRunner>,
  from: number,
  to: number
) => {
  const levels: [number, number][] = [];
  for (let block = from; block < to; block += 128) {
    for (let p = 0; ; p = Math.min(p + LFO_SEGMENT, 127)) {
      levels.push([block + p, runner.point(block + p, lfo)]);
      if (p === 127) break;
    }
  }
  return levels;
};

describe('the steps of S&H', () => {
  it('are the same bits for the same stream and step, within 0..1 in 24 bits, any whole step', () => {
    expect(stepValue(STREAM, -1)).toBe(stepValue(STREAM, 2 ** 32 - 1));
    expect(stepValue(STREAM, 3)).toBe(stepValue(STREAM, 3 + 2 ** 32));
    for (let k = -100; k < 100; k++) {
      const value = stepValue(STREAM, k);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      expect(Math.fround(value)).toBe(value);
      expect(Number.isInteger(value * 2 ** 24)).toBe(true);
    }
    // lowbias32 (the same values as mix_bits of lfo.rs: its cargo test)
    expect([mixBits(1), mixBits(0xdeadbeef)]).toEqual([0x688990c0, 0xe628c683]);
  });

  it('are uniform (χ² of 10 bins under its 1 % point), barely correlated, and other streams are others', () => {
    const values = Array.from({ length: 5000 }, (_, k) => stepValue(STREAM, k));
    const bins = new Array(10).fill(0);
    values.forEach((value) => bins[Math.floor(value * 10)]++);
    const expected = values.length / 10;
    const chi2 = bins.reduce((sum, count) => sum + (count - expected) ** 2 / expected, 0);
    // 9 degrees of freedom: 21.67 at 1 %
    expect(chi2).toBeLessThan(21.67);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(Math.sqrt(variance) - Math.sqrt(1 / 12))).toBeLessThan(0.01);
    let lag = 0;
    for (let k = 1; k < values.length; k++) lag += (values[k] - mean) * (values[k - 1] - mean);
    expect(Math.abs(lag / (values.length - 1) / variance)).toBeLessThan(0.05);
    const other = Array.from({ length: 100 }, (_, k) => stepValue(lfoStream(SEED, 1), k));
    expect(other.filter((value, k) => value === values[k]).length).toBeLessThan(2);
  });

  it('a seed of every note, of every start again and of every LFO: all of them others', () => {
    const seeds = new Set<number>();
    for (let n = 1; n <= 1000; n++) {
      const seed = noteSeed(n);
      seeds.add(seed);
      seeds.add(nextSeed(seed));
      for (let lfo = 0; lfo < 4; lfo++) seeds.add(lfoStream(seed, lfo));
    }
    expect(seeds.size).toBe(6000);
  });

  it('the seeds of the notes of a render are of its seed: none, those of the synth; another, others', () => {
    expect(noteSeed(7, 0)).toBe(noteSeed(7));
    const seeds = new Set<number>();
    for (const seed of [0, 1, 2, 0x7fffffff]) for (let n = 1; n <= 1000; n++) seeds.add(noteSeed(n, seed));
    expect(seeds.size).toBe(4000);
  });

  it('glides as a raised cosine over the share of the travel of Smooth', () => {
    expect(LFO_SMOOTH_TOP).toBe(LFO_SMOOTH_MAX);
    expect(stepShare(0)).toBe(0);
    expect(stepShare(LFO_SMOOTH_MAX)).toBe(1);
    expect(stepShare(LFO_SMOOTH_MAX * 0.5 ** 4)).toBeCloseTo(0.5, 12);
    expect(stepLevel(0.2, 0.8, 0.3, 0)).toBe(0.8);
    expect(stepLevel(0.2, 0.8, 0, 0.5)).toBe(0.2);
    expect(stepLevel(0.2, 0.8, 0.25, 0.5)).toBeCloseTo(0.5, 12);
    expect(stepLevel(0.2, 0.8, 0.5, 0.5)).toBe(0.8);
  });
});

describe('a runner of S&H', () => {
  it('retrig: a level of its stream from the note on, the next one a cycle later', () => {
    const lfo = lfoOf();
    const levels = levelsOf(lfo, runnerOf(1000), 1000, 1000 + 3 * 4800);
    levels.forEach(([frame, level]) => {
      const k = stepAt((frame - 1000) / 4800);
      if (k !== null) expect(level).toBe(stepValue(STREAM, k));
    });
    // (its last block past the third cycle)
    expect(new Set(levels.map(([, level]) => level)).size).toBe(4);
  });

  it('env plays as retrig', () => {
    const levels = levelsOf(lfoOf(), runnerOf(1000), 1000, 20000);
    expect(levelsOf(lfoOf({ mode: ENV }), runnerOf(1000), 1000, 20000)).toEqual(levels);
    // its mode kept (a shape of Env it crossfades with reads its pass), its Phase around the cycle, as retrig's
    const knobs = lfoOf({ mode: ENV }).knobs(0);
    expect([knobs.mode, knobs.random]).toEqual([ENV, true]);
    expect(onPass(knobs)).toBe(false);
    expect(onPass(lfoOf({ mode: ENV, random: false }).knobs(0))).toBe(true);
  });

  it('a route on Phase around 0 moves its steps on: never two levels in turn', () => {
    const lfo = lfoOf();
    expect(lfo.phaseLaw(0)).toBe(UNWRAPPED);
    const runner = runnerOf();
    const levels: number[] = [];
    // Phase 0.995 and 1.005 at every other point (a route of a fast LFO around 0, as it goes: UNWRAPPED)
    for (let f = 0, n = 0; f < 4 * 4800; f += LFO_SEGMENT, n++) {
      const phase = n % 2 === 0 ? 0.995 : 1.005;
      const level = runner.point(f, lfo, { phase: movedPhase(UNWRAPPED, phase) });
      const k = stepAt(f / 4800 + phase);
      if (k !== null) expect(level).toBe(stepValue(STREAM, k));
      levels.push(level);
    }
    // at each of its 4 wraps 3 changes at most (a point either side of it within the route), not one at every point
    expect(levels.filter((level, i) => i > 0 && level !== levels[i - 1]).length).toBeLessThanOrEqual(12);
  });

  it('every runner plays the same step at the same Phase, whatever points it saw', () => {
    // a cycle of 0.5 s; Phase moved by a route 0.1 → 0.7 in steps of 0.1 a block of 128 from 0.1 s, then 0.9 → 1.1
    // across 0 from 0.6 s (UNWRAPPED: as it goes)
    const phaseAt = (f: number) => {
      const t = f / RATE;
      return t < 0.6
        ? Math.min(0.7, 0.1 + Math.floor((Math.max(0, t - 0.1) * RATE) / 128) * 0.1)
        : Math.min(1.1, 0.9 + Math.floor(((t - 0.6) * RATE) / 128) * 0.05);
    };
    for (const mode of [RETRIG, FREE]) {
      const lfo = lfoOf({ mode, anchor: { time: 0, phase: 0, period: 0.5 } });
      // a runner at every point, one that idled through the moves (none from 0.1 s to 0.8 s) and, on the clock, one
      // that started at 0.7 s (the chain after a stolen voice, a route set late)
      const [every, idle, late] = [runnerOf(), runnerOf(), runnerOf(0.7 * RATE)];
      for (let f = 0; f < RATE; f += LFO_SEGMENT) {
        const t = f / RATE;
        const level = every.point(f, lfo, { phase: phaseAt(f) });
        const k = stepAt(t / 0.5 + phaseAt(f));
        if (k !== null) expect(level).toBe(stepValue(STREAM, k));
        if (t < 0.1 || t >= 0.8) expect(idle.point(f, lfo, { phase: phaseAt(f) })).toBe(level);
        if (mode === FREE && t >= 0.7) expect(late.point(f, lfo, { phase: phaseAt(f) })).toBe(level);
      }
    }
  });

  it('a Phase moved by half a cycle in turn plays two steps at most', () => {
    // a cycle of 2 s, a square of 10 Hz on Phase: 0 and 0.5 in turn; over 1 s
    const lfo = lfoOf({ anchor: { time: 0, phase: 0, period: 2 } });
    const runner = runnerOf();
    const levels = new Set<number>();
    for (let f = 0; f < RATE; f += LFO_SEGMENT)
      levels.add(runner.point(f, lfo, { phase: Math.floor(f / 2400) % 2 === 0 ? 0 : 0.5 }));
    expect(levels.size).toBeLessThanOrEqual(2);
  });

  it("a turn of Phase glides it in a line: its step is the knob's", () => {
    const lfo = lfoOf({ phase: 0.9 });
    // at 0.12 s (step 2: 1.2 cycles + 0.9) Phase to 0.3, in a line in LFO_GLIDE (not across 0): back to 1.5
    lfo.set(0.12, wire({ phase: 0.3 }), false);
    const levels = levelsOf(lfo, runnerOf(), 0, 9600);
    levels.forEach(([frame, level]) => {
      const t = frame / RATE;
      const glide = Math.min(1, Math.max(0, (t - 0.12) / LFO_GLIDE));
      const k = stepAt(t / 0.1 + 0.9 - 0.6 * glide);
      if (k !== null) expect(level).toBe(stepValue(STREAM, k));
    });
    // past the glide the steps of Phase 0.3 from the start
    const there = levelsOf(lfoOf({ phase: 0.3 }), runnerOf(), 0, 9600);
    const after = (list: [number, number][]) => list.filter(([frame]) => frame >= 0.13 * RATE);
    expect(after(levels)).toEqual(after(there));
  });

  it('from Env on a held note: its pass held as it was through the crossfade, no jump; and back', () => {
    // Env of a saw up of 50 ms, its pass long over at 0.21 s: S&H (Env), at 0.41 s Env again (no step of S&H within
    // the crossfades: its steps at 0.05 s, 0.1 s …), each state sent 10 ms before its time
    const env = {
      mode: ENV,
      random: false,
      table: lfoTable('saw-up', undefined, undefined, true),
      anchor: { time: 0, phase: 0, period: 0.05 },
    };
    const lfo = lfoOf(env);
    const runner = runnerOf();
    const levels = levelsOf(lfo, runner, 0, 9600);
    lfo.set(0.21, wire({ ...env, random: true, table: lfoTable('random') }), false);
    levels.push(...levelsOf(lfo, runner, 9600, 19200));
    lfo.set(0.41, wire(env), false);
    levels.push(...levelsOf(lfo, runner, 19200, 24064));
    const end = levels.find(([frame]) => frame >= 0.1 * RATE)?.[1] ?? NaN;
    expect(end).toBeGreaterThan(0.9);
    const most = (from: number, to: number) =>
      Math.max(
        ...levels
          .slice(1)
          .map(([frame, level], i): [number, number] => [frame, Math.abs(level - levels[i][1])])
          .filter(([frame]) => frame >= from * RATE && frame < to * RATE)
          .map(([, moved]) => moved)
      );
    // a step of the crossfade: 32 samples of its 480
    const fade = LFO_SEGMENT / (LFO_GLIDE * RATE) + 1e-9;
    expect(most(0.21, 0.221)).toBeLessThanOrEqual(fade * Math.abs(end - stepValue(STREAM, 4)));
    expect(most(0.41, 0.421)).toBeLessThanOrEqual(fade * Math.abs(end - stepValue(STREAM, 8)));
    levels.forEach(([frame, level]) => {
      const t = frame / RATE;
      // the end of its pass held, before S&H and after it
      if ((t > 0.06 && t < 0.21) || t >= 0.42 + LFO_SEGMENT / RATE) expect(level).toBe(end);
      // S&H as retrig plays it: from the note on
      else if (t >= 0.22 + LFO_SEGMENT / RATE && t < 0.41)
        expect(level).toBe(stepValue(STREAM, Math.floor(t / 0.05)));
    });
  });

  it('shifts its steps by Phase', () => {
    const levels = levelsOf(lfoOf({ phase: 0.25 }), runnerOf(), 0, 9600);
    levels.forEach(([frame, level]) => {
      const k = stepAt(frame / 4800 + 0.25);
      if (k !== null) expect(level).toBe(stepValue(STREAM, k));
    });
  });

  it('free: steps where the clock wraps, every note on its own stream', () => {
    const lfo = lfoOf({ mode: FREE, anchor: { time: 0, phase: 0.6, period: 0.1 } });
    const late = levelsOf(lfo, runnerOf(3000), 3000, 24000);
    const early = levelsOf(lfo, runnerOf(100, lfoStream(noteSeed(2), 0)), 3000, 24000);
    // at 0.04 s and every 0.1 s: at 0.14 s (the frame 6720), 0.24 s, 0.34 s, 0.44 s, each at the first point after it
    const steps = (levels: [number, number][]) =>
      levels.filter((_, i) => i > 0 && levels[i - 1][1] !== levels[i][1]).map(([frame]) => frame);
    const wraps = [6720, 11520, 16320, 21120];
    expect(steps(late).map((frame, i) => frame - wraps[i] >= 0 && frame - wraps[i] < LFO_SEGMENT)).toEqual(
      wraps.map(() => true)
    );
    expect(steps(early)).toEqual(steps(late));
    expect(early.map(([, level]) => level)).not.toEqual(late.map(([, level]) => level));
  });

  it('free steps on the turns of the clock: a voice stolen after its start, a runner from there and a late note alike', () => {
    // a cycle of 0.1 s from 0.6 of it, a new period at 0.5 s (its anchor 5 turns on, as the main thread keeps them),
    // Phase 0.3, Smooth, Delay and Rise
    const knobs = { mode: FREE, phase: 0.3, smooth: 0.02, delay: 0.01, rise: 0.02 };
    const lfo = lfoOf({ ...knobs, anchor: { time: 0, phase: 0.6, period: 0.1 } });
    lfo.set(0.5, wire({ ...knobs, anchor: { time: 0.5, phase: 0.6, period: 0.07, turns: 5 } }), false);
    // a voice from 300 stolen at 9000 (free: its stream and its steps go on), what the fx take of it then (a runner
    // from there: they never saw its note), a note at 14000 of the same stream
    const voice = runnerOf(300);
    voice.retrigger(9000, lfoStream(nextSeed(SEED), 0));
    const played = levelsOf(lfo, voice, 0, 48000);
    const from = (levels: [number, number][], frame: number) => levels.filter(([f]) => f >= frame);
    expect(from(levelsOf(lfo, runnerOf(9000), 8960, 48000), 9000)).toEqual(from(played, 9000));
    // (past its Delay and Rise)
    const risen = 14000 + 0.03 * RATE + 32;
    expect(from(levelsOf(lfo, runnerOf(14000), 13952, 48000), risen)).toEqual(from(played, risen));
    // the steps of the clock: its turns, the phase in the cycle and Phase
    const share = stepShare(0.02);
    from(played, risen).forEach(([frame, level]) => {
      const t = frame / RATE;
      const u = (t < 0.5 ? 0.6 + t / 0.1 : 5.6 + (t - 0.5) / 0.07) + 0.3;
      const k = stepAt(u);
      if (k === null) return;
      expect(level).toBeCloseTo(stepLevel(stepValue(STREAM, k - 1), stepValue(STREAM, k), u - k, share), 6);
      expect(lfo.turns(t) + Math.floor(lfo.clock(t) + 0.3)).toBe(k);
    });
  });

  it('holds 0 through its Delay, then its Rise ramps its level from 0', () => {
    const lfo = lfoOf({ delay: 0.05, rise: 0.1 });
    levelsOf(lfo, runnerOf(), 0, 24000).forEach(([frame, level]) => {
      const t = frame / RATE;
      const k = stepAt((t - 0.05) / 0.1);
      if (t < 0.05) expect(level).toBe(0);
      else if (k !== null)
        expect(level).toBeCloseTo(stepValue(STREAM, k) * Math.min(1, (t - 0.05) / 0.1), 12);
    });
  });

  it('Smooth: the raised cosine from the level before over its share of the cycle, no lag', () => {
    // the share 1 (Smooth at its top), and a half (the middle of its travel)
    [1, 0.5].forEach((share) => {
      const lfo = lfoOf({ smooth: LFO_SMOOTH_MAX * share ** 4 });
      const runner = runnerOf();
      for (const x of [0.1, 0.25, 0.5, 0.75]) {
        const frame = Math.round((1 + x) * 4800);
        const level = runner.at(frame, lfo);
        const [from, to] = [stepValue(STREAM, 0), stepValue(STREAM, 1)];
        const glide = x < share ? (1 - Math.cos((Math.PI * x) / share)) / 2 : 1;
        expect(Math.abs(level - (from + (to - from) * glide))).toBeLessThan(0.01);
        expect(runner.step).toEqual({ from, to, share: expect.closeTo(share, 12), k: 1, stream: STREAM });
      }
    });
  });

  it('starts again: retrig on the stream it is given, free on its own, its steps going on', () => {
    const next = lfoStream(nextSeed(SEED), 0);
    const retrig = runnerOf();
    retrig.retrigger(10000, next);
    const levels = levelsOf(lfoOf(), retrig, 0, 20000);
    levels.forEach(([frame, level]) => {
      const [stream, k] =
        frame < 10000 ? [STREAM, stepAt(frame / 4800)] : [next, stepAt((frame - 10000) / 4800)];
      if (k !== null) expect(level).toBe(stepValue(stream, k));
    });
    const lfo = lfoOf({ mode: FREE });
    const free = runnerOf();
    free.retrigger(10000, next);
    expect(levelsOf(lfo, free, 0, 20000)).toEqual(levelsOf(lfo, runnerOf(), 0, 20000));
  });

  it('a jump of many cycles lands where its points one by one would be', () => {
    const lfo = lfoOf({ smooth: 0.1 });
    const stepped = runnerOf();
    const pointed = runnerOf();
    levelsOf(lfo, pointed, 0, 480000);
    // (the last point a block of 128 works out)
    expect(stepped.at(480000 - 1, lfo)).toBe(pointed.point(480000 - 1, lfo));
  });

  it('crossfades in and out of another shape in 10 ms', () => {
    const lfo = createLfoGlobal();
    lfo.set(0, wire({ random: false, table: lfoTable('sine') }), true);
    lfo.set(0.2, wire(), false);
    expect(lfo.random(0.2)).toBe(0);
    expect(lfo.random(0.2 + LFO_GLIDE / 2)).toBeCloseTo(0.5, 12);
    expect(lfo.random(0.2 + LFO_GLIDE)).toBe(1);
    expect(lfo.randomUntil).toBe(Infinity);
    expect(lfo.flat).toBe(false);
    lfo.set(0.4, wire({ random: false, table: lfoTable('triangle') }), false);
    expect(lfo.random(0.4 + LFO_GLIDE / 4)).toBeCloseTo(0.75, 12);
    expect(lfo.random(0.4 + LFO_GLIDE)).toBe(0);
    // its steps worked out until the end of the fade out, not after (a sine from 0.6 s: no share again)
    expect(lfo.randomUntil).toBe(0.4 + LFO_GLIDE);
    expect([lfo.phaseLaw(0.4 + LFO_GLIDE / 2), lfo.phaseLaw(0.4 + LFO_GLIDE)]).toEqual([UNWRAPPED, AROUND]);
    const runner = runnerOf();
    const at = (t: number) => runner.at(t * RATE, lfo);
    // half the sine and half the step of S&H at the middle of the fade in
    const t = 0.2 + LFO_GLIDE / 2;
    const sine = (1 - Math.cos(2 * Math.PI * ((t * 10) % 1))) / 2;
    expect(at(t)).toBeCloseTo(sine / 2 + stepValue(STREAM, Math.floor(t * 10)) / 2, 6);
    lfo.set(0.6, wire({ random: false, table: lfoTable('sine') }), false);
    expect(lfo.randomUntil).toBe(0.4 + LFO_GLIDE);
  });

  it('crossfades from a shape smoothed by a lag and back without a jump: the lag lets go as S&H comes in', () => {
    const lfo = createLfoGlobal();
    const sine = { random: false, table: lfoTable('sine'), smooth: 0.2 };
    lfo.set(0, wire(sine), true);
    lfo.set(0.33, wire({ smooth: 0.2 }), false);
    lfo.set(0.63, wire(sine), false);
    const levels = levelsOf(lfo, runnerOf(), 0, Math.round(0.7 * RATE));
    const steps = levels.slice(1).map(([frame, level], i): [number, number] => [frame, level - levels[i][1]]);
    const most = (from: number, to: number) =>
      Math.max(
        ...steps.filter(([frame]) => frame >= from * RATE && frame < to * RATE).map(([, d]) => Math.abs(d))
      );
    // what a lag that went off at once jumped across: from the lagged sine to the sine itself at the switch
    const [, before] = levels.filter(([frame]) => frame < 0.33 * RATE).slice(-1)[0];
    const [switched] = levels.find(([frame]) => frame >= 0.33 * RATE) ?? [0];
    const raw = runnerOf().at(switched, lfoOf({ random: false, table: lfoTable('sine') }));
    expect(Math.abs(raw - before)).toBeGreaterThan(0.1);
    expect(most(0.33, 0.33 + LFO_GLIDE)).toBeLessThan(Math.abs(raw - before) / 3);
    // S&H once there: its glide, no lag
    levels
      .filter(([frame]) => frame >= (0.33 + LFO_GLIDE) * RATE + LFO_SEGMENT && frame < 0.63 * RATE)
      .forEach(([frame, level]) => {
        const share = frame / 4800;
        const k = Math.floor(share);
        expect(level).toBeCloseTo(
          stepLevel(stepValue(STREAM, k - 1), stepValue(STREAM, k), share - k, stepShare(0.2)),
          12
        );
      });
    expect(most(0.63, 0.63 + LFO_GLIDE)).toBeLessThan(0.03);
  });

  it('without a note steps on the turns of the clock: every runner alike, whenever it began', () => {
    // a cycle of 0.1 s, a new period at 0.5 s (its anchor 5 turns on, half a cycle in), 0.07 s from there
    const lfo = lfoOf();
    lfo.set(0.5, wire({ anchor: { time: 0.5, phase: 0.5, period: 0.07, turns: 5 } }), false);
    const stream = lfoStream(NOTELESS_SEED, 0);
    const [early, late] = [createLfoRunner(RATE), createLfoRunner(RATE)];
    early.free(stream);
    late.free(stream);
    levelsOf(lfo, early, 0, 12800);
    // a note, then none (a preset switch paused it)
    const paused = runnerOf();
    levelsOf(lfo, paused, 0, 7680);
    paused.free(stream);
    const levels = levelsOf(lfo, early, 12800, 48000);
    expect(levelsOf(lfo, late, 12800, 48000)).toEqual(levels);
    expect(levelsOf(lfo, paused, 12800, 48000)).toEqual(levels);
    levels.forEach(([frame, level]) => {
      const t = frame / RATE;
      const k = stepAt(t < 0.5 ? t / 0.1 : 5.5 + (t - 0.5) / 0.07);
      if (k !== null) expect(level).toBe(stepValue(stream, k));
      if (k !== null) expect(lfo.turns(t)).toBe(k);
    });
  });

  it('without a note steps on the clock of its own stream', () => {
    const lfo = lfoOf({ anchor: { time: 0, phase: 0.5, period: 0.1 } });
    const runner = createLfoRunner(RATE);
    runner.free(STREAM);
    const first = runner.at(1000, lfo);
    // a cycle later the next step, the one after it the next again
    expect(runner.at(1000 + 4800, lfo)).not.toBe(first);
    const k = Math.floor(0.5 + 1000 / 4800);
    expect(first).toBe(stepValue(STREAM, k));
    expect(runner.at(1000 + 9600, lfo)).toBe(stepValue(STREAM, k + 2));
  });
});
