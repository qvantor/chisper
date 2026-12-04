import { readFileSync } from 'fs';
import { join } from 'path';
import type { LfoPoint } from '@chisper/preset-schema';
import {
  createLfoGlobal,
  createLfoRunner,
  ENV,
  LFO_SEGMENT,
  LFO_TABLE_SIZE,
  lfoTable,
  loopbackX,
  RETRIG,
} from '../common/lfo/lfo-curve';

// Env of an LFO against the renders of the Audio Unit (scripts/renders/run.mjs --only=lfo-env): LFO 1 on the level of
// a sine, its level every 5 ms from the note on. One pass of its shape from Phase to the end of the cycle, its end
// held (the smoothing frozen where it was, and a Rise longer than the pass: so are the Audio Unit's); Delay and Rise
// before it; a note released goes on; a new note of mono starts it again, legato not; the loopback point loops the
// part from it to the end. Our runner at the middle of each window (the core plays it to the bit:
// wavetable-osc-dsp.spec)

interface Scene {
  params: Record<string, number | string>;
  points: [number, number, number][] | null;
  loop: number | null;
  notes: { note: number; on: number; off: number }[];
  job: Record<string, number>;
  levels: number[];
}
const MEASURED: { rate: number; window: number; on: number; scenes: Record<string, Scene> } = JSON.parse(
  readFileSync(join(__dirname, '../../../../../../dsp/measurements/lfo-env.json'), 'utf8')
);
const { rate: RATE, window: WINDOW, scenes: SCENES } = MEASURED;

// its Smooth by the law of the converter of presets (75 %: 40 ms)
const SMOOTH_SECONDS: Record<number, number> = { 75: 0.04 };

// the levels of our LFO in the knobs of the scene at the middles of its windows (its first note on at 0), the frames of
// its points up to each (a voice works them out every 32 samples)
const ours = (scene: Scene) => {
  const { params, points, loop, notes } = scene;
  const env = params['kParamMode'] === 'Envelope';
  const period = params['kParamBeatSync'] ? 0.5 : 1 / Number(params['kParamRate']);
  const ownPoints = points?.map(([x, level]): LfoPoint => [x, level, 0]);
  const table = ownPoints
    ? lfoTable('sine', ownPoints, LFO_TABLE_SIZE, env)
    : lfoTable('triangle', undefined, LFO_TABLE_SIZE, env);
  const loopback = loopbackX(ownPoints, loop ?? undefined);
  const lfo = createLfoGlobal();
  lfo.set(
    0,
    {
      mode: env ? ENV : RETRIG,
      delay: Number(params['kParamDelay'] ?? 0),
      rise: Number(params['kParamRise'] ?? 0),
      smooth: SMOOTH_SECONDS[Number(params['kParamSmooth'] ?? 0)] ?? 0,
      phase: Number(params['kParamPhase'] ?? 0) / 360,
      loopback,
      anchor: { time: 0, phase: 0, period },
      table,
    },
    true
  );
  const runner = createLfoRunner(RATE);
  runner.start(0);
  const mono = scene.job['Mono Toggle'] === 1 && scene.job['Legato'] === 0;
  // (the second note of mono, in the frames of the first)
  if (mono) runner.retrigger(Math.round((notes[1].on - notes[0].on) * RATE));
  return scene.levels.map((_, i) => {
    const middle = (i + 0.5) * WINDOW;
    for (let f = i === 0 ? 0 : (i - 0.5) * WINDOW + LFO_SEGMENT; f < middle; f += LFO_SEGMENT)
      runner.point(f, lfo);
    return runner.point(middle, lfo);
  });
};

// the windows its voice sounds in: up to the release of its last note and its time (the pass goes on after a release)
const sounding = (scene: Scene) => {
  const last = Math.max(...scene.notes.map((note) => note.off)) - scene.notes[0].on;
  const end = last + (scene.job['Env 1 Release'] ?? 0);
  return scene.levels.map((_, i) => ((i + 1) * WINDOW) / RATE < end);
};

// the times (s from the note) a level crosses 0.25 and 0.75 between two windows on a slope (not a jump), linear
// between their middles; `at` and `rising` of each too
const crossingsOf = (levels: number[], heard: boolean[]) =>
  levels.flatMap((level, i) => {
    if (i === 0 || !heard[i]) return [];
    const before = levels[i - 1];
    if (Math.abs(level - before) > 0.05) return [];
    return [0.25, 0.75].flatMap((at) =>
      (before < at && level >= at) || (before > at && level <= at)
        ? [{ t: ((i - 0.5 + (at - before) / (level - before)) * WINDOW) / RATE, at, rising: level > before }]
        : []
    );
  });
const crossings = (levels: number[], heard: boolean[]) => crossingsOf(levels, heard).map(({ t }) => t);

const scenes = Object.entries(SCENES).filter(([name]) => name !== 'calibration');

describe('LFO in Env against the Audio Unit', () => {
  it.each(scenes)('%s: its level within 0.01 at every window the voice sounds', (_, scene) => {
    const levels = ours(scene);
    const heard = sounding(scene);
    const worst = levels.reduce(
      (worst, level, i) => (heard[i] ? Math.max(worst, Math.abs(level - scene.levels[i])) : worst),
      0
    );
    expect(worst).toBeLessThan(0.01);
  });

  it.each(scenes)(
    '%s: crosses its levels within 1 ms of it (its pass ends, starts again, loops at its times)',
    (_, scene) => {
      const heard = sounding(scene);
      const measured = crossings(scene.levels, heard);
      const ourTimes = crossings(ours(scene), heard);
      expect(measured.length).toBeGreaterThan(0);
      expect(ourTimes).toHaveLength(measured.length);
      ourTimes.forEach((t, i) => expect(Math.abs(t - measured[i])).toBeLessThan(0.001));
    }
  );

  it.each([
    ['loop1', 0.25],
    ['loop2', 0.5],
  ])('%s: loops from its point (x %d) to the end of the cycle, (1 - x) of it, within 0.5 %', (name, x) => {
    const scene = SCENES[name];
    // after the pass (1 s): a rise through 0.75 at every turn of the loop
    const turns = crossingsOf(scene.levels, sounding(scene))
      .filter(({ t, at, rising }) => t > 1 && at === 0.75 && rising)
      .map(({ t }) => t);
    expect(turns.length).toBeGreaterThanOrEqual(2);
    const period = (turns[turns.length - 1] - turns[0]) / (turns.length - 1);
    expect(Math.abs(period / (1 - x) - 1)).toBeLessThan(0.005);
  });
});
