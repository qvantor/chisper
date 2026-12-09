import { number } from '@chisper/math';
import { NOTE_POINTS_MAX, noteCurve, NotePoint } from '@chisper/preset-schema';
import { curveShape } from '../common/envelope/envelope-curve';
import { segmentAt } from '../common/lfo/lfo-curve';

// the edits of the curve of NOTE on its chart (note-chart.tsx), pure: each gives the new list, or null when nothing
// changes. The points go from x 0 to x 1 (two at one x: a step), the first and the last stay there; the last one has
// no segment (its k 0); every list given back is one the model takes (notePointsOf of the schema)

// x and y of a point in steps of 0.001
const PRECISION = 1000;

type Points = readonly NotePoint[];

// point i at (x, y): the first stays at x 0, the last at x 1, the others within their neighbours (onto one: a
// step), y within the levels
export const movePoint = (points: Points, i: number, x: number, y: number): NotePoint[] | null => {
  const last = points.length - 1;
  const [x0, y0, k] = points[i];
  const next: NotePoint = [
    i === 0
      ? 0
      : i === last
        ? 1
        : number.thresholds(number.round(x, PRECISION), points[i - 1][0], points[i + 1][0]),
    number.thresholds(number.round(y, PRECISION), 0, 1),
    k,
  ];
  if (next[0] === x0 && next[1] === y0) return null;
  return points.map((point, index) => (index === i ? next : point));
};

// the curve of segment j (`all`: Alt/Option, every segment moved by as much as it, each within ±NOTE_CURVE_MAX)
export const setCurve = (points: Points, j: number, k: number, all = false): NotePoint[] | null => {
  const delta = k - points[j][2];
  if (delta === 0) return null;
  const last = points.length - 1;
  const next = points.map(([x, y, curve], index): NotePoint => {
    if (index === last) return [x, y, 0];
    if (index === j) return [x, y, noteCurve(k)];
    return [x, y, all ? noteCurve(curve + delta) : curve];
  });
  return next.some((point, index) => point[2] !== points[index][2]) ? next : null;
};

// point i taken out: not the first nor the last (the curve spans the keys). The segment before it keeps its curve
export const removePoint = (points: Points, i: number): NotePoint[] | null => {
  if (i === 0 || i === points.length - 1) return null;
  return points.filter((_, index) => index !== i);
};

// a point at (x, y), within the keys (not at their ends), and its index: after the points at or before x. The two
// parts of the segment it splits take its k by their shares (a point on its curve keeps the shape: an exponential
// segment over a part of it is one again, of k times the share of the part). Null once there are NOTE_POINTS_MAX
export const insertPoint = (
  points: Points,
  x: number,
  y: number
): { points: NotePoint[]; index: number } | null => {
  const at = number.round(x, PRECISION);
  if (points.length >= NOTE_POINTS_MAX || !(at > 0 && at < 1)) return null;
  // (the last point, at x 1, is past it)
  const j = segmentAt(points, at);
  const [x0, y0, k] = points[j];
  const [x1] = points[j + 1];
  const share = x1 > x0 ? (at - x0) / (x1 - x0) : 0;
  return {
    points: [
      ...points.slice(0, j),
      [x0, y0, noteCurve(k * share)],
      [at, number.thresholds(number.round(y, PRECISION), 0, 1), noteCurve(k * (1 - share))],
      ...points.slice(j + 1),
    ],
    index: j + 1,
  };
};

// the line of the curve for its chart: `steps` points a curved segment, its ends a straight one (a step: a vertical
// line)
export const noteLine = (points: Points, steps = 32): [number, number][] => {
  const line: [number, number][] = [[points[0][0], points[0][1]]];
  for (let j = 0; j < points.length - 1; j++) {
    const [x0, y0, k] = points[j];
    const [x1, y1] = points[j + 1];
    const count = k === 0 || y0 === y1 ? 1 : steps;
    for (let i = 1; i <= count; i++) {
      const share = i / count;
      line.push([x0 + (x1 - x0) * share, y0 + (y1 - y0) * curveShape(k, share)]);
    }
  }
  return line;
};
