import FFT from 'fft.js';
import { renderStereo } from '../../../../test-utils/fx-render';
import { wasmCore } from '../../../../test-utils/wasm';
import type { UnitExports } from '../wasm/stereo-core';
import { createClipperWasm } from './clipper-wasm';
import { KNEE, KNEE_DB } from './clipper-params';
import { CEILING } from './limiter-params';

const SAMPLE_RATE = 48000;
const BLOCK = 128;
// the largest sample a Float32Array output can hold at the ceiling
const MAX_SAMPLE = Math.fround(CEILING);

const core = wasmCore<UnitExports>('engine');

// the soft clip on both channels in render quanta (the right channel the left one turned over)
const render = (input: Float32Array) => {
  const clipper = createClipperWasm(core);
  const { left: L, right: R } = renderStereo({ ...clipper, set: () => undefined, idle: false }, [
    input,
    input.map((x) => -x),
  ]);
  return { L, R, latency: clipper.latency };
};

// the curve in doubles (the core works it out in f32 lanes, its tanh a rational: within 3e-7 of it)
const softClip = (x: number) => {
  const a = Math.abs(x);
  if (!Number.isFinite(x)) return 0;
  if (a <= KNEE) return x;
  const room = MAX_SAMPLE - KNEE;
  return Math.sign(x) * Math.min(MAX_SAMPLE, KNEE + room * Math.tanh((a - KNEE) / room));
};

// the power spectrum of N samples; a sine of an odd bin: its harmonics on the bins of its multiples, what folds back
// from over the nyquist between them
const N = 8192;
const spectrum = (data: Float32Array) => {
  const fft = new FFT(N);
  const out = fft.createComplexArray();
  fft.realTransform(out, Array.from(data.subarray(0, N)));
  return Array.from({ length: N / 2 }, (_, k) => out[2 * k] ** 2 + out[2 * k + 1] ** 2);
};
const db = (power: number) => 10 * Math.log10(power + 1e-300);

// a sine near `freq` (an odd bin) at `dbfs`, N samples
const sine = (freq: number, dbfs: number) => {
  const bin = 2 * Math.floor((freq * N) / SAMPLE_RATE / 2) + 1;
  const gain = 10 ** (dbfs / 20);
  return {
    bin,
    data: Float32Array.from({ length: N }, (_, i) => gain * Math.sin((2 * Math.PI * bin * i) / N)),
  };
};

// the loudest alias (a bin no harmonic is on) under the fundamental, dB
const worstAlias = (output: Float32Array, bin: number) => {
  const power = spectrum(output);
  let worst = 0;
  power.forEach((value, k) => {
    if (k > 0 && k % bin !== 0) worst = Math.max(worst, value);
  });
  return db(worst) - db(power[bin]);
};

// a hard clip at the ceiling, the curve the soft clip is measured against
const hardClip = (input: Float32Array) => input.map((x) => Math.max(-MAX_SAMPLE, Math.min(MAX_SAMPLE, x)));

describe('the soft clip of the master', () => {
  it('has its knee at -3 dBFS and no latency', () => {
    expect(KNEE_DB).toBe(-3);
    expect(20 * Math.log10(KNEE)).toBeCloseTo(-3, 6);
    expect(render(new Float32Array(BLOCK)).latency).toBe(0);
  });

  it('passes every sample under the knee as it is, to the bit', () => {
    // a ramp up to the knee and down to its negative, the knee itself and a denormal
    const input = Float32Array.from({ length: 4001 }, (_, i) => KNEE * Math.cos((Math.PI * i) / 4000));
    input[17] = 1e-40;
    input[18] = -0;
    const { L, R } = render(input);
    expect(new Uint32Array(L.buffer)).toEqual(new Uint32Array(input.buffer));
    expect(new Uint32Array(R.buffer)).toEqual(new Uint32Array(input.map((x) => -x).buffer));
  });

  it('bends what is over the knee up to the ceiling, the curve of its tanh, odd and never over the ceiling', () => {
    const input = Float32Array.from({ length: 5001 }, (_, i) => -16 + (32 * i) / 5000);
    const { L, R } = render(input);
    let before = -Infinity;
    input.forEach((x, i) => {
      expect(Math.abs(L[i] - softClip(x))).toBeLessThan(3e-7);
      expect(R[i]).toBe(-L[i]);
      expect(Math.abs(L[i])).toBeLessThanOrEqual(MAX_SAMPLE);
      expect(Math.abs(L[i])).toBeLessThanOrEqual(Math.abs(x));
      // (monotonic within the rounding of its rational tanh)
      expect(L[i]).toBeGreaterThanOrEqual(before - 3e-7);
      before = L[i];
    });
    expect(Math.max(...L)).toBe(MAX_SAMPLE);
    expect(Math.min(...L)).toBe(-MAX_SAMPLE);
  });

  it('is smooth at the knee: its slope there goes on as the line under it', () => {
    const step = 1e-3;
    const input = Float32Array.from([KNEE - step, KNEE, KNEE + step, KNEE + 2 * step]);
    const { L } = render(input);
    const [under, over, further] = [L[1] - L[0], L[2] - L[1], L[3] - L[2]];
    expect(over / under).toBeCloseTo(1, 2);
    // (its curvature 0 at the knee: the second step as the first, within a part in a thousand)
    expect(Math.abs(further / over - 1)).toBeLessThan(2e-3);
  });

  it('takes NaN and ±Infinity as 0', () => {
    const input = Float32Array.from([NaN, Infinity, -Infinity, 0.5, NaN]);
    const { L, R } = render(input);
    expect([...L]).toEqual([0, 0, 0, 0.5, 0]);
    expect([...R]).toEqual([0, 0, 0, -0.5, 0]);
  });

  // what it does with no oversampling (the core renders each sample alone): the loudest alias of a sine over the
  // knee, dB under its fundamental, as measured at its knee (a regression of the curve would raise them; 1 dB of
  // room), and how much under those of a hard clip at the ceiling (the aliases of a high note are those of a clip:
  // the curve bends what folds back from over the nyquist alike)
  it.each([
    // (a hard clip: -57.8, -52.8, -32.3, -16.5)
    { freq: 1000, dbfs: 3, at: -74.7, under: 15 },
    { freq: 1000, dbfs: 6, at: -61.1, under: 7 },
    { freq: 5000, dbfs: 3, at: -34.7, under: 2 },
    { freq: 10000, dbfs: 3, at: -16.9, under: 0 },
  ])(
    'keeps the aliases of a sine of $freq Hz at +$dbfs dBFS where they were measured',
    ({ freq, dbfs, at, under }) => {
      const { bin, data } = sine(freq, dbfs);
      const { L } = render(data);
      const soft = worstAlias(L, bin);
      expect(soft).toBeLessThan(at + 1);
      expect(soft).toBeLessThan(worstAlias(hardClip(data), bin) - under);
    }
  );
});
