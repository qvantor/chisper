import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kWeighting, loudness } from './loudness.mjs';

// a sine of 1 kHz in both channels, its peak at `dbfs`, for `seconds`
const sine = (dbfs, seconds, rate = 48000) => {
  const x = new Float32Array(Math.round(seconds * rate));
  const amplitude = 10 ** (dbfs / 20);
  for (let i = 0; i < x.length; i++) x[i] = amplitude * Math.sin((2 * Math.PI * 1000 * i) / rate);
  return x;
};
const joined = (...parts) => {
  const x = new Float32Array(parts.reduce((length, part) => length + part.length, 0));
  parts.reduce((at, part) => (x.set(part, at), at + part.length), 0);
  return x;
};
const stereo = (x) => [x, x.slice()];

test('weighs at 48 kHz by the coefficients of BS.1770', () => {
  const [shelf, highpass] = kWeighting(48000);
  const table = [
    [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
    [1, -2, 1, -1.99004745483398, 0.99007225036621],
  ];
  [shelf, highpass].forEach((biquad, k) =>
    biquad.forEach((value, i) => assert.ok(Math.abs(value - table[k][i]) < 1e-8, `${k} ${i}: ${value}`))
  );
});

test('a stereo sine of 1 kHz at -23 dBFS is -23 LUFS at any rate (EBU Tech 3341, case 1)', () => {
  assert.ok(Math.abs(loudness(stereo(sine(-23, 20)), 48000) + 23) < 0.1);
  assert.ok(Math.abs(loudness(stereo(sine(-23, 20, 44100)), 44100) + 23) < 0.1);
  assert.ok(Math.abs(loudness(stereo(sine(-33, 20)), 48000) + 33) < 0.1);
});

test('gates the silence and the quiet parts out (EBU Tech 3341, case 4)', () => {
  const x = joined(sine(-72, 10), sine(-36, 10), sine(-23, 20), sine(-36, 10), sine(-72, 10));
  assert.ok(Math.abs(loudness(stereo(x), 48000) + 23) < 0.1);
  const paused = joined(sine(-23, 5), new Float32Array(48000 * 20), sine(-23, 5));
  // (the blocks across its edges a little quieter; ungated it would be -27.8)
  assert.ok(Math.abs(loudness(stereo(paused), 48000) + 23) < 0.3);
});

test('measures one channel as a channel of a pair: 3 LU under the pair', () => {
  const x = sine(-23, 10);
  assert.ok(Math.abs(loudness([x, new Float32Array(x.length)], 48000) + 26.01) < 0.1);
});

test('measures nothing shorter than a block, nor a silence', () => {
  assert.equal(loudness(stereo(sine(-10, 0.3)), 48000), null);
  assert.equal(loudness(stereo(new Float32Array(48000)), 48000), null);
});
