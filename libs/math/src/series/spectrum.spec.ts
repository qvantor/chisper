import { analyze, synthesize } from './spectrum';
import { realWithImag } from './wave';

const cycle = (size: number, fn: (phase: number) => number) =>
  Float64Array.from({ length: size }, (_, n) => fn((2 * Math.PI * n) / size));

const arrays = (size: number) => ({
  amp: new Float64Array(size / 2 + 1),
  phase: new Float64Array(size / 2 + 1),
});

describe('spectrum', () => {
  it('reads a sine as harmonic 1 at phase 0 and a cosine at π/2', () => {
    const { amp, phase } = arrays(64);
    analyze(
      cycle(64, (t) => 0.5 * Math.sin(3 * t) + 0.25 * Math.cos(5 * t)),
      amp,
      phase
    );
    expect(amp[3]).toBeCloseTo(0.5, 12);
    expect(phase[3]).toBeCloseTo(0, 12);
    expect(amp[5]).toBeCloseTo(0.25, 12);
    expect(phase[5]).toBeCloseTo(Math.PI / 2, 12);
    expect(amp[1]).toBeCloseTo(0, 12);
  });

  it('keeps DC and the nyquist bin, signed', () => {
    const { amp, phase } = arrays(16);
    analyze(
      cycle(16, (t) => -0.3 + 0.2 * Math.cos(8 * t)),
      amp,
      phase
    );
    expect(amp[0]).toBeCloseTo(-0.3, 12);
    expect(amp[8]).toBeCloseTo(0.2, 12);
  });

  it('gives the cycle back', () => {
    const frame = cycle(
      2048,
      (t) => 0.1 + Math.sin(t) * 0.6 + 0.3 * Math.sin(7 * t + 1) - 0.05 * Math.cos(1024 * t)
    );
    const { amp, phase } = arrays(2048);
    analyze(frame, amp, phase);
    const out = synthesize(amp, phase, new Float64Array(2048));
    out.forEach((value, n) => expect(value).toBeCloseTo(frame[n], 10));
  });

  it('leaves out the harmonics above count, DC stays', () => {
    const { amp, phase } = arrays(64);
    analyze(
      cycle(64, (t) => 0.2 + Math.sin(t) + Math.sin(9 * t)),
      amp,
      phase
    );
    const out = synthesize(amp, phase, new Float64Array(64), 4);
    const expected = cycle(64, (t) => 0.2 + Math.sin(t));
    out.forEach((value, n) => expect(value).toBeCloseTo(expected[n], 10));
  });

  it('reads a length that is not a power of two by a DFT, as the FFT would', () => {
    const fn = (t: number) => 0.4 * Math.sin(2 * t + 0.3) + 0.1;
    const odd = arrays(24);
    analyze(cycle(24, fn), odd.amp, odd.phase);
    const even = arrays(32);
    analyze(cycle(32, fn), even.amp, even.phase);
    expect(odd.amp[0]).toBeCloseTo(even.amp[0], 10);
    expect(odd.amp[2]).toBeCloseTo(even.amp[2], 10);
    expect(odd.phase[2]).toBeCloseTo(even.phase[2], 10);
  });

  it('agrees with realWithImag, whose FFT it shares', () => {
    const frame = cycle(256, (t) => Math.sin(t) + 0.5 * Math.cos(3 * t));
    const [real, imag] = realWithImag(frame);
    const { amp, phase } = arrays(256);
    analyze(frame, amp, phase);
    for (const k of [1, 3]) expect(amp[k]).toBeCloseTo(Math.hypot(real[k], imag[k]), 12);
    // realWithImag again, its buffer reused: the same numbers
    expect(realWithImag(frame)).toEqual([real, imag]);
  });
});
