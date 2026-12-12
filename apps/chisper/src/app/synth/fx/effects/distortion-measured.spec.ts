import { readFileSync } from 'fs';
import { join } from 'path';
import FFT from 'fft.js';
import { FX_PARAMS } from '@chisper/preset-schema';
import { renderStereo } from '../../../../test-utils/fx-render';
import { dB, toneOf } from '../../../../test-utils/measures';
import { wasmCore } from '../../../../test-utils/wasm';
import { DISTORTION_LATENCY, TONE_OPEN } from './distortion-params';
import { DISTORTION_MODES } from './distortion-modes';
import { createDistortionWasm, DistortionExports } from './distortion-wasm';

// The modes of the distortion against those of the Audio Unit (dsp/measurements/distortion-modes.json,
// scripts/renders/run.mjs --only=distortion-modes; the laws found by scripts/distortion-fit/fit.mjs): the samples of
// the stand through the core at the rate of the renders, read as the stand reads them. A level of the measurements
// is of the sample (full scale 1: the input of the effect), its Drive 0..100 the travel of our knob.
// Tube: a curve with no memory and no even part, x / (A + B·|x|), A and B lines of the Drive; its level is the
// curve's own. The reference oversamples it 4× as the core does (its aliases: `aliasing`); no antialiasing of the
// curve on top (its antiderivative has a logarithm): deliberate, at the top of the drive a high note aliases as the
// reference's

type Harmonics = [
  hz: number,
  drive: number,
  level: number,
  dc: number,
  levels: number[],
  phases: (number | null)[],
];
interface Mode {
  code: string;
  fresh: { same: number; softClip: number };
  lag: number;
  levelOut: [knob: number, low: number, high: number][];
  mix: [wet: number, low: number, high: number][];
  harmonics: Harmonics[];
  curves: [drive: number, up: number[], down: number[]][];
  level: [drive: number, ...gains: number[]][];
  response: [drive: number, gains: number[]][];
  products: [drive: number, levels: number[]][];
  recovery: [drive: number, gains: number[]][];
  aliasing: [bin: number, drive: number, quality: number, dB: number][];
}
interface Measured {
  rate: number;
  drives: number[];
  levels: number[];
  xs: number[];
  steps: number[];
  responseHarmonics: number[];
  productsHz: number[];
  after: number[];
  modes: Record<string, Mode>;
}
const MEASURED: Measured = JSON.parse(
  readFileSync(join(__dirname, '../../../../../../../dsp/measurements/distortion-modes.json'), 'utf8')
);
const { rate: RATE } = MEASURED;
const TUBE = DISTORTION_MODES.findIndex(({ id }) => id === 'tube');
const { tube } = MEASURED.modes;

const core = wasmCore<DistortionExports>('engine');
// the Drive of the reference (0..100) on our knob: a place on its travel
const knob = (drive: number) => (FX_PARAMS.distortion.drive.max * drive) / 100;
// a signal through the mode at a Drive of the reference, all wet: its left output
const render = (mode: number, drive: number, signal: ArrayLike<number>) =>
  renderStereo(
    createDistortionWasm(core, RATE, { params: { mode, drive: knob(drive), tone: TONE_OPEN, level: 0 } }),
    [signal, signal]
  ).left;
const n = (seconds: number) => Math.round(seconds * RATE);
const sineOf = (hz: number, amplitude: number, seconds: number, from = 0) =>
  Array.from({ length: n(seconds) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * (from + i)) / RATE));
const rms = (x: ArrayLike<number>, from: number, length: number) => {
  let sum = 0;
  for (let i = from; i < from + length; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / length);
};
// the samples of the stand: each level of a ladder held 0.5 s, read over 0.2 s from 0.25 s
const SEGMENT = n(0.5);
const WINDOW = n(0.2);
const ladder = (hz: number) =>
  MEASURED.levels.flatMap((level, k) => sineOf(hz, 10 ** (level / 20), 0.5, k * SEGMENT));
const segment = (k: number) => k * SEGMENT + n(0.25);
// dB of a harmonic the measurements hold a mode to: over the noise of the stand and of the lanes of f32
const FLOOR = -80;

describe('the tube against the measurements', () => {
  it('is the mode of a fresh distortion of the reference', () => {
    // (what a preset without a mode is: the converter of presets takes it so)
    expect(tube.code).toBe('kTube');
    expect(tube.fresh.same).toBe(0);
    expect(tube.fresh.softClip).toBeGreaterThan(0.01);
  });

  it('its curve at every drive: within 0.01 dB of the renders over 0.1 of full scale, odd as theirs', () => {
    const { shape } = DISTORTION_MODES[TUBE];
    tube.curves.forEach(([drive, up, down]) => {
      const gain = 10 ** (knob(drive) / 20);
      MEASURED.xs.forEach((x, k) => {
        if (x < 0.1) return;
        // (under it the lag of the stand, a part of a sample, tells on the steep start of the top drives; it
        // moves the halves apart, each by as much: their mean is the curve)
        expect(Math.abs(dB(shape(gain * x, knob(drive)) / ((up[k] - down[k]) / 2)))).toBeLessThan(0.01);
        expect(Math.abs(up[k] + down[k])).toBeLessThan(0.02 * up[k]);
        expect(shape(-gain * x, knob(drive))).toBe(-shape(gain * x, knob(drive)));
      });
    });
  });

  it.each([100, 1000, 5000])(
    'harmonics 1..10 of %i Hz within 1 dB of the renders at every drive and level, no even ones, no DC',
    (hz) => {
      let worst = 0;
      const signal = ladder(hz);
      MEASURED.drives.forEach((drive) => {
        const out = render(TUBE, drive, signal);
        tube.harmonics
          .filter((row) => row[0] === hz && row[1] === drive)
          .forEach(([, , level, dc, levels, phases]) => {
            const k = MEASURED.levels.indexOf(level);
            const from = segment(k) + DISTORTION_LATENCY;
            const tones = levels.slice(0, 10).map((_, h) => toneOf(out, hz * (h + 1), RATE, from, WINDOW));
            const first = dB(tones[0].amplitude);
            tones.forEach(({ amplitude, phase }, h) => {
              if (h % 2 === 1) {
                // an odd curve: the reference has none either
                expect(levels[h]).toBeLessThan(levels[0] - 100);
                expect(dB(amplitude) - first).toBeLessThan(-95);
                return;
              }
              if (levels[h] < levels[0] + FLOOR) return;
              worst = Math.max(worst, Math.abs(dB(amplitude) - levels[h]));
              // with the first, as the reference's (the same sign of the curve): read where neither the dc blocker
              // (5 Hz: it turns 100 Hz by 3 degrees) nor the filters of the oversampling tell, 1 to 3 kHz. Over it
              // the reference turns its harmonics (-32 degrees at 15 kHz), the core none: its filters are of a
              // linear phase
              if (hz !== 1000 || h > 2) return;
              const turn = (((phase - (h + 1) * tones[0].phase + 180) % 360) + 360) % 360;
              expect(Math.abs(turn - 180 - (phases[h] as number))).toBeLessThan(3);
            });
            // (the dc blocker of 5 Hz: nothing left of an offset; the reference has none)
            expect(dc).toBe(0);
            let mean = 0;
            for (let i = from; i < from + WINDOW; i++) mean += out[i] / WINDOW;
            expect(Math.abs(mean)).toBeLessThan(1e-4);
          });
      });
      // the task allows 1 dB; the law is within 0.1 dB of the renders (0.25 dB at the top of the drive: there a
      // gain of 33 dB hangs on A = 0.022)
      expect(worst).toBeLessThan(0.3);
    }
  );

  it('the level of a note within 0.1 dB of the renders at every drive (no makeup gain: its own)', () => {
    // 210 Hz at -60 dB, at a peak of 0.5 and of 1, the RMS over 42 periods
    const steps = MEASURED.steps.flatMap((a, k) => sineOf(210, a, 0.5, k * SEGMENT));
    tube.level.forEach(([drive, ...gains]) => {
      const out = render(TUBE, drive, steps);
      gains.forEach((gain, k) => {
        const from = segment(k);
        const ours = dB(rms(out, from + DISTORTION_LATENCY, 8820) / rms(steps, from, 8820));
        // the top of the drive on the quiet sine: the gain of 33 dB again
        expect(Math.abs(ours - gain)).toBeLessThan(drive === 100 && k === 0 ? 0.3 : 0.1);
      });
    });
  });

  it('a quiet multisine passes it flat to 16 kHz, as the reference (within 0.5 dB of it)', () => {
    const [F0, TOP] = [21, 1000];
    const x = new Float64Array(n(1.5));
    for (let h = 1; h <= TOP; h++) {
      const w = (2 * Math.PI * h * F0) / RATE;
      const phi = (Math.PI * h * (h - 1)) / TOP;
      for (let i = 0; i < x.length; i++) x[i] += Math.cos(w * i + phi);
    }
    const peak = x.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    const multisine = Array.from(x, (v) => (0.003 * v) / peak);
    const from = n(0.3);
    const dry = MEASURED.responseHarmonics.map((h) =>
      h * F0 > 16000 ? 0 : toneOf(multisine, F0 * h, RATE, from, RATE).amplitude
    );
    tube.response.forEach(([drive, gains]) => {
      const out = render(TUBE, drive, multisine);
      MEASURED.responseHarmonics.forEach((h, k) => {
        if (h * F0 > 16000) return;
        const ours = dB(toneOf(out, F0 * h, RATE, from + DISTORTION_LATENCY, RATE).amplitude / dry[k]);
        // (the top of the drive: the multisine is not quiet for it any more, a harmonic is among the products
        // of the others)
        expect(Math.abs(ours - gains[k])).toBeLessThan(drive === 100 ? 1 : 0.5);
      });
    });
  });

  it('no memory: what two tones make between them is of the curve alone (within 1 dB of the renders)', () => {
    const two = sineOf(1000, 0.5, 1).map((v, i) => v + 0.5 * Math.sin((2 * Math.PI * 1100 * i) / RATE));
    const from = n(0.3);
    tube.products.forEach(([drive, levels]) => {
      const out = render(TUBE, drive, two);
      const loudest = Math.max(...levels);
      MEASURED.productsHz.forEach((hz, k) => {
        if (levels[k] < loudest + FLOOR) return;
        const ours = dB(toneOf(out, hz, RATE, from + DISTORTION_LATENCY, n(0.5)).amplitude);
        expect(Math.abs(ours - levels[k])).toBeLessThan(1);
      });
    });
  });

  it('no memory: a quiet tone right after a loud one is at its gain at once (within 0.5 dB of the renders)', () => {
    const burst = [...sineOf(1000, 1, 0.5), ...sineOf(1000, 0.01, 1, n(0.5))];
    tube.recovery.forEach(([drive, gains]) => {
      // (the reference holds no gain back: the same from 1 ms on)
      expect(Math.max(...gains) - Math.min(...gains)).toBeLessThan(0.05);
      const out = render(TUBE, drive, burst);
      MEASURED.after.forEach((ms, k) => {
        const at = n(0.5) + n(ms / 1000) + 16;
        const ours = dB(
          toneOf(out, 1000, RATE, at + DISTORTION_LATENCY, 441).amplitude /
            toneOf(burst, 1000, RATE, at, 441).amplitude
        );
        expect(Math.abs(ours - gains[k])).toBeLessThan(0.5);
      });
    });
  });

  // (not ours: our Level is in dB and the mix of our slot linear. What a sound brought over from the reference maps
  // them by: a Wet of e as our mix e² of a wet signal 1 / e louder)
  it('the knobs of the reference around it: a level of 4v², a wet gain of sin²(π Wet / 2) over a dry one of 1 - wet²', () => {
    // (at no drive the mode is a gain of a half)
    const half = dB(0.5);
    tube.levelOut
      .filter(([knob]) => knob > 0)
      .forEach(([knob, low, high]) => {
        expect(Math.abs(low - (dB(4 * knob ** 2) + half))).toBeLessThan(0.01);
        expect(high).toBe(low);
      });
    tube.mix.forEach(([wet, low, high]) => {
      const e = Math.sin((Math.PI * wet) / 200) ** 2;
      expect(Math.abs(low - dB(1 - e ** 2 + e / 2))).toBeLessThan(0.01);
      // (at 5 kHz the wet signal is late by its 6 samples against the dry one)
      expect(Math.abs(high - low)).toBeLessThan(0.2);
    });
  });

  it('a high note hit hard: its aliases no louder than those of the reference', () => {
    const BINS = 8192;
    const fft = new FFT(BINS);
    const aliasDb = (x: Float32Array, k0: number) => {
      const bins = fft.createComplexArray();
      fft.realTransform(bins, Array.from(x.subarray(2 * BINS, 3 * BINS)));
      let [harmonics, aliases] = [0, 0];
      for (let k = 1; k < BINS / 2; k++) {
        const power = bins[2 * k] ** 2 + bins[2 * k + 1] ** 2;
        if (k % k0 === 0) harmonics += power;
        else aliases += power;
      }
      return 10 * Math.log10(aliases / harmonics);
    };
    tube.aliasing
      .filter(([, , quality]) => quality === 1)
      .forEach(([k0, drive, , reference]) => {
        const ours = aliasDb(render(TUBE, drive, sineOf((k0 * RATE) / BINS, 1, 1)), k0);
        // 6.4 kHz: as the reference's to 0.1 dB (-73.6, -60.4, -28 dB: harmonics 21 and up of a wave that is
        // nearly square fold around 4× the rate: it oversamples 4× too); 1.8 kHz: 5 to 18 dB under it (-90,
        // -78, -41 dB: the filters)
        expect(ours).toBeLessThan(reference + (k0 === 1195 ? 0.2 : -5));
      });
    // the quality of the reference (1×, or its default) changes nothing of its distortion
    tube.aliasing
      .filter(([, , quality]) => quality === 0)
      .forEach(([k0, drive, , plain]) =>
        expect(tube.aliasing.find((row) => row[0] === k0 && row[1] === drive && row[2] === 1)?.[3]).toBe(
          plain
        )
      );
  });
});
