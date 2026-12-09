import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { drawn, withElementSize } from '@chisper/ui-kit/test-utils';
import { NOTE_DOT_COLOR } from '@chisper/ui-kit';
import { NOTE_POINTS_MAX, NotePoint } from '@chisper/preset-schema';
import { SynthContext, SynthModule } from '../../common/modules/synth';
import { SynthCoreContext } from '../../common/modules/synth-core';
import { noteCurveLevel } from '../../common/envelope/note-curve';
import { NoteChart } from './note-chart';

// the chart is 308 × 60, padded by 4 px on every side for the points: the keys over 300 px, the levels over 52
const [WIDTH, HEIGHT] = [300, 52];
const three: NotePoint[] = [
  [0, 0, 0],
  [0.5, 1, 2],
  [1, 0.5, 0],
];

// jsdom has no PointerEvent: a mouse event with the pointer type name and a pointerId works for React and the
// document listeners of the drag; the plot is at 0, 0 (no layout), so px are client coordinates
const pointer = (type: string, target: EventTarget, [clientX, clientY]: [number, number], altKey = false) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
    altKey,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  act(() => {
    target.dispatchEvent(event);
  });
};

// the chart of the points with the voices that sound (x of each, the clock of a core moved by the spec)
const setup = (points: NotePoint[] = three) => {
  const onChange = jest.fn();
  const $voicesCount = new BehaviorSubject(0);
  let xs: number[] = [];
  const synth = [{ $voicesCount, voicing: { noteXs: () => xs } }, {}] as unknown as SynthModule;
  const audioCtx = { currentTime: 0, sampleRate: 48000 };
  const core = [{ audioCtx }, {}] as never;
  render(
    <SynthCoreContext.Provider value={core}>
      <SynthContext.Provider value={synth}>
        <NoteChart points={points} onChange={onChange} />
      </SynthContext.Provider>
    </SynthCoreContext.Provider>
  );
  const point = (n: number) => screen.getByRole('button', { name: `Point ${n}` });
  const handle = (n: number) => screen.getByRole('slider', { name: `Segment ${n} curve` });
  const drag = (target: Element, from: [number, number], [dx, dy]: [number, number], altKey = false) => {
    pointer('pointerdown', target, from);
    pointer('pointermove', document, [from[0] + dx, from[1] + dy], altKey);
    pointer('pointerup', document, [from[0] + dx, from[1] + dy]);
  };
  const sound = (next: number[]) =>
    act(() => {
      xs = next;
      $voicesCount.next(next.length);
    });
  const frame = () =>
    act(() => {
      jest.advanceTimersByTime(20);
    });
  return { onChange, point, handle, drag, sound, frame, dots: () => drawn(screen.getByTestId('note-dots')) };
};

describe('NoteChart', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    jest.useFakeTimers();
    restoreSize = withElementSize(308, 60);
  });
  afterEach(() => {
    restoreSize();
    jest.useRealTimers();
  });

  it('shows the points where they are, the point of the curve of each segment that moves the level', () => {
    const { point } = setup();
    expect([1, 2, 3].map((n) => point(n).getAttribute('transform'))).toEqual([
      `translate(0, ${HEIGHT})`,
      `translate(${WIDTH / 2}, 0)`,
      `translate(${WIDTH}, ${HEIGHT / 2})`,
    ]);
    expect(screen.getAllByRole('slider').map((slider) => slider.getAttribute('aria-valuenow'))).toEqual([
      '0',
      '2',
    ]);
  });

  it('a point dragged follows the pointer, the ends up and down only, the others within their neighbours', () => {
    const { point, drag, onChange } = setup();
    drag(point(2), [150, 0], [30, 13]);
    expect(onChange).toHaveBeenLastCalledWith([three[0], [0.6, 0.75, 2], three[2]]);
    // past the last one: at its x, a step
    drag(point(2), [150, 0], [400, 0]);
    expect(onChange).toHaveBeenLastCalledWith([three[0], [1, 1, 2], three[2]]);
    drag(point(1), [0, 52], [60, -26]);
    expect(onChange).toHaveBeenLastCalledWith([[0, 0.5, 0], three[1], three[2]]);
    drag(point(3), [300, 26], [-60, 26]);
    expect(onChange).toHaveBeenLastCalledWith([three[0], three[1], [1, 0, 0]]);
  });

  it('a double click takes a point out, not the first nor the last; one on the plot adds a point there', () => {
    const { point, onChange } = setup();
    fireEvent.doubleClick(point(1));
    fireEvent.doubleClick(point(3));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.doubleClick(point(2));
    expect(onChange).toHaveBeenLastCalledWith([three[0], three[2]]);
    fireEvent.doubleClick(screen.getByTestId('note-area'), { clientX: 75, clientY: 39 });
    // the curve of the segment it splits by their shares
    expect(onChange).toHaveBeenLastCalledWith([[0, 0, 0], [0.25, 0.25, 0], three[1], three[2]]);
  });

  it('no point is added past NOTE_POINTS_MAX', () => {
    const many = Array.from({ length: NOTE_POINTS_MAX }, (_, i): NotePoint => [
      i / (NOTE_POINTS_MAX - 1),
      0,
      0,
    ]);
    const { onChange } = setup(many);
    fireEvent.doubleClick(screen.getByTestId('note-area'), { clientX: 75, clientY: 39 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('the point of a segment curves it; with Alt/Option every segment by as much', () => {
    const points: NotePoint[] = [
      [0, 0, 1],
      [0.5, 1, -1],
      [1, 0, 0],
    ];
    const { handle, drag, onChange } = setup(points);
    const at = (n: number): [number, number] => {
      const [, x, y] =
        /translate\(([\d.-]+), ([\d.-]+)\)/.exec(handle(n).getAttribute('transform') ?? '') ?? [];
      return [Number(x), Number(y)];
    };
    drag(handle(1), at(1), [0, -6]);
    const [moved] = onChange.mock.lastCall ?? [];
    expect(moved[1]).toEqual(points[1]);
    const delta = moved[0][2] - 1;
    expect(delta).toBeGreaterThan(0);
    drag(handle(1), at(1), [0, -6], true);
    const [all] = onChange.mock.lastCall ?? [];
    expect(all[0][2]).toBeCloseTo(1 + delta, 9);
    expect(all[1][2]).toBeCloseTo(-1 + delta, 9);
    expect(all[2][2]).toBe(0);
  });

  it('paints a dot of each voice that sounds at its x on the curve, every frame it moves; none once they end', () => {
    const { sound, frame, dots } = setup();
    expect(dots()).toEqual([]);
    sound([0.25, 0.75]);
    frame();
    const painted = dots();
    expect(painted.map(({ arcs }) => arcs)).toEqual(
      [0.25, 0.75].map((x) => [
        {
          x: Math.round(x * WIDTH * 10) / 10,
          y: Math.round((1 - noteCurveLevel(three, x)) * HEIGHT * 10) / 10,
          radius: 3,
        },
      ])
    );
    expect(painted.every(({ style }) => style === NOTE_DOT_COLOR)).toBe(true);
    sound([0.5]);
    frame();
    expect(dots().map(({ arcs }) => arcs)).toEqual([[{ x: WIDTH / 2, y: 0, radius: 3 }]]);
    sound([]);
    expect(dots()).toEqual([]);
  });
});
