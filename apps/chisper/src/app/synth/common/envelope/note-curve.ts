import type { NotePoint } from '@chisper/preset-schema';
import { segmentAt } from '../lfo/lfo-curve';
import { curveShape } from './envelope-curve';

// NOTE (key tracking), a source of the routes: the key of a note through the curve of its points. Main thread,
// worklets and specs alike; the core works the curve out at the points of a glide by the same sums (NoteCurve of
// dsp/wavetable-osc/src/note.rs: its bits)

// the top of the keys: MIDI note 127 is 1, the others their share of 128 (C4 0.46875)
const TOP = 127;

// x of the MIDI note of a key (not its bend, not the octave of an oscillator): note / 128, 127 and over 1, none
// under 0
export const noteX = (midiNote: number) => (midiNote >= TOP ? 1 : Math.max(0, midiNote / 128));

// the level of the curve of `points` at x (0..1): the segment from the last point at or before x (a step: the later
// point) to the next one, curved by its k; at the last point its level
export const noteCurveLevel = (points: readonly NotePoint[], x: number) => {
  const j = segmentAt(points, x);
  const [x0, y0, k] = points[j];
  if (j === points.length - 1) return y0;
  const [x1, y1] = points[j + 1];
  return y0 + (y1 - y0) * curveShape(k, (x - x0) / (x1 - x0));
};
