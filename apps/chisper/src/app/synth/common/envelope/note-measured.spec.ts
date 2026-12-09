import { readFileSync } from 'fs';
import { join } from 'path';
import type { NotePoint } from '@chisper/preset-schema';
import { noteCurveLevel, noteX } from './note-curve';

// NOTE against the renders of the Audio Unit (scripts/renders/run.mjs --only=note): its level by the key of a note
// through the curve, what moves it and what doesn't, and how it goes over a glide

interface Scene {
  job: Record<string, number>;
  note: { points?: [number, number, number][]; legato?: boolean } | null;
  // a sequence: [note, level] of each; over time: the level every `window` samples from `from` s, the pitch
  notes?: { note: number; on: number; off: number }[];
  levels: [number, number][] | number[];
  pitch?: [number, number][];
}
const MEASURED: { rate: number; window: number; from: number; scenes: Record<string, Scene> } = JSON.parse(
  readFileSync(join(__dirname, '../../../../../../../dsp/measurements/note.json'), 'utf8')
);
const { rate: RATE, window: WINDOW, from: FROM, scenes: SCENES } = MEASURED;

// k of ours for each curveVals of the reference (0.5 a line): fitted on the grid of the points (steps of 0.01), the
// curves of the measures within 2.2e-4 of the renders
const K: Record<number, number> = {
  0.1: 11.03,
  0.2: 6.82,
  0.3: 4.22,
  0.5: 0,
  0.7: -4.22,
  0.8: -6.82,
  0.9: -11.03,
};
const DIAGONAL: [number, number, number][] = [
  [0, 0, 0.5],
  [1, 1, 0.5],
];
const ours = (scene: Scene) =>
  (scene.note?.points ?? DIAGONAL).map(([x, level, c], i, all): NotePoint => [
    x,
    level,
    i === all.length - 1 ? 0 : K[c],
  ]);
const sequence = (key: string) => SCENES[key].levels as [number, number][];

describe('NOTE against the renders of the reference', () => {
  it.each([
    'default',
    'explicit-diagonal',
    'curved',
    'curve-0.1',
    'curve-0.3',
    'curve-0.7',
    'curve-0.9',
    'curve-0.3-down',
  ])('is the curve at x of every key (127 at 1) within 1e-3: %s', (key) => {
    const points = ours(SCENES[key]);
    const levels = sequence(key);
    expect(levels).toHaveLength(128);
    levels.forEach(([note, level]) =>
      expect(Math.abs(noteCurveLevel(points, noteX(note)) - level)).toBeLessThan(1e-3)
    );
  });

  it.each(['bend-up-2', 'bend-up-24', 'osc-octave+1', 'main-tuning'])(
    'nothing but the key moves it: %s',
    (key) =>
      sequence(key).forEach(([note, level]) => expect(Math.abs(noteX(note) - level)).toBeLessThan(1e-4))
  );

  // the level and the pitch of the render over time (the pitch between its points)
  const overTime = (key: string) => {
    const { levels, pitch = [] } = SCENES[key];
    const pitchAt = (t: number) => {
      const j = pitch.findIndex(([time]) => time >= t);
      if (j <= 0) return NaN;
      const [[t0, p0], [t1, p1]] = [pitch[j - 1], pitch[j]];
      return p0 + ((p1 - p0) * (t - t0)) / (t1 - t0);
    };
    return (levels as number[]).map((level, k) => {
      const t = FROM + (k * WINDOW) / RATE;
      return { t, level, pitch: pitchAt(t) };
    });
  };

  it('a bend moving under a held note moves nothing', () => {
    const rows = overTime('bend-moving').filter(({ t }) => t < 1.99);
    expect(rows.length).toBeGreaterThan(200);
    rows.forEach(({ level }) => expect(Math.abs(level - 60 / 128)).toBeLessThan(1e-4));
  });

  it.each([
    'mono-porta',
    'mono-porta-flag-on',
    'mono-porta-interrupted',
    'mono-porta-legato-rel',
    'mono-porta-scaled',
  ])(
    'with Legato (Portamento Time) on it glides as the pitch: x within 0.4 semitone of it all along: %s',
    (key) => {
      const rows = overTime(key).filter(({ pitch }) => !Number.isNaN(pitch));
      expect(rows.length).toBeGreaterThan(200);
      // (on the diagonal: 128 times the level is the note it plays)
      rows.forEach(({ level, pitch }) => expect(Math.abs(128 * level - pitch)).toBeLessThan(0.4));
      // and it moves: from the first note to the second over the glide
      expect(rows.filter(({ level }, k) => k > 0 && level !== rows[k - 1].level).length).toBeGreaterThan(50);
    }
  );

  it.each(['mono-porta-flag-off', 'poly-porta-flag-off', 'mono-no-porta'])(
    'with it off, or no portamento, NOTE steps to the new key at the note while the pitch glides: %s',
    (key) => {
      const rows = overTime(key);
      const [first, second] = SCENES[key].notes ?? [];
      const changes = rows.filter(({ level }, k) => k > 0 && level !== rows[k - 1].level);
      expect(changes).toHaveLength(1);
      expect(changes[0].t).toBeCloseTo(second.on, 2);
      expect(rows[0].level).toBe(first.note / 128);
      expect(rows.at(-1)?.level).toBe(second.note / 128);
    }
  );
});
