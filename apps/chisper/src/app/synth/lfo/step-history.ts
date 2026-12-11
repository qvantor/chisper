import { LfoStep, lfoStream, NOTELESS_SEED, stepLevel, stepValue } from '../common/lfo/lfo-curve';

// S&H: the steps its chart shows at most (a fast Rate), the one that plays at its right edge
export const HISTORY_STEPS = 32;
// the steps it shows at least (a slow Rate)
export const MIN_STEPS = 4;
// the seconds of the steps it shows between the two: they go by as fast at any Rate there, a slower one fewer and
// wider
const HISTORY_SECONDS = 8;
// the steps the chart of S&H shows at a period of its cycle (s; within MIN_STEPS..HISTORY_STEPS, not whole: the
// window of a knob that turns grows and shrinks with it)
export const historySteps = (period: number) =>
  Math.min(HISTORY_STEPS, Math.max(MIN_STEPS, HISTORY_SECONDS / period));
// the steps kept: those of the chart and the one its left edge cuts
const KEPT = HISTORY_STEPS + 2;
// the points of the glide of a whole share of the cycle (fewer of a part of it): a step is some 15 px wide on a
// desktop, a point a px
export const GLIDE_POINTS = 16;
// the points of the line of the steps kept at most: each its glide and its two ends
export const HISTORY_POINTS = KEPT * (GLIDE_POINTS + 3);
// the levels of an example of the steps, shown before any played: those of a stream (as random as the ones it plays)
// from the step EXAMPLE_FROM on, where its last ones go up and down whatever the window (from the first, the last 4
// rose as a stair: a shape of Steps)
const EXAMPLE_FROM = 233;
export const EXAMPLE_LEVELS = Array.from({ length: HISTORY_STEPS }, (_, k) =>
  stepValue(lfoStream(NOTELESS_SEED, 0), EXAMPLE_FROM + k)
);

// a step as it played: its stream and number, its levels from and to, the share of the cycle of its glide, the part of
// its cycle it played (x0..x1: cut by a note, the first of a note from where it started) and the cycles played at its
// x0
interface HeldStep {
  stream: number;
  k: number;
  from: number;
  to: number;
  share: number;
  x0: number;
  x1: number;
  at: number;
}

// S&H: the last steps of an LFO, on an axis of the cycles it played (each step one, the one that plays up to where it
// is; nothing runs while it doesn't play: between notes they stay), told the step of its runner and the share x of
// the step it is at, every frame (`take`). A step after the one before (the same stream, the next number) goes on from
// it, those a frame skipped (a fast Rate) whole between them (their levels of the stream: stepValue); any other one (a
// new note, a retrigger, a step back) starts where it is, the one before cut where it was last. `levels`: steps of
// these levels, whole, to begin with (an example)
export const createStepHistory = (levels: readonly number[] = []) => {
  const ring: HeldStep[] = Array.from({ length: KEPT }, () => ({
    stream: 0,
    k: 0,
    from: 0,
    to: 0,
    share: 0,
    x0: 0,
    x1: 0,
    at: 0,
  }));
  // the newest step, the count of those kept, the cycles played
  let head = KEPT - 1;
  let count = 0;
  let played = 0;

  const push = (
    stream: number,
    k: number,
    from: number,
    to: number,
    share: number,
    x0: number,
    x1: number
  ) => {
    head = (head + 1) % KEPT;
    count = Math.min(count + 1, KEPT);
    const step = ring[head];
    [step.stream, step.k, step.from, step.to, step.share] = [stream, k, from, to, share];
    [step.x0, step.x1, step.at] = [x0, x1, played];
    played += x1 - x0;
  };

  levels.forEach((to, k) => push(0, k, levels[k - 1] ?? to, to, 0, 0, 1));

  const take = ({ from, to, share, k, stream }: LfoStep, x: number) => {
    // (before the end of its Delay no step plays)
    if (Number.isNaN(k)) return;
    const last = count > 0 ? ring[head] : null;
    const d = last && last.stream === stream ? k - last.k : -1;
    if (last && d === 0) {
      // (a route of Phase that moves it back runs nothing back)
      if (x > last.x1) {
        played += x - last.x1;
        last.x1 = x;
      }
      last.share = share;
      return;
    }
    if (last && d > 0) {
      played += 1 - last.x1;
      last.x1 = 1;
      // (those past what is kept only count)
      const first = Math.max(last.k + 1, k - KEPT);
      played += first - (last.k + 1);
      for (let j = first; j < k; j++)
        push(stream, j, stepValue(stream, j - 1), stepValue(stream, j), share, 0, 1);
      push(stream, k, from, to, share, 0, x);
      return;
    }
    push(stream, k, from, to, share, x, x);
  };

  // the line of the steps over the chart, into xs and ys: x the cycles played before now (-steps..0, the step that
  // plays ending at 0; HISTORY_STEPS at most), the level of each step at the share x of its cycle: its glide over its
  // share (`share` for all of them: the knob of Smooth without a note), then its level to; one after another, a
  // vertical line where a step starts at another level than the one before ended. The count of its points
  const line = (xs: Float64Array, ys: Float64Array, share?: number, steps = HISTORY_STEPS) => {
    const left = -Math.min(steps, HISTORY_STEPS);
    let n = 0;
    const point = (x: number, level: number) => {
      xs[n] = x;
      ys[n] = level;
      n++;
    };
    for (let i = count - 1; i >= 0; i--) {
      const step = ring[(head - i + KEPT) % KEPT];
      const s = share ?? step.share;
      // the chart's x of its x0, its x at the left edge of the chart
      const origin = step.at - played - step.x0;
      const u0 = Math.max(step.x0, left - origin);
      const u1 = step.x1;
      if (u1 < u0 || u1 + origin <= left) continue;
      point(u0 + origin, stepLevel(step.from, step.to, u0, s));
      const g1 = Math.min(u1, s);
      if (g1 > u0) {
        const points = Math.max(1, Math.ceil((GLIDE_POINTS * (g1 - u0)) / s));
        for (let j = 1; j <= points; j++) {
          const u = u0 + ((g1 - u0) * j) / points;
          point(u + origin, stepLevel(step.from, step.to, u, s));
        }
      }
      if (u1 > Math.max(g1, u0)) point(u1 + origin, stepLevel(step.from, step.to, u1, s));
    }
    return n;
  };

  return {
    take,
    line,
    clear: () => {
      count = 0;
      played = 0;
    },
    get empty() {
      return count === 0;
    },
  };
};
export type StepHistory = ReturnType<typeof createStepHistory>;
