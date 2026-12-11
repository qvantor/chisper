import { fxFilterResponse } from '../../../../test-utils/fxfilter-render';
import { FX_FILTER_PRESETS } from './fxfilter-presets';

const RATE = 48000;
const N = 1 << 14;

// dB of a preset at frequencies (each channel), as the core plays it: a quiet impulse through it, the DFT
const responseDb = (id: string, frequencies: number[], channel = 0) => {
  const preset = FX_FILTER_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(id);
  return fxFilterResponse(preset.params, RATE, frequencies, {
    amplitude: 0.001,
    n: N,
    channel,
    mix: preset.mix,
  });
};

describe('fxfilter presets', () => {
  it('has its 7 presets in their order', () => {
    expect(FX_FILTER_PRESETS.map(({ id }) => id)).toEqual([
      'default',
      'warm-ladder',
      'dark',
      'low-cut',
      'radio',
      'squelch',
      'wide',
    ]);
  });

  it('each does what it is named for', () => {
    // a gentle top cut: the lows as they are, 6 dB an octave over 425 Hz
    const [bass, corner, top] = responseDb('default', [60, 425, 6800]);
    expect(Math.abs(bass)).toBeLessThan(0.5);
    expect(corner).toBeLessThan(-2);
    expect(top).toBeLessThan(-20);
    // the lows kept (the pass band of the reference a little down by its resonance), the highs far down
    const [lows, highs] = responseDb('dark', [100, 5000]);
    expect(Math.abs(lows)).toBeLessThan(3.5);
    expect(highs - lows).toBeLessThan(-35);
    // the lows cut, the rest as it is
    const [rumble, body] = responseDb('low-cut', [30, 2000]);
    expect(rumble).toBeLessThan(-20);
    expect(Math.abs(body)).toBeLessThan(0.5);
    // a band: both ends far under its middle
    const [low, band, high] = responseDb('radio', [100, 1500, 12000]);
    expect(band - low).toBeGreaterThan(20);
    expect(band - high).toBeGreaterThan(20);
    // a resonant peak at its cutoff
    const [under, peak] = responseDb('squelch', [100, 900]);
    expect(peak - under).toBeGreaterThan(3);
    // each channel its cutoff: the left one brighter than the right one
    const [left] = responseDb('wide', [6000], 0);
    const [right] = responseDb('wide', [6000], 1);
    expect(left - right).toBeGreaterThan(6);
  });
});
