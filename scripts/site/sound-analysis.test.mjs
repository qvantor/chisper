import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RATE, extent, harmonics, peaks, spectrogram } from './sound-analysis.mjs';

// a saw (its harmonics at 1/k) whose pitch goes from `f0` to `f1` over `seconds`, exponentially
const sweep = (f0, f1, seconds) => {
  let phase = 0;
  return Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    phase += (f0 * (f1 / f0) ** (i / (seconds * RATE))) / RATE;
    let v = 0;
    for (let k = 1; k <= 12; k++) v += Math.sin(2 * Math.PI * k * phase) / k;
    return 0.4 * v;
  });
};

const within = (value, expected, cents) => Math.abs(1200 * Math.log2(value / expected)) <= cents;

describe('the analysis of a sound for a cover', () => {
  it('finds where a sound starts and ends', () => {
    const x = new Float32Array(1000);
    x.fill(0.5, 200, 700);
    x[650] = 1;
    assert.deepEqual(extent(x), { from: 200, to: 700 });
    assert.deepEqual(extent(new Float32Array(10)), { from: 10, to: 10 });
  });

  it('takes the largest |sample| of each bin, scaled to the largest', () => {
    const x = Float32Array.from([0.1, -0.4, 0.2, 0, 0.8, -0.1]);
    assert.deepEqual(peaks(x, 3), [0.5, 0.25, 1]);
    assert.deepEqual(peaks(x, 2, 2, 6), [0.25, 1]);
  });

  it('puts a sine in the row of its frequency, as loud as the spectrum gets', () => {
    const x = Float32Array.from({ length: RATE / 2 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / RATE));
    const rows = 64;
    const cells = spectrogram(x, { cols: 4, rows, low: 100, high: 10000 });
    // 1 kHz is half way up a log scale from 100 Hz to 10 kHz
    for (const col of cells.slice(1, 3)) {
      const loudest = col.indexOf(Math.max(...col));
      assert.ok(Math.abs(loudest - rows / 2) <= 1, `row ${loudest}`);
      assert.ok(col[0] < 0.3 && col[rows - 1] < 0.3);
    }
  });

  it('follows the pitch of a saw that falls two octaves, not a harmonic of it', () => {
    const x = sweep(1600, 400, 0.5);
    const frames = harmonics(x, { frames: 50 });
    for (const [i, { f0 }] of frames.entries()) {
      const expected = 1600 * (400 / 1600) ** ((i + 0.5) / 50);
      // the ends of the sweep are windows half out of it
      if (i > 3 && i < 46) assert.ok(within(f0, expected, 60), `${i}: ${f0} for ${expected}`);
    }
    // its fundamental is its loudest harmonic, the second half of it
    const middle = frames[25];
    assert.equal(middle.amps[0], 1);
    assert.ok(Math.abs(middle.amps[1] - 0.5) < 0.15, String(middle.amps[1]));
  });

  it('starts a note again after a silence: a shot, a pause, a shot an octave up', () => {
    const shot = (f) => sweep(f, f, 0.15);
    const x = new Float32Array(Math.round(0.45 * RATE));
    x.set(shot(300), 0);
    x.set(shot(600), Math.round(0.3 * RATE));
    const frames = harmonics(x, { frames: 45 });
    assert.ok(within(frames[7].f0, 300, 20), String(frames[7].f0));
    assert.ok(within(frames[37].f0, 600, 20), String(frames[37].f0));
    assert.ok(frames[22].level < 0.1);
  });
});
