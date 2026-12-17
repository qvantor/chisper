import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { warp } from '@chisper/math';
import { HandleModulation } from '@chisper/ui-kit';
import { drawn, svgPath, withElementSize } from '@chisper/ui-kit/test-utils';
import { createOscillator } from '../../../../../test-utils/models';
import { OscillatorContext, OtherOscillatorContext } from '../../hooks';
import { Chart } from './chart';

// the chart pads x by -1 and y by 2: the wave spans 400 × 100
const [WIDTH, HEIGHT] = [400, 100];

// a frame of 8 samples (one cycle): the chart draws sample j at 50·j px, a value v at 50 - 50·v px
const FRAME = [-1, -0.5, 0, 0.5, 1, 0.5, 0, -0.5];

// Sync at 0.5: k = 1 + 15 · 0.5³ = 2.875, sample j at the phase 2.875 · j / 8 of the frame, wrapped (0, 2.875, 5.75,
// 0.625, 3.5, 6.375, 1.25, 4.125 of its samples), the next cycle from its sample 0 again (the path in tenths of a px)
const SYNCED = 'L0,100L50,28.1L100,43.8L150,84.4L200,12.5L250,59.4L300,68.8L350,3.1L400,100';
const AS_IT_IS = 'L0,100L50,75L100,50L150,25L200,0L250,25L300,50L350,75L400,100';

const waveLine = () =>
  svgPath(drawn(screen.getByTestId('wave-line')).find(({ op }) => op === 'stroke') ?? { points: [] });

const setup = (warpModulations?: HandleModulation[], other?: { frame: number[]; first: boolean }) => {
  const oscillator = createOscillator();
  const [, actions] = oscillator;
  act(() => actions.setWaveTable([FRAME]));
  const second = other && createOscillator(undefined, 'osc2');
  if (second && other) act(() => second[1].setWaveTable([other.frame]));
  render(
    <OscillatorContext.Provider value={oscillator}>
      <OtherOscillatorContext.Provider
        value={second && other ? { oscillator: second, first: other.first } : null}
      >
        <Chart warpModulations={warpModulations} />
      </OtherOscillatorContext.Provider>
    </OscillatorContext.Provider>
  );
  return Object.assign(actions, { other: second?.[1] });
};
// the path of a cycle of 8 values (the chart's: x 50 a sample, y 50 - 50 v, its first value again at the end)
const pathOf = (values: ArrayLike<number>) =>
  [...Array.from(values), values[0]]
    .map((value, j) => `L${50 * j},${Math.round(10 * (50 - 50 * value)) / 10}`)
    .join('');

describe('the wave of the chart through the Warp', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = withElementSize(WIDTH - 2, HEIGHT + 4);
  });
  afterEach(() => restore());

  it('draws the frame as it is while the Warp is Off, whatever its knob', () => {
    const actions = setup();
    act(() => actions.setWarp(0.8));
    expect(waveLine()).toContain('L0,100L50,75L100,50L150,25L200,0L250,25L300,50L350,75L400,100');
  });

  it('draws the frame as the voices read it: PWM squeezes it to the left, its first sample over the rest', () => {
    const actions = setup();
    act(() => {
      actions.setWarpMode(4);
      actions.setWarp(0.5);
    });
    // sample j at the phase 2j / 8 of the frame until it reaches the end, then its sample 0
    expect(waveLine()).toContain('L0,100L50,50L100,0L150,50L200,100L250,100L300,100L350,100L400,100');
  });

  it('draws the frame as the voices read it: Sync plays it k times a cycle, restarted with the cycle', () => {
    const actions = setup();
    act(() => actions.setWarpMode(6));
    // Sync at 0: k = 1, the frame as it is
    expect(waveLine()).toContain(AS_IT_IS);
    act(() => actions.setWarp(0.5));
    expect(waveLine()).toContain(SYNCED);
  });

  it('draws again as the knob or the mode moves, the frame as it is at a neutral knob', () => {
    const actions = setup();
    act(() => {
      actions.setWarpMode(3);
      actions.setWarp(0.1);
    });
    const bent = waveLine();
    expect(bent).not.toContain('L0,100L50,75L100,50L150,25L200,0');
    // Bend +/- at 0.5: no warp
    act(() => actions.setWarp(0.5));
    expect(waveLine()).toContain('L0,100L50,75L100,50L150,25L200,0L250,25L300,50L350,75L400,100');
    act(() => actions.setWarpMode(1));
    expect(waveLine()).not.toBe(bent);
  });

  // PD: the frame read where the other oscillator moves it (`pdFrame` of math: the frame of the other as it plays, at
  // its pitch over this one's)
  describe('PD of the other oscillator', () => {
    const OTHER = [0, 0.7, 1, 0.7, 0, -0.7, -1, -0.7];

    it('draws the frame moved by the other: as it is at 0, by its frame at a knob, by its pitch', () => {
      const actions = setup(undefined, { frame: OTHER, first: false });
      act(() => actions.setWarpMode(7));
      expect(waveLine()).toContain(AS_IT_IS);
      act(() => actions.setWarp(0.5));
      expect(waveLine()).toContain(pathOf(warp.pdFrame(FRAME, OTHER, 1, 0.5, new Float64Array(8))));
      act(() => actions.other?.setOscValue('octave', 1));
      expect(waveLine()).toContain(pathOf(warp.pdFrame(FRAME, OTHER, 2, 0.5, new Float64Array(8))));
    });

    it('draws the frame as it is without another oscillator', () => {
      const alone = setup();
      act(() => {
        alone.setWarpMode(7);
        alone.setWarp(0.5);
      });
      expect(waveLine()).toContain(AS_IT_IS);
    });

    it('draws the frame as it is while the other is off, or reads this one in turn as the second', () => {
      const actions = setup(undefined, { frame: OTHER, first: false });
      act(() => {
        actions.setWarpMode(7);
        actions.setWarp(0.5);
      });
      const moved = waveLine();
      expect(moved).not.toContain(AS_IT_IS);
      act(() => actions.other?.toggleActive());
      expect(waveLine()).toContain(AS_IT_IS);
      act(() => {
        actions.other?.toggleActive();
        actions.other?.setWarpMode(7);
      });
      expect(waveLine()).toContain(AS_IT_IS);
    });

    it('draws PD of the second while the first reads it in turn (the second reads the first)', () => {
      const actions = setup(undefined, { frame: OTHER, first: true });
      act(() => {
        actions.setWarpMode(7);
        actions.setWarp(0.5);
        actions.other?.setWarpMode(7);
      });
      expect(waveLine()).toContain(pathOf(warp.pdFrame(FRAME, OTHER, 1, 0.5, new Float64Array(8))));
    });
  });

  describe('while a route moves the knob', () => {
    let now = 0;
    beforeEach(() => {
      jest.useFakeTimers();
      jest.spyOn(performance, 'now').mockImplementation(() => now);
    });
    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });
    const tick = () =>
      act(() => {
        now += 16;
        jest.advanceTimersByTime(16);
      });

    it('draws the knob where the voices read it: the routes through the one-pole of the Warp', () => {
      let level = 0;
      const route = { id: 'lfo1', color: 'red', amount: 0.5, level: () => level, live: true };
      const actions = setup([route]);
      act(() => actions.setWarpMode(4));
      // PWM at 0: the frame as it is
      expect(waveLine()).toContain('L0,100L50,75L100,50L150,25L200,0L250,25L300,50L350,75L400,100');
      // the route to 0.5 at once: a frame later PWM short of it, then there
      level = 1;
      tick();
      const between = waveLine();
      expect(between).not.toContain('L0,100L50,75L100,50L150,25L200,0L250,25');
      expect(between).not.toContain('L0,100L50,50L100,0L150,50L200,100L250,100L300,100L350,100L400,100');
      for (let i = 0; i < 10; i++) tick();
      expect(waveLine()).toContain('L0,100L50,50L100,0L150,50L200,100L250,100L300,100L350,100L400,100');
    });

    it('draws the knob of Sync where the voices read it: its routes as they are, no one-pole', () => {
      let level = 0;
      const route = { id: 'lfo1', color: 'red', amount: 0.5, level: () => level, live: true };
      const actions = setup([route]);
      act(() => actions.setWarpMode(6));
      expect(waveLine()).toContain(AS_IT_IS);
      // the route to 0.5 at once: a frame later Sync there
      level = 1;
      tick();
      expect(waveLine()).toContain(SYNCED);
    });
  });
});
