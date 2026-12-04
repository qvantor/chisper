import { AutoPoint, CLIP_BAR, CLIP_PPQ } from '@chisper/preset-schema';
import {
  copyPoints,
  curveThrough,
  duplicatePoints,
  eraseSpan,
  insertPoint,
  linePoints,
  middleLevel,
  movePoints,
  moveSegment,
  newStroke,
  pastePoints,
  removePoints,
  replaceSpan,
  scalePoints,
  setShape,
  strokePoints,
  strokeTo,
  thinPoints,
  tidyPoints,
} from './auto-edit';
import { lineLevel } from './track-auto';

const LENGTH = CLIP_BAR;
// a rise on a curve, a fall, a hold
const LINE: AutoPoint[] = [
  [0, 0, 3],
  [CLIP_PPQ, 1000],
  [2 * CLIP_PPQ, 200, 'hold'],
  [3 * CLIP_PPQ, 600],
];

// the levels of a line across the loop, every 12 ticks
const levels = (points: readonly AutoPoint[], from = 0, to = LENGTH) =>
  Array.from({ length: Math.floor((to - from) / 12) + 1 }, (_, i) => lineLevel(points, from + i * 12));

// the levels of two lines outside [from, to] alike (the edges of an edit keep the line around it)
const expectAround = (
  before: readonly AutoPoint[],
  after: readonly AutoPoint[],
  from: number,
  to: number
) => {
  for (let tick = 0; tick <= LENGTH; tick += 6) {
    if (tick >= from && tick <= to) continue;
    expect(lineLevel(after, tick)).toBeCloseTo(lineLevel(before, tick), 2);
  }
};

describe('the edits of a line', () => {
  it('keeps of a tick the first and the last point, of two alike the later one', () => {
    expect(
      tidyPoints([
        [10, 5],
        [0, 1],
        [10, 6],
        [10, 7, 'hold'],
        [20, 2],
        [20, 2, 1],
      ])
    ).toEqual([
      [0, 1],
      [10, 5],
      [10, 7, 'hold'],
      [20, 2, 1],
    ]);
  });

  it('puts a part in place of the line there, the line around it as it was', () => {
    const inner: AutoPoint[] = [
      [500, 300],
      [1500, 900],
    ];
    const next = replaceSpan(LINE, 500, 1500, inner, LENGTH);
    expectAround(LINE, next, 500, 1500);
    // a jump at each edge from the line to the part and back
    expect(lineLevel(next, 500)).toBeCloseTo(0.3);
    expect(lineLevel(next, 1499)).toBeCloseTo(0.9, 2);
    // the curve cut at the edge keeps its shape: k by its share
    expect(next[0]).toEqual([0, 0, Math.round(3 * (500 / CLIP_PPQ) * 100) / 100]);
  });

  it('takes a part as it is on a line of no points, adds no point at the start or the end of the loop', () => {
    expect(replaceSpan([], 0, 100, [[0, 500]], LENGTH)).toEqual([[0, 500]]);
    const next = replaceSpan(LINE, 0, LENGTH, [[0, 400]], LENGTH);
    expect(next).toEqual([[0, 400]]);
  });

  it('erases a part straight across from edge to edge, all of the line to none', () => {
    const next = eraseSpan(LINE, 1500, 900, LENGTH);
    expect(next).not.toBeNull();
    expectAround(LINE, next ?? [], 900, 1500);
    expect(next?.some(([tick]) => tick === CLIP_PPQ)).toBe(false);
    expect(eraseSpan(LINE, 0, LENGTH, LENGTH)).toEqual([]);
    expect(eraseSpan(LINE, 1000, 1100, LENGTH)).toBeNull();
  });

  it('adds a point on a curve cut in two shapes of its own', () => {
    const { points, index } = insertPoint(
      LINE,
      CLIP_PPQ / 2,
      Math.round(lineLevel(LINE, CLIP_PPQ / 2) * 1000)
    );
    expect(index).toBe(1);
    expect(points[0][2]).toBe(1.5);
    expect(points[1][2]).toBe(1.5);
    levels(points).forEach((level, i) => expect(level).toBeCloseTo(levels(LINE)[i], 2));
    // in a hold: two holds; past the last point: a point at its level, no shape
    expect(insertPoint(LINE, 2.5 * CLIP_PPQ, 200).points[3]).toEqual([2.5 * CLIP_PPQ, 200, 'hold']);
    expect(insertPoint(LINE, 3.5 * CLIP_PPQ, 700).points[4]).toEqual([3.5 * CLIP_PPQ, 700]);
    // on a point: a jump after it
    expect(insertPoint(LINE, CLIP_PPQ, 10)).toMatchObject({ index: 2 });
  });

  it('moves points together within their neighbours, never onto a jump', () => {
    expect(movePoints(LINE, [1], 5000, 0, LENGTH)?.[1][0]).toBe(2 * CLIP_PPQ);
    expect(movePoints(LINE, [1, 2], 10000, 0, LENGTH)?.map(([tick]) => tick)).toEqual([
      0,
      2 * CLIP_PPQ,
      3 * CLIP_PPQ,
      3 * CLIP_PPQ,
    ]);
    expect(movePoints(LINE, [3], 10000, 0, LENGTH)?.[3][0]).toBe(LENGTH);
    expect(movePoints(LINE, [0], -10, 0, LENGTH)).toBeNull();
    const jump: AutoPoint[] = [
      [0, 0],
      [100, 200],
      [100, 800],
      [300, 0],
    ];
    expect(movePoints(jump, [3], -1000, 0, LENGTH)?.[3][0]).toBe(101);
    // values within the levels, each
    expect(movePoints(LINE, [0, 1], 0, 300, LENGTH)?.map(([, value]) => value)).toEqual([
      300, 1000, 200, 600,
    ]);
    expect(movePoints(LINE, [1], 0, 0, LENGTH)).toBeNull();
  });

  it('moves a segment up or down: both its points, of a hold its own', () => {
    expect(moveSegment(LINE, 0, -100)?.map(([, value]) => value)).toEqual([0, 900, 200, 600]);
    expect(moveSegment(LINE, 2, 100)?.map(([, value]) => value)).toEqual([0, 1000, 300, 600]);
  });

  it('sets the shape of a segment, curves it through a level at its middle', () => {
    expect(setShape(LINE, 1, 'hold')?.[1]).toEqual([CLIP_PPQ, 1000, 'hold']);
    expect(setShape(LINE, 0, undefined)?.[0]).toEqual([0, 0]);
    expect(setShape(LINE, 3, 'hold')).toBeNull();
    const curved = curveThrough(LINE, 1, 0.8);
    expect(middleLevel(curved ?? [], 1)).toBeCloseTo(0.8, 2);
    expect(curveThrough(curved ?? [], 1, 0.6)?.[1]).toEqual([CLIP_PPQ, 1000]);
    expect(curveThrough(LINE, 2, 0.5)).toBeNull();
  });

  it('scales values from an anchor within the levels, takes points away', () => {
    expect(scalePoints(LINE, [1, 2, 3], 0.5, 200)?.map(([, value]) => value)).toEqual([0, 600, 200, 400]);
    expect(scalePoints(LINE, [1, 2], 3, 0)?.map(([, value]) => value)).toEqual([0, 1000, 600, 600]);
    expect(removePoints(LINE, [1, 2])).toEqual([LINE[0], LINE[3]]);
    expect(removePoints(LINE, [])).toBeNull();
  });

  it('copies points from the first one, pastes them in place of the line there, duplicates them after', () => {
    const copied = copyPoints(LINE, [2, 1]);
    expect(copied).toEqual({
      points: [
        [0, 1000],
        [CLIP_PPQ, 200],
      ],
      span: CLIP_PPQ,
    });
    const pasted = pastePoints(LINE, copied ?? { points: [], span: 0 }, 2.5 * CLIP_PPQ, LENGTH);
    expect(pasted?.selected.map((index) => pasted.points[index])).toEqual([
      [2.5 * CLIP_PPQ, 1000],
      [3.5 * CLIP_PPQ, 200],
    ]);
    // past the loop: those that fit
    expect(pastePoints(LINE, copied ?? { points: [], span: 0 }, LENGTH, LENGTH)?.selected).toHaveLength(1);
    const duplicated = duplicatePoints(LINE, [0, 1], CLIP_PPQ / 4, LENGTH);
    expect(duplicated?.points.slice(1, 4)).toEqual([
      [CLIP_PPQ, 1000],
      [CLIP_PPQ, 0, 3],
      [2 * CLIP_PPQ, 1000],
    ]);
    expect(duplicatePoints(LINE, [3], CLIP_PPQ / 4, LENGTH)?.points.at(-1)?.[0]).toBe(3.25 * CLIP_PPQ);
  });

  it('pastes one point as a point: on the segment there cut in its shapes, in place of the points of its tick', () => {
    const one = copyPoints([[0, 900]], [0]) ?? { points: [], span: 0 };
    // on a line
    const pasted = pastePoints(LINE, one, 1.5 * CLIP_PPQ, LENGTH);
    expect(pasted?.points).toEqual([LINE[0], LINE[1], [1.5 * CLIP_PPQ, 900], LINE[2], LINE[3]]);
    expect(pasted?.selected).toEqual([2]);
    // on a curve: each part its share of k
    expect(pastePoints(LINE, one, CLIP_PPQ / 2, LENGTH)?.points.slice(0, 3)).toEqual([
      [0, 0, 1.5],
      [CLIP_PPQ / 2, 900, 1.5],
      LINE[1],
    ]);
    // in a hold: two holds; on a point: in its place, its shape
    expect(pastePoints(LINE, one, 2.5 * CLIP_PPQ, LENGTH)?.points.slice(2, 4)).toEqual([
      LINE[2],
      [2.5 * CLIP_PPQ, 900, 'hold'],
    ]);
    expect(pastePoints(LINE, one, 2 * CLIP_PPQ, LENGTH)?.points).toEqual([
      LINE[0],
      LINE[1],
      [2 * CLIP_PPQ, 900, 'hold'],
      LINE[3],
    ]);
    // a jump copied: a jump
    const jump: AutoPoint[] = [
      [0, 0],
      [100, 200],
      [100, 800],
      [300, 0],
    ];
    const twice = pastePoints(jump, copyPoints(jump, [1, 2]) ?? one, 200, LENGTH);
    expect(twice?.points).toEqual([...jump.slice(0, 3), [200, 200], [200, 800], jump[3]]);
    expect(twice?.selected).toEqual([3, 4]);
  });

  it('duplicates one point a step after it, draws a line from a point to itself as a point', () => {
    const duplicated = duplicatePoints(LINE, [1], CLIP_PPQ / 4, LENGTH);
    expect(duplicated?.points.slice(1, 4)).toEqual([LINE[1], [1.25 * CLIP_PPQ, 1000], LINE[2]]);
    expect(duplicated?.selected).toEqual([2]);
    const last = duplicatePoints(LINE, [3], CLIP_PPQ / 4, LENGTH);
    expect(last?.points.slice(3)).toEqual([LINE[3], [3.25 * CLIP_PPQ, 600]]);
    expect(last?.selected).toEqual([4]);
    const { from, to, points } = linePoints(500, 300, 500, 700);
    expect(replaceSpan(LINE, from, to, points, LENGTH)).toContainEqual([500, 700, 1.44]);
  });

  it('draws steps on the grid, the cells skipped between two moves between their values', () => {
    const stroke = newStroke(CLIP_PPQ / 4, true);
    strokeTo(stroke, 10, 100);
    strokeTo(stroke, CLIP_PPQ - 10, 400);
    const { from, to, points } = strokePoints(stroke, LENGTH);
    expect([from, to]).toEqual([0, CLIP_PPQ]);
    expect(points).toEqual([
      [0, 100, 'hold'],
      [240, 200, 'hold'],
      [480, 300, 'hold'],
      [720, 400, 'hold'],
    ]);
  });

  it('draws a line through the grid, thinned, the last cell held to its end', () => {
    const stroke = newStroke(CLIP_PPQ / 4, false);
    strokeTo(stroke, 10, 100);
    strokeTo(stroke, CLIP_PPQ - 10, 400);
    strokeTo(stroke, 1.5 * CLIP_PPQ, 0);
    const { from, to, points } = strokePoints(stroke, LENGTH);
    expect([from, to]).toEqual([0, 1.75 * CLIP_PPQ]);
    expect(points).toEqual([
      [0, 100],
      [720, 400],
      [1440, 0],
      [1680, 0],
    ]);
  });

  it('draws a line off the grid, thinned', () => {
    const stroke = newStroke(4, false);
    for (let tick = 0; tick <= 400; tick += 4) strokeTo(stroke, tick, Math.round(tick * 2));
    const { from, to, points } = strokePoints(stroke, LENGTH);
    expect([from, to]).toEqual([0, 404]);
    expect(points).toEqual([
      [0, 0],
      [400, 800],
      [404, 800],
    ]);
  });

  it('draws a line from a point to another (Shift)', () => {
    expect(linePoints(500, 900, 100, 0)).toEqual({
      from: 100,
      to: 500,
      points: [
        [100, 0],
        [500, 900],
      ],
    });
  });

  it('thins runs of lines, keeps the shapes and the jumps', () => {
    const points: AutoPoint[] = [
      [0, 0],
      [10, 10],
      [20, 20],
      [30, 30, 'hold'],
      [40, 31],
      [40, 600],
      [50, 602],
      [60, 604],
      [70, 700],
    ];
    expect(thinPoints(points, 0.005)).toEqual([
      [0, 0],
      [30, 30, 'hold'],
      [40, 31],
      [40, 600],
      [60, 604],
      [70, 700],
    ]);
  });
});
