import { LfoStep, NO_STEP, stepValue } from '../common/lfo/lfo-curve';
import {
  createStepHistory,
  EXAMPLE_LEVELS,
  GLIDE_POINTS,
  HISTORY_POINTS,
  HISTORY_STEPS,
  historySteps,
  MIN_STEPS,
  StepHistory,
} from './step-history';

const [A, B] = [0x1234567, 0x7654321];

// step k of a stream as a runner gives it (no glide unless `share`)
const step = (stream: number, k: number, share = 0): LfoStep => ({
  from: stepValue(stream, k - 1),
  to: stepValue(stream, k),
  share,
  k,
  stream,
});

// the points of the line of the history (x to 1e-9: sums of the cycles played; -0 as 0)
const line = (history: StepHistory, share?: number, steps?: number) => {
  const [xs, ys] = [new Float64Array(HISTORY_POINTS), new Float64Array(HISTORY_POINTS)];
  const count = history.line(xs, ys, share, steps);
  return Array.from({ length: count }, (_, i) => [+xs[i].toFixed(9) || 0, ys[i]]);
};

describe('createStepHistory', () => {
  it('goes on from a step into the next one, the one that plays ending at 0', () => {
    const history = createStepHistory();
    expect(history.empty).toBe(true);
    history.take(step(A, 0), 0.2);
    history.take(step(A, 0), 0.6);
    history.take(step(A, 1), 0.3);
    expect(history.empty).toBe(false);
    // the first step from where it was first told (0.2) to its end, the next from its start
    expect(line(history)).toEqual([
      [-1.1, stepValue(A, 0)],
      [-0.3, stepValue(A, 0)],
      [-0.3, stepValue(A, 1)],
      [0, stepValue(A, 1)],
    ]);
  });

  it('puts the steps a frame skipped whole between them, their levels of the stream', () => {
    const history = createStepHistory();
    history.take(step(A, 3), 0.5);
    history.take(step(A, 6), 0.25);
    expect(line(history)).toEqual([
      [-2.75, stepValue(A, 3)],
      [-2.25, stepValue(A, 3)],
      [-2.25, stepValue(A, 4)],
      [-1.25, stepValue(A, 4)],
      [-1.25, stepValue(A, 5)],
      [-0.25, stepValue(A, 5)],
      [-0.25, stepValue(A, 6)],
      [0, stepValue(A, 6)],
    ]);
  });

  it('starts the step of another stream (a new note) where it is, the one before cut where it was last', () => {
    const history = createStepHistory();
    history.take(step(A, 2), 0.5);
    history.take(step(A, 2), 0.9);
    history.take(step(B, 0), 0.25);
    history.take(step(B, 0), 0.5);
    expect(line(history)).toEqual([
      [-0.65, stepValue(A, 2)],
      [-0.25, stepValue(A, 2)],
      [-0.25, stepValue(B, 0)],
      [0, stepValue(B, 0)],
    ]);
  });

  it('runs nothing back (a route of Phase), nor before the end of its Delay', () => {
    const history = createStepHistory();
    history.take(NO_STEP, 0);
    expect(history.empty).toBe(true);
    history.take(step(A, 0), 0.5);
    history.take(step(A, 0), 0.6);
    history.take(step(A, 0), 0.3);
    history.take(NO_STEP, 0);
    expect(line(history)).toEqual([
      [-0.1, stepValue(A, 0)],
      [0, stepValue(A, 0)],
    ]);
    history.take(step(A, 0), 0.7);
    expect(line(history)[0][0]).toBeCloseTo(-0.2, 12);
  });

  it(`shows the last ${HISTORY_STEPS} cycles, the one its left edge cuts from there`, () => {
    const history = createStepHistory();
    for (let k = 0; k < 100; k++) history.take(step(A, k), 0.5);
    const points = line(history);
    expect(points[0]).toEqual([-HISTORY_STEPS, stepValue(A, 99 - HISTORY_STEPS)]);
    expect(points.at(-1)).toEqual([0, stepValue(A, 99)]);
    // those of the chart and the one its edge cuts: their two ends each
    expect(points).toHaveLength(2 * (HISTORY_STEPS + 1));
    // a jump of a thousand steps: the last of them whole
    history.take(step(A, 1099), 0.5);
    expect(line(history).slice(0, 2)).toEqual([
      [-HISTORY_STEPS, stepValue(A, 1099 - HISTORY_STEPS)],
      [0.5 - HISTORY_STEPS, stepValue(A, 1099 - HISTORY_STEPS)],
    ]);
  });

  it('glides each step over its share of the cycle, or all of them over one share', () => {
    const history = createStepHistory();
    history.take(step(A, 0, 0.5), 0);
    history.take(step(A, 1, 0.5), 0.9);
    const points = line(history);
    // the first step: from where it started, its glide over half its cycle, then its level to its end; the second
    const G = GLIDE_POINTS;
    expect(points).toHaveLength(2 * (G + 2));
    const [from, to, next] = [stepValue(A, -1), stepValue(A, 0), stepValue(A, 1)];
    expect(points[0]).toEqual([-1.9, from]);
    expect(points[G / 2]).toEqual([-1.65, expect.closeTo((from + to) / 2, 12)]);
    expect(points[G]).toEqual([-1.4, to]);
    expect(points[G + 1]).toEqual([-0.9, to]);
    expect(points[G + 2]).toEqual([-0.9, to]);
    expect(points.at(-1)).toEqual([0, next]);
    // one share for all: none, its jumps
    expect(line(history, 0)).toEqual([
      [-1.9, to],
      [-0.9, to],
      [-0.9, next],
      [0, next],
    ]);
  });

  it('begins with whole steps of the levels it is given (an example), cleared to none', () => {
    const history = createStepHistory([0.2, 0.8]);
    expect(line(history)).toEqual([
      [-2, 0.2],
      [-1, 0.2],
      [-1, 0.8],
      [0, 0.8],
    ]);
    history.clear();
    expect(history.empty).toBe(true);
    expect(line(history)).toEqual([]);
  });

  it('has an example of as many steps as the chart shows, of levels within 0..1', () => {
    expect(EXAMPLE_LEVELS).toHaveLength(HISTORY_STEPS);
    expect(EXAMPLE_LEVELS.every((level) => level >= 0 && level < 1)).toBe(true);
    expect(line(createStepHistory(EXAMPLE_LEVELS))[0]).toEqual([-HISTORY_STEPS, EXAMPLE_LEVELS[0]]);
  });

  it('shows as many steps as it is told, the one its left edge cuts from there (none past those it keeps)', () => {
    const history = createStepHistory(EXAMPLE_LEVELS);
    expect(line(history, 0, 2.5)).toEqual([
      [-2.5, EXAMPLE_LEVELS[29]],
      [-2, EXAMPLE_LEVELS[29]],
      [-2, EXAMPLE_LEVELS[30]],
      [-1, EXAMPLE_LEVELS[30]],
      [-1, EXAMPLE_LEVELS[31]],
      [0, EXAMPLE_LEVELS[31]],
    ]);
    expect(line(history, 0, 100)).toEqual(line(history, 0));
  });
});

describe('historySteps', () => {
  it('shows the steps of 8 s: a slower Rate fewer and wider, within its bounds', () => {
    // the default Rate (0.5 s): 16; 1 s: 8
    expect(historySteps(0.5)).toBe(16);
    expect(historySteps(1)).toBe(8);
    expect(historySteps(0.8)).toBe(10);
    // fast: all it keeps; slow: a few, wide
    expect(historySteps(0.05)).toBe(HISTORY_STEPS);
    expect(historySteps(0.25)).toBe(HISTORY_STEPS);
    expect(historySteps(2)).toBe(MIN_STEPS);
    expect(historySteps(32)).toBe(MIN_STEPS);
  });
});
