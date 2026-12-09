import { readFileSync } from 'fs';
import { join } from 'path';
import FFT from 'fft.js';
import { warp } from '@chisper/math';
import { WARP_MODES, type WarpMode } from '@chisper/preset-schema';
import { turns } from '../../../test-utils/measures';
import { oscScope, seeded, storeWith, VOICE_DEFAULTS } from '../../../test-utils/voice-dsp';
import { createVoiceSharedWasm, createVoiceWasm } from '../common/wavetable/wavetable-osc-wasm';
import type { VoiceParam } from '../common/wavetable/wavetable-osc-params';
import type { EnvelopeParams } from '../common/envelope/envelope-curve';

// The Warp of an oscillator against the renders of the Audio Unit (scripts/renders/run.mjs --only=warp): the map of
// the phase of each mode by its knob (the one the chart draws: warp-model.spec holds it to the core), the harmonics
// and the mean of a cycle of a saw, a sine and a cosine at C0 the core plays (the cosine starts at 1: what PWM holds
// over the rest of the cycle, its first sample, tells itself in its mean), its aliasing at C6 and C7 by the measure
// of the oscillator benchmark (scripts/bench-osc/sound.mjs: a Kaiser window, ±14 bins a harmonic), how bright Bend -,
// Bend +/-, Quantize and Sync play a saw and a ramp at D2 and D4 (the harmonics to 16 kHz), the steps of Quantize a
// cycle, the ratio of Sync by its knob, its level at a reset, its slave under a knob that moves. Sync is rendered at
// the quality 1× of the reference (its reset a jump, as ours): its rows of the other quality are left out

type Mode = Exclude<WarpMode, 'off'>;
type Table = 'saw' | 'sine' | 'cos';
interface Note {
  table: 'saw' | 'ramp';
  note: number;
  mode: Mode;
  warp: number;
  harmonics: (number | null)[];
}
const RENDERED: {
  curves: { mode: Mode; warp: number; points: [number, number][] }[];
  spectra: { table: Table; mode: Mode; warp: number; harmonics: (number | null)[]; dc: number }[];
  aliasing: {
    note: number;
    mode: Mode | 'off';
    warp: number;
    aliasing: number | null;
    quality?: number;
    level?: number;
  }[];
  steps: { warp: number; count: number }[];
  moving: { tau: number };
  notes: Note[];
  syncRatio: { warp: number; k: number; c: number; worst: number }[];
  syncReset: { warp: number; quality: number; near: number; far: number }[];
  syncMoving: { tau: number; error: number; running: { tau: number; error: number } };
} = JSON.parse(readFileSync(join(__dirname, '../../../../../../dsp/measurements/warp.json'), 'utf8'));
// the rows of the modes the core has (the renders measure modes before it has them)
const had = <T extends { mode: string; quality?: number }>(rows: T[]) =>
  rows.filter(({ mode, quality }) => (WARP_MODES as readonly string[]).includes(mode) && !quality);
const MEASURED = {
  ...RENDERED,
  curves: had(RENDERED.curves),
  spectra: had(RENDERED.spectra),
  aliasing: had(RENDERED.aliasing),
  notes: had(RENDERED.notes),
};

const modeOf = (mode: Mode | 'off') => WARP_MODES.indexOf(mode);
const RATE = 48000;
const BLOCK = 128;
const C0 = 440 * 2 ** ((12 - 69) / 12);
const FLAT: EnvelopeParams = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };

// the tables of the renders: the saw of the benchmark (1023 harmonics at 1/k), a sine and a cosine
const SAW = Array.from({ length: 2048 }, (_, n) => {
  let value = 0;
  for (let k = 1; k < 1024; k++) value += Math.sin((2 * Math.PI * k * n) / 2048) / k;
  return value;
});
const SINE = Array.from({ length: 2048 }, (_, n) => Math.sin((2 * Math.PI * n) / 2048));
const COS = Array.from({ length: 2048 }, (_, n) => Math.cos((2 * Math.PI * n) / 2048));
const TABLES: Record<Table, number[]> = { saw: SAW, sine: SINE, cos: COS };
// the saw from 0 up, its jump in the middle (frame 0 of Default Shapes of the Audio Unit)
const RAMP = SAW.map((_, i) => -SAW[(i + 1024) % 2048]);

// `frames` of one voice of osc 1 at `frequency` (its phase 0, one voice) on `table`, its warp (its knob at each block
// `knobAt` of its first frame, a `knobs` event, where given): its left channel
const play = (
  table: number[],
  frequency: number,
  mode: number,
  knob: number,
  frames: number,
  knobAt?: (frame: number) => number
) => {
  const scope = oscScope();
  const { store } = storeWith({ t: [table] }, scope);
  const shared = createVoiceSharedWasm(scope);
  const voice = createVoiceWasm(
    scope,
    RATE,
    {
      osc: [{ table: 't', unison: 1, phase: 0, phaseRand: 0, warpMode: mode, warp: knob }, null],
      start: 0,
      envelopes: [FLAT, FLAT, FLAT],
      envStart: 0,
      phrase: 0,
      routes: [],
      filter: null,
    },
    store,
    seeded(1),
    shared
  );
  const params = Object.fromEntries(
    (Object.keys(VOICE_DEFAULTS) as VoiceParam[]).map((name) => [
      name,
      Float32Array.of(name === 'frequency' ? frequency : VOICE_DEFAULTS[name]),
    ])
  ) as Record<VoiceParam, Float32Array>;
  const out = new Float32Array(frames);
  const [left, right] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let frame = 0; frame < frames; frame += BLOCK) {
    if (knobAt) voice.setKnobs('warp', { mode1: mode, warp1: knobAt(frame), mode2: 0, warp2: 0 });
    voice.process(frame, params, left, right);
    out.set(left.subarray(0, Math.min(BLOCK, frames - frame)), frame);
  }
  voice.end();
  return out;
};

// the amplitude of a tone of `frequency` over n samples from `from` (Hann), as the renders measure it
const tone = (x: Float32Array, frequency: number, from: number, n: number) => {
  let [re, im, sum] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    const phase = (2 * Math.PI * frequency * (from + i)) / RATE;
    re += x[from + i] * w * Math.sin(phase);
    im += x[from + i] * w * Math.cos(phase);
    sum += w;
  }
  return (2 * Math.hypot(re, im)) / sum;
};
const harmonics = (x: Float32Array, f = C0, count = 40) =>
  Array.from({ length: count }, (_, j) => tone(x, f * (j + 1), 6000, 14400));
// the mean of 4 cycles from sample 6000, as the renders measure it
const CYCLES = Math.round((4 * RATE) / C0);
const mean = (x: Float32Array) =>
  x.subarray(6000, 6000 + CYCLES).reduce((sum, value) => sum + value, 0) / CYCLES;

// the aliasing of the benchmark (analyze of scripts/bench-osc/sound.mjs): the power outside ±14 bins of each harmonic
// against theirs over the last SIZE samples, a Kaiser window of β 38
const SIZE = 65536;
const besselI0 = (x: number) => {
  let [sum, term] = [1, 1];
  for (let k = 1; term > sum * 1e-17; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
};
const KAISER = Float64Array.from(
  { length: SIZE },
  (_, i) => besselI0(38 * Math.sqrt(1 - ((2 * i) / (SIZE - 1) - 1) ** 2)) / besselI0(38)
);
const aliasingOf = (signal: Float32Array, frequency: number) => {
  const fft = new FFT(SIZE);
  const input = Array.from({ length: SIZE }, (_, i) => signal[signal.length - SIZE + i] * KAISER[i]);
  const out = fft.createComplexArray();
  fft.realTransform(out, input);
  const spectrum = Float64Array.from({ length: SIZE / 2 }, (_, k) => out[2 * k] ** 2 + out[2 * k + 1] ** 2);
  const inBand = new Uint8Array(spectrum.length);
  let harmonic = 0;
  for (let h = 1; h * frequency < RATE / 2; h++) {
    const center = Math.round((h * frequency * SIZE) / RATE);
    for (let k = Math.max(0, center - 14); k <= Math.min(spectrum.length - 1, center + 14); k++) {
      inBand[k] = 1;
      harmonic += spectrum[k];
    }
  }
  let other = 0;
  for (let k = 15; k < spectrum.length; k++) if (!inBand[k]) other += spectrum[k];
  return 10 * Math.log10(other / harmonic);
};

const circular = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

describe('the warp of an oscillator as the renders', () => {
  it.each(MEASURED.curves.map((row) => [row.mode, row.warp, row] as const))(
    'maps the phase of %s at %f as the Audio Unit',
    (mode, knob, { points }) => {
      // (PWM: a sample at its edge or at the wrap reads one side or the other; Quantize: the reference smooths a
      // jump of its steps over the samples around it, a sample under 4 of them from one, or from the wrap, is
      // between the two)
      const period = RATE / C0;
      const steps = mode === 'quantize' && knob > 0 ? warp.quantizeSteps(knob) : 0;
      const nearAStep = (phi: number) => {
        const y = phi * steps;
        return (Math.min(Math.abs(y - Math.floor(y) - 0.5), steps - y, y) / steps) * period < 4;
      };
      // (Sync: a sample within 2 of a reset of its slave or of the wrap of the note reads one side or the other: the
      // render a sample late, its slave reset half a sample before the wrap)
      const ratio = mode === 'sync' ? warp.syncRatio(knob) : 0;
      const nearAReset = (phi: number) => {
        const y = phi * ratio;
        return (
          circular(phi, 0) < 2 / period ||
          (Math.min(y - Math.floor(y), Math.ceil(y) - y) / ratio) * period < 2
        );
      };
      const edge = (phi: number) =>
        (mode === 'pwm' && (circular(phi, 1 - knob) < 2 / period || circular(phi, 0) < 2 / period)) ||
        (steps > 0 && nearAStep(phi)) ||
        (ratio > 0 && nearAReset(phi));
      // within 8e-4 of a cycle × the slope of the map there: two renders differ by ~0.15 samples of C0 where it is
      // steepest, the slope of PWM runs up to 0.7 % under 1 / (1 - k) at 0.9, 1.7 % at 0.95 (the render filters its
      // kink); PWM at 1 reads phase 0 all the cycle, the render within 3e-3 of it (a transient after the wrap)
      const at = (phi: number) => warp.warpPhase(modeOf(mode), knob, phi);
      const slope = (phi: number) => circular(at(phi + 1e-4), at(phi - 1e-4)) / 2e-4;
      const errors = points
        .filter(([phi]) => !edge(phi))
        .map(([phi, w]) => circular(at(phi), w) / Math.max(1, slope(phi)));
      if (mode === 'pwm' && knob === 1) {
        expect(Math.max(...points.map(([, w]) => circular(w, 0)))).toBeLessThan(3e-3);
        return;
      }
      // Quantize: the middle of each step, as far as the reference settles after a jump (its renders 6.4e-3 of a
      // cycle off it 10 samples after a jump of a seventh of a cycle, 1.5e-3 60 samples after one of a third; the
      // fine steps under 0.2 have no sample 4 from an edge: the steps a cycle below hold them)
      expect(Math.max(0, ...errors)).toBeLessThan(mode === 'quantize' ? 7e-3 : 8e-4);
    }
  );

  // the steps of Quantize a cycle by the knob (the curves: the middles of its steps) as its law: 2 + 1022 (1 - k)⁵
  it('quantizes a cycle in the steps of the Audio Unit', () => {
    for (const { warp: knob, count } of MEASURED.steps) {
      expect(Math.abs(warp.quantizeSteps(knob) / count - 1)).toBeLessThan(3e-4);
      expect(1 / warp.warpParam(warp.WARP_QUANTIZE, knob)).toBeCloseTo(warp.quantizeSteps(knob), 3);
    }
    expect(warp.warpNeutral(warp.WARP_QUANTIZE, warp.warpParam(warp.WARP_QUANTIZE, 0))).toBe(true);
  });

  // the ratio of Sync by its knob (the slope of the map of the renders over each cycle from its reset): 1 + 15 x³, the
  // map a line of it from the reset (its offset and its furthest sample over k: the render a sample late at C0,
  // 3.4e-4 of a cycle, its samples within 1.1e-4 of a cycle of the slave)
  it('plays Sync at the ratio of the Audio Unit', () => {
    expect(MEASURED.syncRatio.length).toBeGreaterThan(10);
    for (const { warp: knob, k, c, worst } of MEASURED.syncRatio) {
      expect(Math.abs(warp.syncRatio(knob) / k - 1)).toBeLessThan(2e-5);
      expect(warp.warpParam(warp.WARP_SYNC, knob)).toBe(warp.syncRatio(knob));
      expect(Math.abs(c / k)).toBeLessThan(3.5e-4);
      expect(worst / k).toBeLessThan(1.1e-4);
    }
    expect(warp.warpNeutral(warp.WARP_SYNC, warp.warpParam(warp.WARP_SYNC, 0))).toBe(true);
  });

  // Sync at 1× keeps the level of a sine at its reset (a jump of its phase, hypot(sin, cos) of the renders within
  // 1.3e-4 of the one unwarped near a reset and away from it): so do ours, the frame read at the levels of k·f
  it('keeps the level of a sine whole at a reset of Sync, as the Audio Unit at 1×', () => {
    const frames = 24000;
    expect(
      Math.max(...MEASURED.syncReset.filter(({ quality }) => !quality).map(({ near }) => near))
    ).toBeLessThan(2e-4);
    const level = (mode: number, knob: number) => {
      const [sin, cos] = [SINE, COS].map((table) => play(table, C0, mode, knob, frames));
      return Float64Array.from({ length: frames - 6000 }, (_, i) => Math.hypot(sin[6000 + i], cos[6000 + i]));
    };
    const unwarped = level(0, 0);
    for (const knob of [0.3, 0.6, 1]) {
      const ours = level(warp.WARP_SYNC, knob);
      const worst = ours.reduce((most, value, i) => Math.max(most, Math.abs(value / unwarped[i] - 1)), 0);
      expect(worst).toBeLessThan(1e-3);
    }
  });

  // a knob of Sync that moves: the reference runs its slave at the ratio of each sample from its reset, no one-pole
  // (`syncMoving`: a running slave fits its renders by squares 4 orders of magnitude better than a map of the knob
  // through a one-pole of its best time); so does ours: the knob set at each block (`moving`: 0 at 0.1 s to 1 at
  // 0.4 s), the phase read off a sine and a cosine steps by the ratio of the sample before it (w a sum: no jump where
  // the knob changes), away from its resets
  it('runs the slave of Sync at the ratio of each sample, as the Audio Unit', () => {
    expect(MEASURED.syncMoving.running.tau).toBe(0);
    expect(MEASURED.syncMoving.running.error * 1000).toBeLessThan(MEASURED.syncMoving.error);
    const frames = Math.round(0.45 * RATE);
    const knobAt = (frame: number) => Math.min(1, Math.max(0, (frame / RATE - 0.1) / 0.3));
    const [sin, cos] = [SINE, COS].map((table) => play(table, C0, warp.WARP_SYNC, 0, frames, knobAt));
    const inc = C0 / RATE;
    const ratioAt = (n: number) => warp.syncRatio(Math.fround(knobAt(n - (n % BLOCK))));
    let [worst, checked] = [0, 0];
    for (let n = 1; n < frames; n++) {
      // (the wrap of the note between n - 1 and n, or a reset of the slave within a sample of it: no step to read)
      const [phi0, phi1] = [((n - 1) * inc) % 1, (n * inc) % 1];
      const k = ratioAt(n - 1);
      const w = (i: number) => Math.atan2(sin[i], cos[i]) / (2 * Math.PI);
      const step = turns(w(n) - w(n - 1));
      if (phi1 < phi0 || step > 0.5 || k * inc > 0.5) continue;
      worst = Math.max(worst, Math.abs(step / (k * inc) - 1));
      checked++;
    }
    expect(checked).toBeGreaterThan(frames * 0.9);
    // (the f32 of the lanes: a step of 4e-6 of a cycle within 1e-4 of it)
    expect(worst).toBeLessThan(1e-3);
  });

  it.each(['saw', 'sine', 'cos'] as const)('plays the harmonics of a cycle of a %s at C0 as it', (table) => {
    const frames = 24000;
    const [unwarped] = harmonics(play(TABLES[table], C0, 0, 0, frames));
    const errors = MEASURED.spectra
      .filter((row) => row.table === table)
      .flatMap(({ mode, warp: knob, harmonics: measured }) => {
        const ours = harmonics(play(TABLES[table], C0, modeOf(mode), knob, frames));
        return measured.flatMap((level, j) =>
          level === null || level < -40
            ? []
            : [{ mode, knob, h: j + 1, e: 20 * Math.log10(ours[j] / unwarped) - level }]
        );
      });
    const worst = errors.reduce((a, b) => (Math.abs(b.e) > Math.abs(a.e) ? b : a));
    expect(worst).toMatchObject({ e: expect.any(Number) });
    expect(Math.abs(worst.e)).toBeLessThan(1);
  });

  // PWM holds the first sample of the frame over the rest of the cycle (a cosine: a mean of the knob), at 1 all the
  // cycle (no tone: the cosine's 1 held, as the Audio Unit, which keeps that offset); the bends move the mean of the
  // cosine as theirs: within 0.02 of the fundamental unwarped
  it.each(['saw', 'sine', 'cos'] as const)('plays the mean of a cycle of a %s at C0 as it', (table) => {
    const frames = 24000;
    const [unwarped] = harmonics(play(TABLES[table], C0, 0, 0, frames));
    const errors = MEASURED.spectra
      .filter((row) => row.table === table)
      .map(({ mode, warp: knob, dc }) => ({
        mode,
        knob,
        e: mean(play(TABLES[table], C0, modeOf(mode), knob, frames)) / unwarped - dc,
      }));
    const worst = errors.reduce((a, b) => (Math.abs(b.e) > Math.abs(a.e) ? b : a));
    expect(worst).toMatchObject({ e: expect.any(Number) });
    expect(Math.abs(worst.e)).toBeLessThan(0.02);
  });

  // the saw at C6 and C7, Warp 0.5 and 1 (PWM at 1 holds the saw's first sample, 0: no tone): Bend -, Bend +/- over
  // 0.5 (the levels of the slope of each sample, those of the wrap at so high a pitch) and PWM read the levels of the
  // slope at the wrap, where the saw jumps: no worse than the Audio Unit (within 1 dB). Bend + (Bend +/- under 0.5)
  // squeezes the middle of a frame and reads the levels of its pitch: its stretched ends keep their harmonics as the
  // Audio Unit at C0 does (read a level up for its steepest slope, a saw loses those over 18 there), its middle aliases
  // up to 30 dB more than the Audio Unit, which renders the warp oversampled (left for the oversampling of the warp)
  // the harmonics at D2 and D4 of a bend of a < 0 (Bend -, Bend +/- over 0.5) against the Audio Unit's (dB against
  // the fundamental unwarped, those of it over -60 dB): the power of each third of an octave to 10 kHz, the first
  // harmonic 6 dB or more under its own to 16 kHz
  const brightness = ({ table, note, mode, warp: knob, harmonics: measured }: Note) => {
    const f = 440 * 2 ** ((note - 69) / 12);
    const frames = 6000 + 14400;
    const [unwarped] = harmonics(play(table === 'saw' ? SAW : RAMP, f, 0, 0, frames), f, 1);
    const levels = harmonics(
      play(table === 'saw' ? SAW : RAMP, f, modeOf(mode), knob, frames),
      f,
      measured.length
    ).map((a) => 20 * Math.log10(Math.max(a, 1e-12) / unwarped));
    let [band, cut, worst] = [0, Infinity, 0];
    for (let lo = f; lo < 10000; lo *= 2 ** (1 / 3)) {
      let [theirs, ours] = [0, 0];
      measured.forEach((level, j) => {
        const at = f * (j + 1);
        if (level === null || at < lo || at >= lo * 2 ** (1 / 3) || at > 10000) return;
        theirs += 10 ** (level / 10);
        ours += 10 ** (levels[j] / 10);
      });
      if (theirs === 0 || 10 * Math.log10(theirs) < -60) continue;
      const d = 10 * Math.log10(ours / theirs);
      if (Math.abs(d) > Math.abs(band)) band = d;
    }
    measured.forEach((level, j) => {
      if (level === null || level < -60) return;
      const d = levels[j] - level;
      if (cut === Infinity && d < -6) cut = f * (j + 1);
      if (f * (j + 1) <= 10000 && Math.abs(d) > Math.abs(worst)) worst = d;
    });
    return { band, cut, worst };
  };
  // each harmonic within 2 dB of its own; a ramp at a under -0.4 (its middle, the jump, stretched over 2.3 times:
  // levels down to 3.5 under the pitch read there, the reference's harmonics a comb from 5 kHz on) the power of each
  // third of an octave within 8 dB, none 6 dB under it before 5.5 kHz (the levels of the wrap over all the cycle cut
  // it at 0.4 to 1.2 kHz)
  it.each(
    MEASURED.notes
      .filter(({ mode, warp: knob }) => warp.warpParam(modeOf(mode), knob) <= 0)
      .map((row) => [row.mode, row.warp, row.table, row.note, row] as const)
  )('plays %s at %f as bright as the Audio Unit (a %s at note %i)', (mode, knob, table, _, row) => {
    const { band, cut, worst } = brightness(row);
    if (table === 'ramp' && warp.warpParam(modeOf(mode), knob) < -0.4) {
      expect(Math.abs(band)).toBeLessThan(8);
      expect(cut).toBeGreaterThan(5500);
    } else {
      expect(Math.abs(worst)).toBeLessThan(2);
    }
  });

  // Quantize at D2 and D4, Warp 0.3 to 0.85, a saw and a ramp: the power of each third of an octave to 16 kHz (of the
  // harmonics over -60 dB) within 5 dB of the Audio Unit's. Its steps fold the images of the top harmonics of the
  // levels the pitch reads into the middle (a frame band-limited by its pitch, as every read: the levels roll off
  // the top third of an octave), at D2 at 0.3 the third of an octave at 6 kHz (its harmonics around -46 dB) up to 7 dB
  // under it; the smoothing of the jumps takes up to 2 dB more off 15 kHz than the reference
  // the power of each third of an octave of the harmonics of `row` to 16 kHz (of those the reference plays over
  // `floor`, -60 dB of the fundamental unwarped by default) against the reference's (dB), from the lowest
  const thirds = (row: Note, floor = -60) => {
    const f = 440 * 2 ** ((row.note - 69) / 12);
    const frames = 6000 + 14400;
    const source = row.table === 'saw' ? SAW : RAMP;
    const [unwarped] = harmonics(play(source, f, 0, 0, frames), f, 1);
    const ours = harmonics(play(source, f, modeOf(row.mode), row.warp, frames), f, row.harmonics.length);
    const bands: { lo: number; d: number }[] = [];
    for (let lo = f; lo < 16000; lo *= 2 ** (1 / 3)) {
      let [theirs, power] = [0, 0];
      row.harmonics.forEach((level, j) => {
        const at = f * (j + 1);
        if (level === null || at < lo || at >= lo * 2 ** (1 / 3)) return;
        theirs += 10 ** (level / 10);
        power += (ours[j] / unwarped) ** 2;
      });
      if (theirs > 10 ** (floor / 10)) bands.push({ lo, d: 10 * Math.log10(power / theirs) });
    }
    return bands;
  };
  const worstOf = (bands: { lo: number; d: number }[]) =>
    bands.reduce((a, b) => (Math.abs(b.d) > Math.abs(a.d) ? b : a));
  it.each(
    MEASURED.notes
      .filter(({ mode }) => mode === 'quantize')
      .map((row) => [row.warp, row.table, row.note, row] as const)
  )('plays Quantize at %f as bright as the Audio Unit (a %s at note %i)', (knob, _, note, row) => {
    expect(Math.abs(worstOf(thirds(row)).d)).toBeLessThan(note === 38 && knob === 0.3 ? 7 : 5);
  });

  // Sync at D2 and D4, Warp 0.25 to 1, a saw and a ramp (at 1×): the power of each third of an octave to 10 kHz
  // within 1 dB of the reference's, over it to 16 kHz within 7.5 (at 0.5, 2.875 times a cycle, the third at 15 kHz 5 to
  // 7 dB over it, at the other knobs within 1.3: the jump of a reset at 1×, ours a whole sample). Of the bands over
  // -40 dB: the reference resets its slave half a sample before the wrap of the note, at a whole ratio (16 at 1) a
  // floor of the harmonics of the note at -53 dB and under, ours none
  it.each(
    MEASURED.notes
      .filter(({ mode }) => mode === 'sync')
      .map((row) => [row.warp, row.table, row.note, row] as const)
  )('plays Sync at %f as bright as the Audio Unit (a %s at note %i)', (_, __, ___, row) => {
    const bands = thirds(row, -40);
    // (at D4 at 16 times a cycle: its harmonics 16, 32, 48)
    expect(bands.length).toBeGreaterThanOrEqual(3);
    for (const { lo, d } of bands) expect(Math.abs(d)).toBeLessThan(lo < 10000 ? 1 : 7.5);
  });

  const BEND_UP_BOUNDS: Record<number, Record<number, number>> = {
    84: { 0.5: -38, 1: -38 },
    96: { 0.5: -32.5, 1: -32.5 },
  };
  // (Sync: of its rows at 1× those the reference plays; it silences a fundamental k·f from 8 to 15 kHz on at 1×, ours
  // plays it up to the nyquist: deliberate, the one past it silent as the reference)
  const silencedBySync = ({ mode, level }: (typeof MEASURED.aliasing)[number]) =>
    mode === 'sync' && level !== undefined && level < -100;
  it.each(
    MEASURED.aliasing
      .filter((row) => row.aliasing !== null && row.mode !== 'off' && !silencedBySync(row))
      .map((row) => [row.mode, row.warp, row.note, row] as const)
  )('aliases %s at %f on note %i no worse than the Audio Unit', (mode, knob, note, { aliasing }) => {
    const frequency = 440 * 2 ** ((note - 69) / 12);
    const ours = aliasingOf(play(SAW, frequency, modeOf(mode), knob, SIZE + 12000), frequency);
    // (a bend of a > 0 squeezes the middle; the others no worse than the Audio Unit, Quantize too: the jumps of its
    // steps smoothed, 0.3 dB over it at C7 at 0.5)
    const squeezesTheMiddle = warp.warpBends(modeOf(mode)) && warp.warpParam(modeOf(mode), knob) > 0;
    expect(ours).toBeLessThan(squeezesTheMiddle ? BEND_UP_BOUNDS[note][knob] : (aliasing as number) + 1);
  });

  it('silences Sync once its ratio takes the note past the nyquist, as the Audio Unit at 1×', () => {
    const silenced = MEASURED.aliasing.filter(silencedBySync);
    expect(silenced.length).toBeGreaterThan(0);
    for (const { note, warp: knob } of silenced) {
      const frequency = 440 * 2 ** ((note - 69) / 12);
      const ours = play(SAW, frequency, warp.WARP_SYNC, knob, 12000);
      const peak = ours.subarray(6000).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      expect(peak > 0).toBe(warp.syncRatio(knob) * frequency < RATE / 2);
    }
  });
});
