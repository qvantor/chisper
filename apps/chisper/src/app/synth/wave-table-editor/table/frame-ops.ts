import {
  createHarmonics,
  dcOf,
  FRAME_HARMONICS,
  FRAME_SIZE,
  Frame,
  frameOf,
  harmonicsOf,
  NORMALIZE_PEAK,
  peakOf,
  scaleTo,
  SHAPE_PEAK,
} from './frame';

// what Process and Insert do to a frame of FRAME_SIZE: each gives a new array (the frame given stays as it is), in
// typed arrays, the spectrum of a scratch of the module (one call at a time)

const scratch = createHarmonics();

// a generator of numbers 0..1 from a seed: the same numbers for the same seed (Random phases, Noise); the seed mixed
// first (the finalizer of murmur3): of the seeds as they are two next to each other began alike (the first phase of
// Random phases 0.002 apart)
export const random = (seed: number) => {
  let state = seed >>> 0;
  state = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35);
  state = (state ^ (state >>> 16)) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

// the processes of the column Once (Normalize together is of several frames: normalizeTogether)
export type OnceProcess =
  'normalize' | 'dc' | 'invert' | 'reverse' | 'shift' | 'seal' | 'odd' | 'even' | 'fund' | 'zero' | 'random';

const copy = (frame: Frame) => Float32Array.from(frame);

// the frame from its spectrum changed by `change`, at its peak if `keepPeak`
const throughSpectrum = (
  frame: Frame,
  change: (amp: Float64Array, phase: Float64Array) => void,
  keepPeak = false
) => {
  harmonicsOf(frame, scratch);
  change(scratch.amp, scratch.phase);
  const out = frameOf(scratch);
  return keepPeak ? scaleTo(out, peakOf(frame)) : out;
};

// `seed`: the seed of Random phases (one for the frames of a run: their harmonics alike, a morph between them with no
// harmonic cancelled)
export const processFrame = (id: OnceProcess, frame: Frame, seed = 31): Float32Array => {
  const size = frame.length;
  const half = size / 2;
  switch (id) {
    case 'normalize':
      return scaleTo(copy(frame), NORMALIZE_PEAK);
    case 'dc': {
      const mean = dcOf(frame);
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = frame[n] - mean;
      return out;
    }
    case 'invert': {
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = -frame[n];
      return out;
    }
    case 'reverse': {
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = frame[size - 1 - n];
      return out;
    }
    case 'shift': {
      const out = new Float32Array(size);
      const by = size / 4;
      for (let n = 0; n < size; n++) out[n] = frame[(n + by) % size];
      return out;
    }
    case 'seal': {
      // the jump from the end of the cycle to its start spread over the cycle: a line of a mean of 0 added (its DC as
      // it was), each step of the cycle, the one at the end too, `step / size` more
      const step = frame[0] - frame[size - 1];
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = frame[n] + (step * (2 * n - size + 1)) / (2 * size);
      return out;
    }
    case 'odd':
    case 'even': {
      // half a cycle later the odd harmonics are upside down, the even ones as they were
      const sign = id === 'odd' ? -1 : 1;
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = (frame[n] + sign * frame[(n + half) % size]) / 2;
      return out;
    }
    case 'fund':
      return throughSpectrum(frame, (amp) => (amp[1] = 0));
    case 'zero':
      return throughSpectrum(frame, (_, phase) => phase.fill(0), true);
    case 'random': {
      const next = random(seed);
      return throughSpectrum(
        frame,
        (_, phase) => {
          for (let k = 1; k < phase.length - 1; k++) phase[k] = (next() * 2 - 1) * Math.PI;
        },
        true
      );
    }
  }
};

// Normalize together: the loudest of `frames` to −0.1 dB, the others by the same gain (the levels between them stay)
export const normalizeTogether = (frames: readonly Frame[]) => {
  let peak = 0;
  for (const frame of frames) peak = Math.max(peak, peakOf(frame));
  const gain = peak > 1e-9 ? NORMALIZE_PEAK / peak : 1;
  return frames.map((frame) => {
    const out = new Float32Array(frame.length);
    for (let n = 0; n < frame.length; n++) out[n] = frame[n] * gain;
    return out;
  });
};

// the processes with an amount (the column With amount): its knob, its range and step, its default for the first
// and the last frame of a run
export type AmountProcess = 'fold' | 'drive' | 'smooth' | 'lowpass' | 'tilt';

// the harmonics above `count` set to 0 (Clear above, Low pass)
export const clearAbove = (frame: Frame, count: number) => {
  harmonicsOf(frame, scratch);
  return frameOf(scratch, count);
};

// Low pass: the harmonics it keeps at an amount of 0..100, 1023 down to 1 by octaves
export const lowPassKeeps = (amount: number) =>
  Math.max(1, Math.round(Math.exp(Math.log(FRAME_HARMONICS) * (1 - amount / 100))));

// Smooth: the harmonic its highs roll off from (−3 dB there) at an amount of 0..100, 1024 down to 2 by octaves
export const smoothCorner = (amount: number) => Math.round(2 ** (10 - (9 * amount) / 100));

export const amountFrame = (id: AmountProcess, frame: Frame, amount: number): Float32Array => {
  const size = frame.length;
  switch (id) {
    case 'fold': {
      // a gain of 1..8, the wave folded back at ±1 (a triangle of the input)
      const gain = 1 + (7 * amount) / 100;
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) {
        const t = (((frame[n] * gain + 1) % 4) + 4) % 4;
        out[n] = t < 2 ? t - 1 : 3 - t;
      }
      return out;
    }
    case 'drive': {
      // a soft clip of a gain up to 20, at the level of a full scale input
      const gain = Math.max(1e-3, (20 * amount) / 100);
      const norm = Math.tanh(gain);
      const out = new Float32Array(size);
      for (let n = 0; n < size; n++) out[n] = Math.tanh(gain * frame[n]) / norm;
      return out;
    }
    case 'smooth': {
      // the highs rolled off from the corner, 12 dB an octave over it (a Butterworth of 2 poles on the levels): the
      // phases and DC as they were, nothing cut off
      if (amount <= 0) return copy(frame);
      const corner = smoothCorner(amount);
      return throughSpectrum(frame, (amp) => {
        for (let k = 1; k < amp.length; k++) amp[k] /= Math.sqrt(1 + (k / corner) ** 4);
      });
    }
    case 'lowpass':
      return clearAbove(frame, lowPassKeeps(amount));
    case 'tilt': {
      // each octave up `amount` dB louder (quieter under 0), DC out, the peak kept
      const exponent = amount / (20 * Math.log10(2));
      return throughSpectrum(
        frame,
        (amp) => {
          amp[0] = 0;
          for (let k = 1; k < amp.length - 1; k++) amp[k] *= k ** exponent;
        },
        true
      );
    }
  }
};

// the shapes of Insert, at the level of SHAPE_PEAK (the oscillator plays them band limited)
export type Shape = 'sine' | 'tri' | 'saw' | 'square' | 'noise';
export const shapeFrame = (shape: Shape): Float32Array => {
  const out = new Float32Array(FRAME_SIZE);
  const next = random(7);
  for (let n = 0; n < FRAME_SIZE; n++) {
    const x = n / FRAME_SIZE;
    out[n] =
      shape === 'sine'
        ? Math.sin(2 * Math.PI * x)
        : shape === 'tri'
          ? x < 0.25
            ? 4 * x
            : x < 0.75
              ? 2 - 4 * x
              : 4 * x - 4
          : shape === 'saw'
            ? 1 - 2 * x
            : shape === 'square'
              ? x < 0.5
                ? 1
                : -1
              : next() * 2 - 1;
  }
  return scaleTo(out, SHAPE_PEAK);
};

// the quick spectra of Harmonics: all harmonics at 1/n (a saw), the odd ones at 1/n (a square), at 1/n² (a
// triangle: every other one upside down), the first alone
export type QuickSpectrum = 'saw' | 'odd' | 'tri' | 'sine';
export const spectrumFrame = (kind: QuickSpectrum): Float32Array => {
  const { amp, phase } = scratch;
  amp.fill(0);
  phase.fill(0);
  for (let k = 1; k <= FRAME_HARMONICS; k++) {
    const odd = k % 2 === 1;
    amp[k] =
      kind === 'saw'
        ? 1 / k
        : kind === 'odd'
          ? odd
            ? 1 / k
            : 0
          : kind === 'tri'
            ? odd
              ? 1 / (k * k)
              : 0
            : k === 1
              ? 1
              : 0;
    if (kind === 'tri' && k % 4 === 3) phase[k] = Math.PI;
  }
  return scaleTo(frameOf(scratch), SHAPE_PEAK);
};

// the share of the energy of the harmonics above `count` in the frame's, dB (−Infinity: none)
export const energyAboveDb = (amp: ArrayLike<number>, harmonics: number, count: number) => {
  let above = 0;
  let total = 0;
  for (let k = 1; k <= harmonics; k++) {
    const energy = amp[k] * amp[k];
    total += energy;
    if (k > count) above += energy;
  }
  return above > 0 && total > 0 ? 10 * Math.log10(above / total) : -Infinity;
};
