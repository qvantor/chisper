import { FRAME_SIZE, type Frame } from './frame';

// the points of Curve: x 0..1 along the cycle, y -1..1, c the bend of the segment after the point (0 a line; the
// curve of the LFO editor), the first at x 0 and the last at x 1 at the same height (the loop has no seam)
export interface CurvePoint {
  x: number;
  y: number;
  c: number;
}

// the share of a segment at t of its bend c (0: t); `span` the share's denominator, of the bend alone (worked out
// once a segment where it is read at many t)
export const bendAt = (c: number, t: number, span = Math.exp(c) - 1) =>
  Math.abs(c) < 1e-3 ? t : (Math.exp(c * t) - 1) / span;

// the bend that puts the middle of a segment at `share` of its rise (0..1, kept off its ends)
export const bendThrough = (share: number) => {
  const s = Math.min(0.97, Math.max(0.03, share));
  return 2 * Math.log(1 / s - 1);
};

// a bend at most either way: the one a ring takes at its furthest
export const BEND_MAX = bendThrough(0.03);

const clamp = (y: number) => Math.max(-1, Math.min(1, y));

// the first sample of a frame of `size` at x or after it (sample n at x = n / size: the cycle, the end at 1 is the
// first sample again)
const sampleFrom = (x: number, size: number) => Math.min(size, Math.ceil(x * size - 1e-9));

// segments from..to of the points into a frame: its samples between point `from` and point `to + 1`, the others as
// they are
export const renderSegments = (
  points: readonly CurvePoint[],
  out: Float32Array,
  from: number,
  to: number = from
) => {
  const size = out.length;
  for (let j = Math.max(0, from); j <= Math.min(to, points.length - 2); j++) {
    const p = points[j];
    const q = points[j + 1];
    const width = q.x - p.x;
    const rise = q.y - p.y;
    const span = Math.exp(p.c) - 1;
    const end = sampleFrom(q.x, size);
    for (let n = sampleFrom(p.x, size); n < end; n++)
      out[n] = p.y + rise * bendAt(p.c, width > 0 ? (n / size - p.x) / width : 0, span);
  }
  return out;
};

// the curve of the points into a frame (every sample)
export const renderCurve = (points: readonly CurvePoint[], out: Float32Array) =>
  renderSegments(points, out, 0, points.length - 2);

// the segments a point moved changes: those either side of it (of an end both ends: they move together)
export const renderAround = (points: readonly CurvePoint[], out: Float32Array, index: number) => {
  const last = points.length - 1;
  if (index > 0 && index < last) return renderSegments(points, out, index - 1, index);
  renderSegments(points, out, 0);
  return renderSegments(points, out, last - 1);
};

// a bend is fitted on this many samples of its segment at most, in this many steps of a golden section
const FIT_SAMPLES = 48;
const FIT_STEPS = 28;
const GOLDEN = (Math.sqrt(5) - 1) / 2;

// the bend of the segment p → q nearest the samples of the frame there (least squares); a flat one 0 (no bend
// changes it)
export const fitBend = (frame: Frame, p: CurvePoint, q: CurvePoint) => {
  const size = frame.length;
  const rise = q.y - p.y;
  const width = q.x - p.x;
  const a = sampleFrom(p.x, size);
  const b = sampleFrom(q.x, size);
  if (Math.abs(rise) < 1e-6 || width <= 0 || b - a < 2) return 0;
  const stride = Math.max(1, Math.floor((b - a) / FIT_SAMPLES));
  const error = (c: number) => {
    const span = Math.exp(c) - 1;
    let sum = 0;
    for (let n = a; n < b; n += stride) {
      const d = p.y + rise * bendAt(c, (n / size - p.x) / width, span) - frame[n];
      sum += d * d;
    }
    return sum;
  };
  let lo = -BEND_MAX;
  let hi = BEND_MAX;
  let m1 = hi - GOLDEN * (hi - lo);
  let m2 = lo + GOLDEN * (hi - lo);
  let e1 = error(m1);
  let e2 = error(m2);
  for (let step = 0; step < FIT_STEPS; step++) {
    if (e1 < e2) {
      hi = m2;
      m2 = m1;
      e2 = e1;
      m1 = hi - GOLDEN * (hi - lo);
      e1 = error(m1);
    } else {
      lo = m1;
      m1 = m2;
      e1 = e2;
      m2 = lo + GOLDEN * (hi - lo);
      e2 = error(m2);
    }
  }
  const c = (lo + hi) / 2;
  return Math.abs(c) < 1e-3 ? 0 : c;
};

// how far the segment p → q is from the frame at most, and at which sample
const furthest = (frame: Frame, p: CurvePoint, q: CurvePoint): [number, number] => {
  const size = frame.length;
  const width = q.x - p.x;
  const span = Math.exp(p.c) - 1;
  const end = sampleFrom(q.x, size);
  let most = 0;
  let at = -1;
  for (let n = sampleFrom(p.x, size); n < end; n++) {
    const d = Math.abs(
      p.y + (q.y - p.y) * bendAt(p.c, width > 0 ? (n / size - p.x) / width : 0, span) - frame[n]
    );
    if (d > most) {
      most = d;
      at = n;
    }
  }
  return [most, at];
};

// the points of a frame without its own are on its wave as close to it as this at most (of the full scale: a pixel
// of the screen), as many as this at most
export const SEED_ERROR = 0.005;
export const SEED_POINTS = 32;
// a jump between two samples a point either side of it from the start (the largest ones)
const JUMP = 0.2;
const JUMPS = 8;
// the shares of a segment tried as a place to split it, besides where it is furthest and where the wave crosses its
// chord
const SPLITS = [0.25, 0.5, 0.75];

// where the segment p → q is best split for a frame: the sample whose two fitted halves are furthest from the wave
// the least (of those tried), their bends; none in a segment of no sample inside
const splitOf = (frame: Frame, p: CurvePoint, q: CurvePoint) => {
  const size = frame.length;
  const a = sampleFrom(p.x, size);
  const b = sampleFrom(q.x, size);
  if (b - a < 2) return null;
  const tried = new Set<number>(SPLITS.map((share) => a + Math.round((b - a) * share)));
  tried.add(furthest(frame, p, q)[1]);
  // an S across the chord: where the wave crosses it between its furthest points over and under it
  let over = [0, -1];
  let under = [0, -1];
  const chord = (n: number) => p.y + ((q.y - p.y) * (n / size - p.x)) / (q.x - p.x);
  for (let n = a; n < b; n++) {
    const r = frame[n] - chord(n);
    if (r > over[0]) over = [r, n];
    if (r < under[0]) under = [r, n];
  }
  if (over[1] >= 0 && under[1] >= 0) {
    let cross = -1;
    let least = Infinity;
    for (let n = Math.min(over[1], under[1]); n <= Math.max(over[1], under[1]); n++) {
      const r = Math.abs(frame[n] - chord(n));
      if (r < least) {
        least = r;
        cross = n;
      }
    }
    tried.add(cross);
  }
  let best: { n: number; error: number; left: number; right: number } | null = null;
  for (const n of tried) {
    if (n <= a || n >= b) continue;
    const m = { x: n / size, y: frame[n], c: 0 };
    const left = fitBend(frame, p, m);
    m.c = fitBend(frame, m, q);
    const error = Math.max(furthest(frame, { ...p, c: left }, m)[0], furthest(frame, m, q)[0]);
    if (!best || error < best.error) best = { n, error, left, right: m.c };
  }
  return best;
};

// the points a frame without its own gets: on its wave, its bends fitted to it, as many as it takes to be within
// SEED_ERROR of it (a point either side of its largest jumps, then the segment furthest from it split where its
// halves are nearest it), SEED_POINTS at most
export const seedPoints = (frame: Frame): CurvePoint[] => {
  const size = frame.length;
  const at = new Set([0]);
  const jumps: [number, number][] = [];
  // (the seam too: the last sample to the first)
  for (let n = 1; n <= size; n++) {
    const d = Math.abs(frame[n % size] - frame[n - 1]);
    if (d > JUMP) jumps.push([d, n]);
  }
  jumps
    .sort((u, v) => v[0] - u[0])
    .slice(0, JUMPS)
    .forEach(([, n]) => {
      at.add(n - 1);
      if (n < size) at.add(n);
    });
  const points = [...at].sort((u, v) => u - v).map((n) => ({ x: n / size, y: frame[n], c: 0 }));
  points.push({ x: 1, y: frame[0], c: 0 });
  for (let j = 0; j < points.length - 1; j++) points[j].c = fitBend(frame, points[j], points[j + 1]);
  const errors = points.slice(0, -1).map((p, j) => furthest(frame, p, points[j + 1])[0]);
  while (points.length < SEED_POINTS) {
    let worst = -1;
    let most = SEED_ERROR;
    errors.forEach((error, j) => {
      if (error > most) {
        most = error;
        worst = j;
      }
    });
    if (worst < 0) break;
    const split = splitOf(frame, points[worst], points[worst + 1]);
    if (!split) {
      errors[worst] = 0;
      continue;
    }
    const m = { x: split.n / size, y: frame[split.n], c: split.right };
    points[worst].c = split.left;
    points.splice(worst + 1, 0, m);
    errors.splice(worst, 1, furthest(frame, points[worst], m)[0], furthest(frame, m, points[worst + 2])[0]);
  }
  return points;
};

// the seeds of a frame, kept while its samples are those they were seeded from (a stroke on the harmonics changes a
// frame in place: its seeds come from its wave as it is now)
const seeds = new WeakMap<Frame, { samples: Float32Array; points: CurvePoint[] }>();
const sameSamples = (a: Float32Array, b: Frame) => {
  if (a.length !== b.length) return false;
  for (let n = 0; n < a.length; n++) if (a[n] !== b[n]) return false;
  return true;
};
export const seedOf = (frame: Frame) => {
  const kept = seeds.get(frame);
  if (kept && sameSamples(kept.samples, frame)) return kept.points;
  const points = seedPoints(frame);
  seeds.set(frame, { samples: Float32Array.from(frame), points });
  return points;
};

// the points of the frames Curve drew (a frame changed otherwise is another array: it has none, they come from its
// wave again). Undo gives a frame back with its points
const curves = new WeakMap<Frame, CurvePoint[]>();
export const curveOf = (frame: Frame) => curves.get(frame);
export const keepCurve = (frame: Frame, points: CurvePoint[]) => curves.set(frame, points);

// what a press at (px, py) hits, in px of a chart of width × height: a point, the ring of a segment (its middle,
// only on a segment wide enough), or nothing
export const POINT_HIT = 11;
export const RING_MIN_WIDTH = 26;
export const ringOf = (p: CurvePoint, q: CurvePoint) => ({
  x: (p.x + q.x) / 2,
  y: p.y + (q.y - p.y) * bendAt(p.c, 0.5),
});
// a point of the curve in px of the chart; `margin` px over the top (y 1) and under the bottom (y -1), as it draws them
const pxOf = (x: number, y: number, width: number, height: number, margin: number) => [
  x * width,
  height / 2 - y * (height / 2 - margin),
];
export const hitCurve = (
  points: readonly CurvePoint[],
  px: number,
  py: number,
  width: number,
  height: number,
  margin = 0
): { kind: 'point' | 'ring'; index: number } | null => {
  for (let j = 0; j < points.length; j++) {
    const [x, y] = pxOf(points[j].x, points[j].y, width, height, margin);
    if (Math.hypot(x - px, y - py) < POINT_HIT) return { kind: 'point', index: j };
  }
  for (let j = 0; j < points.length - 1; j++) {
    const p = points[j];
    const q = points[j + 1];
    if ((q.x - p.x) * width < RING_MIN_WIDTH) continue;
    const ring = ringOf(p, q);
    const [x, y] = pxOf(ring.x, ring.y, width, height, margin);
    if (Math.hypot(x - px, y - py) < POINT_HIT) return { kind: 'ring', index: j };
  }
  return null;
};

// the points between the ends a pointer passed over going from (ax, ay) to (bx, by), in px of the chart as hitCurve
// takes them: their indexes, the last first (to take them away one after the other)
export const pointsAlong = (
  points: readonly CurvePoint[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  height: number,
  margin = 0
) => {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const out: number[] = [];
  for (let j = points.length - 2; j >= 1; j--) {
    const [x, y] = pxOf(points[j].x, points[j].y, width, height, margin);
    const t = length2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
    if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < POINT_HIT) out.push(j);
  }
  return out;
};

// the least distance between two points along x: a sample of a frame (a jump keeps a point either side of it)
export const POINT_GAP = 1 / FRAME_SIZE;

// a point added at x (between the two around it, not on one), its index; -1 where there is no room
export const addPoint = (points: CurvePoint[], x: number, y: number) => {
  if (x < POINT_GAP || x > 1 - POINT_GAP) return -1;
  let j = 0;
  while (j < points.length - 1 && points[j + 1].x < x) j++;
  if (points[j + 1].x - x < POINT_GAP || x - points[j].x < POINT_GAP) return -1;
  points.splice(j + 1, 0, { x, y: clamp(y), c: 0 });
  return j + 1;
};

// the segments either side of point `index` (not an end) fitted to the wave as if the point were on it: a point just
// added, the segment of the wave it splits
export const fitAround = (points: CurvePoint[], index: number, frame: Frame) => {
  const p = points[index];
  const y = p.y;
  p.y = clamp(frame[Math.min(frame.length - 1, Math.round(p.x * frame.length))]);
  points[index - 1].c = fitBend(frame, points[index - 1], p);
  p.c = fitBend(frame, p, points[index + 1]);
  p.y = y;
};

// point `index` to (x, y): the ends move only up and down, together; one between them within its neighbours
export const movePoint = (points: CurvePoint[], index: number, x: number, y: number) => {
  const last = points.length - 1;
  const p = points[index];
  p.y = clamp(y);
  if (index > 0 && index < last)
    p.x = Math.min(points[index + 1].x - POINT_GAP, Math.max(points[index - 1].x + POINT_GAP, x));
  if (index === 0) points[last].y = p.y;
  if (index === last) points[0].y = p.y;
};

// the ring of segment `index` dragged to height y: its bend through it (a flat segment keeps its own)
export const bendSegment = (points: CurvePoint[], index: number, y: number) => {
  const p = points[index];
  const q = points[index + 1];
  const rise = q.y - p.y;
  if (Math.abs(rise) > 0.02) p.c = bendThrough((y - p.y) / rise);
};

// a point taken away (not an end); whether it was. With `frame` the segment it leaves (index - 1) fitted to the wave
// there
export const removePoint = (points: CurvePoint[], index: number, frame?: Frame) => {
  if (index <= 0 || index >= points.length - 1) return false;
  points.splice(index, 1);
  if (frame) points[index - 1].c = fitBend(frame, points[index - 1], points[index]);
  return true;
};
