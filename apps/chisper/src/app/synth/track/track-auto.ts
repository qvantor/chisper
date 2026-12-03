import {
  AutoLine,
  autoPoint,
  AutoPoint,
  CLIP_AUTO_MAX,
  CLIP_PPQ,
  ClipAuto,
  envelopeCurve,
  MacroId,
  MACROS,
} from '@chisper/preset-schema';
import { curveShape } from '../common/envelope/envelope-curve';
import type { MacroMove } from '../common/modules/modulation';
import { loopTick } from './track-events';

// the lines of the macros of a clip (auto of the schema) as the track plays them, pure. A line of a loop of `length`
// ticks: before its first point the level of that point, after its last one the level of that one, at the end of
// the loop a step to its level at the start. The engine takes a line as pieces (a level from the frame of its start
// linearly to its level at the frame of its end): the polyline of its knots, the same for the track and a render of
// the clip (the same samples)

// seconds a step (a hold, a jump of two points on a tick, the seam of the loop) takes: it starts this long before its
// tick and is at its level there (a note on that tick starts with the level after it, no click)
export const STEP_LEAD = 0.0025;
// ticks: lines and curves are cut on this grid (1/32 of a beat), no piece is longer (a new tempo waits for the end of
// a piece sent: the times of what was sent stay)
export const PIECE_GRID = CLIP_PPQ / 32;
// a curve is cut again until the chords of its polyline are within this of it (of the whole range)
export const CURVE_ERROR = 0.001;
// (ticks: a float noise of the knots of a step)
const EPSILON = 1e-9;

// the ticks a step takes at `bpm`
export const stepTicks = (bpm: number) => (STEP_LEAD * bpm * CLIP_PPQ) / 60;

// the level of a value of a point (0..1)
export const levelOf = (value: number) => value / CLIP_AUTO_MAX;
// a value of a point: whole, within 0..CLIP_AUTO_MAX
export const pointValue = (value: number) => Math.min(CLIP_AUTO_MAX, Math.max(0, Math.round(value)));
// the value of a level (0..1)
export const valueOf = (level: number) => pointValue(level * CLIP_AUTO_MAX);

type Points = readonly AutoPoint[];

// the first of `count` items in order for which `before` is false (count: none)
const firstNot = (count: number, before: (i: number) => boolean) => {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// the index of the last point at or before `tick` (-1: none)
export const pointAt = (points: Points, tick: number) =>
  firstNot(points.length, (i) => points[i][0] <= tick) - 1;

// the level of segment i (from point i to the next, later, one) at `tick` within it
export const segmentLevel = (points: Points, i: number, tick: number) => {
  const [t0, v0, shape] = points[i];
  const [t1, v1] = points[i + 1];
  if (shape === 'hold') return levelOf(v0);
  const a = levelOf(v0);
  return a + (levelOf(v1) - a) * curveShape(shape ?? 0, (tick - t0) / (t1 - t0));
};

// the shape of a part of segment i `ticks` long: a curve of k times its share
const partShape = (points: Points, i: number, ticks: number) => {
  const [t0, , shape] = points[i];
  if (typeof shape !== 'number' || i + 1 >= points.length) return shape;
  return envelopeCurve((shape * ticks) / (points[i + 1][0] - t0));
};

// the shape of the part of segment i up to `tick` (within it)
export const headShape = (points: Points, i: number, tick: number) =>
  partShape(points, i, tick - points[i][0]);

// the shape of the part of segment i from `tick` (within it) to its end
export const tailShape = (points: Points, i: number, tick: number) =>
  partShape(points, i, (points[i + 1]?.[0] ?? tick) - tick);

// the level of a line at `tick` of the loop (0..its length; at a jump the level after it)
export const lineLevel = (points: Points, tick: number) => {
  const i = pointAt(points, tick);
  if (i < 0) return levelOf(points[0][1]);
  if (i === points.length - 1) return levelOf(points[i][1]);
  return segmentLevel(points, i, tick);
};

// the level the line comes to `tick` with (from before it: at a jump the level before it)
export const levelBefore = (points: Points, tick: number) => {
  const first = pointAt(points, tick - EPSILON) + 1;
  if (first >= points.length || points[first][0] !== tick) return lineLevel(points, tick);
  if (first === 0) return levelOf(points[0][1]);
  return points[first - 1][2] === 'hold' ? levelOf(points[first - 1][1]) : levelOf(points[first][1]);
};

// a knot of the polyline of a line: its tick in the loop, its level; seam: the end of the step to the start of the loop
export interface Knot {
  tick: number;
  level: number;
  seam?: true;
}

// the largest distance of the chord of segment i over [a, b] from the curve (at the eighths of it)
const chordError = (points: Points, i: number, a: number, b: number) => {
  const la = segmentLevel(points, i, a);
  const lb = segmentLevel(points, i, b);
  let error = 0;
  for (let j = 1; j < 8; j++)
    error = Math.max(
      error,
      Math.abs(segmentLevel(points, i, a + ((b - a) * j) / 8) - (la + ((lb - la) * j) / 8))
    );
  return error;
};

// The polyline the macro plays a loop of a line along: knots from tick 0 up to the end of the loop, a piece from each
// to the next. At each point a knot (a corner), lines on PIECE_GRID, curves on it too and cut in halves on whole ticks
// until their chords are within CURVE_ERROR; a step from `lead` ticks before its tick (no sooner than the step before
// it ended) to its tick, the line before it ending where it starts; the step to the start of the loop at its end (a
// point there is the end of the line before it). No piece that moves is shorter than a step but the first (in flight
// at once the engine holds a few dozen): a knot of the grid or of a curve that close to the one before is none, a
// corner or a step takes the place of the knots that close before it, from where the polyline was a step before it
// (a flat part before it stays flat; a burst of steps is a line through them, its pieces a step long at least); a
// flat piece is never sent
export const lineKnots = (points: Points, length: number, lead: number): Knot[] => {
  const knots: Knot[] = [{ tick: 0, level: lineLevel(points, 0) }];
  const last = () => knots[knots.length - 1];
  const add = (tick: number, level: number, weak = false, seam = false) => {
    if (tick - last().tick < EPSILON) return;
    const short = () => tick - last().tick < lead - EPSILON && last().level !== level;
    if (short()) {
      if (weak) return;
      // (the polyline as it was up to a step before it: from a knot further back a flat part before it would ramp)
      const from = tick - lead;
      const before = knotsLevel(knots, from);
      while (knots.length > 1 && short()) knots.pop();
      add(from, before, true);
    }
    knots.push(seam ? { tick, level, seam: true } : { tick, level });
  };
  let stepEnd = 0;
  const step = (tick: number, from: number, to: number, seam = false) => {
    if (from === to) {
      add(tick, to);
      return;
    }
    const start = Math.max(tick - lead, stepEnd);
    while (knots.length > 1 && last().tick > start + EPSILON) knots.pop();
    add(start, lineLevel(points, start));
    add(tick, to, false, seam);
    stepEnd = tick;
  };
  // the knots inside segment i, which is not flat
  const body = (i: number) => {
    const [t0, v0, shape] = points[i];
    const [t1, v1] = points[i + 1];
    if (shape === 'hold' || v0 === v1) return;
    const curved = shape !== undefined;
    const refine = (a: number, b: number) => {
      if (b - a < 2 || (b - a) / 2 < lead || chordError(points, i, a, b) <= CURVE_ERROR) return;
      const m = Math.floor((a + b) / 2);
      refine(a, m);
      add(m, segmentLevel(points, i, m), true);
      refine(m, b);
    };
    for (let a = t0; a < t1;) {
      const b = Math.min(t1, (Math.floor(a / PIECE_GRID) + 1) * PIECE_GRID);
      if (curved) refine(a, b);
      if (b < t1) add(b, segmentLevel(points, i, b), true);
      a = b;
    }
  };
  points.forEach(([tick], i) => {
    if (i > 0 && points[i - 1][0] === tick) {
      if (i + 1 < points.length) body(i);
      return;
    }
    if (tick > 0 && tick < length) step(tick, levelBefore(points, tick), lineLevel(points, tick));
    if (i + 1 < points.length && points[i + 1][0] > tick) body(i);
  });
  step(length, levelBefore(points, length), knots[0].level, true);
  return knots;
};

// the level of the polyline at `tick` of the loop
export const knotsLevel = (knots: readonly Knot[], tick: number) => {
  const j = Math.max(0, firstNot(knots.length, (i) => knots[i].tick <= tick) - 1);
  if (j === knots.length - 1) return knots[j].level;
  const { tick: t0, level: l0 } = knots[j];
  const { tick: t1, level: l1 } = knots[j + 1];
  return l0 + ((l1 - l0) * (tick - t0)) / (t1 - t0);
};

// a piece for the engine: from `at` (ticks over the loops) linearly from where the macro is to `level` (0..1) at
// `until`; seam: the step to the start of the loop
export interface AutoPiece {
  at: number;
  until: number;
  level: number;
  seam?: true;
}

// the first knot at or after `tick`
const knotFrom = (knots: readonly Knot[], tick: number) =>
  firstNot(knots.length, (i) => knots[i].tick < tick);

// the pieces of the polyline that start in [from, to) (ticks over the loops, the first loop from `origin`): none of a
// flat part (the engine holds the macro still)
export const loopPieces = (
  knots: readonly Knot[],
  length: number,
  from: number,
  to: number,
  origin = 0
): AutoPiece[] => {
  if (to <= from) return [];
  const pieces: AutoPiece[] = [];
  const first = Math.max(0, Math.floor((from - origin) / length));
  const lastLoop = Math.floor((to - origin) / length);
  for (let loop = first; loop <= lastLoop; loop += 1) {
    const base = origin + loop * length;
    for (let j = knotFrom(knots, from - base); j + 1 < knots.length; j += 1) {
      const at = base + knots[j].tick;
      if (at >= to) break;
      const end = knots[j + 1];
      if (at < from || knots[j].level === end.level) continue;
      pieces.push({ at, until: base + end.tick, level: end.level, ...(end.seam && { seam: true as const }) });
    }
  }
  return pieces;
};

// the pieces of a line that goes on at `tick` (over the loops from `origin`) along these knots, its pieces before sent
// along others (a new tempo moved its steps): the rest of the piece it is inside of, from where the macro is (a step
// that starts sooner now, before `tick`, is that piece), then the pieces up to `to`
export const resumePieces = (
  knots: readonly Knot[],
  length: number,
  tick: number,
  to: number,
  origin: number
): AutoPiece[] => {
  const position = loopTick(tick - origin, length);
  const base = tick - position;
  const j = knotFrom(knots, position);
  const end = knots[j];
  const inside =
    j > 0 && j < knots.length && end.tick > position && end.level !== knotsLevel(knots, position);
  return [
    ...(inside
      ? [{ at: tick, until: base + end.tick, level: end.level, ...(end.seam && { seam: true as const }) }]
      : []),
    ...loopPieces(knots, length, tick, to, origin),
  ];
};

// the pieces of a line that starts to play at `tick` (over the loops from `origin`): the step to its level there
// (`lead` ticks before it, from where the macro is), the rest of the piece it is inside of, then the pieces up to `to`
export const startPieces = (
  knots: readonly Knot[],
  length: number,
  tick: number,
  to: number,
  origin: number,
  lead: number
): AutoPiece[] => [
  { at: tick - lead, until: tick, level: knotsLevel(knots, loopTick(tick - origin, length)) },
  ...resumePieces(knots, length, tick, to, origin),
];

// a piece of the line of macro `k` at times of the context (seconds)
export interface TimedPiece {
  k: number;
  at: number;
  until: number;
  level: number;
}

// the pieces of the line of macro `k` at the times of their ticks (`timeOf`: seconds of the context)
export const timedPieces = (
  pieces: readonly AutoPiece[],
  k: number,
  timeOf: (tick: number) => number
): TimedPiece[] => pieces.map(({ at, until, level }) => ({ k, at: timeOf(at), until: timeOf(until), level }));

// pieces of the lines as the engine takes them: those of the same time and end in one move (null: a macro none of
// them moves), by their times (the track and a render of the clip alike)
export const movesOf = (pieces: readonly TimedPiece[]) => {
  const moves = new Map<string, MacroMove & { at: number; until: number }>();
  pieces.forEach(({ k, at, until, level }) => {
    const key = `${at} ${until}`;
    const move = moves.get(key) ?? { levels: MACROS.map(() => null), at, until };
    move.levels[k] = level;
    moves.set(key, move);
  });
  return [...moves.values()].sort((a, b) => a.at - b.at);
};

// the line of macro `k` (its index in MACROS) if it plays: it has points, not switched off (null: none)
export const playedLine = (auto: ClipAuto | undefined, k: number) => {
  const line = auto?.[MACROS[k]];
  return line && !line.off && line.points.length > 0 ? line : null;
};

// the lines that play, in the order of MACROS
export const playedLines = (auto: ClipAuto | undefined) => MACROS.map((_, k) => playedLine(auto, k));

// the tick of the last point of the lines (0: none)
export const autoEnd = (auto: ClipAuto | undefined) =>
  MACROS.reduce((end, id) => {
    const points = auto?.[id]?.points;
    return points?.length ? Math.max(end, points[points.length - 1][0]) : end;
  }, 0);

// a line cut at `length` (a shorter loop): a point there at its level (the part of the segment before it its shape,
// headShape), those after it gone
const lineWithLength = (line: AutoLine, length: number): AutoLine => {
  const { points } = line;
  if (points[points.length - 1][0] <= length) return line;
  const i = pointAt(points, length);
  const kept = points.slice(0, i + 1);
  if (i >= 0 && points[i][0] === length) return { ...line, points: kept };
  const value = valueOf(levelBefore(points, length));
  if (i < 0) return { ...line, points: [[length, value]] };
  const head = autoPoint(points[i][0], points[i][1], headShape(points, i, length));
  return { ...line, points: [...kept.slice(0, -1), head, [length, value]] };
};

// the lines of a loop made shorter (setLength): each up to its new end, where a point keeps it as it was there
export const autoWithLength = (auto: ClipAuto | undefined, length: number): ClipAuto | undefined => {
  if (!auto) return undefined;
  const lines = MACROS.flatMap((id): [MacroId, AutoLine][] => {
    const line = auto[id];
    return line ? [[id, lineWithLength(line, length)]] : [];
  });
  return Object.fromEntries(lines) as ClipAuto;
};
