import {
  bytesText,
  bytesView,
  id3Frames,
  id3Text,
  id3TextFrame,
  nulText,
  riffChunks,
} from '../../../../test-utils/wav-chunks';
import { parseWav } from '../../services/wav';
import { coverPng } from '../../services/wav-cover';
import { wavetableOf } from '../../services/wavetable';
import {
  createHarmonics,
  FRAME_SIZE,
  frameOf,
  fullFrame,
  fullTable,
  harmonicsOf,
  NORMALIZE_PEAK,
  peakOf,
} from './frame';
import {
  amountFrame,
  clearAbove,
  energyAboveDb,
  lowPassKeeps,
  normalizeTogether,
  processFrame,
  random,
  shapeFrame,
  smoothCorner,
  spectrumFrame,
} from './frame-ops';
import {
  copyFrames,
  deleteFrames,
  dropPlace,
  fillFrames,
  moveFrames,
  resizeTable,
  reverseFrames,
  stays,
} from './table-ops';
import {
  addPoint,
  bendAt,
  bendSegment,
  CurvePoint,
  fitAround,
  fitBend,
  hitCurve,
  movePoint,
  pointsAlong,
  removePoint,
  renderCurve,
  renderSegments,
  SEED_ERROR,
  SEED_POINTS,
  seedOf,
  seedPoints,
} from './curve';
import { fillColumns, lineInto, smoothAt, symmetrize } from './strokes';
import { axisLabels, barColumns, harmonicAxis, harmonicsAt } from './harmonic-axis';
import { MORPH_MARK, tableFileName, tableTagChunks, tableTitle, tableWav } from './table-wav';

// a frame of FRAME_SIZE of the harmonics given ({ k: [level, phase] })
const frameWith = (harmonics: Record<number, [number, number?]>, dc = 0) => {
  const h = createHarmonics();
  h.amp[0] = dc;
  for (const [k, [level, phase = 0]] of Object.entries(harmonics)) {
    h.amp[Number(k)] = level;
    h.phase[Number(k)] = phase;
  }
  return frameOf(h);
};
const levelsOf = (frame: ArrayLike<number>) => harmonicsOf(frame, createHarmonics());
const near = (a: ArrayLike<number>, b: ArrayLike<number>, digits = 5) => {
  expect(a.length).toBe(b.length);
  for (let n = 0; n < a.length; n++) expect(a[n]).toBeCloseTo(b[n], digits);
};

describe('frames', () => {
  it('brings a frame of another length to FRAME_SIZE with its harmonics, one of that size as it is', () => {
    const full = fullFrame([0, 1, 0, -1]);
    expect(full).toHaveLength(FRAME_SIZE);
    near(full, frameWith({ 1: [1] }));
    const same = new Float32Array(FRAME_SIZE);
    expect(fullFrame(same)).toBe(same);
    const table = [same, same];
    expect(fullTable(table)).toBe(table);
    // a longer one: the harmonics the oscillator plays, up to 1023, its DC; none from 1024 on
    const long = createHarmonics(4096);
    long.amp[0] = 0.1;
    long.amp[1] = 0.5;
    long.amp[1023] = 0.2;
    long.phase[1023] = 1;
    long.amp[1024] = 0.3;
    long.amp[1500] = 0.4;
    const h = levelsOf(fullFrame(frameOf(long, Infinity, new Float32Array(4096))));
    expect(h.amp[0]).toBeCloseTo(0.1, 5);
    expect(h.amp[1]).toBeCloseTo(0.5, 5);
    expect(h.amp[1023]).toBeCloseTo(0.2, 5);
    expect(h.phase[1023]).toBeCloseTo(1, 4);
    expect(Math.abs(h.amp[1024])).toBeLessThan(1e-6);
  });
});

describe('Process', () => {
  const saw = shapeFrame('saw');

  it('normalizes to −0.1 dB, each frame or together', () => {
    expect(peakOf(processFrame('normalize', frameWith({ 1: [0.3] })))).toBeCloseTo(NORMALIZE_PEAK, 5);
    const [a, b] = normalizeTogether([frameWith({ 1: [0.5] }), frameWith({ 1: [0.25] })]);
    expect(peakOf(a)).toBeCloseTo(NORMALIZE_PEAK, 5);
    expect(peakOf(b)).toBeCloseTo(NORMALIZE_PEAK / 2, 5);
  });

  it('removes DC, inverts, reverses, shifts a quarter cycle', () => {
    const frame = frameWith({ 1: [0.5] }, 0.2);
    expect(levelsOf(processFrame('dc', frame)).amp[0]).toBeCloseTo(0, 6);
    expect(processFrame('invert', frame)[10]).toBeCloseTo(-frame[10], 6);
    expect(processFrame('reverse', frame)[0]).toBe(frame[FRAME_SIZE - 1]);
    // a sine a quarter cycle on: a cosine
    expect(levelsOf(processFrame('shift', frameWith({ 1: [1] }))).phase[1]).toBeCloseTo(Math.PI / 2, 4);
  });

  it('keeps the odd or the even harmonics, takes the fundamental out', () => {
    const frame = frameWith({ 1: [1], 2: [0.5], 3: [0.3] });
    const odd = levelsOf(processFrame('odd', frame));
    expect(odd.amp[1]).toBeCloseTo(1, 5);
    expect(odd.amp[2]).toBeCloseTo(0, 5);
    expect(odd.amp[3]).toBeCloseTo(0.3, 5);
    const even = levelsOf(processFrame('even', frame));
    expect(even.amp[1]).toBeCloseTo(0, 5);
    expect(even.amp[2]).toBeCloseTo(0.5, 5);
    const fund = levelsOf(processFrame('fund', frame));
    expect(fund.amp[1]).toBeCloseTo(0, 5);
    expect(fund.amp[3]).toBeCloseTo(0.3, 5);
  });

  it('seals the loop: the jump at its end spread over the cycle, its DC as it was', () => {
    // a sine over DC, a ramp up to 0.4 on it: a jump of −0.4 at the end
    const jumped = Float32Array.from(frameWith({ 1: [0.5] }, 0.1), (v, n) => v + (0.4 * n) / FRAME_SIZE);
    const sealed = processFrame('seal', jumped);
    expect(levelsOf(sealed).amp[0]).toBeCloseTo(levelsOf(jumped).amp[0], 6);
    const step = jumped[0] - jumped[FRAME_SIZE - 1];
    expect(sealed[0] - sealed[FRAME_SIZE - 1]).toBeCloseTo(step / FRAME_SIZE, 6);
    // the harmonics of the jump gone
    expect(levelsOf(sealed).amp[10]).toBeLessThan(levelsOf(jumped).amp[10] / 100);
    // a saw is its jump: sealed, nearly silent
    expect(peakOf(processFrame('seal', saw))).toBeLessThan(0.01);
  });

  it('zeroes and spreads the phases at the same peak, one seed the phases of every frame', () => {
    const frame = frameWith({ 1: [0.6, 1], 5: [0.3, 2] });
    const zero = processFrame('zero', frame);
    expect(levelsOf(zero).phase[5]).toBeCloseTo(0, 4);
    expect(peakOf(zero)).toBeCloseTo(peakOf(frame), 5);
    const spread = processFrame('random', frame, 40);
    expect(peakOf(spread)).toBeCloseTo(peakOf(frame), 5);
    // another frame by the same seed: the same phase a harmonic (a morph between them cancels none)
    const other = levelsOf(processFrame('random', frameWith({ 1: [0.2, -1], 3: [0.5], 5: [0.1] }), 40));
    const levels = levelsOf(spread);
    expect(other.phase[1]).toBeCloseTo(levels.phase[1], 4);
    expect(other.phase[5]).toBeCloseTo(levels.phase[5], 4);
    // another seed: other phases
    expect(Math.abs(levelsOf(processFrame('random', frame, 41)).phase[5] - levels.phase[5])).toBeGreaterThan(
      0.01
    );
  });

  it('folds, drives, smooths, low passes and tilts by an amount', () => {
    const sine = frameWith({ 1: [0.9] });
    expect(levelsOf(amountFrame('fold', sine, 100)).amp[3]).toBeGreaterThan(0.05);
    near(amountFrame('fold', sine, 0), sine, 6);
    expect(levelsOf(amountFrame('drive', sine, 100)).amp[3]).toBeGreaterThan(0.1);
    // Smooth: −3 dB at its corner, 12 dB an octave over it, the phases and DC as they were; at 0 nothing
    expect(smoothCorner(0)).toBe(1024);
    expect(smoothCorner(100)).toBe(2);
    near(amountFrame('smooth', saw, 0), saw, 6);
    const corner = smoothCorner(60);
    const smooth = levelsOf(amountFrame('smooth', saw, 60));
    const levels = levelsOf(saw);
    expect(smooth.amp[corner] / levels.amp[corner]).toBeCloseTo(Math.SQRT1_2, 4);
    expect(20 * Math.log10(smooth.amp[2 * corner] / levels.amp[2 * corner])).toBeCloseTo(-12.3, 1);
    expect(smooth.phase[7]).toBeCloseTo(levels.phase[7], 5);
    expect(smooth.amp[0]).toBeCloseTo(levels.amp[0], 6);
    expect(lowPassKeeps(0)).toBe(1023);
    expect(lowPassKeeps(100)).toBe(1);
    const lp = levelsOf(amountFrame('lowpass', saw, 50));
    expect(lp.amp[lowPassKeeps(50) + 1]).toBeCloseTo(0, 6);
    expect(lp.amp[2]).toBeGreaterThan(0.1);
    const tilt = amountFrame('tilt', frameWith({ 1: [0.5], 2: [0.5] }), -6.0206);
    const t = levelsOf(tilt);
    expect(t.amp[2] / t.amp[1]).toBeCloseTo(0.5, 3);
    expect(peakOf(tilt)).toBeCloseTo(peakOf(frameWith({ 1: [0.5], 2: [0.5] })), 5);
  });

  it('clears the harmonics above a range and tells their energy', () => {
    const frame = frameWith({ 1: [1], 100: [0.1] });
    expect(energyAboveDb(levelsOf(frame).amp, 1023, 64)).toBeCloseTo(10 * Math.log10(0.01 / 1.01), 3);
    const cleared = levelsOf(clearAbove(frame, 64));
    expect(cleared.amp[100]).toBeCloseTo(0, 6);
    expect(cleared.amp[1]).toBeCloseTo(1, 5);
    expect(energyAboveDb(cleared.amp, 1023, 64)).toBeLessThan(-100);
  });

  it('makes the quick spectra and the shapes at the level of a shape', () => {
    const square = levelsOf(spectrumFrame('odd'));
    expect(square.amp[2]).toBeCloseTo(0, 6);
    expect(square.amp[3] / square.amp[1]).toBeCloseTo(1 / 3, 4);
    const tri = levelsOf(spectrumFrame('tri'));
    expect(tri.amp[3] / tri.amp[1]).toBeCloseTo(1 / 9, 4);
    expect(peakOf(shapeFrame('square'))).toBeCloseTo(0.95, 5);
  });
});

describe('the frames of a table', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((_, i) => frameWith({ [i + 1]: [0.5] }));

  it('copies a block after its last frame, the copies selected (the same arrays)', () => {
    const edit = copyFrames([a, b, c], [0, 1], 2, 1);
    expect(edit?.frames).toEqual([a, b, a, b, c]);
    expect(edit?.frames[2]).toBe(a);
    expect(edit?.selected).toEqual([2, 3]);
    expect(edit?.current).toBe(3);
    expect(copyFrames(new Array(256).fill(a), [0], 1, 0)).toBeNull();
  });

  it('moves a block into a gap in its order, and a block dropped next to itself stays', () => {
    const edit = moveFrames([a, b, c, d], [0, 1], 4, 0);
    expect(edit.frames).toEqual([c, d, a, b]);
    expect(edit.selected).toEqual([2, 3]);
    expect(edit.current).toBe(2);
    expect(moveFrames([a, b, c, d], [1, 3], 0, 3).frames).toEqual([b, d, a, c]);
    expect(stays([1, 2], 1)).toBe(true);
    expect(stays([1, 2], 3)).toBe(true);
    expect(stays([1, 3], 2)).toBe(false);
    expect(dropPlace([0, 1], 4, false)).toBe(2);
    expect(dropPlace([0, 1], 4, true)).toBe(4);
  });

  it('deletes all but one, and reverses the order of the selected', () => {
    expect(deleteFrames([a, b, c], [0, 2])?.frames).toEqual([b]);
    expect(deleteFrames([a, b], [0, 1])).toBeNull();
    const reversed = reverseFrames([a, b, c, d], [0, 2, 3], 0);
    expect(reversed.frames).toEqual([d, b, c, a]);
    expect(reversed.current).toBe(3);
  });

  it('resizes: the ends kept, a frame between two their spectral blend, the current one at its place', () => {
    const edit = resizeTable([a, b], 3, 1);
    expect(edit.frames[0]).toBe(a);
    expect(edit.frames[2]).toBe(b);
    const middle = levelsOf(edit.frames[1]);
    expect(middle.amp[1]).toBeCloseTo(0.25, 5);
    expect(middle.amp[2]).toBeCloseTo(0.25, 5);
    expect(edit.current).toBe(2);
    expect(resizeTable([a, b, c, d], 1, 2).frames).toEqual([a]);
  });

  it('blends the phases by the shortest arc', () => {
    const from = frameWith({ 1: [1, 3] });
    const to = frameWith({ 1: [1, -3] });
    const middle = levelsOf(resizeTable([from, to], 3, 0).frames[1]);
    // from 3 to -3 the short way is across π
    expect(Math.abs(middle.phase[1])).toBeCloseTo(Math.PI, 4);
  });

  it('fills between the frame and the next at the levels between them, or with copies of it; the run selected', () => {
    const spectral = fillFrames([a, b], 0, 3, 'spectral');
    expect(spectral?.frames).toHaveLength(5);
    expect(spectral?.frames[0]).toBe(a);
    expect(spectral?.frames[4]).toBe(b);
    expect(spectral?.selected).toEqual([0, 1, 2, 3, 4]);
    expect(spectral?.fitted).toBe(false);
    // the levels of the harmonics in a line, the frames as they come (both ends at 0.5: halfway 0.25 each)
    const levels = (spectral?.frames ?? []).map(levelsOf);
    [1, 2, 3].forEach((i) => {
      expect(levels[i].amp[1]).toBeCloseTo(0.5 * (1 - i / 4), 5);
      expect(levels[i].amp[2]).toBeCloseTo(0.5 * (i / 4), 5);
    });
    const cross = fillFrames([a, b], 0, 1, 'cross');
    near(
      cross?.frames[1] ?? [],
      Float32Array.from(a, (v, n) => (v + b[n]) / 2),
      5
    );
    const copies = fillFrames([a, b], 1, 2, 'copies');
    expect(copies?.frames).toEqual([a, b, b, b]);
    copies?.frames.slice(2).forEach((copy) => expect(copy).toBe(b));
    expect(copies?.selected).toEqual([1, 2, 3]);
    expect(fillFrames([a, b], 1, 2, 'spectral')).toBeNull();
  });

  it('brings a blend Fill took over 0 dB back to −0.1 dB, the others as they are', () => {
    // a phase of harmonic 3 between those of the ends puts the peak of the blend over both
    const from = frameWith({ 1: [0.52], 3: [0.52, 1.6] });
    const to = frameWith({ 1: [0.52], 3: [0.52, 4.7] });
    expect(Math.max(peakOf(from), peakOf(to))).toBeLessThan(1);
    const edit = fillFrames([from, to], 0, 3, 'spectral');
    expect(edit?.fitted).toBe(true);
    expect(peakOf(edit?.frames[2] ?? [])).toBeCloseTo(NORMALIZE_PEAK, 5);
    expect(edit?.frames[0]).toBe(from);
    expect(edit?.frames[4]).toBe(to);
  });
});

describe('the tools', () => {
  it('draws a line between two samples, steps of the grid, smooths around a point', () => {
    const frame = new Float32Array(16);
    lineInto(frame, 8, 1, 4, 0);
    expect(Array.from(frame.subarray(4, 9))).toEqual([0, 0.25, 0.5, 0.75, 1]);
    fillColumns(frame, 0, 1, 4, -0.5);
    expect(Array.from(frame.subarray(0, 8))).toEqual(new Array(8).fill(-0.5));
    const spike = new Float32Array(64);
    spike[32] = 1;
    smoothAt(spike, 32, 6);
    expect(spike[32]).toBeLessThan(1);
    expect(spike[31]).toBeGreaterThan(0);
  });

  it('smooths as passes over a copy of the whole frame would, across the seam too', () => {
    // the passes of Smooth over a copy of the whole frame each
    const reference = (frame: Float32Array, centre: number, radius: number) => {
      const size = frame.length;
      const before = new Float32Array(size);
      const at = (n: number) => before[((n % size) + size) % size];
      for (let pass = 0; pass < 2; pass++) {
        before.set(frame);
        for (let d = -radius; d <= radius; d++) {
          const n = (((Math.round(centre) + d) % size) + size) % size;
          const mean = (at(n - 2) + at(n - 1) + at(n) + at(n + 1) + at(n + 2)) / 5;
          frame[n] = before[n] + 0.7 * 0.5 * (1 + Math.cos((Math.PI * d) / radius)) * (mean - before[n]);
        }
      }
    };
    const next = random(3);
    const noise = Float32Array.from({ length: FRAME_SIZE }, () => next() * 2 - 1);
    for (const [centre, radius] of [
      [1000, 102],
      [3, 40],
      [2040, 409],
    ]) {
      const a = noise.slice();
      const b = noise.slice();
      smoothAt(a, centre, radius);
      reference(b, centre, radius);
      expect(Array.from(a)).toEqual(Array.from(b));
    }
  });

  it('makes the other half: ½ wave with odd harmonics only, Mirror the half reversed', () => {
    const frame = Float32Array.from(frameWith({ 1: [0.5], 2: [0.4] }));
    symmetrize(frame, 0.2, 'half');
    expect(levelsOf(frame).amp[2]).toBeCloseTo(0, 5);
    const mirror = Float32Array.from(frameWith({ 1: [0.5], 2: [0.4, 1] }));
    symmetrize(mirror, 0.2, 'mirror');
    expect(mirror[FRAME_SIZE - 10]).toBeCloseTo(-mirror[10], 6);
  });

  // how far the curve of the points is from a frame at most
  const furthestFrom = (points: readonly CurvePoint[], frame: ArrayLike<number>) => {
    const out = renderCurve(points, new Float32Array(frame.length));
    return Math.max(...Array.from(out, (v, n) => Math.abs(v - frame[n])));
  };
  const xs = (points: readonly CurvePoint[]) => points.map(({ x }) => x * FRAME_SIZE);

  it('seeds the points of a wave as close to it as a pixel, their bends fitted, a point either side of a jump', () => {
    // a sine: 13 points, the extremes and the crossings among them, its halves alike
    const sine = frameWith({ 1: [1] });
    const points = seedPoints(sine);
    expect(xs(points)).toEqual([0, 256, 384, 512, 640, 768, 1024, 1280, 1408, 1536, 1664, 1792, 2048]);
    expect(points[12].y).toBe(points[0].y);
    expect(furthestFrom(points, sine)).toBeLessThan(SEED_ERROR);
    expect(points[7].c).toBeCloseTo(points[1].c, 9);
    // a saw and a square: their lines, a point either side of each jump (the seam too)
    const saw = Float32Array.from({ length: FRAME_SIZE }, (_, n) => (n < 1024 ? n / 1024 : n / 1024 - 2));
    expect(xs(seedPoints(saw))).toEqual([0, 1023, 1024, 2048]);
    expect(furthestFrom(seedPoints(saw), saw)).toBeLessThan(1e-6);
    const square = Float32Array.from({ length: FRAME_SIZE }, (_, n) => (n < 1024 ? 0.95 : -0.95));
    expect(xs(seedPoints(square))).toEqual([0, 1023, 1024, 2047, 2048]);
    expect(furthestFrom(seedPoints(square), square)).toBe(0);
    // a wave of many harmonics: as many points as it may have
    const bright = frameWith(
      Object.fromEntries(Array.from({ length: 30 }, (_, k) => [k + 1, [0.4 / (k + 1), k]]))
    );
    expect(seedPoints(bright)).toHaveLength(SEED_POINTS);
  });

  it('keeps the seeds of a frame while its samples are those they came from', () => {
    const frame = Float32Array.from(frameWith({ 1: [1] }));
    const points = seedOf(frame);
    expect(seedOf(frame)).toBe(points);
    frame.set(frameWith({ 3: [0.5] }));
    expect(seedOf(frame)).not.toBe(points);
    expect(seedOf(frame)).toEqual(seedPoints(frame));
  });

  it('renders the points over the cycle, the segments asked alone, the others as they are', () => {
    const line = [
      { x: 0, y: 0, c: 0 },
      { x: 0.5, y: 1, c: 0 },
      { x: 1, y: 0, c: 0 },
    ];
    // (sample n at n / size: the end is the first sample again)
    expect(Array.from(renderCurve(line, new Float32Array(4)))).toEqual([0, 0.5, 1, 0.5]);
    const out = Float32Array.from([9, 9, 9, 9]);
    renderSegments(line, out, 1);
    expect(Array.from(out)).toEqual([9, 9, 1, 0.5]);
  });

  it('fits a bend to a wave; a point added splits it as it is, a point taken away leaves the wave fitted', () => {
    const bent = [
      { x: 0, y: -1, c: 3 },
      { x: 1, y: 1, c: 0 },
    ];
    const wave = renderCurve(bent, new Float32Array(FRAME_SIZE));
    expect(fitBend(wave, { ...bent[0], c: 0 }, bent[1])).toBeCloseTo(3, 2);
    // (a flat segment has no bend)
    expect(fitBend(wave, { x: 0, y: 0.5, c: 0 }, { x: 1, y: 0.5, c: 0 })).toBe(0);
    const points = bent.map((p) => ({ ...p }));
    const at = addPoint(points, 0.5, 0.9);
    fitAround(points, at, wave);
    expect(points[at].y).toBe(0.9);
    movePoint(points, at, 0.5, wave[1024]);
    expect(furthestFrom(points, wave)).toBeLessThan(1e-3);
    expect(removePoint(points, at, wave)).toBe(true);
    expect(points[0].c).toBeCloseTo(3, 2);
  });

  it('adds, moves, bends and removes a point; the ends move together', () => {
    const points = seedPoints(frameWith({ 1: [1] }));
    const last = points.length - 1;
    movePoint(points, 0, 0, 0.5);
    expect(points[last].y).toBe(0.5);
    const at = addPoint(points, 0.3, 0.2);
    expect(points[at]).toEqual({ x: 0.3, y: 0.2, c: 0 });
    // (none on a point, nor a sample from one)
    expect(addPoint(points, 0.3, 0)).toBe(-1);
    expect(addPoint(points, 0.3 + 0.5 / FRAME_SIZE, 0)).toBe(-1);
    bendSegment(points, at, points[at].y + (points[at + 1].y - points[at].y) * 0.2);
    expect(bendAt(points[at].c, 0.5)).toBeCloseTo(0.2, 6);
    expect(removePoint(points, at)).toBe(true);
    expect(removePoint(points, 0)).toBe(false);
    expect(removePoint(points, points.length - 1)).toBe(false);
  });

  it('takes the points a pointer passes over, the last first, never the ends', () => {
    const points = [0, 0.25, 0.5, 0.75, 1].map((x) => ({ x, y: 0, c: 0 }));
    // 1000 × 220: y 0 at 110; a sweep from x 200 to 600 just over the line, another past the ends
    expect(pointsAlong(points, 200, 105, 600, 105, 1000, 220)).toEqual([2, 1]);
    expect(pointsAlong(points, -50, 110, 1050, 110, 1000, 220)).toEqual([3, 2, 1]);
    // (a press that doesn't move: what is under it)
    expect(pointsAlong(points, 748, 112, 748, 112, 1000, 220)).toEqual([3]);
    expect(pointsAlong(points, 600, 112, 600, 112, 1000, 220)).toEqual([]);
  });

  it('hits a point and a ring where the chart draws them, its margin kept', () => {
    const points = [
      { x: 0, y: 0.9, c: 0 },
      { x: 0.5, y: 0.9, c: 0 },
      { x: 1, y: 0.9, c: 0 },
    ];
    // 1000 × 220 with 10 px over the top and under the bottom: y 0.9 drawn at 110 - 100 · 0.9 = 20; a press 3 px
    // under the point, 5 px under the ring of the first segment (without the margin both 9 px further: none)
    expect(hitCurve(points, 500, 23, 1000, 220, 10)).toEqual({ kind: 'point', index: 1 });
    expect(hitCurve(points, 250, 25, 1000, 220, 10)).toEqual({ kind: 'ring', index: 0 });
    expect(hitCurve(points, 500, 23, 1000, 220)).toBeNull();
    // a chart without one: (1 - y) / 2 of its height
    expect(hitCurve(points, 500, 11, 1000, 220)).toEqual({ kind: 'point', index: 1 });
  });
});

describe('the axis of the harmonics', () => {
  it('lays 1–64 in a line and All an octave as wide as the next, the loudest of a column drawn', () => {
    const line = harmonicAxis(64, 1023, 640);
    expect(line.at(5)).toBe(1);
    expect(line.at(635)).toBe(64);
    const all = harmonicAxis('all', 1023, 1000);
    expect(all.x0(4) - all.x0(2)).toBeCloseTo(all.x0(2) - all.x0(1), 6);
    expect(axisLabels('all', all)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1023]);
    const [first, last] = harmonicsAt(all, 999);
    expect(last).toBe(1023);
    expect(first).toBeLessThan(1023);
    const levels = barColumns(all, (k) => (k === 1000 ? 1 : 0.1), new Float32Array(1000));
    expect(Math.max(...levels.subarray(990))).toBe(1);
  });
});

describe('Export .wav', () => {
  it('writes a mono float table the synth opens again, with its morph mark', () => {
    const frames = [frameWith({ 1: [0.5] }), [0, 1, 0, -1]];
    const wav = parseWav(tableWav(frames, true).buffer as ArrayBuffer);
    expect(wav.mark?.morph).toBe(true);
    const table = wavetableOf(wav);
    expect(table.morph).toBe(true);
    expect(table.frames).toHaveLength(2);
    near(table.frames[0], frames[0], 6);
    near(table.frames[1], fullFrame(frames[1]), 6);
    expect(MORPH_MARK.startsWith('<!>2048 1')).toBe(true);
  });

  it('writes no mark without a morph', () => {
    const wav = parseWav(tableWav([frameWith({ 1: [0.5] })], false).buffer as ArrayBuffer);
    expect(wav.mark).toBeUndefined();
    expect(wavetableOf(wav).frames).toHaveLength(1);
  });

  const DATE = new Date(2026, 11, 11, 9, 30, 5);
  const SYNTH_URL = 'https://chisper.qvantor.org/';
  const COMMENT = `Made with Chisper: ${SYNTH_URL}`;
  const tagsOf = (title: string, frames = 2) =>
    tableTagChunks({ title, frames, synthUrl: SYNTH_URL, date: DATE });
  const byId = (title: string, frames?: number) =>
    new Map(tagsOf(title, frames).map(({ id, body }) => [id, body]));

  it('puts the tags after the mark, before the data, and the synth reads the table back', () => {
    const frames = [frameWith({ 1: [0.5] }), [0, 1, 0, -1]];
    const bytes = tableWav(frames, true, tagsOf('Пила edited'));
    expect(riffChunks(bytes).map(({ id }) => id)).toEqual([
      'fmt ',
      'fact',
      'clm ',
      'bext',
      'LIST',
      'id3 ',
      'data',
    ]);
    expect(bytesView(bytes).getUint32(4, true)).toBe(bytes.length - 8);
    const wav = parseWav(bytes.buffer as ArrayBuffer);
    expect(wav.mark?.morph).toBe(true);
    const table = wavetableOf(wav);
    expect(table.morph).toBe(true);
    expect(table.frames).toHaveLength(2);
    near(table.frames[0], frames[0], 6);
    near(table.frames[1], fullFrame(frames[1]), 6);
  });

  it('tags a table as a clip, without its tempo, its loop and a link of a preset', () => {
    expect([...byId('Saw').keys()]).toEqual(['bext', 'LIST', 'id3 ']);
    const bext = byId('Café edited', 64).get('bext') as Uint8Array;
    expect(nulText(bext, 0, 256)).toBe(`Cafe edited, a wavetable of 64 frames. ${COMMENT}`);
    expect(bytesText(bext, 256, 7)).toBe('Chisper');
    expect(bytesText(bext, 320, 18)).toBe('2026-12-1109:30:05');
    expect(nulText(byId('Sine', 1).get('bext') as Uint8Array, 0, 256)).toBe(
      `Sine, a wavetable of 1 frame. ${COMMENT}`
    );
    const info = riffChunks(byId('Café edited').get('LIST') as Uint8Array, 4);
    expect(Object.fromEntries(info.map(({ id, body }) => [id, nulText(body)]))).toEqual({
      INAM: 'Cafe edited',
      IART: 'Chisper',
      ICMT: COMMENT,
      ISFT: 'Chisper',
      ICRD: '2026-12-11',
    });
    const frames = id3Frames(byId('Пила edited').get('id3 ') as Uint8Array);
    expect([...frames.keys()]).toEqual(['TIT2', 'TPE1', 'TSSE', 'TYER', 'COMM', 'APIC']);
    expect(id3TextFrame(frames.get('TIT2'))).toBe('Пила edited');
    expect(id3TextFrame(frames.get('TPE1'))).toBe('Chisper');
    expect(id3TextFrame(frames.get('TSSE'))).toBe('Chisper');
    expect(id3TextFrame(frames.get('TYER'))).toBe('2026');
    const comm = frames.get('COMM') as Uint8Array;
    expect(id3Text(comm[0], comm.subarray(5))).toBe(COMMENT);
    const apic = frames.get('APIC') as Uint8Array;
    expect(bytesText(apic, 1, 9)).toBe('image/png');
    expect(apic[11]).toBe(3);
    expect(apic.subarray(13)).toEqual(coverPng());
  });

  it('names the file after the table, edited where it was changed', () => {
    expect(tableFileName('Saw', false)).toBe('Saw.wav');
    expect(tableFileName('Saw.wav', true)).toBe('Saw edited.wav');
    expect(tableTitle('Pad', true)).toBe('Pad edited');
    expect(tableTitle(' ', false)).toBe('Wavetable');
  });
});
