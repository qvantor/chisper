import { readFileSync } from 'fs';
import { join } from 'path';
import FFT from 'fft.js';
import { warp } from '@chisper/math';
import { WARP_MODES, type WarpMode } from '@chisper/preset-schema';
import { dB, turns } from '../../../test-utils/measures';
import { oscScope, seeded, storeWith, VOICE_DEFAULTS } from '../../../test-utils/voice-dsp';
import { createVoiceSharedWasm, createVoiceWasm } from '../common/wavetable/wavetable-osc-wasm';
import type { VoiceParam } from '../common/wavetable/wavetable-osc-params';
import type { EnvelopeParams } from '../common/envelope/envelope-curve';
import { lfoTable, RETRIG } from '../common/lfo/lfo-curve';

// The Warp of an oscillator against the renders of the Audio Unit (scripts/renders/run.mjs --only=warp): the map of
// the phase of each mode by its knob (the one the chart draws: warp-model.spec holds it to the core), the harmonics
// and the mean of a cycle of a saw, a sine and a cosine at C0 the core plays (the cosine starts at 1: what PWM holds
// over the rest of the cycle, its first sample, tells itself in its mean), its aliasing at C6 and C7 by the measure
// of the oscillator benchmark (scripts/bench-osc/sound.mjs: a Kaiser window, ±14 bins a harmonic), how bright Bend -,
// Bend +/-, Quantize and Sync play a saw and a ramp at D2 and D4 (the harmonics to 16 kHz), the steps of Quantize a
// cycle, the ratio of Sync by its knob, its level at a reset, its slave under a knob that moves. Sync is rendered at
// the quality 1× of the reference (its reset a jump, as ours): its rows of the other quality are left out. PD of the
// other oscillator at the end: its law, what of the other moves it, its sidebands, a saw by a sine, its aliasing, a
// unison, the one-pole of its depth, its depth under LFO 1 at 0.5 to 100 Hz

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
  pdLaw: { warp: number; depth: number; offset: number }[];
  pdSignal: { case: string; multiples: number[]; offset: number; depths: number[]; level?: number }[];
  pdStart: { osc: 'A' | 'B'; ratio: number; onset: number; phase: number }[];
  pdUnison: { a: number; b: number; voice: number; sidebands: number[] }[];
  pdMoving: { tau: number; knobTau: number };
  pdLfo: { tau: number; knobTau: number };
  pdLfoRates: { hz: number; tau: number; window: number; depths: [number, number][] }[];
  pdSidebands: { ratio: string; warp: number; lines: [number, number | null][] }[];
  pdNotes: { table: 'saw'; note: number; warp: number; harmonics: (number | null)[] }[];
  pdAliasing: { note: number; warp: number; quality: number; aliasing: number }[];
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

// PD of the other oscillator (`pd*` of the renders): osc A under the signal of osc B (a mode of A, B its modulator),
// A heard alone. Ours: osc 1 under osc 2, its gain at 0 (its signal is before its level: `pdSignal`)
const PD = warp.WARP_PD_OSC;
const C2 = 440 * 2 ** ((36 - 69) / 12);
interface PdScene {
  frequency: number;
  knob: number;
  frames: number;
  // the frame of A, of B (a sine each by default), the frames of B instead and its position (in frames)
  table?: number[];
  other?: number[] | null;
  otherFrames?: number[][];
  otherPosition?: number;
  // B over A (cents), its gain (of A: `own`), its pan, its own warp
  cents?: number;
  gain?: number;
  own?: number;
  pan?: number;
  otherWarp?: [number, number];
  // the voices of A and B, the spread of both (cents), or of each
  unison?: [number, number];
  spread?: number | [number, number];
  // the knob of A at each block of its first frame (a `knobs` event)
  knobAt?: (frame: number) => number;
  // LFO 1 (a triangle from 0 up at the note, Hz) on the knob of A by 100 %
  lfo?: number;
  // the start phases of A and B
  phases?: [number, number];
}
// the left and the right channel of a scene
const playPd = (scene: PdScene) => {
  const {
    frequency,
    knob,
    frames,
    table = SINE,
    other = SINE,
    cents = 0,
    gain = 0,
    own = 1,
    pan = 0,
  } = scene;
  const { otherWarp = [0, 0], unison = [1, 1], spread = 0, knobAt, lfo, phases = [0, 0] } = scene;
  const { otherFrames = [other ?? SINE], otherPosition = 0 } = scene;
  const scope = oscScope();
  const { store } = storeWith({ a: [table], b: otherFrames }, scope);
  const shared = createVoiceSharedWasm(scope);
  if (lfo) {
    const wire = (table: Float32Array) => ({
      ...{ mode: RETRIG, delay: 0, rise: 0, smooth: 0, phase: 0, table },
      anchor: { time: 0, phase: 0, period: 1 / lfo },
    });
    shared.setLfos({ at: 0, instantly: true, lfos: [0, 1, 2, 3].map(() => wire(lfoTable('triangle'))) });
  }
  const osc = (id: string, voices: number, [warpMode, warpKnob]: [number, number], oscPan = 0) => ({
    table: id,
    unison: voices,
    phase: phases[id === 'a' ? 0 : 1],
    phaseRand: 0,
    warpMode,
    warp: warpKnob,
    pan: oscPan,
  });
  const voice = createVoiceWasm(
    scope,
    RATE,
    {
      osc: [osc('a', unison[0], [PD, knob]), other ? osc('b', unison[1], otherWarp, pan) : null],
      start: 0,
      envelopes: [FLAT, FLAT, FLAT],
      envStart: 0,
      phrase: 0,
      routes: lfo ? [{ source: 4, param: 'warp1', amount: 1, min: 0, max: 1 }] : [],
      filter: null,
    },
    store,
    seeded(1),
    shared
  );
  const [spread1, spread2] = typeof spread === 'number' ? [spread, spread] : spread;
  const values: Record<VoiceParam, number> = {
    ...VOICE_DEFAULTS,
    frequency,
    detune2: cents,
    gain1: own,
    spread1,
    spread2,
    gain2: gain,
    position2: otherPosition,
  };
  const params = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, Float32Array.of(value)])
  ) as Record<VoiceParam, Float32Array>;
  const out = [new Float32Array(frames), new Float32Array(frames)];
  const [left, right] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let frame = 0; frame < frames; frame += BLOCK) {
    if (knobAt)
      voice.setKnobs('warp', { mode1: PD, warp1: knobAt(frame), mode2: otherWarp[0], warp2: otherWarp[1] });
    voice.process(frame, params, left, right);
    const n = Math.min(BLOCK, frames - frame);
    out[0].set(left.subarray(0, n), frame);
    out[1].set(right.subarray(0, n), frame);
  }
  voice.end();
  return out;
};

// d, the phase A reads its frame at against the one of its note (cycles, unwrapped): a sine and a cosine A of a scene
// (B heard: less B alone, A at a gain of 0)
const pdPhases = (scene: PdScene) => {
  const [b] = scene.gain ? playPd({ ...scene, own: 0 }) : [];
  const [sin, cos] = [SINE, COS].map((table) => {
    const [left] = playPd({ ...scene, table });
    return b ? left.map((value, n) => value - b[n]) : left;
  });
  const inc = scene.frequency / RATE;
  const d = new Float64Array(scene.frames);
  let last = 0;
  for (let n = 0; n < scene.frames; n++) {
    const w = Math.atan2(sin[n], cos[n]) / (2 * Math.PI) - n * inc;
    last += turns(w - last + 0.5) - 0.5;
    d[n] = last;
  }
  return d;
};
// least squares: the coefficients of the columns `of(n)` that give y over the samples from..to
const fit = (y: Float64Array, from: number, to: number, of: (n: number) => number[]) => {
  const size = of(from).length;
  const a = Array.from({ length: size }, () => new Float64Array(size + 1));
  for (let n = from; n < to; n++) {
    const row = of(n);
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) a[i][j] += row[i] * row[j];
      a[i][size] += row[i] * y[n];
    }
  }
  for (let i = 0; i < size; i++) {
    for (let k = i + 1; k < size; k++) {
      const f = a[k][i] / a[i][i];
      for (let j = i; j <= size; j++) a[k][j] -= f * a[i][j];
    }
  }
  const x = new Array<number>(size).fill(0);
  for (let i = size - 1; i >= 0; i--) {
    let sum = a[i][size];
    for (let j = i + 1; j < size; j++) sum -= a[i][j] * x[j];
    x[i] = sum / a[i][i];
  }
  return x;
};
// d over 0.2..0.45 s as the renders fit it: its offset and its depth at each multiple of the note
const pdDepths = (d: Float64Array, frequency: number, multiples: number[]) => {
  const inc = frequency / RATE;
  const [offset, ...rest] = fit(d, Math.round(0.2 * RATE), Math.round(0.45 * RATE), (n) => [
    1,
    ...multiples.flatMap((m) => [Math.sin(2 * Math.PI * m * n * inc), Math.cos(2 * Math.PI * m * n * inc)]),
  ]);
  return { offset, depths: multiples.map((_, j) => Math.hypot(rest[2 * j], rest[2 * j + 1])) };
};
const db = (x: number) => dB(Math.max(x, 1e-12));

describe('PD of the other oscillator as the renders', () => {
  // w = φ + D (1 + g m): D = 8k⁴ (the offset of the renders, the depth of a sine of full scale by its gain g), its
  // param in the core and the chart; a sine A by a sine B at C2 within 2e-3 of the depth of each row, its offset
  // within 5e-4 of a cycle (whole cycles the unwrap does not tell; the renders' 3e-4 off 8k⁴ at the top)
  it('moves the phase of A by its depth, 8k⁴ times the signal of B, as the Audio Unit', () => {
    for (const { warp: knob, depth, offset } of MEASURED.pdLaw) {
      const param = warp.warpParam(PD, knob);
      expect(circular(param, offset)).toBeLessThan(5e-4);
      expect(Math.abs((param * warp.PD_GAIN) / depth - 1)).toBeLessThan(1e-3);
    }
    for (const knob of [0.3, 0.5, 0.7, 1]) {
      const { depth, offset } = MEASURED.pdLaw.find((row) => row.warp === knob) ?? MEASURED.pdLaw[0];
      const ours = pdDepths(pdPhases({ frequency: C2, knob, frames: Math.round(0.45 * RATE) }), C2, [1]);
      expect(circular(ours.offset, offset)).toBeLessThan(5e-4);
      expect(Math.abs(ours.depths[0] / depth - 1)).toBeLessThan(2e-3);
    }
  });

  // the signal of B as it plays before its level and its pan (its own warp, its pitch: Octave, Fine, its frame: a
  // frame of a quarter of the scale of its table moves A a quarter), none when B is off. Deliberate: the reference
  // normalizes a table to its peak as it loads it, its sound too (B heard on a sine of half its scale as loud as on a
  // whole one: `level`; it moves A as a whole one), ours plays a table as it is (half the depth; the tables of the
  // library are at their peak)
  it.each(MEASURED.pdSignal.map((row) => [row.case, row] as const))(
    'takes the signal of B as the Audio Unit: %s',
    (name, row) => {
      const scene: PdScene = {
        frequency: C2,
        knob: 0.5,
        frames: Math.round(0.45 * RATE),
        ...{
          'B Level 0': {},
          'B Level 1': { gain: 1 },
          'B Pan left': { gain: 1, pan: -1 },
          'B Octave +1': { cents: 1200 },
          'B Fine +50': { cents: 50 },
          'B Bend + 0.8': { otherWarp: [warp.WARP_BEND_UP, 0.8] as [number, number] },
          'B Enable 0': { other: null },
          'B table at half': { other: SINE.map((value) => value / 2) },
          'B table at half heard': { gain: 1, other: SINE.map((value) => value / 2) },
          'B quiet frame': { otherFrames: [SINE, SINE.map((value) => value / 4)], otherPosition: 1 },
        }[name],
      };
      const ours = pdDepths(pdPhases(scene), C2, row.multiples);
      expect(circular(ours.offset, row.offset)).toBeLessThan(2e-3);
      const half = name.startsWith('B table at half') ? 0.5 : 1;
      ours.depths.forEach((depth, j) =>
        expect(Math.abs(depth - row.depths[j] * half)).toBeLessThan(Math.max(2e-3 * row.depths[j], 1e-6))
      );
    }
  );

  // the phase an oscillator of the renders plays at from its start at `ratio` times the note
  const startOf = (osc: 'A' | 'B', ratio: number) => {
    const row = MEASURED.pdStart.find(
      (start) => start.osc === osc && Math.abs(start.ratio / ratio - 1) < 1e-5
    );
    if (!row) throw new Error(`no start of ${osc} at ${ratio}`);
    return row.phase;
  };
  // a sine A at C2 by a sine B at 1, 2, 3 times its pitch and 7 semitones over it: the lines at |f + n fB| (Hann over
  // 0.3 s from 0.2 s, dB against A unwarped) within 1 dB of the renders' over -40 dB (ours within 0.08). At 1:1 and
  // 2:1 the lines of both sides of A fall on each other and add by the phases A and B play at (2θA - θB at 2:1): ours
  // start at those of the renders (`pdStart`: the Coarse Pitch of B glides in from 0 over the first 80 ms of a render,
  // the Audio Unit smooths what the stand sets at its start, B a quarter of a cycle late at 2:1; ours from 0 the lines
  // at 2:1 up to 45 dB off theirs)
  const PD_RATIOS: Record<string, number> = {
    '1:1': 0,
    '7 semitones': 700,
    '2:1': 1200,
    '3:1': 1200 * Math.log2(3),
  };
  it.each(Object.keys(PD_RATIOS))(
    'plays the sidebands of a sine by a sine at %s as the Audio Unit',
    (ratio) => {
      const frames = 9600 + 14400;
      const [unwarped] = playPd({ frequency: C2, knob: 0, frames });
      const level = tone(unwarped, C2, 9600, 14400);
      const errors = MEASURED.pdSidebands
        .filter((row) => row.ratio === ratio)
        .flatMap(({ warp: knob, lines }) => {
          const scene = {
            frequency: C2,
            knob,
            frames,
            cents: PD_RATIOS[ratio],
            phases: [startOf('A', 1), startOf('B', 2 ** (PD_RATIOS[ratio] / 1200))] as [number, number],
          };
          const [ours] = playPd(scene);
          return lines.flatMap(([hz, measured]) =>
            measured === null || measured < -40
              ? []
              : [{ knob, hz, e: db(tone(ours, hz, 9600, 14400) / level) - measured }]
          );
        });
      const worst = errors.reduce((a, b) => (Math.abs(b.e) > Math.abs(a.e) ? b : a));
      expect(worst).toMatchObject({ e: expect.any(Number) });
      expect(Math.abs(worst.e)).toBeLessThan(1);
    }
  );

  // a saw A by a sine B at its pitch at D2 and D4, 0.25 to 1: the power of each third of an octave to 10 kHz (of the
  // harmonics of the renders over -60 dB) within 1.5 dB of theirs (ours within 1: D4 at 1, at 4.7 kHz)
  it.each(MEASURED.pdNotes.map((row) => [row.warp, row.note, row] as const))(
    'plays a saw at %f as bright as the Audio Unit (note %i)',
    (knob, note, row) => {
      const f = 440 * 2 ** ((note - 69) / 12);
      const frames = 6000 + 14400;
      const [unwarped] = harmonics(playPd({ frequency: f, knob: 0, frames, table: SAW })[0], f, 1);
      const [played] = playPd({ frequency: f, knob, frames, table: SAW });
      const ours = harmonics(played, f, row.harmonics.length);
      const bands: { lo: number; d: number }[] = [];
      for (let lo = f; lo < 10000; lo *= 2 ** (1 / 3)) {
        let [theirs, power] = [0, 0];
        row.harmonics.forEach((level, j) => {
          const at = f * (j + 1);
          if (level === null || at < lo || at >= lo * 2 ** (1 / 3) || at > 10000) return;
          theirs += 10 ** (level / 10);
          power += (ours[j] / unwarped) ** 2;
        });
        if (theirs > 10 ** (-60 / 10)) bands.push({ lo, d: 10 * Math.log10(power / theirs) });
      }
      expect(bands.length).toBeGreaterThan(10);
      for (const { d } of bands) expect(Math.abs(d)).toBeLessThan(1.5);
    }
  );

  // the saw A by a sine B at its pitch at C5, C6 and C7, the knob 0.25 to 1 (at 0 no warp: the aliasing of the
  // oscillator), as the aliasing of the oscillator benchmark: under the Audio Unit's at 1× (ours 0.7 dB under it at C7
  // at 0.25, 1.2 to 12.3 under it at the others)
  it.each(
    MEASURED.pdAliasing
      .filter(({ quality, warp: knob }) => !quality && knob > 0)
      .map((row) => [row.warp, row.note, row] as const)
  )('aliases a saw at %f on note %i no worse than the Audio Unit at 1×', (knob, note, { aliasing }) => {
    const frequency = 440 * 2 ** ((note - 69) / 12);
    const [ours] = playPd({ frequency, knob, frames: SIZE + 12000, table: SAW });
    expect(aliasingOf(ours, frequency)).toBeLessThan(aliasing);
  });

  // each voice of a unison of A under the voice of B of its index (v mod the voices of B), at the whole depth: A and B
  // of 1 to 3 voices at ±200 cents, B 5 semitones over A at C4, the knob at 0.3: the upper sideband of a voice of A by
  // the voice of B it reads within 1 dB of the renders', by the others under -40 dB (a line of the renders 6 Hz from
  // one of another pair: -51 dB there)
  it('moves each voice of a unison by the voice of the other of its index, as the Audio Unit', () => {
    const C4 = 440 * 2 ** ((60 - 69) / 12);
    const frames = 9600 + 14400;
    const pitch = (cents: number, v: number, n: number) =>
      C4 * 2 ** ((cents + (n > 1 ? 400 * (v / (n - 1) - 0.5) : 0)) / 1200);
    for (const { a, b, voice, sidebands } of MEASURED.pdUnison) {
      const [left, right] = playPd({
        frequency: C4,
        knob: 0.3,
        frames,
        cents: 500,
        unison: [a, b],
        spread: 400,
      });
      const sum = left.map((value, n) => value + right[n]);
      const carrier = tone(sum, pitch(0, voice, a), 9600, 14400);
      sidebands.forEach((measured, u) => {
        const ours = db(tone(sum, pitch(0, voice, a) + pitch(500, u, b), 9600, 14400) / carrier);
        if (u === voice % b) expect(Math.abs(ours - measured)).toBeLessThan(1);
        else expect(ours).toBeLessThan(-40);
      });
    }
  });

  // A at no detune keeps its unison while B plays more than one voice (as a stack or a position spread keeps it): its
  // voices on one pitch, each under the voice of B of its index. A and B of 3 voices, B at ±200 cents 5 semitones over
  // A at C4, the knob at 0.3: the upper sideband of every voice of B is heard, and in L + R (its voices in phase on
  // the line of the note) they add up to the one of a voice alone (`pdUnison`, a 1) within 1 dB of the renders'
  it('keeps the unison of A at no detune, each voice under the voice of B of its index', () => {
    const C4 = 440 * 2 ** ((60 - 69) / 12);
    const frames = 9600 + 14400;
    const [left, right] = playPd({
      frequency: C4,
      knob: 0.3,
      frames,
      cents: 500,
      unison: [3, 3],
      spread: [0, 400],
    });
    const sum = left.map((value, n) => value + right[n]);
    const carrier = tone(sum, C4, 9600, 14400);
    const sidebands = [0, 1, 2].map((u) =>
      tone(sum, C4 + C4 * 2 ** ((500 + 200 * (u - 1)) / 1200), 9600, 14400)
    );
    for (const sideband of sidebands) expect(db(sideband / carrier)).toBeGreaterThan(-40);
    const [single] = MEASURED.pdUnison.filter(({ a }) => a === 1);
    const total = db(sidebands.reduce((all, sideband) => all + sideband, 0) / carrier);
    expect(Math.abs(total - single.sidebands[single.voice])).toBeLessThan(1);
  });

  // the depth through a one-pole of PD_SMOOTHING, not the knob (the renders: the knob automated from 0 at 0.1 s to 1 at
  // 0.4 s, `pdMoving`, or LFO 1 on it, `pdLfo`, fit a one-pole of 10.6 and 10.5 ms on the depth, one on the knob 2 and
  // 150 times worse): a sine A at C0 by a sine B 4 octaves over it, the knob as `pdMoving` at each block, the depth over
  // each cycle of B within 0.02 cycles (a quarter of a percent of its top) of 8k⁴ through that one-pole
  it('smooths the depth of PD as the Audio Unit', () => {
    expect(Math.abs(warp.PD_SMOOTHING * 1000 - MEASURED.pdLfo.tau)).toBeLessThan(0.15);
    expect(Math.abs(warp.PD_SMOOTHING * 1000 - MEASURED.pdMoving.tau)).toBeLessThan(0.15);
    const frames = Math.round(0.45 * RATE);
    const knobAt = (frame: number) => Math.min(1, Math.max(0, (frame / RATE - 0.1) / 0.3));
    const d = pdPhases({ frequency: C0, knob: 0, frames, cents: 4800, knobAt });
    const pole = Math.exp(-1 / (warp.PD_SMOOTHING * RATE));
    const smoothed = new Float64Array(frames);
    for (let n = 0, y = 0; n < frames; n++) {
      y = y * pole + warp.warpParam(PD, Math.fround(knobAt(n - (n % BLOCK)))) * (1 - pole);
      smoothed[n] = y;
    }
    const fB = C0 * 16;
    const period = RATE / fB;
    let worst = 0;
    for (let c = 1; (c + 1) * period < frames; c++) {
      const [from, to] = [Math.round(c * period), Math.round((c + 1) * period)];
      const [, , sin, cos] = fit(d, from, to, (n) => [
        1,
        n - from,
        Math.sin((2 * Math.PI * fB * n) / RATE),
        Math.cos((2 * Math.PI * fB * n) / RATE),
      ]);
      let mean = 0;
      for (let n = from; n < to; n++) mean += smoothed[n] / (to - from);
      worst = Math.max(worst, Math.abs(Math.hypot(sin, cos) / warp.PD_GAIN - mean));
    }
    expect(worst).toBeLessThan(0.02);
  });

  // under LFO 1 at 0.5 to 100 Hz on the knob by 100 % (`pdLfoRates`: its triangle from 0 up, a sine A at C0 by a sine
  // B 4 octaves over it): the depth over each window of the renders (a cycle of B, d as an offset and the sine and the
  // cosine of B each a line over it) against theirs, rms of the top of the depth: 0.02 to 0.2 % up to 8 Hz (within
  // 0.5 %), 1.4 % at 32 Hz (2 %), 5.6 % at 100 Hz (7 %; not a lag: the best shift of ours 0 samples at 8 Hz, 4 at 32,
  // 12 at 100 leaves 3.8 %. Its depth lags more as the LFO is faster, its one-pole fits 12.8 ms there; ours reads a
  // route at the points of the grid, 32 samples, a line between two). Their one-pole on the depth fits 10.5 ms up to
  // 8 Hz
  it.each(MEASURED.pdLfoRates.map((row) => [row.hz, row] as const))(
    'moves the depth of PD under LFO 1 at %s Hz as the Audio Unit',
    (hz, { tau, window, depths }) => {
      if (hz <= 8) expect(Math.abs(warp.PD_SMOOTHING * 1000 - tau)).toBeLessThan(0.15);
      const fB = C0 * 16;
      const frames = depths[depths.length - 1][0] + window;
      const d = pdPhases({ frequency: C0, knob: 0, frames, cents: 4800, lfo: hz });
      let [sum, top] = [0, 0];
      for (const [from, depth] of depths) {
        const [, , sin, , cos] = fit(d, from, from + window, (n) => {
          const t = (n - from - window / 2) / window;
          const [s, c] = [Math.sin((2 * Math.PI * fB * n) / RATE), Math.cos((2 * Math.PI * fB * n) / RATE)];
          return [1, t, s, s * t, c, c * t];
        });
        sum += (Math.hypot(sin, cos) - depth) ** 2;
        top = Math.max(top, depth);
      }
      expect(Math.sqrt(sum / depths.length) / top).toBeLessThan(hz <= 8 ? 5e-3 : hz <= 32 ? 0.02 : 0.07);
    }
  );
});
