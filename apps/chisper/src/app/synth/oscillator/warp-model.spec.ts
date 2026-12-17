// first: the Math of JS as jsmath (test-utils/js-math.ts): the levels of the warp worked out as the core does
import '../../../test-utils/js-math';
import { warp } from '@chisper/math';
import { WARP_MODES } from '@chisper/preset-schema';
import { seeded } from '../../../test-utils/seeded';
import { wasmCore } from '../../../test-utils/wasm';
import type { CoreExports } from '../common/wasm/wasm-core';

// The map of the Warp the chart draws (libs/math/src/oscillator/warp.ts) against the one the voices play (warp.rs of
// dsp/wavetable-osc, osc_warp of its perf build): the same operations in f32, so the same bits. A change of one is
// made in the other; warp-measured.spec holds the map to the Audio Unit

interface WarpExports extends CoreExports {
  osc_command: () => number;
  osc_warp: (mode: number, knob: number, count: number) => void;
}

const core = wasmCore<WarpExports>('engine');
const CYCLE = 2 ** 32;
const MODES = [
  warp.WARP_BEND_UP,
  warp.WARP_BEND_DOWN,
  warp.WARP_BEND_BOTH,
  warp.WARP_PWM,
  warp.WARP_QUANTIZE,
  warp.WARP_SYNC,
  warp.WARP_PD_OSC,
];

// the phases through the map of the core, its param, levels and the seconds of the one-pole of its knob after them
const coreWarp = (mode: number, knob: number, phases: number[]) => {
  const command = new Float64Array(core.memory.buffer, core.osc_command() >>> 0, phases.length + 3);
  command.set(phases);
  core.osc_warp(mode, knob, phases.length);
  return [...command];
};

const chartWarp = (mode: number, knob: number, phases: number[]) => {
  const param = warp.warpParam(mode, knob);
  const mapped = warp.warpNeutral(mode, param)
    ? phases
    : phases.map((phase) => warp.warpSample(mode, param, phase));
  return [...mapped, param, warp.warpLevels(mode, param), warp.warpSmoothing(mode)];
};

describe('the warp of the chart', () => {
  it('has the modes of the presets in their order, Off first', () => {
    expect(WARP_MODES).toEqual(['off', 'bend+', 'bend-', 'bend+-', 'pwm', 'quantize', 'sync', 'pd-osc']);
    expect([warp.WARP_OFF, ...MODES]).toEqual(WARP_MODES.map((_, index) => index));
  });

  it.each(MODES)('maps every phase as the core does (mode %i)', (mode) => {
    const random = seeded(mode);
    // the phases of a cycle in steps, those around its edges and its middle, and at random
    const phases = [
      ...Array.from({ length: 1024 }, (_, j) => Math.floor((j * CYCLE) / 1024)),
      0,
      1,
      2 ** 31 - 1,
      2 ** 31,
      2 ** 31 + 1,
      CYCLE - 1,
      ...Array.from({ length: 1024 }, () => Math.floor(random() * CYCLE)),
    ];
    for (const knob of [0, 0.001, 0.1, 0.25, 0.5, 0.5001, 0.75, 0.9, 0.999, 1, random(), random()]) {
      expect(chartWarp(mode, knob, phases)).toEqual(coreWarp(mode, knob, phases));
    }
  });

  it('reads the knob of Sync as it is, the depth of PD through its own one-pole, the others through the one-pole', () => {
    expect(warp.warpSmoothing(warp.WARP_SYNC)).toBe(0);
    expect(warp.warpSmoothing(warp.WARP_PD_OSC)).toBe(warp.PD_SMOOTHING);
    expect(MODES.filter((mode) => warp.warpSmoothing(mode) === warp.WARP_SMOOTHING)).toHaveLength(5);
  });

  // PD: no map of the phase alone (the other oscillator moves it, as the voices read it); its param the depth of the
  // core, 8k⁴ cycles; the chart a cycle under the frame of the other one
  it('takes the depth of PD as the core does, and draws a cycle under the frame of the other oscillator', () => {
    expect([0, 0.25, 0.5, 1].map((knob) => warp.warpParam(warp.WARP_PD_OSC, knob))).toEqual([
      0, 0.03125, 0.5, 8,
    ]);
    const length = 256;
    const sine = Float64Array.from({ length }, (_, j) => Math.sin((2 * Math.PI * j) / length));
    const out = new Float64Array(length);
    // (a depth of 0, or no other oscillator: the frame as it is)
    expect([...warp.pdFrame(sine, sine, 1, 0, out)]).toEqual([...sine]);
    expect([...warp.pdFrame(sine, [], 1, 0.6, out)]).toEqual([...sine]);
    // a sine under a sine at its pitch, at 0.5: sin 2π(φ + 0.5 (1 + PD_GAIN sin 2πφ)), within the linear read
    warp.pdFrame(sine, sine, 1, 0.5, out);
    out.forEach((value, j) => {
      const phi = j / length;
      const ideal = Math.sin(2 * Math.PI * (phi + 0.5 * (1 + warp.PD_GAIN * Math.sin(2 * Math.PI * phi))));
      expect(Math.abs(value - ideal)).toBeLessThan(2e-3);
    });
    // the other one an octave up: m of twice the phase (its second harmonic of the cycle)
    warp.pdFrame(sine, sine, 2, 0.5, out);
    out.forEach((value, j) => {
      const phi = j / length;
      const ideal = Math.sin(2 * Math.PI * (phi + 0.5 * (1 + warp.PD_GAIN * Math.sin(4 * Math.PI * phi))));
      expect(Math.abs(value - ideal)).toBeLessThan(2e-3);
    });
  });

  it('leaves the phases of Off as they are, whatever the knob', () => {
    const phases = [0, 12345, 2 ** 31, CYCLE - 1];
    expect(coreWarp(warp.WARP_OFF, 0.7, phases)).toEqual([...phases, 0, 0, warp.WARP_SMOOTHING]);
    expect(chartWarp(warp.WARP_OFF, 0.7, phases)).toEqual([...phases, 0, 0, warp.WARP_SMOOTHING]);
  });
});
