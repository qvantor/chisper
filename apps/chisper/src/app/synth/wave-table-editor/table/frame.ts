import { spectrum } from '@chisper/math';
import { frameHarmonics } from '../../common/wavetable/wavetable-mipmap';

// the frames of the editor and the arrays it works in: a frame of the table is never changed once in it (a new array
// for every frame an edit changes: the undo keeps the ones before, the frames no edit changed are shared), only the
// working copy of a stroke while it goes on

export type Frame = ArrayLike<number>;

// the samples of a frame the editor makes (the size of the tables of the library)
export const FRAME_SIZE = 2048;
// the harmonics of such a frame, 1023
export const FRAME_HARMONICS = FRAME_SIZE / 2 - 1;
// the level of Normalize: −0.1 dB
export const NORMALIZE_PEAK = 10 ** (-0.1 / 20);
// the level of a shape, a quick spectrum
export const SHAPE_PEAK = 0.95;

// the levels and the phases of a frame of FRAME_SIZE (and of any shorter one), its DC and nyquist bin with them
export interface Harmonics {
  amp: Float64Array;
  phase: Float64Array;
}
export const createHarmonics = (size = FRAME_SIZE): Harmonics => ({
  amp: new Float64Array(size / 2 + 1),
  phase: new Float64Array(size / 2 + 1),
});

// the spectrum of a frame into `into` (its levels past the frame's harmonics 0)
export const harmonicsOf = (frame: Frame, into: Harmonics) => {
  into.amp.fill(0);
  into.phase.fill(0);
  spectrum.analyze(frame, into.amp, into.phase);
  return into;
};

// a frame of FRAME_SIZE from harmonics (above `count` none)
export const frameOf = ({ amp, phase }: Harmonics, count = Infinity, out = new Float32Array(FRAME_SIZE)) =>
  spectrum.synthesize(amp, phase, out, count);

export const peakOf = (frame: Frame) => {
  let peak = 0;
  for (let n = 0; n < frame.length; n++) {
    const value = Math.abs(frame[n]);
    if (value > peak) peak = value;
  }
  return peak;
};

export const dcOf = (frame: Frame) => {
  let sum = 0;
  for (let n = 0; n < frame.length; n++) sum += frame[n];
  return frame.length ? sum / frame.length : 0;
};

// `frame` (in place) at the peak `target` (a silent one as it is)
export const scaleTo = <T extends Float32Array>(frame: T, target: number, peak = peakOf(frame)): T => {
  if (peak > 1e-9) {
    const gain = target / peak;
    for (let n = 0; n < frame.length; n++) frame[n] *= gain;
  }
  return frame;
};

// a peak over this clips (the status line tells it)
export const CLIP_PEAK = 1.0001;

// `frame` (in place) back within 0 dB where it went over, at the level of Normalize (a quieter one as it is): whether
// it was
export const fitFrame = (frame: Float32Array) => {
  const peak = peakOf(frame);
  if (peak <= CLIP_PEAK) return false;
  scaleTo(frame, NORMALIZE_PEAK, peak);
  return true;
};

// the arrays the spectrum of a frame is read into: of FRAME_SIZE for any shorter one, else of its size
const scratches = new Map<number, Harmonics>();
const scratchOf = (size: number) => {
  const key = Math.max(FRAME_SIZE, size);
  let scratch = scratches.get(key);
  if (!scratch) scratches.set(key, (scratch = createHarmonics(key)));
  return scratch;
};

// the harmonics of `fullFrame(frame)` into `into` (of FRAME_SIZE) without making it: of a frame of another length
// those the oscillator plays (up to FRAME_HARMONICS, not its nyquist bin), its DC kept; a longer one is read whole
// first (its bins past those of `into` none of them)
export const fullHarmonics = (frame: Frame, into: Harmonics) => {
  const size = frame.length;
  if (size > FRAME_SIZE) {
    const whole = harmonicsOf(frame, scratchOf(size));
    into.amp.set(whole.amp.subarray(0, into.amp.length));
    into.phase.set(whole.phase.subarray(0, into.phase.length));
  } else harmonicsOf(frame, into);
  if (size !== FRAME_SIZE) {
    const top = Math.min(FRAME_HARMONICS, frameHarmonics(frame));
    into.amp.fill(0, top + 1);
    into.phase.fill(0, top + 1);
  }
  return into;
};

// a frame of another length at FRAME_SIZE (its harmonics: fullHarmonics); a frame of FRAME_SIZE as it is
export const fullFrame = (frame: Frame): Frame =>
  frame.length === FRAME_SIZE ? frame : frameOf(fullHarmonics(frame, scratchOf(FRAME_SIZE)));

// the table with every frame at FRAME_SIZE (those of that size the same arrays): before its first edit
export const fullTable = (frames: readonly Frame[]) =>
  frames.every((frame) => frame.length === FRAME_SIZE) ? frames : frames.map(fullFrame);
