import { NOTE_CURVE_MAX, NOTE_POINTS_MAX, NotePoint, notePointsOf } from '@chisper/preset-schema';
import { curveShape } from '../common/envelope/envelope-curve';
import { noteCurveLevel } from '../common/envelope/note-curve';
import { insertPoint, movePoint, noteLine, removePoint, setCurve } from './note-edit';

const three: NotePoint[] = [
  [0, 0, 0],
  [0.5, 1, 2],
  [1, 0.5, 0],
];

describe('the edits of NOTE', () => {
  it('a point moves within its neighbours, the ends along the levels only, on a grid of 0.001', () => {
    expect(movePoint(three, 1, 0.3004, 0.75)).toEqual([three[0], [0.3, 0.75, 2], three[2]]);
    expect(movePoint(three, 1, 2, -1)).toEqual([three[0], [1, 0, 2], three[2]]);
    expect(movePoint(three, 0, 0.5, 0.25)).toEqual([[0, 0.25, 0], three[1], three[2]]);
    expect(movePoint(three, 2, 0.2, 1)).toEqual([three[0], three[1], [1, 1, 0]]);
    // where it is: nothing
    expect(movePoint(three, 1, 0.5, 1)).toBeNull();
    expect(movePoint(three, 0, 0.3, 0)).toBeNull();
  });

  it('the curve of a segment, with Alt every one by as much within the limit; the last point keeps none', () => {
    expect(setCurve(three, 0, -3)).toEqual([[0, 0, -3], three[1], three[2]]);
    expect(setCurve(three, 0, 3, true)).toEqual([[0, 0, 3], [0.5, 1, 5], three[2]]);
    expect(setCurve(three, 1, NOTE_CURVE_MAX, true)).toEqual([
      [0, 0, NOTE_CURVE_MAX - 2],
      [0.5, 1, NOTE_CURVE_MAX],
      three[2],
    ]);
    expect(setCurve(three, 1, 20)).toEqual([three[0], [0.5, 1, NOTE_CURVE_MAX], three[2]]);
    expect(setCurve(three, 1, 2)).toBeNull();
  });

  it('a point taken out: not the first nor the last', () => {
    expect(removePoint(three, 0)).toBeNull();
    expect(removePoint(three, 2)).toBeNull();
    expect(removePoint(three, 1)).toEqual([three[0], three[2]]);
  });

  it('a point added splits its segment, the curve of each part its share of the curve: the line stays where it was', () => {
    const added = insertPoint(three, 0.75, noteCurveLevel(three, 0.75));
    expect(added?.index).toBe(2);
    expect(added?.points).toEqual([
      three[0],
      [0.5, 1, 1],
      [0.75, expect.closeTo(noteCurveLevel(three, 0.75), 3), 1],
      three[2],
    ]);
    const points = added?.points ?? [];
    [0.6, 0.7, 0.8, 0.9].forEach((x) =>
      expect(noteCurveLevel(points, x)).toBeCloseTo(noteCurveLevel(three, x), 3)
    );
    expect(insertPoint(three, 0.25, 0.9)).toEqual({
      points: [three[0], [0.25, 0.9, 0], ...three.slice(1)],
      index: 1,
    });
    expect(insertPoint(three, 0, 0.5)).toBeNull();
    expect(insertPoint(three, 1, 0.5)).toBeNull();
    const many = Array.from({ length: NOTE_POINTS_MAX }, (_, i): NotePoint => [
      i / (NOTE_POINTS_MAX - 1),
      0,
      0,
    ]);
    expect(insertPoint(many, 0.5, 0.5)).toBeNull();
  });

  it('every list it gives is one the model takes', () => {
    const lists = [
      movePoint(three, 1, 1, 1),
      setCurve(three, 0, 11.99, true),
      removePoint(three, 1),
      insertPoint(three, 0.999, 1)?.points,
    ];
    lists.forEach((points) => expect(notePointsOf(points)).toEqual(points));
  });

  it('the line of the chart: a curved segment in steps, a straight one, a step at one x', () => {
    const step: NotePoint[] = [
      [0, 0, 3],
      [0.5, 1, 0],
      [0.5, 0.2, 0],
      [1, 0.2, 0],
    ];
    const line = noteLine(step, 4);
    expect(line).toEqual([
      [0, 0],
      ...[1, 2, 3, 4].map((i) => [0.125 * i, curveShape(3, i / 4)]),
      [0.5, expect.closeTo(0.2, 12)],
      [1, 0.2],
    ]);
  });
});
