import { fftOf } from './wave';

// the harmonics of one cycle as levels and phases, DC and the nyquist bin kept (the editor of the wavetables: its
// bars, what it does to a frame by its spectrum): x[n] = amp[0] + Σ amp[k]·sin(2πkn/N + phase[k]) + amp[N/2]·(-1)^n,
// k = 1..N/2 - 1; amp[0] and amp[N/2] signed, their phases 0. A phase of 0 is a sine, π/2 a cosine
// (`amp` and `phase` hold at least N/2 + 1 values)

const isPowerOfTwo = (size: number) => size >= 2 && (size & (size - 1)) === 0;

// the levels and the phases of `frame` (of any length: one not a power of two by a DFT, slow, rare: a table of
// another size than 2048 in a file)
export const analyze = (frame: ArrayLike<number>, amp: Float64Array, phase: Float64Array) => {
  const size = frame.length;
  const half = Math.floor(size / 2);
  if (!isPowerOfTwo(size)) {
    analyzeDft(frame, amp, phase);
    return;
  }
  const { fft, analysis } = fftOf(size);
  analysis.fill(0);
  fft.realTransform(analysis, frame);
  amp[0] = analysis[0] / size;
  phase[0] = 0;
  for (let k = 1; k < half; k++) {
    // the cosine and the sine amplitudes of harmonic k
    const a = (2 / size) * analysis[2 * k];
    const b = (-2 / size) * analysis[2 * k + 1];
    amp[k] = Math.sqrt(a * a + b * b);
    phase[k] = Math.atan2(a, b);
  }
  amp[half] = analysis[size] / size;
  phase[half] = 0;
};

const analyzeDft = (frame: ArrayLike<number>, amp: Float64Array, phase: Float64Array) => {
  const size = frame.length;
  const half = Math.floor(size / 2);
  let sum = 0;
  for (let n = 0; n < size; n++) sum += frame[n];
  amp[0] = sum / size;
  phase[0] = 0;
  for (let k = 1; k <= half; k++) {
    let a = 0;
    let b = 0;
    for (let n = 0; n < size; n++) {
      const angle = (2 * Math.PI * k * n) / size;
      a += frame[n] * Math.cos(angle);
      b += frame[n] * Math.sin(angle);
    }
    a *= 2 / size;
    b *= 2 / size;
    if (2 * k === size) {
      // the nyquist bin of an even size: a cosine of half the amplitude of the others
      amp[k] = a / 2;
      phase[k] = 0;
    } else {
      amp[k] = Math.sqrt(a * a + b * b);
      phase[k] = Math.atan2(a, b);
    }
  }
};

// a cycle of `size` samples (a power of two) from levels and phases (those of analyze; the harmonics above `count`
// left out, DC and the nyquist bin of `size` kept unless `count` is under them), into `out`
export const synthesize = <T extends Float32Array | Float64Array>(
  amp: ArrayLike<number>,
  phase: ArrayLike<number>,
  out: T,
  count = Infinity
): T => {
  const size = out.length;
  const half = size / 2;
  const { fft, spectrum, samples } = fftOf(size);
  spectrum.fill(0);
  spectrum[0] = size * amp[0];
  const top = Math.min(half - 1, count, amp.length - 1);
  // bin k is size/2 · (a - i·b) of the cosine a = A sin P and the sine b = A cos P, bin size - k its conjugate; the
  // inverse divides by size
  for (let k = 1; k <= top; k++) {
    const level = amp[k];
    if (level === 0) continue;
    const re = half * level * Math.sin(phase[k]);
    const im = -half * level * Math.cos(phase[k]);
    spectrum[2 * k] = re;
    spectrum[2 * k + 1] = im;
    spectrum[2 * (size - k)] = re;
    spectrum[2 * (size - k) + 1] = -im;
  }
  if (count >= half && amp.length > half) spectrum[size] = size * amp[half];
  fft.inverseTransform(samples, spectrum);
  for (let n = 0; n < size; n++) out[n] = samples[2 * n];
  return out;
};
