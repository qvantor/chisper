import { AutoPoint, AutoShape, CLIP_AUTO_MAX, envelopeCurve } from '@chisper/preset-schema';
import { clamp } from './track-edit';
import { levelBefore, levelOf, lineLevel, pointAt, segmentLevel } from './track-auto';

// the edits of the line of a macro on the lane of the roll (auto-lane.tsx), pure: each gives the new points (or null
// when nothing changes). Points as the clip keeps them (track-auto.ts): ticks up (two on a tick a jump: the first and
// the last of a tick only), values 0..CLIP_AUTO_MAX, the shape of a point the one of the segment after it. A part of a
// line put in or taken away keeps the line around it as it was: points at its edges at the levels there, a curve cut
// there of k by the share each side keeps (an exponential segment over a part of it is one again, as insertPoint of
// lfo-edit.ts)

type Points = readonly AutoPoint[];

// the value of a level (0..1)
export const valueOf = (level: number) => clamp(Math.round(level * CLIP_AUTO_MAX), 0, CLIP_AUTO_MAX);

const pointOf = (tick: number, value: number, shape?: AutoShape): AutoPoint =>
  shape === undefined || shape === 0 ? [tick, value] : [tick, value, shape];

const sameValues = (a: Points, b: Points) =>
  a.length === b.length &&
  a.every((point, i) => point[0] === b[i][0] && point[1] === b[i][1] && point[2] === b[i][2]);

// the points in order (stable), of a tick the first and the last; of two alike on a tick (tick, value) the later one
// (its shape is the one of the segment after it)
export const tidyPoints = (points: Points): AutoPoint[] => {
  const sorted = points
    .map((point, index) => ({ point, index }))
    .sort((a, b) => a.point[0] - b.point[0] || a.index - b.index)
    .map(({ point }) => point);
  const kept: AutoPoint[] = [];
  sorted.forEach((point) => {
    const last = kept[kept.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) kept[kept.length - 1] = point;
    else if (kept.length >= 2 && last[0] === point[0] && kept[kept.length - 2][0] === point[0])
      kept[kept.length - 1] = point;
    else kept.push(point);
  });
  return kept;
};

// the shape of the part of segment i from its start up to `tick` (within it): a curve of k times its share
const headShape = (points: Points, i: number, tick: number) => {
  const [t0, , shape] = points[i];
  if (typeof shape !== 'number' || i + 1 >= points.length) return shape;
  return envelopeCurve((shape * (tick - t0)) / (points[i + 1][0] - t0));
};

// the shape of the part of segment i from `tick` (within it) to its end
const tailShape = (points: Points, i: number, tick: number) => {
  const [t0, , shape] = points[i];
  if (typeof shape !== 'number' || i + 1 >= points.length) return shape;
  return envelopeCurve((shape * (points[i + 1][0] - tick)) / (points[i + 1][0] - t0));
};

// The part of a line from `from` to `to` (ticks of a loop of `length`) put in place of the points there (none: taken
// away): the line before it and after it as it was, a point at each edge at the level there (the level it comes to
// `from` with, the one it leaves `to` with), the segments cut there keeping their shapes; none at the start or the end
// of the loop. A line of no points takes the part as it is
export const replaceSpan = (
  points: Points,
  from: number,
  to: number,
  inner: Points,
  length: number
): AutoPoint[] => {
  if (!points.length) return tidyPoints(inner);
  const before: AutoPoint[] = [];
  const after: AutoPoint[] = [];
  points.forEach((point) => {
    if (point[0] < from) before.push(point);
    else if (point[0] > to) after.push(point);
  });
  if (from > 0) {
    const i = before.length - 1;
    // the segment before it cut at its edge
    if (i >= 0 && i + 1 < points.length && points[i + 1][0] > from)
      before[i] = pointOf(before[i][0], before[i][1], headShape(points, i, from));
    before.push(pointOf(from, valueOf(levelBefore(points, from))));
  }
  if (to < length) {
    // the last point at or before `to` (of a jump there the last one): the segment it starts goes on after the edge
    const j = pointAt(points, to);
    const shape = j < 0 ? undefined : points[j][0] === to ? points[j][2] : tailShape(points, j, to);
    after.unshift(pointOf(to, valueOf(lineLevel(points, to)), shape));
  }
  return tidyPoints([...before, ...inner, ...after]);
};

// the points from `from` to `to` taken away (the right button of the pencil): the line straight across from the level
// at one edge to the one at the other, as it was around them (replaceSpan); all of them: none. Null: none there
export const eraseSpan = (points: Points, from: number, to: number, length: number): AutoPoint[] | null => {
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  if (!points.some(([tick]) => tick >= lo && tick <= hi)) return null;
  if (points.every(([tick]) => tick >= lo && tick <= hi)) return [];
  return replaceSpan(points, lo, hi, [], length);
};

// a point at `tick` (a double click): of `value`, on the segment there cut in two keeping its shape (a point there:
// a jump to it after the ones there). Its index in the points given back
export const insertPoint = (points: Points, tick: number, value: number) => {
  const i = pointAt(points, tick);
  const next = [...points];
  if (i >= 0 && i + 1 < points.length && points[i][0] < tick)
    next[i] = pointOf(points[i][0], points[i][1], headShape(points, i, tick));
  const shape = i >= 0 && i + 1 < points.length ? tailShape(points, i, tick) : undefined;
  const added = pointOf(tick, value, shape === 'hold' ? 'hold' : shape);
  next.splice(i + 1, 0, added);
  const tidy = tidyPoints(next);
  return { points: tidy, index: tidy.indexOf(added) };
};

// the selected points (indexes, in order) taken away
export const removePoints = (points: Points, indexes: readonly number[]): AutoPoint[] | null => {
  if (!indexes.length) return null;
  const chosen = new Set(indexes);
  return points.filter((_, index) => !chosen.has(index));
};

// the selected points moved by `ticks` across and `values` up together: across as far as the points that are not
// selected around each run of them let it (onto one of them: a jump; never onto a jump, a tick holds two points at
// most), within the loop; each value within the levels
export const movePoints = (
  points: Points,
  indexes: readonly number[],
  ticks: number,
  values: number,
  length: number
): AutoPoint[] | null => {
  if (!indexes.length) return null;
  const chosen = new Set(indexes);
  // how far a point may go up to its neighbour i (the one before it: side 1; after it: -1): its tick, a tick short
  // of it where it is a jump with the point beyond it
  const bound = (i: number, side: number) =>
    points[i][0] + (points[i - side]?.[0] === points[i][0] ? side : 0);
  let lo = -Infinity;
  let hi = Infinity;
  points.forEach(([tick], index) => {
    if (!chosen.has(index)) return;
    if (!chosen.has(index - 1)) lo = Math.max(lo, (index > 0 ? bound(index - 1, 1) : 0) - tick);
    if (!chosen.has(index + 1))
      hi = Math.min(hi, (index + 1 < points.length ? bound(index + 1, -1) : length) - tick);
  });
  const shift = clamp(Math.round(ticks), Math.min(0, lo), Math.max(0, hi));
  const next = points.map((point, index) =>
    chosen.has(index)
      ? pointOf(point[0] + shift, clamp(Math.round(point[1] + values), 0, CLIP_AUTO_MAX), point[2])
      : point
  );
  return sameValues(next, points) ? null : next;
};

// segment j moved up or down: both its points (a hold: its point alone, the level it holds)
export const moveSegment = (points: Points, j: number, values: number, length: number) =>
  movePoints(points, points[j][2] === 'hold' || j + 1 >= points.length ? [j] : [j, j + 1], 0, values, length);

// the shape of segment j (none: a line)
export const setShape = (points: Points, j: number, shape: AutoShape | undefined): AutoPoint[] | null => {
  if (j + 1 >= points.length || points[j][2] === shape) return null;
  return points.map((point, index) => (index === j ? pointOf(point[0], point[1], shape) : point));
};

// the share of a curve done at its middle (curveShape(k, ½)): the k of a share there (curveFromMidShare of the ui-kit)
const SHARE_EDGE = 1e-6;
const curveFromMidShare = (share: number) => 2 * Math.log(share / (1 - share));

// the curve of segment j through `level` at its middle (its handle dragged): a line where the segment is flat
export const curveThrough = (points: Points, j: number, level: number): AutoPoint[] | null => {
  if (j + 1 >= points.length || points[j][2] === 'hold') return null;
  const [a, b] = [levelOf(points[j][1]), levelOf(points[j + 1][1])];
  if (a === b) return null;
  const share = clamp((level - a) / (b - a), SHARE_EDGE, 1 - SHARE_EDGE);
  return setShape(points, j, envelopeCurve(curveFromMidShare(share)) || undefined);
};

// the level of segment j at its middle (where its handle is)
export const middleLevel = (points: Points, j: number) =>
  segmentLevel(points, j, (points[j][0] + points[j + 1][0]) / 2);

// the values of the selected points scaled by `factor` from `anchor` (a value): within the levels
export const scalePoints = (
  points: Points,
  indexes: readonly number[],
  factor: number,
  anchor: number
): AutoPoint[] | null => {
  if (!indexes.length) return null;
  const chosen = new Set(indexes);
  const next = points.map((point, index) =>
    chosen.has(index)
      ? pointOf(
          point[0],
          clamp(Math.round(anchor + (point[1] - anchor) * factor), 0, CLIP_AUTO_MAX),
          point[2]
        )
      : point
  );
  return sameValues(next, points) ? null : next;
};

// points copied: their ticks from the first of them, the shape of the last one left out; `span` ticks from the first
// to the last
export interface CopiedPoints {
  points: AutoPoint[];
  span: number;
}

export const copyPoints = (points: Points, indexes: readonly number[]): CopiedPoints | null => {
  if (!indexes.length) return null;
  const chosen = [...indexes].sort((a, b) => a - b).map((index) => points[index]);
  const start = chosen[0][0];
  return {
    points: chosen.map(([tick, value, shape], i) =>
      pointOf(tick - start, value, i === chosen.length - 1 ? undefined : shape)
    ),
    span: chosen[chosen.length - 1][0] - start,
  };
};

// points copied put in from `at` in place of the line there (replaceSpan), those past the loop left out; the indexes
// of those put in. Null: none fits
export const pastePoints = (points: Points, copied: CopiedPoints, at: number, length: number) => {
  const inner = copied.points.flatMap(([tick, value, shape]) =>
    at + tick <= length ? [pointOf(at + tick, value, shape)] : []
  );
  if (!inner.length) return null;
  const to = inner[inner.length - 1][0];
  const next = replaceSpan(points, at, to, inner, length);
  // (of two alike on a tick the one kept)
  const selected = next.flatMap(([tick, value], index) =>
    inner.some((point) => point[0] === tick && point[1] === value) ? [index] : []
  );
  return { points: next, selected };
};

// the selected points again right after them: from the last of them (a step of the grid after one alone)
export const duplicatePoints = (points: Points, indexes: readonly number[], step: number, length: number) => {
  const copied = copyPoints(points, indexes);
  if (!copied) return null;
  const last = Math.max(...indexes.map((index) => points[index][0]));
  return pastePoints(points, copied, last + (copied.span > 0 ? 0 : step), length);
};

// A stroke of the pencil: the cells of `cell` ticks it passed and the value it left in each (a cell skipped between
// two moves takes the value between them). On the grid (`hold`) a step a cell, at its value up to the next; off it a
// line through the starts of the cells (thinned within THIN_ERROR). The part of the line from the first cell to the
// end of the last one (`from`, `to`) and its points
export interface Stroke {
  cell: number;
  hold: boolean;
  cells: Map<number, number>;
  // the cell of the last move and its value
  last: [number, number] | null;
}

export const newStroke = (cell: number, hold: boolean): Stroke => ({
  cell,
  hold,
  cells: new Map(),
  last: null,
});

// the pointer of a stroke at `tick` with `value` (ticks within the loop and the bars of the roll by the caller)
export const strokeTo = (stroke: Stroke, tick: number, value: number) => {
  const index = Math.floor(tick / stroke.cell);
  const { last } = stroke;
  if (last) {
    const [from, before] = last;
    const steps = Math.abs(index - from);
    for (let s = 1; s < steps; s += 1) {
      const at = from + Math.sign(index - from) * s;
      stroke.cells.set(at, Math.round(before + ((value - before) * s) / steps));
    }
  }
  stroke.cells.set(index, value);
  stroke.last = [index, value];
};

// a share of the levels a line drawn off the grid (or recorded) is thinned within
export const THIN_ERROR = 0.005;

export const strokePoints = (stroke: Stroke, limit: number) => {
  const indexes = [...stroke.cells.keys()].sort((a, b) => a - b);
  const from = indexes[0] * stroke.cell;
  const to = Math.min(limit, (indexes[indexes.length - 1] + 1) * stroke.cell);
  const points: AutoPoint[] = [];
  indexes.forEach((index) => {
    const value = stroke.cells.get(index) ?? 0;
    const tick = index * stroke.cell;
    if (tick > limit) return;
    if (stroke.hold) {
      if (points[points.length - 1]?.[1] !== value) points.push([tick, value, 'hold']);
    } else points.push([tick, value]);
  });
  if (!stroke.hold && points.length) points.push([to, points[points.length - 1][1]]);
  return { from, to, points: stroke.hold ? points : thinPoints(points, THIN_ERROR) };
};

// a line from (t0, v0) to (t1, v1): the part of the line between them (Shift with the pencil)
export const linePoints = (t0: number, v0: number, t1: number, v1: number) => {
  const [a, b] = t0 <= t1 ? [[t0, v0] as const, [t1, v1] as const] : [[t1, v1] as const, [t0, v0] as const];
  return {
    from: a[0],
    to: b[0],
    points: a[0] === b[0] ? [pointOf(a[0], b[1])] : [pointOf(...a), pointOf(...b)],
  };
};

// the points of a line that make no difference within `error` (a share of the levels) taken away: of each run of
// lines between points of a shape or a jump (kept, as its ends) those within it of the line through the ones kept
// (Douglas-Peucker)
export const thinPoints = (points: Points, error: number): AutoPoint[] => {
  const tolerance = error * CLIP_AUTO_MAX;
  const keep = points.map(() => false);
  const simplify = (a: number, b: number) => {
    if (b - a < 2) return;
    const [ta, va] = points[a];
    const [tb, vb] = points[b];
    let worst = -1;
    let distance = tolerance;
    for (let i = a + 1; i < b; i += 1) {
      const [t, v] = points[i];
      const d = Math.abs(v - (tb === ta ? va : va + ((vb - va) * (t - ta)) / (tb - ta)));
      if (d > distance) {
        distance = d;
        worst = i;
      }
    }
    if (worst < 0) return;
    keep[worst] = true;
    simplify(a, worst);
    simplify(worst, b);
  };
  let start = 0;
  points.forEach((point, i) => {
    const anchor =
      i === 0 ||
      i === points.length - 1 ||
      point[2] !== undefined ||
      points[i - 1][2] !== undefined ||
      points[i - 1][0] === point[0] ||
      points[i + 1][0] === point[0];
    if (!anchor) return;
    keep[i] = true;
    simplify(start, i);
    start = i;
  });
  return points.filter((_, i) => keep[i]);
};
