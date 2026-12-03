import { AutoPoint } from '@chisper/preset-schema';
import { clamp, lengthParts } from './track-edit';
import { levelOf, pointAt, segmentLevel } from './track-auto';
import { middleLevel } from './auto-edit';
import { RollView, tickX, xTick } from './roll-view';

// the line of a macro on the lane under the roll (`view` of the lane's size): ticks across as the roll, its levels up
// (0 at the bottom, PAD px from the edges). Pure: the canvases draw by it (lane-draw.ts), the pointer maps back

type Points = readonly AutoPoint[];

const PAD = 6;
// px around a point a press takes it within, a handle of a curve, a segment, a grip of the frame of the selection
export const POINT_REACH = 7;
export const HANDLE_REACH = 6;
export const SEGMENT_REACH = 5;
export const GRIP_REACH = 6;
// px a segment is wide at least to show the handle of its curve
export const HANDLE_ROOM = 16;

export const lineY = (height: number, level: number) => PAD + (1 - level) * (height - 2 * PAD);
// the level at y, within the levels (a pointer past the lane: its edge)
export const yLevel = (height: number, y: number) =>
  clamp(1 - (y - PAD) / Math.max(1, height - 2 * PAD), 0, 1);

// the px of a point on the lane
export const pointXY = (view: RollView, [tick, value]: AutoPoint): [number, number] => [
  tickX(view, tick),
  lineY(view.height, levelOf(value)),
];

// the handle of the curve of segment j (null: none, a hold, flat, too narrow on the lane or out of it) and its px: at
// its middle on it
export const curveHandle = (view: RollView, points: Points, j: number) => {
  const [t0, v0, shape] = points[j];
  const next = points[j + 1];
  if (!next || shape === 'hold' || v0 === next[1] || (next[0] - t0) * view.scale < HANDLE_ROOM) return null;
  const x = tickX(view, (t0 + next[0]) / 2);
  return x < -HANDLE_REACH || x > view.width + HANDLE_REACH
    ? null
    : { j, x, y: lineY(view.height, middleLevel(points, j)) };
};

// the segments that have the handle of a curve and its px (curveHandle)
export const curveHandles = (view: RollView, points: Points) =>
  points.flatMap((_, j) => curveHandle(view, points, j) ?? []);

// the point nearest (x, y) within POINT_REACH px (-1: none); of two on a tick the one whose y is nearer. Only those
// across x within its reach (and a px more) are measured: the points are by tick
export const pointHit = (view: RollView, points: Points, x: number, y: number) => {
  let best = -1;
  let distance = POINT_REACH;
  const first = Math.max(0, pointAt(points, xTick(view, x - POINT_REACH - 1)));
  const last = xTick(view, x + POINT_REACH + 1);
  for (let index = first; index < points.length && points[index][0] <= last; index++) {
    const [px, py] = pointXY(view, points[index]);
    const d = Math.hypot(px - x, py - y);
    if (d <= distance) {
      distance = d;
      best = index;
    }
  }
  return best;
};

// the segment whose handle is within HANDLE_REACH px of (x, y) (-1: none): the one across x (a handle is at the middle
// of a segment HANDLE_ROOM px wide at least)
export const handleHit = (view: RollView, points: Points, x: number, y: number) => {
  const j = pointAt(points, xTick(view, x));
  const handle = j >= 0 ? curveHandle(view, points, j) : null;
  return handle && Math.hypot(handle.x - x, handle.y - y) <= HANDLE_REACH ? j : -1;
};

// the segment under (x, y): the one across x within SEGMENT_REACH px of its line up or down (-1: none)
export const segmentHit = (view: RollView, points: Points, x: number, y: number, tick: number) => {
  const j = pointAt(points, tick);
  if (j < 0 || j + 1 >= points.length || points[j + 1][0] <= tick) return -1;
  return Math.abs(lineY(view.height, segmentLevel(points, j, tick)) - y) <= SEGMENT_REACH ? j : -1;
};

// the frame of the selected points (px: x0, x1, the top and the bottom), its grips at the middle of its top and its
// bottom: they scale the values from the other edge; none of fewer than two points or of one value
export const selectionFrame = (view: RollView, points: Points, selected: readonly number[]) => {
  if (selected.length < 2) return null;
  const chosen = selected.map((index) => points[index]).filter(Boolean);
  const values = chosen.map(([, value]) => value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  if (low === high) return null;
  const ticks = chosen.map(([tick]) => tick);
  return {
    x0: tickX(view, Math.min(...ticks)),
    x1: tickX(view, Math.max(...ticks)),
    top: lineY(view.height, levelOf(high)),
    bottom: lineY(view.height, levelOf(low)),
    low,
    high,
  };
};

// the grip of the frame under (x, y): 'top' (scales from the bottom), 'bottom' (from the top), null: none
export const gripHit = (frame: ReturnType<typeof selectionFrame>, x: number, y: number) => {
  if (!frame) return null;
  const middle = (frame.x0 + frame.x1) / 2;
  if (Math.abs(x - middle) > GRIP_REACH * 2) return null;
  if (Math.abs(y - frame.top) <= GRIP_REACH) return 'top';
  if (Math.abs(y - frame.bottom) <= GRIP_REACH) return 'bottom';
  return null;
};

// the points within ticks [t0, t1] and levels [l0, l1] (either way round)
export const pointsIn = (points: Points, t0: number, t1: number, l0: number, l1: number) => {
  const [a, b] = [Math.min(t0, t1), Math.max(t0, t1)];
  const [low, high] = [Math.min(l0, l1), Math.max(l0, l1)];
  return points.flatMap(([tick, value], index) => {
    const level = levelOf(value);
    return tick >= a && tick <= b && level >= low && level <= high ? [index] : [];
  });
};

// a position of the clip as the bars count it: bar.beat.sixteenth from 1 (positionLabel of track-edit: bar.beat)
export const sixteenthLabel = (tick: number) =>
  lengthParts(Math.max(0, Math.floor(tick)))
    .map((part) => part + 1)
    .join('.');

// px of a piece of a curve on the lane at most
const CURVE_PX = 3;

// the corners the line goes through from `from` to `to` (ticks; levels 0..1): the level of its first point before it,
// of its last one after it, a hold across then up or down at the next point, a curve in pieces of CURVE_PX px at most
export const lineCorners = (view: RollView, points: Points, from: number, to: number) => {
  const corners: [number, number][] = [];
  if (!points.length || to < from) return corners;
  const push = (tick: number, level: number) => corners.push([tick, level]);
  const [first] = points;
  const last = points[points.length - 1];
  if (from < first[0]) {
    push(from, levelOf(first[1]));
    push(Math.min(to, first[0]), levelOf(first[1]));
  }
  points.forEach(([t0, v0, shape], j) => {
    const next = points[j + 1];
    if (!next || next[0] === t0 || next[0] < from || t0 > to) return;
    const [a, b] = [Math.max(from, t0), Math.min(to, next[0])];
    if (shape === 'hold') {
      push(a, levelOf(v0));
      push(b, levelOf(v0));
    } else if (typeof shape === 'number') {
      const pieces = Math.max(1, Math.ceil(((b - a) * view.scale) / CURVE_PX));
      for (let i = 0; i <= pieces; i += 1) {
        const tick = a + ((b - a) * i) / pieces;
        push(tick, segmentLevel(points, j, tick));
      }
    } else {
      push(a, segmentLevel(points, j, a));
      push(b, segmentLevel(points, j, b));
    }
  });
  if (to > last[0]) {
    push(Math.max(from, last[0]), levelOf(last[1]));
    push(to, levelOf(last[1]));
  }
  return corners;
};
