import { number } from '@chisper/math';
import { MAX_DRIVE } from './distortion-params';

export interface DistortionMode {
  id: string;
  label: string;
  // the transfer curve, run on the 4× oversampled signal: x the driven point (the input × the gain of the
  // drive), `drive` the knob (dB). Odd, rising, within ±1 of an input within full scale. The clips don't read the drive: their slope is 1 at 0, so
  // quiet signals pass unchanged and the drive alone sets how hard the curve is hit. A measured mode (the tube)
  // takes the knob as a place on its travel and works its curve out of it: its slope at 0 and its ceiling are
  // those of the reference at that drive
  shape: (x: number, drive: number) => number;
  // whether a makeup gain keeps the loudness of a note at every drive (MAKEUP_TABLES of the core); without it
  // the level is the curve's own, as measured
  makeup: boolean;
  // the drive (dB) its icon is drawn at, where its curve is told from the others at a glance (none: ICON_DRIVE of
  // the icons)
  iconDrive?: number;
  // the curve over a block of points: out[i] = shape(points[i], drive) × gains[i], added to out[i] when
  // `add` (the chart, every frame while Drive is modulated). Each mode has a loop of its own, so its curve is
  // inlined into it: a loop shared by the modes would call them through one polymorphic site, and V8 boxes every
  // number such a call returns
  shapeBlock: (
    points: Float64Array,
    gains: Float64Array,
    length: number,
    out: Float64Array,
    add: boolean,
    drive: number
  ) => void;
}

const hardClip = (x: number) => Math.max(-1, Math.min(1, x));

// The tube, measured (dsp/measurements/distortion-modes.json, scripts/distortion-fit/fit.mjs): the input x
// before the drive through x / (A + B·|x|), A = 2·(1 - q) and B = TUBE_KNEE·q lines of the drive, q = TUBE_TOP
// of its travel. No drive is half of the input; the top a gain of 33 dB under a ceiling of 0.83. Odd, no memory
// (tube_law of dsp/distortion/src/lib.rs: the same operations)
export const TUBE_TOP = 0.989;
export const TUBE_KNEE = 1.212;
export const tubeLaw = (drive: number): [floor: number, knee: number] => {
  const q = TUBE_TOP * (number.thresholds(drive, 0, MAX_DRIVE) / MAX_DRIVE);
  return [2 * (1 - q), TUBE_KNEE * q];
};
// (on a driven point: A times the gain of the drive, as the core has it on the points its chains share)
const tube = (x: number, drive: number) => {
  const [floor, knee] = tubeLaw(drive);
  return x / (10 ** (drive / 20) * floor + knee * Math.abs(x));
};

// the mode param is an index into this list: new modes are appended, the indexes are saved in presets.
// A curve with an even part (asymmetric) would add DC, which the DC blocker of the core takes away; one that is
// not a curve (bitcrush: sample and hold at a lower rate) a state of its own
export const DISTORTION_MODES: DistortionMode[] = [
  // tanh: rounds the peaks off, odd harmonics fading with their order
  {
    id: 'soft',
    label: 'Soft clip',
    shape: Math.tanh,
    makeup: true,
    shapeBlock: (points, gains, length, out, add) => {
      for (let i = 0; i < length; i++) {
        const y = Math.tanh(points[i]) * gains[i];
        out[i] = add ? out[i] + y : y;
      }
    },
  },
  // cuts at ±1: square edges, bright odd harmonics
  {
    id: 'hard',
    label: 'Hard clip',
    shape: hardClip,
    makeup: true,
    shapeBlock: (points, gains, length, out, add) => {
      for (let i = 0; i < length; i++) {
        const y = hardClip(points[i]) * gains[i];
        out[i] = add ? out[i] + y : y;
      }
    },
  },
  // a line that bends from the start and never goes flat: at no drive half of the input, clean; more drive
  // steepens its start and lowers its bend (towards a square at the top), odd harmonics that fall off slowly
  {
    id: 'tube',
    label: 'Tube',
    shape: tube,
    makeup: false,
    iconDrive: 11.5,
    shapeBlock: (points, gains, length, out, add, drive) => {
      const [floor, knee] = tubeLaw(drive);
      const a = 10 ** (drive / 20) * floor;
      for (let i = 0; i < length; i++) {
        const y = (points[i] / (a + knee * Math.abs(points[i]))) * gains[i];
        out[i] = add ? out[i] + y : y;
      }
    },
  },
];

export const modeIndex = (value: number) =>
  number.thresholds(Math.round(value), 0, DISTORTION_MODES.length - 1);
