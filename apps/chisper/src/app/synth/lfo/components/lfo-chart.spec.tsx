import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { drawn, withElementSize } from '@chisper/ui-kit/test-utils';
import { NOTE_DOT_COLOR } from '@chisper/ui-kit';
import { divisionIndex, LFO_DEFAULTS } from '@chisper/preset-schema';
import { createLfos, createModulation, createSynthCore } from '../../../../test-utils/models';
import { LfoContext, LfoParams } from '../../common/modules/lfos';
import { ModulationContext } from '../../common/modules/modulation';
import { SynthContext, SynthModule } from '../../common/modules/synth';
import { SynthCoreContext } from '../../common/modules/synth-core';
import type { FxNote } from '../../fx/effects/fx-modulation';
import { noteLfosOf } from '../../modulation/note-lfos';
import { lfoStream, stepValue } from '../../common/lfo/lfo-curve';
import { shapePoints } from '../lfo-shapes';
import { EXAMPLE_LEVELS, GLIDE_POINTS, HISTORY_STEPS, historySteps, MIN_STEPS } from '../step-history';
import { LfoChart } from './lfo-chart';

const RATE = 48000;
// the chart is 308 × 60, padded by 4 px on every side for the points: a cycle over 300 px, the levels over 52
const [WIDTH, HEIGHT] = [300, 52];

// the chart of LFO 1 with the models it reads: the routes, the LFOs, the last note of the synth and its voices, the
// clock of a core (moved by the spec)
const setup = (change: Partial<LfoParams> = {}) => {
  const modulation = createModulation();
  const lfos = createLfos(createSynthCore());
  // (the shape of the model too: the LFOs of the note run it, a change sent after LFO_STATE_INTERVAL)
  if (change.shape) {
    lfos[1].setShape('lfo1', change.shape);
    jest.advanceTimersByTime(1000);
  }
  const $fxNote = new BehaviorSubject<FxNote | null>(null);
  const $voicesCount = new BehaviorSubject(0);
  const noteLfos = noteLfosOf(RATE, lfos, $fxNote, modulation[0].$routes);
  noteLfos.follow();
  const synth = [{ $fxNote, $voicesCount, noteLfos: noteLfos.lfos }, {}] as unknown as SynthModule;
  const audioCtx = { currentTime: 0, sampleRate: RATE };
  const core = [{ audioCtx }, {}] as never;
  const onPointsChange = jest.fn();
  // the chart of these params of the LFO (the model's, changed)
  const chart = (params: Partial<LfoParams>) => (
    <SynthCoreContext.Provider value={core}>
      <SynthContext.Provider value={synth}>
        <LfoContext.Provider value={lfos}>
          <ModulationContext.Provider value={modulation}>
            <LfoChart
              id='lfo1'
              lfo={{ ...lfos[0].$lfos.value.lfo1, ...params }}
              onPointsChange={onPointsChange}
            />
          </ModulationContext.Provider>
        </LfoContext.Provider>
      </SynthContext.Provider>
    </SynthCoreContext.Provider>
  );
  const view = render(chart(change));
  // the chart again with more params changed (a knob turned)
  const rerender = (more: Partial<LfoParams>) => view.rerender(chart({ ...change, ...more }));
  const flat = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
  const play = (start: number) =>
    act(() => {
      $fxNote.next({ envelopes: [flat, flat, flat], start, release: null });
      $voicesCount.next(1);
    });
  const frame = () =>
    act(() => {
      jest.advanceTimersByTime(20);
    });
  // the dot on the canvas of the chart
  const dot = () => drawn(screen.getByTestId('lfo-dot'));
  return { modulation, audioCtx, play, frame, dot, rerender, $voicesCount, onPointsChange };
};

// jsdom has no PointerEvent: a mouse event with the pointer type name and a pointerId works for React and the
// document listeners of the drag
const pointer = (type: string, target: EventTarget, [clientX, clientY]: [number, number]) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  act(() => {
    target.dispatchEvent(event);
  });
};

describe('LfoChart', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    jest.useFakeTimers();
    restoreSize = withElementSize(308, 60);
  });
  afterEach(() => {
    restoreSize();
    jest.useRealTimers();
  });

  it('shows a shape of the LFO as its points: dragged, the shape goes as points', () => {
    const { onPointsChange } = setup();
    // the default sine: four curved quarters
    const points = screen.getAllByRole('button', { name: /^Point/ });
    expect(points.map((point) => point.getAttribute('transform'))).toEqual([
      'translate(0, 52)',
      'translate(75, 26)',
      'translate(150, 0)',
      'translate(225, 26)',
    ]);
    expect(screen.getAllByRole('slider')).toHaveLength(4);
    pointer('pointerdown', points[1], [75, 26]);
    pointer('pointermove', document, [75, 0]);
    pointer('pointerup', document, [75, 0]);
    expect(onPointsChange).toHaveBeenCalledWith(
      [
        [0, 0, -1.7],
        [0.25, 1, 1.7],
        [0.5, 1, -1.7],
        [0.75, 0.5, 1.7],
      ],
      undefined
    );
  });

  it('in env shades the part its loopback point loops: from the point to the end of the cycle', () => {
    const points: [number, number, number][] = [
      [0, 0, 0],
      [0.25, 1, 0],
      [0.5, 0.3, 0],
      [1, 0.8, 0],
    ];
    setup({ mode: 'env', points, loop: 2 });
    const rect = screen.getByTestId('lfo-loop').querySelector('rect');
    expect([rect?.getAttribute('x'), rect?.getAttribute('width')]).toEqual(['150', '150']);
    expect(screen.getByRole('button', { name: 'Point 3, loopback' })).toBeInTheDocument();
  });

  it('shades nothing out of env, nor without a loopback point', () => {
    const points: [number, number, number][] = [
      [0, 0, 0],
      [0.5, 1, 0],
    ];
    setup({ mode: 'retrig', points, loop: 1 });
    expect(screen.queryByTestId('lfo-loop')).toBeNull();
    expect(
      screen.getAllByRole('button', { name: /^Point/ }).map((point) => point.getAttribute('aria-label'))
    ).toEqual(['Point 1', 'Point 2']);
  });

  it('a right click on a point of a shape in env makes the shape points of its own and the point their loopback', () => {
    const { onPointsChange } = setup({ mode: 'env' });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Point 2' }));
    expect(onPointsChange).toHaveBeenCalledWith(shapePoints('sine'), 1);
  });

  it('paints the dot of the last note on its cycle while a route reads the LFO and voices sound', () => {
    const { modulation, audioCtx, play, frame, dot, $voicesCount } = setup();
    // no route reads it
    play(1);
    frame();
    expect(dot()).toEqual([]);
    act(() => modulation[1].addRoute('lfo1', 'osc1.wave'));
    // a sine of 0.5 s an eighth of a second after the note on: a quarter of the cycle, the middle level
    audioCtx.currentTime = 1.125;
    frame();
    // as the dot of a note on the chart of an envelope
    const [face, ...rest] = dot();
    expect(rest).toEqual([]);
    expect(face.arcs).toEqual([{ x: WIDTH / 4, y: HEIGHT / 2, radius: 3 }]);
    expect(face.style).toBe(NOTE_DOT_COLOR);
    // at the crest a quarter of a cycle later
    audioCtx.currentTime = 1.25;
    frame();
    expect(dot()[0].arcs).toEqual([{ x: WIDTH / 2, y: 0, radius: 3 }]);
    act(() => $voicesCount.next(0));
    expect(dot()).toEqual([]);
  });

  describe('S&H', () => {
    // the points of the line of its steps on their canvas (px across, the level back to 0..1; its area under it)
    const steps = () => drawn(screen.getByTestId('lfo-steps'));
    const levels = () =>
      (steps().find(({ op }) => op === 'stroke')?.points ?? []).map(([x, y]): [number, number] => [
        x,
        1 - y / HEIGHT,
      ]);
    // the steps over the chart at the default Rate (16 of 0.5 s) and one of them, the levels of its example from the
    // first of those (F), the points of a glide
    const SHOWN = historySteps(LFO_DEFAULTS.rate);
    const STEP = WIDTH / SHOWN;
    const E = EXAMPLE_LEVELS;
    const F = HISTORY_STEPS - SHOWN;
    const G = GLIDE_POINTS;
    // a point to 0.1 px across, its level within the 0.1 px of the height
    const near = ([x, level]: [number, number]) => [expect.closeTo(x, 0), expect.closeTo(level, 2)];

    it(`draws an example of ${SHOWN} steps before any played at its Rate, no points: jumps without Smooth`, () => {
      setup({ shape: 'random' });
      expect(SHOWN).toBe(16);
      expect(screen.queryAllByRole('button', { name: /^Point/ })).toEqual([]);
      const all = levels();
      expect(all).toHaveLength(2 * SHOWN);
      expect(all.slice(0, 4)).toEqual(
        (
          [
            [0, E[F]],
            [STEP, E[F]],
            [STEP, E[F + 1]],
            [2 * STEP, E[F + 1]],
          ] as [number, number][]
        ).map(near)
      );
      expect(all.at(-1)).toEqual(near([WIDTH, E[HISTORY_STEPS - 1]]));
      // as the line of an envelope, the area under it, the older steps paler
      const [area, line] = steps();
      expect([area.op, area.alpha, line.op, line.lineWidth]).toEqual(['fill', 0.12, 'stroke', 1]);
      // the lines of the levels, none of the quarters of a cycle (its steps go by)
      const grid = [...screen.getByTestId('lfo-chart').querySelectorAll('line')];
      expect(grid.filter((line) => line.hasAttribute('x2'))).toHaveLength(3);
      expect(grid.filter((line) => !line.hasAttribute('x2'))).toEqual([]);
    });

    it('glides over all of a step at the top of Smooth, half of it at a sixteenth (its travel)', () => {
      setup({ shape: 'random', smooth: 0.5 });
      const all = levels();
      // each step its glide (the second from the level of the first)
      expect(all).toHaveLength(SHOWN * (G + 1));
      expect(all[G + 1 + G / 2]).toEqual(near([STEP * 1.5, (E[F] + E[F + 1]) / 2]));
    });

    it('draws a half way at the middle of its glide at a sixteenth of the top (half the travel of the knob)', () => {
      setup({ shape: 'random', smooth: 0.5 / 16 });
      const all = levels();
      expect(all).toHaveLength(SHOWN * (G + 2));
      expect(all[G + 2 + G / 2]).toEqual(near([STEP * 1.25, (E[F] + E[F + 1]) / 2]));
      expect(all.at(-1)).toEqual(near([WIDTH, E[HISTORY_STEPS - 1]]));
    });

    // the x of the second step shown and the count of the steps of a line of jumps
    const shown = () => {
      const all = levels();
      return { count: all.length / 2, second: all[1][0] };
    };

    it('shows fewer and wider steps at a slower Rate, all it keeps at a fast one, as the knob turns', () => {
      const { rerender } = setup({ shape: 'random', rate: 1 });
      expect(shown()).toEqual({ count: 8, second: WIDTH / 8 });
      // 10 steps
      rerender({ rate: 0.8 });
      expect(shown()).toEqual({ count: 10, second: WIDTH / 10 });
      // 9.6: the one its left edge cuts too
      rerender({ rate: 0.8 / 0.96 });
      expect(shown()).toEqual({ count: 10, second: expect.closeTo(WIDTH * (0.6 / 9.6), 0) });
      rerender({ rate: 0.1 });
      expect(shown()).toEqual({ count: HISTORY_STEPS, second: expect.closeTo(WIDTH / HISTORY_STEPS, 0) });
      rerender({ rate: 10 });
      expect(shown()).toEqual({ count: MIN_STEPS, second: WIDTH / MIN_STEPS });
    });

    it('takes the seconds of the division of Rate at the tempo in BPM', () => {
      // a bar at 120 BPM: 2 s
      setup({ shape: 'random', bpm: true, div: divisionIndex('1 bar') });
      expect(shown()).toEqual({ count: MIN_STEPS, second: WIDTH / MIN_STEPS });
    });

    it('draws the last steps of the last note while a route reads it and voices sound; they stay between notes', () => {
      const { modulation, audioCtx, play, frame, dot, $voicesCount } = setup({ shape: 'random' });
      act(() => modulation[1].addRoute('lfo1', 'osc1.wave'));
      play(1);
      // cycles of 0.5 s from the note on, a frame every fifth of a cycle from a fifth into its first: 4 cycles played
      for (let t = 1.1; t < 3.15; t += 0.1) {
        audioCtx.currentTime = t;
        frame();
      }
      const stream = lfoStream(0, 0);
      const all = levels();
      expect(all[0][0]).toBeCloseTo(WIDTH - 4 * STEP, 0);
      expect(all.at(-1)?.[0]).toBe(WIDTH);
      // its steps 0 to 4, one after another
      const runs = all.map(([, level]) => level).filter((level, i, list) => i === 0 || level !== list[i - 1]);
      expect(runs).toHaveLength(5);
      runs.forEach((level, k) => expect(level).toBeCloseTo(stepValue(stream, k), 2));
      // the dot at their end, on the level that plays
      expect(dot()[0].arcs).toEqual([
        { x: WIDTH, y: expect.closeTo((1 - stepValue(stream, 4)) * HEIGHT, 0), radius: 3 },
      ]);
      // between notes they stay
      act(() => $voicesCount.next(0));
      expect(dot()).toEqual([]);
      expect(levels()).toEqual(all);
    });
  });

  it('paints no dot while the routes of the LFO are switched off', () => {
    const { modulation, audioCtx, play, frame, dot } = setup();
    act(() => modulation[1].addRoute('lfo1', 'osc1.wave'));
    act(() => modulation[1].setOff('lfo1', 'osc1.wave', true));
    play(1);
    audioCtx.currentTime = 1.125;
    frame();
    expect(dot()).toEqual([]);
    act(() => modulation[1].setOff('lfo1', 'osc1.wave', false));
    frame();
    expect(dot()[0].arcs).toEqual([{ x: WIDTH / 4, y: HEIGHT / 2, radius: 3 }]);
  });
});
