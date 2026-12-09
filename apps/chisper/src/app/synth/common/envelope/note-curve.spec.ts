import '../../../../test-utils/js-math';
import { NOTE_CURVE_MAX, NotePoint } from '@chisper/preset-schema';
import { wasmCore } from '../../../../test-utils/wasm';
import { seeded } from '../../../../test-utils/seeded';
import { coreNoteCurveLevel, createOscScope, OscExports } from '../wavetable/wavetable-osc-wasm';
import { glideLinear, glideShare, glideValue } from '../modules/glide';
import { curveShape } from './envelope-curve';
import { noteCurveLevel, noteX } from './note-curve';

// NOTE: x of the key of a note (its MIDI note / 128, 127 and over 1) through the curve of its points; the core works
// the curve out at the points of a glide by the same sums (NoteCurve of note.rs)

const scope = createOscScope(wasmCore<OscExports>('engine'));

describe('NOTE', () => {
  it('x is the MIDI note / 128, 127 and over 1, none under 0', () => {
    expect([0, 1, 60, 63, 64, 126, 127, 130, -3].map(noteX)).toEqual([
      0,
      1 / 128,
      0.46875,
      63 / 128,
      0.5,
      126 / 128,
      1,
      1,
      0,
    ]);
  });

  it('the diagonal is x; a segment its curve from its point to the next, a step at one x, the last level at 1', () => {
    const diagonal: NotePoint[] = [
      [0, 0, 0],
      [1, 1, 0],
    ];
    [0, 0.25, 0.5, 1].forEach((x) => expect(noteCurveLevel(diagonal, x)).toBe(x));
    const points: NotePoint[] = [
      [0, 0.2, 3],
      [0.5, 1, 0],
      [0.5, 0.4, -2],
      [1, 0.8, 0],
    ];
    expect(noteCurveLevel(points, 0.25)).toBe(0.2 + 0.8 * curveShape(3, 0.5));
    // the step at 0.5: the later point
    expect(noteCurveLevel(points, 0.5)).toBe(0.4);
    expect(noteCurveLevel(points, 0.75)).toBe(0.4 + (0.8 - 0.4) * curveShape(-2, 0.5));
    expect(noteCurveLevel(points, 1)).toBe(0.8);
  });

  it('the core works the curve out to the bit, a curve it does not take is NaN', () => {
    const random = seeded(7);
    for (let n = 0; n < 200; n++) {
      const count = 2 + Math.floor(random() * 8);
      const xs = [0, ...Array.from({ length: count - 2 }, () => random()).sort(), 1];
      const points = xs.map((x, i): NotePoint => [
        x,
        random(),
        i === count - 1 ? 0 : Math.round((random() * 2 - 1) * NOTE_CURVE_MAX * 100) / 100,
      ]);
      for (let k = 0; k <= 128; k++) {
        const x = noteX(k);
        expect(coreNoteCurveLevel(scope, points, x)).toBe(noteCurveLevel(points, x));
      }
    }
    expect(
      coreNoteCurveLevel(
        scope,
        [
          [0.1, 0, 0],
          [1, 1, 0],
        ],
        0.5
      )
    ).toBeNaN();
  });

  it('x glides as the pitch does: the share of the interval in pitch its glide has passed', () => {
    const pitch = { from: 110, to: 880, start: 1, seconds: 0.4 };
    const x = { from: 0.25, to: 0.75, start: 1, seconds: 0.4 };
    for (let t = 0.9; t < 1.5; t += 0.013) {
      const share = Math.log2(glideValue(pitch, t) / 110) / 3;
      expect(glideShare(x, t)).toBeCloseTo(share, 9);
      expect(glideLinear(x, t)).toBeCloseTo(0.25 + 0.5 * share, 9);
    }
    expect(glideLinear(x, 2)).toBe(0.75);
    expect(glideLinear({ ...x, seconds: 0 }, 1)).toBe(0.75);
  });
});
