import { curveShape } from '../envelope/envelope-curve';
import {
  AROUND,
  createLfoGlobal,
  createLfoRunner,
  endLevel,
  ENV,
  frac,
  FREE,
  lateState,
  LFO_GLIDE,
  LFO_SEGMENT,
  LFO_TABLE_SIZE,
  LfoGlobal,
  LfoMods,
  lfoTable,
  lfoTableFrom,
  LfoWire,
  movedPhase,
  nextAnchor,
  NO_LOOPBACK,
  ON_PASS,
  phaseAt,
  RETRIG,
  segmentAt,
  segmentEnd,
  tableLevel,
  UNWRAPPED,
} from './lfo-curve';

const RATE = 48000;

const wire = (change: Partial<LfoWire> = {}): LfoWire => ({
  mode: RETRIG,
  delay: 0,
  rise: 0,
  smooth: 0,
  phase: 0,
  anchor: { time: 0, phase: 0, period: 0.5 },
  ...change,
});

// an LFO of `change` from 0 on, a sine by default
const lfoOf = (change: Partial<LfoWire> = {}) => {
  const lfo = createLfoGlobal();
  lfo.set(0, wire(change), true);
  return lfo;
};

// the levels of a runner at the points of blocks of 128 from frame `from` to `to`, as a voice works them out
const pointsOf = (
  lfo: LfoGlobal,
  start: number,
  from: number,
  to: number,
  runner = createLfoRunner(RATE)
) => {
  runner.start(start);
  const levels: [number, number][] = [];
  for (let block = from; block < to; block += 128) {
    for (let p = 0; ; p = Math.min(p + LFO_SEGMENT, 127)) {
      levels.push([block + p, runner.point(block + p, lfo)]);
      if (p === 127) break;
    }
  }
  return levels;
};

const sine = (x: number) => (1 - Math.cos(2 * Math.PI * x)) / 2;

describe('lfoTable', () => {
  it('has a cycle of each shape and its first level again at the end', () => {
    const at = (table: Float32Array, x: number) => table[Math.round(x * LFO_TABLE_SIZE)];
    const sineTable = lfoTable('sine');
    expect(sineTable).toHaveLength(LFO_TABLE_SIZE + 1);
    expect([at(sineTable, 0), at(sineTable, 0.25), at(sineTable, 0.5)]).toEqual([0, Math.fround(0.5), 1]);
    const triangle = lfoTable('triangle');
    expect([at(triangle, 0), at(triangle, 0.25), at(triangle, 0.5), at(triangle, 0.75)]).toEqual([
      0, 0.5, 1, 0.5,
    ]);
    expect([at(lfoTable('saw-up'), 0), at(lfoTable('saw-up'), 0.5)]).toEqual([0, 0.5]);
    expect([at(lfoTable('saw-down'), 0), at(lfoTable('saw-down'), 0.5)]).toEqual([1, 0.5]);
    const square = lfoTable('square');
    expect([at(square, 0), at(square, 0.49), at(square, 0.5), at(square, 0.99)].map(Math.round)).toEqual([
      1, 1, 0, 0,
    ]);
    ['sine', 'triangle', 'saw-up', 'saw-down', 'square'].forEach((shape) => {
      const table = lfoTable(shape as 'sine');
      expect(table[LFO_TABLE_SIZE]).toBe(table[0]);
    });
  });

  it('draws points of its own: curved segments, a step at one x, the last one to the first over the end', () => {
    const table = lfoTable('sine', [
      [0, 0.2, 0],
      [0.25, 1, 3],
      [0.5, 0.2, 0],
      [0.5, 0, 0],
      [0.75, 0.5, 0],
    ]);
    const at = (x: number) => table[x * LFO_TABLE_SIZE];
    expect(at(0.125)).toBe(Math.fround(0.2 + 0.8 * 0.5));
    // the curve of the second segment
    expect(at(0.375)).toBe(Math.fround(1 + (0.2 - 1) * curveShape(3, 0.5)));
    // the step at 0.5, then up to 0.5 and back to the first level over the end of the cycle
    expect(at(0.5 - 1 / LFO_TABLE_SIZE)).toBeCloseTo(0.2, 2);
    expect(at(0.5)).toBe(0);
    expect(at(0.625)).toBe(0.25);
    expect(at(0.875)).toBe(Math.fround(0.5 + (0.2 - 0.5) * 0.5));
    expect(table[LFO_TABLE_SIZE]).toBe(table[0]);
  });

  it('has fewer levels of the same cycle: every 8th level of the table at 256', () => {
    const points = [
      [0, 0.2, 2],
      [0.3, 1, 0],
      [0.3, 0.4, -1],
    ] as const;
    const [table, line] = [lfoTable('sine', points), lfoTable('sine', points, 256)];
    expect(line).toEqual(table.filter((_, i) => i % 8 === 0));
  });

  it('takes a cycle of any length, linear around it, within 0..1', () => {
    const table = lfoTableFrom([0, 1, 2, NaN]);
    expect(table[0]).toBe(0);
    expect(table[256]).toBe(0.5);
    expect(table[512]).toBe(1);
    // 2 is 1, NaN is 0
    expect(table[1024]).toBe(1);
    expect(table[1536]).toBe(0);
    expect(table[LFO_TABLE_SIZE]).toBe(0);
    expect(lfoTableFrom([])).toEqual(new Float32Array(LFO_TABLE_SIZE + 1));
  });

  it('is read linearly between its levels', () => {
    const table = lfoTable('saw-up');
    expect(tableLevel(table, 0.3)).toBeCloseTo(0.3, 6);
    expect(tableLevel(table, 1 - 1e-17)).toBeCloseTo(0, 6);
  });
});

describe('lfoTable of env', () => {
  it('ends at the level of the end of its cycle: of its last point at 1, else of the first, of a shape at 1', () => {
    const table = (shape: 'sine', points?: [number, number, number][]) =>
      lfoTable(shape, points, LFO_TABLE_SIZE, true);
    const ending: [number, number, number][] = [
      [0, 0.2, 0],
      [0.5, 1, 0],
      [1, 0.7, 0],
    ];
    expect(table('sine', ending)[LFO_TABLE_SIZE]).toBe(Math.fround(0.7));
    // the same levels before it
    expect(table('sine', ending).subarray(0, LFO_TABLE_SIZE)).toEqual(
      lfoTable('sine', ending).subarray(0, LFO_TABLE_SIZE)
    );
    // its last segment goes to the first point over the end
    expect(endLevel('sine', ending.slice(0, 2))).toBe(0.2);
    expect(table('sine', ending.slice(0, 2))[LFO_TABLE_SIZE]).toBe(Math.fround(0.2));
    expect(
      (['sine', 'triangle', 'saw-up', 'saw-down', 'square'] as const).map((shape) => endLevel(shape))
    ).toEqual([0, 0, 1, 0, 0]);
    // read linearly up to it: a saw up rises to 1 at the end
    expect(tableLevel(lfoTable('saw-up', undefined, LFO_TABLE_SIZE, true), 1 - 1e-6)).toBeCloseTo(1, 5);
  });
});

describe('segmentAt, segmentEnd', () => {
  // a step at 0.6, then the wrap to the first point at 1
  const points = [
    [0, 0, 3],
    [0.4, 1, 0],
    [0.6, 0.2, -2],
    [0.6, 0, 0],
  ] as const;

  it('is the segment of the last point at or before x, to the next point or the first one at 1', () => {
    expect([0, 0.39, 0.4, 0.59, 0.6, 0.99].map((x) => segmentAt(points, x))).toEqual([0, 0, 1, 1, 3, 3]);
    expect(segmentEnd(points, 0)).toEqual(points[1]);
    expect(segmentEnd(points, 3)).toEqual([1, 0]);
  });
});

describe('the clock', () => {
  it('goes on from where it is at a new period: no step', () => {
    const anchors = [{ time: 0, phase: 0, period: 0.5 }];
    const anchor = nextAnchor(anchors, 1.3, 0.2);
    expect(anchor.phase).toBeCloseTo(0.6, 12);
    const both = [...anchors, anchor];
    expect(phaseAt(both, 1.3 - 1e-9)).toBeCloseTo(phaseAt(both, 1.3), 6);
    expect(phaseAt(both, 1.4)).toBeCloseTo(0.1, 12);
    // before the new anchor: the one before it
    expect(phaseAt(both, 1)).toBe(0);
  });

  it('takes the knobs of a state from its time on, the anchors kept (four)', () => {
    const lfo = lfoOf();
    lfo.set(1, wire({ delay: 0.5, anchor: { time: 1, phase: 0, period: 0.25 } }));
    expect(lfo.knobs(0.99).delay).toBe(0);
    expect(lfo.knobs(1).delay).toBe(0.5);
    expect(lfo.clock(0.99)).toBeCloseTo(0.98, 12);
    expect(lfo.clock(1.125)).toBeCloseTo(0.5, 12);
    // a later state: the one before is current from its time on
    lfo.set(2, wire({ delay: 0.75, anchor: { time: 1, phase: 0, period: 0.25 } }));
    expect(lfo.knobs(1.5).delay).toBe(0.5);
    expect(lfo.knobs(2).delay).toBe(0.75);
    for (let i = 3; i < 8; i++) lfo.set(i, wire({ anchor: { time: i, phase: 0, period: 0.5 } }));
    expect(lfo.anchors).toHaveLength(4);
  });

  it('glides a new Phase in 10 ms by the shortest arc', () => {
    const lfo = lfoOf({ phase: 0.9 });
    lfo.set(1, wire({ phase: 0.1 }));
    expect(lfo.phase(1)).toBe(0.9);
    // through 0, not 0.5
    const around = (phase: number) => Math.min(phase, 1 - phase);
    expect(around(lfo.phase(1 + LFO_GLIDE / 2))).toBeCloseTo(0, 12);
    expect(lfo.phase(1 + LFO_GLIDE / 4)).toBeCloseTo(0.95, 12);
    expect(lfo.phase(1 + LFO_GLIDE)).toBe(0.1);
  });

  it('crossfades a new shape in 10 ms from the one it plays then', () => {
    const lfo = lfoOf();
    lfo.set(1, { ...wire(), table: lfoTable('square') });
    expect(lfo.shape(0.25, 1)).toBeCloseTo(sine(0.25), 6);
    expect(lfo.shape(0.25, 1 + LFO_GLIDE / 2)).toBeCloseTo((sine(0.25) + 1) / 2, 6);
    expect(lfo.fading(1 + LFO_GLIDE / 2)).toBe(true);
    // a third shape halfway: from the halfway mix
    lfo.set(1 + LFO_GLIDE / 2, { ...wire(), table: lfoTable('saw-up') });
    expect(lfo.shape(0.25, 1 + LFO_GLIDE / 2)).toBeCloseTo((sine(0.25) + 1) / 2, 6);
    expect(lfo.shape(0.25, 1 + LFO_GLIDE * 1.5)).toBeCloseTo(0.25, 6);
    expect(lfo.fading(1 + LFO_GLIDE * 1.5)).toBe(false);
  });

  it('a shape set while one crossfades waits for its time, the one before going on until then', () => {
    const lfo = lfoOf();
    lfo.set(1, { ...wire(), table: lfoTable('square') });
    // a state of LFO_LEAD after 0.998: the first crossfade goes on until 1.008, the second starts from its mix there
    lfo.set(1.008, { ...wire(), table: lfoTable('saw-up') });
    const s = sine(0.25);
    expect(lfo.shape(0.25, 1.004)).toBeCloseTo(s + (1 - s) * 0.4, 6);
    const mix = s + (1 - s) * 0.8;
    expect(lfo.shape(0.25, 1.008)).toBeCloseTo(mix, 6);
    expect(lfo.shape(0.25, 1.013)).toBeCloseTo(mix + (0.25 - mix) / 2, 6);
    expect(lfo.shape(0.25, 1.018)).toBeCloseTo(0.25, 6);
    expect(lfo.fading(1.017)).toBe(true);
    expect(lfo.fading(1.018)).toBe(false);
    expect(lfo.fadeAt).toBe(1.008);
  });
});

describe('createLfoRunner', () => {
  it('retrig: a cycle from the start of the note', () => {
    const lfo = lfoOf({ anchor: { time: 0, phase: 0.3, period: 0.25 } });
    pointsOf(lfo, 1000, 1000, 1000 + 48000).forEach(([f, level]) =>
      expect(level).toBeCloseTo(sine(frac((f - 1000) / RATE / 0.25)), 5)
    );
  });

  it('free: on the clock, two notes in step', () => {
    const lfo = lfoOf({ mode: FREE, anchor: { time: 0, phase: 0.3, period: 0.25 } });
    const first = pointsOf(lfo, 0, 14400, 24000);
    const second = pointsOf(lfo, 14400, 14400, 24000);
    expect(second).toEqual(first);
    first.forEach(([f, level]) => expect(level).toBeCloseTo(sine(frac(0.3 + f / RATE / 0.25)), 5));
  });

  it('holds the left point during its Delay, then retrig starts its cycle there; Rise morphs into it linearly', () => {
    const lfo = lfoOf({ delay: 0.3, rise: 0.5, anchor: { time: 0, phase: 0, period: 0.25 } });
    pointsOf(lfo, 0, 0, 48000).forEach(([f, level]) => {
      const t = f / RATE;
      if (t < 0.3) expect(level).toBe(0);
      else expect(level).toBeCloseTo(sine(frac((t - 0.3) / 0.25)) * Math.min(1, (t - 0.3) / 0.5), 5);
    });
    // a saw down holds its left point, 1
    const saw = lfoOf({ delay: 0.1, anchor: { time: 0, phase: 0, period: 0.25 } });
    saw.set(0, { ...wire({ delay: 0.1 }), table: lfoTable('saw-down') }, true);
    expect(pointsOf(saw, 0, 0, 4800).every(([f, level]) => f >= 4800 || level === 1)).toBe(true);
  });

  it('free: its Delay and Rise from the note, on the clock', () => {
    const lfo = lfoOf({ mode: FREE, delay: 0.1, anchor: { time: 0, phase: 0, period: 0.25 } });
    pointsOf(lfo, 4800, 4800, 24000).forEach(([f, level]) => {
      const t = f / RATE;
      expect(level).toBeCloseTo(t < 0.2 ? 0 : sine(frac(t / 0.25)), 5);
    });
  });

  it('smooths a square by one pole of its time constant', () => {
    const lfo = lfoOf({ smooth: 0.025, anchor: { time: 0, phase: 0, period: 0.4 } });
    lfo.set(
      0,
      { ...wire({ smooth: 0.025, anchor: { time: 0, phase: 0, period: 0.4 } }), table: lfoTable('square') },
      true
    );
    const levels = pointsOf(lfo, 0, 0, 0.4 * RATE);
    // from the left point (1) at 1 for half a cycle (but for the last level of the table before the step), then
    // from 1 towards 0
    levels.forEach(([f, level]) => {
      const t = f / RATE;
      if (t < 0.199) expect(level).toBe(1);
      // the level of a point over the interval before it: the step falls from the point before it on (32 samples
      // at most)
      else if (t > 0.201 && t < 0.399) {
        expect(level).toBeLessThanOrEqual(Math.exp(-(t - 0.2) / 0.025) + 1e-6);
        expect(level).toBeGreaterThanOrEqual(Math.exp(-(t - 0.2 + LFO_SEGMENT / RATE) / 0.025) - 1e-6);
      }
    });
  });

  it('shifts the cycle by Phase, around it', () => {
    const lfo = lfoOf({ phase: 0.75, anchor: { time: 0, phase: 0, period: 0.25 } });
    const runner = createLfoRunner(RATE);
    runner.start(0);
    expect(runner.point(0, lfo)).toBeCloseTo(sine(0.75), 5);
    // a route moves it past the end of the cycle
    expect(runner.point(32, lfo, { phase: frac(0.75 + 0.5) })).toBeCloseTo(
      sine(frac(32 / RATE / 0.25 + 0.25)),
      5
    );
  });

  it('a route of Rate at twice the frequency runs its phase twice as fast', () => {
    const lfo = lfoOf({ anchor: { time: 0, phase: 0, period: 0.5 } });
    const runner = createLfoRunner(RATE);
    runner.start(0);
    let level = 0;
    for (let f = 0; f <= 4800; f += 32) level = runner.point(f, lfo, { rate: 4 });
    expect(level).toBeCloseTo(sine(frac((4800 / RATE) * 4)), 5);
  });

  it('switches the mode of a playing note at once: free on the clock, retrig as if from its Delay all along', () => {
    const lfo = lfoOf({ delay: 0.05, anchor: { time: 0, phase: 0, period: 0.25 } });
    const runner = createLfoRunner(RATE);
    runner.start(4800);
    for (let f = 4800; f < 9600; f += 32) runner.point(f, lfo);
    lfo.set(0.2, wire({ mode: FREE, delay: 0.05, anchor: { time: 0, phase: 0, period: 0.25 } }));
    expect(runner.point(9600, lfo)).toBeCloseTo(sine(frac(0.2 / 0.25)), 5);
    lfo.set(0.3, wire({ mode: RETRIG, delay: 0.05, anchor: { time: 0, phase: 0, period: 0.25 } }));
    expect(runner.point(14400, lfo)).toBeCloseTo(sine(frac((0.3 - 0.15) / 0.25)), 5);
  });

  it('starts again: retrig from 0 and its Delay again, the smoothing goes on', () => {
    const lfo = lfoOf({ delay: 0.01, anchor: { time: 0, phase: 0, period: 0.25 } });
    const runner = createLfoRunner(RATE);
    runner.start(0);
    for (let f = 0; f < 6000; f += 32) runner.point(f, lfo);
    runner.retrigger(6000);
    expect(runner.point(5999, lfo)).not.toBe(0);
    expect(runner.point(6000, lfo)).toBe(0);
    expect(runner.point(6000 + 480, lfo)).toBe(0);
    expect(runner.point(6000 + 480 + 1200, lfo)).toBeCloseTo(sine(1200 / RATE / 0.25), 5);
  });

  it('without a note runs on the clock, its Delay and Rise passed', () => {
    const lfo = lfoOf({ delay: 1, rise: 1, anchor: { time: 0, phase: 0.1, period: 0.25 } });
    const runner = createLfoRunner(RATE);
    runner.free(0);
    expect(runner.at(4800, lfo)).toBeCloseTo(sine(frac(0.1 + 0.1 / 0.25)), 5);
  });

  it('without a note a route of Rate runs it faster from its first point on, no point before it (finite)', () => {
    const lfo = lfoOf({ anchor: { time: 0, phase: 0, period: 0.5 } });
    const runner = createLfoRunner(RATE);
    runner.free(0);
    let level = NaN;
    for (let f = 0; f <= 4800; f += 32) level = runner.point(f, lfo, { rate: 4 });
    expect(level).toBeCloseTo(sine(frac((4800 / RATE) * 4)), 5);
  });

  it('steps to a later frame in points of 32 samples at most, a frame before the last one gives its level', () => {
    const lfo = lfoOf({ smooth: 0.01 });
    const stepped = createLfoRunner(RATE);
    stepped.start(0);
    stepped.at(0, lfo);
    const pointed = createLfoRunner(RATE);
    pointed.start(0);
    let level = 0;
    for (let f = 0; f < 1000; f += 32) level = pointed.point(f, lfo);
    level = pointed.point(1000, lfo);
    expect(stepped.at(1000, lfo)).toBe(level);
    expect(stepped.at(900, lfo)).toBe(level);
  });
});

describe('createLfoRunner in env', () => {
  // a saw up of 0.25 s in env (a loopback point at `loopback` of the cycle)
  const envOf = (
    change: Partial<LfoWire> = {},
    table = lfoTable('saw-up', undefined, LFO_TABLE_SIZE, true)
  ) => {
    const lfo = createLfoGlobal();
    lfo.set(
      0,
      { ...wire({ mode: ENV, anchor: { time: 0, phase: 0.3, period: 0.25 }, ...change }), table },
      true
    );
    return lfo;
  };

  it('is one pass of its shape from the note, then its end held', () => {
    const lfo = envOf();
    const runner = createLfoRunner(RATE);
    pointsOf(lfo, 1000, 1000, 1000 + 24000, runner).forEach(([f, level]) => {
      const x = (f - 1000) / RATE / 0.25;
      expect(level).toBeCloseTo(Math.min(x, 1), 5);
    });
    expect(runner.position).toBe(1);
  });

  it('starts at its Phase and ends at the end of the cycle; Delay and Rise before it', () => {
    const lfo = envOf({ phase: 0.5 });
    pointsOf(lfo, 0, 0, 12000).forEach(([f, level]) =>
      expect(level).toBeCloseTo(Math.min(0.5 + f / RATE / 0.25, 1), 5)
    );
    const late = envOf({ delay: 0.1, rise: 0.1 });
    pointsOf(late, 0, 0, 24000).forEach(([f, level]) => {
      const t = f / RATE;
      if (t < 0.1) expect(level).toBe(0);
      else expect(level).toBeCloseTo(Math.min((t - 0.1) / 0.25, 1) * Math.min((t - 0.1) / 0.1, 1), 5);
    });
  });

  it('holds the level its smoothing had at the end of the pass', () => {
    const lfo = envOf({ smooth: 0.01 });
    const levels = pointsOf(lfo, 0, 0, 48000);
    const end = levels.findIndex(([f]) => f / RATE >= 0.25);
    const held = levels[end][1];
    expect(held).toBeLessThan(0.97);
    expect(held).toBeGreaterThan(0.94);
    expect(levels.slice(end).every(([, level]) => level === held)).toBe(true);
  });

  it('plays the part from its loopback point to the end again and again after the pass', () => {
    const lfo = envOf({ loopback: 0.5 });
    pointsOf(lfo, 0, 0, 48000).forEach(([f, level]) => {
      const x = f / RATE / 0.25;
      const loop = frac((x - 1) / 0.5);
      // (at a jump the rounding of the clock decides which side a point is on)
      if (x >= 1 && Math.min(loop, 1 - loop) < 1e-6) return;
      expect(level).toBeCloseTo(x < 1 ? x : 0.5 + loop * 0.5, 4);
    });
    // from the end of the pass a jump down to it every half a cycle: 0.125 s (at the first point past it)
    const jumps = pointsOf(lfo, 0, 0, 48000).filter(
      ([, level], i, all) => i > 0 && level < all[i - 1][1] - 0.25
    );
    expect(jumps).toHaveLength(6);
    jumps.forEach(([f], i) => {
      expect(f / RATE).toBeGreaterThanOrEqual(0.25 + i * 0.125);
      expect(f / RATE).toBeLessThanOrEqual(0.25 + i * 0.125 + LFO_SEGMENT / RATE);
    });
    // a loopback at the end, or none: held
    expect(
      pointsOf(envOf({ loopback: NO_LOOPBACK }), 0, 24000, 24128).every(([, level]) => level === 1)
    ).toBe(true);
  });

  it('starts its pass again at a retrigger', () => {
    const lfo = envOf();
    const runner = createLfoRunner(RATE);
    runner.start(0);
    for (let f = 0; f < 24000; f += 32) runner.point(f, lfo);
    expect(runner.point(24000, lfo)).toBe(1);
    runner.retrigger(24000 + 32);
    expect(runner.point(24000 + 32, lfo)).toBe(0);
    expect(runner.point(24000 + 32 + 6000, lfo)).toBeCloseTo(0.5, 5);
  });

  it('without a note is at its end, or on its loop by the clock', () => {
    const runner = createLfoRunner(RATE);
    runner.free(0);
    expect(runner.at(4800, envOf())).toBe(1);
    const looped = envOf({ loopback: 0.5 });
    // the clock at 0.3 + 0.1 / 0.25 = 0.7 of the cycle: 0.2 past the end, 0.4 of the loop
    const free = createLfoRunner(RATE);
    free.free(0);
    expect(free.at(4800, looped)).toBeCloseTo(0.5 + 0.5 * frac(0.7 / 0.5), 5);
  });

  // the levels of a runner without a note at the points of 8 s (a route on its Rate: `rate`)
  const notelessOf = (lfo: LfoGlobal, rate?: number) => {
    const runner = createLfoRunner(RATE);
    runner.free(0);
    const levels: [number, number][] = [];
    for (let f = 0; f < 8 * RATE; f += LFO_SEGMENT) levels.push([f, runner.point(f, lfo, { rate })]);
    return levels;
  };
  // the share of the loop `share` is at, or null at its jump (the rounding of the clock decides the side there)
  const onLoop = (loopback: number, share: number) =>
    Math.min(share, 1 - share) < 1e-6 ? null : loopback + (1 - loopback) * share;

  it('without a note loops a whole number of times a cycle of the clock: no jump where the clock wraps', () => {
    // one loop of 0.75 a cycle, three of 0.3 (as many as a note plays, the nearest whole number)
    [
      [0.25, 1],
      [0.7, 3],
    ].forEach(([loopback, loops]) => {
      const lfo = envOf({ loopback, anchor: { time: 0, phase: 0, period: 1 } });
      notelessOf(lfo).forEach(([f, level]) => {
        const x = onLoop(loopback, frac(loops * frac(f / RATE)));
        if (x !== null) expect(level).toBeCloseTo(x, 5);
      });
    });
  });

  it('without a note loops on under a macro that slows its Rate', () => {
    // the knob at 1 Hz, the route at 0.25 Hz: the phase it adds falls 0.75 a second (its pass was held at 0 under -2)
    const lfo = envOf({ loopback: 0.5, anchor: { time: 0, phase: 0, period: 1 } });
    const levels = notelessOf(lfo, 0.25);
    levels.forEach(([f, level]) => {
      const t = f / RATE;
      const x = onLoop(0.5, frac(2 * (frac(t) - 0.75 * t)));
      if (x !== null) expect(level).toBeCloseTo(x, 5);
    });
    const late = levels.filter(([f]) => f >= 4 * RATE).map(([, level]) => level);
    expect(Math.max(...late) - Math.min(...late)).toBeGreaterThan(0.4);
  });

  it('a first point after its pass holds its end, smoothed or not', () => {
    // (the chain from a route set after the pass, the marks of a pass shorter than a frame: the smoothing from the
    // left point held the start of the shape)
    const lfo = envOf({ smooth: 0.04 });
    const runner = createLfoRunner(RATE);
    runner.start(0);
    expect(runner.at(24000, lfo)).toBe(1);
    expect(runner.at(36000, lfo)).toBe(1);
  });

  it('a new Phase glides in a line: across 0 its pass goes on', () => {
    // a pass from 0.95, at 20 ms Phase to 0.05: by the shortest arc it went through the end of the pass
    const anchor = { time: 0, phase: 0, period: 1 };
    const lfo = envOf({ phase: 0.95, anchor });
    lfo.set(0.02, wire({ mode: ENV, phase: 0.05, anchor }));
    pointsOf(lfo, 0, 0, 48000).forEach(([f, level]) => {
      const t = f / RATE;
      if (t <= 0.02) expect(level).toBeCloseTo(t + 0.95, 6);
      else if (t >= 0.03) expect(level).toBeCloseTo(Math.min(t + 0.05, 1), 6);
    });
  });

  it('Phase at its top is 0, as the cores take it: the whole pass', () => {
    expect(pointsOf(envOf({ phase: 1 }), 0, 0, 24000)).toEqual(pointsOf(envOf({ phase: 0 }), 0, 0, 24000));
    expect(envOf({ phase: 1 }).phase(0)).toBe(0);
  });

  it('a hidden tab, a first point late: a jump of many cycles lands where its points one by one would be', () => {
    const lfo = envOf({ loopback: 0.25, anchor: { time: 0, phase: 0.3, period: 0.37 } });
    const jumped = createLfoRunner(RATE);
    jumped.start(0);
    jumped.at(96, lfo);
    const stepped = createLfoRunner(RATE);
    stepped.start(0);
    const frame = 7.3 * RATE;
    for (let f = 0; f < frame; f += 32) stepped.point(f, lfo);
    const level = stepped.point(frame, lfo);
    expect(jumped.at(frame, lfo)).toBeCloseTo(level, 5);
    expect(jumped.position).toBeCloseTo(stepped.position, 9);
    const late = createLfoRunner(RATE);
    late.start(0);
    expect(late.at(frame, lfo)).toBeCloseTo(level, 5);
  });
});

describe('createLfoRunner in env, switched, moved and late', () => {
  const ramp = lfoTable('saw-up', undefined, LFO_TABLE_SIZE, true);
  const envOf = (change: Partial<LfoWire> = {}) => {
    const lfo = createLfoGlobal();
    lfo.set(0, { ...wire({ mode: ENV, ...change }), table: ramp }, true);
    return lfo;
  };
  const steppedTo = (lfo: LfoGlobal, frame: number) => {
    const runner = createLfoRunner(RATE);
    runner.start(0);
    for (let f = 0; f < frame; f += LFO_SEGMENT) runner.point(f, lfo);
    return runner.point(frame, lfo);
  };

  it('switched into on a note reads its pass from its Delay: over, its end at once; else on along it', () => {
    // a ramp of 0.2 s, its pass over at 0.2 s; Retrig from 0.5 s, Env again from 0.75 s
    [0, 0.02].forEach((smooth) => {
      const anchor = { time: 0, phase: 0, period: 0.2 };
      const lfo = envOf({ smooth, anchor });
      const runner = createLfoRunner(RATE);
      runner.start(0);
      for (let f = 0; f < 24000; f += LFO_SEGMENT) runner.point(f, lfo);
      lfo.set(0.5, wire({ mode: RETRIG, smooth, anchor }));
      for (let f = 24000; f < 36000; f += LFO_SEGMENT) runner.point(f, lfo);
      expect(runner.point(35968, lfo)).toBeLessThan(0.9);
      lfo.set(0.75, wire({ mode: ENV, smooth, anchor }));
      for (let f = 36000; f < 48000; f += LFO_SEGMENT) expect(runner.point(f, lfo)).toBe(1);
    });
    // Env from 0.3 s of a note in Retrig, a ramp of 1 s: on along its pass to its end
    const young = envOf({ mode: RETRIG, anchor: { time: 0, phase: 0, period: 1 } });
    young.set(0.3, wire({ mode: ENV, anchor: { time: 0, phase: 0, period: 1 } }));
    pointsOf(young, 0, 0, 96000).forEach(([f, level]) => expect(level).toBeCloseTo(Math.min(f / RATE, 1), 5));
  });

  it('a route moves its Phase on the pass within 0..1, past the end the pass over (around the cycle else)', () => {
    expect([movedPhase(AROUND, 1.25), movedPhase(AROUND, -0.25)]).toEqual([0.25, 0.75]);
    expect([
      movedPhase(ON_PASS, 1.25),
      movedPhase(ON_PASS, -0.25),
      movedPhase(ON_PASS, 0.4),
      movedPhase(ON_PASS, NaN),
    ]).toEqual([1, 0, 0.4, 0]);
    // (S&H: as it goes)
    expect([movedPhase(UNWRAPPED, 1.25), movedPhase(UNWRAPPED, -0.25)]).toEqual([1.25, -0.25]);
    const lfo = envOf({ phase: 0.9, anchor: { time: 0, phase: 0, period: 1 } });
    const over = createLfoRunner(RATE);
    over.start(0);
    expect(over.point(0, lfo, { phase: movedPhase(ON_PASS, 1.05) })).toBe(1);
    const short = createLfoRunner(RATE);
    short.start(0);
    expect(short.point(0, lfo, { phase: movedPhase(ON_PASS, 0.95) })).toBeCloseTo(0.95, 6);
    expect(short.point(4800, lfo, { phase: movedPhase(ON_PASS, 0.95) })).toBe(1);
  });

  it('counts the cycles of a gap at the period of each anchor in it', () => {
    // a ramp of 1 s, of 0.1 s from 0.1 s on: at 0.15 s 0.6 of its pass, a first point late too
    const lfo = envOf({ anchor: { time: 0, phase: 0, period: 1 } });
    lfo.set(0.1, wire({ mode: ENV, anchor: { time: 0.1, phase: 0.1, period: 0.1 } }));
    const level = steppedTo(lfo, 0.15 * RATE);
    expect(level).toBeCloseTo(0.6, 6);
    const late = createLfoRunner(RATE);
    late.start(0);
    expect(late.point(0.15 * RATE, lfo)).toBeCloseTo(level, 9);
    // a loop of 0.1 s, of 1 s from 0.25 s on: points at 0.05 and 0.45 s, two cycles of 0.1 s between them
    const looped = envOf({ loopback: 0.25, anchor: { time: 0, phase: 0, period: 0.1 } });
    looped.set(0.25, wire({ mode: ENV, loopback: 0.25, anchor: { time: 0.25, phase: 0.5, period: 1 } }));
    const apart = createLfoRunner(RATE);
    apart.start(0);
    apart.point(0.05 * RATE, looped);
    expect(apart.point(0.45 * RATE, looped)).toBeCloseTo(steppedTo(looped, 0.45 * RATE), 9);
    expect(looped.cycles(0.05, 0.45)).toBeCloseTo(2.2, 12);
  });

  // its level at `frame` worked out at the points of 32 samples from `start` on, as a voice works it out
  const steppedFrom = (lfo: LfoGlobal, start: number, frame: number, mods?: LfoMods) => {
    const runner = createLfoRunner(RATE);
    runner.start(start);
    for (let f = start; f < frame; f += LFO_SEGMENT) runner.point(f, lfo, mods);
    return runner.point(frame, lfo, mods);
  };

  it('freezes its Rise at the end of its pass, however late a point tells it', () => {
    // a ramp of 0.25 s under a Rise of 1 s: over at 0.25 s, a quarter of the way up (a route of Rate at twice the
    // knob: at 0.125 s); the first point late, one after a gap, one that switches it into Env hold the same
    const anchor = { time: 0, phase: 0, period: 0.25 };
    const lfo = envOf({ rise: 1, anchor });
    (
      [
        [undefined, 0.25],
        [8, 0.125],
      ] as const
    ).forEach(([rate, held]) => {
      const mods = { rate };
      const level = steppedFrom(lfo, 0, 0.6 * RATE, mods);
      expect(level).toBeCloseTo(held, 9);
      const late = createLfoRunner(RATE);
      late.start(0);
      expect(late.point(0.6 * RATE, lfo, mods)).toBeCloseTo(level, 9);
      const apart = createLfoRunner(RATE);
      apart.start(0);
      apart.point(0.1 * RATE, lfo, mods);
      expect(apart.point(0.6 * RATE, lfo, mods)).toBeCloseTo(level, 9);
    });
    const switched = envOf({ mode: RETRIG, rise: 1, anchor });
    switched.set(0.5, wire({ mode: ENV, rise: 1, anchor }));
    pointsOf(switched, 0, 24000, 48000).forEach(([, level]) => expect(level).toBeCloseTo(0.25, 7));
  });

  it('counts a gap of whole periods as its points one by one do, the anchor of the clock anywhere', () => {
    const start = 1000;
    [0.37, 0.29, 0.123, 0.7, 1.1].forEach((period) =>
      [0.31, 0.77, 0.05].forEach((phase) => {
        const lfo = envOf({ loopback: 0.25, anchor: { time: 0.0123, phase, period } });
        for (let k = 1; k <= 8; k++) {
          const frame = start + k * period * RATE;
          const late = createLfoRunner(RATE);
          late.start(start);
          expect(late.point(frame, lfo)).toBeCloseTo(steppedFrom(lfo, start, frame), 6);
          const apart = createLfoRunner(RATE);
          apart.start(start);
          apart.point(start + 0.5 * period * RATE, lfo);
          const later = start + (k + 0.5) * period * RATE;
          expect(apart.point(later, lfo)).toBeCloseTo(steppedFrom(lfo, start, later), 6);
        }
      })
    );
  });

  it('a loopback set in its hold loops from the end of the pass on, as if it had looped all along', () => {
    // a ramp of 0.1 s, over at 0.1 s, then held; a loopback from 0.5 s on (a loop that doesn't divide the cycle), a
    // route of Rate or none: stepped all along, its first point at 0.62 s (the chain from a route set late) or looped
    // from the start, the same
    const anchor = { time: 0, phase: 0, period: 0.1 };
    [0.25, 0.7].forEach((loopback) =>
      [undefined, 14].forEach((rate) => {
        const mods = { rate };
        const lfo = envOf({ anchor });
        lfo.set(0.5, wire({ mode: ENV, loopback, anchor }));
        const always = envOf({ loopback, anchor });
        const stepped = createLfoRunner(RATE);
        stepped.start(0);
        const allAlong = createLfoRunner(RATE);
        allAlong.start(0);
        const late = createLfoRunner(RATE);
        late.start(0);
        for (let f = 0; f < RATE; f += LFO_SEGMENT) {
          const level = stepped.point(f, lfo, mods);
          const looping = allAlong.point(f, always, mods);
          if (f < 0.62 * RATE) continue;
          const first = late.point(f, lfo, mods);
          // (at a jump of the loop the rounding of the clock decides which side a point is on)
          const near = (x: number) => Math.min(x - loopback, 1 - x) < 1e-3;
          if (near(level) || near(first)) continue;
          expect(first).toBeCloseTo(level, 6);
          expect(looping).toBeCloseTo(level, 6);
        }
      })
    );
  });

  it('a loopback taken away on its loop holds the end at once, smoothed or not, as a runner from its Delay does', () => {
    // a ramp of 1 s looped from 0.5, its loopback taken away at 2.3 s: the end (1), not the level of the loop there
    const anchor = { time: 0, phase: 0, period: 1 };
    [0, 0.01].forEach((smooth) => {
      const lfo = envOf({ loopback: 0.5, smooth, anchor });
      lfo.set(2.3, wire({ mode: ENV, smooth, anchor }));
      pointsOf(lfo, 0, 0, 4 * RATE).forEach(([f, level]) => {
        if (f >= 2.3 * RATE) expect(level).toBe(1);
      });
      const late = createLfoRunner(RATE);
      late.start(0);
      expect(late.point(2.5 * RATE, lfo)).toBe(1);
    });
  });
});

describe('lateState', () => {
  const wire: LfoWire = {
    mode: RETRIG,
    delay: 0,
    rise: 0,
    smooth: 0,
    phase: 0.5,
    anchor: { time: 1, phase: 0, period: 2 },
  };

  it('takes a state that comes after its time from now on, its anchors as they are', () => {
    expect(lateState({ at: 1, lfos: [wire] }, 1.03)).toEqual({ at: 1.03, lfos: [wire] });
    const early = { at: 1, lfos: [wire] };
    expect(lateState(early, 0.99)).toBe(early);
    const instant = { at: 0, instantly: true, lfos: [wire] };
    expect(lateState(instant, 1)).toBe(instant);
  });
});
