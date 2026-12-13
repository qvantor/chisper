import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chunksOf,
  COMMENT,
  EACH_PEAK,
  FRAME,
  framePeaks,
  gainDb,
  normalized,
  normalizedEach,
  tableFrames,
  tablePeak,
  tagged,
} from './tags.mjs';

const chunk = (id, body) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
};
const fmt = ({ format = 3, channels = 1, bits = 32 } = {}) => {
  const body = Buffer.alloc(16);
  body.writeUInt16LE(format, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(44100, 4);
  body.writeUInt32LE((44100 * channels * bits) / 8, 8);
  body.writeUInt16LE((channels * bits) / 8, 12);
  body.writeUInt16LE(bits, 14);
  return chunk('fmt ', body);
};
// a table of `frames` frames: fmt, a clm mark of an odd size, the tags of before, data
// (`level`: the gain of a frame)
const table = (frames, options, level = () => 1) => {
  const samples = Buffer.alloc(Math.round(frames * FRAME) * 4);
  for (let i = 0; i < samples.length / 4; i++)
    samples.writeFloatLE(Math.sin(i / 7) * level(Math.floor(i / FRAME)), i * 4);
  const chunks = [
    fmt(options),
    chunk('clm ', Buffer.from('<!>2048 10000000 wavetable', 'latin1').subarray(0, 25)),
    chunk('LIST', Buffer.from('INFOold tags', 'latin1')),
    chunk('data', samples),
  ];
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
const part = (wav, id) => chunksOf(wav).find(([other]) => other === id)[1];

test('the tags go before data, fmt, clm and data byte for byte, the tags of before dropped', () => {
  const wav = table(3);
  const out = tagged(wav, { name: 'Saw Ladder 1' });
  assert.deepEqual(
    chunksOf(out).map(([id]) => id),
    ['fmt ', 'clm ', 'LIST', 'id3 ', 'data']
  );
  for (const id of ['fmt ', 'clm ', 'data']) assert.ok(part(out, id).equals(part(wav, id)), id);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  const info = part(out, 'LIST').toString('latin1');
  assert.ok(info.includes('INAM') && info.includes('Saw Ladder 1\0'));
  assert.ok(info.includes(COMMENT));
  assert.ok(!info.includes('old tags'));
  const id3 = part(out, 'id3 ');
  assert.equal(id3.toString('latin1', 8, 11), 'ID3');
  assert.ok(id3.includes(Buffer.from('\x89PNG', 'latin1')));
  assert.equal(tableFrames(out), 3);
});

test('a tagged table tagged again is the same file', () => {
  const once = tagged(table(1), { name: 'Sine' });
  assert.ok(tagged(once, { name: 'Sine' }).equals(once));
});

test('a table is mono 32-bit float, 1 to 256 whole frames', () => {
  assert.equal(tableFrames(table(256)), 256);
  assert.throws(() => tableFrames(table(257)), /257 frames/);
  assert.throws(() => tableFrames(table(1.5)), /1.5 frames/);
  assert.throws(() => tableFrames(table(0)), /0 frames/);
  assert.throws(() => tableFrames(table(1, { channels: 2 })), /mono 32-bit float/);
  assert.throws(() => tableFrames(table(1, { format: 1, bits: 16 })), /mono 32-bit float/);
  assert.throws(() => tableFrames(Buffer.from('not a file at all')), /not a WAV/);
});

test('a table is normalized by one gain: its loudest frame at 1, the others as they were to it', () => {
  for (const loudest of [0.7, 1.9]) {
    const wav = table(3, undefined, (frame) => [0.25, 1, 0.5][frame] * loudest);
    const before = framePeaks(wav);
    const out = normalized(wav);
    const after = framePeaks(out);
    assert.equal(tablePeak(out), 1);
    assert.equal(after[1], 1);
    after.forEach((peak, frame) => assert.ok(Math.abs(peak - before[frame] / before[1]) < 1e-6, `${frame}`));
    assert.equal(out.length, wav.length);
    for (const id of ['fmt ', 'clm ', 'LIST']) assert.ok(part(out, id).equals(part(wav, id)), id);
    assert.ok(!part(out, 'data').equals(part(wav, 'data')));
    assert.ok(normalized(out).equals(out));
  }
});

test('a normalized table keeps its tags, a silent one is refused', () => {
  const once = tagged(normalized(table(2, undefined, () => 0.4)), { name: 'Sine' });
  assert.equal(tablePeak(once), 1);
  assert.equal(normalized(once), once);
  assert.throws(() => normalized(table(1, undefined, () => 0)), /nothing to normalize/);
  assert.equal(gainDb(2), '-6.02 dB');
  assert.equal(gainDb(0.5), '+6.02 dB');
});

test('every frame of a table normalized each is at -0.1 dB, a silent one stays, again the same file', () => {
  const wav = table(4, undefined, (frame) => [0.25, 1.9, 0, 0.5][frame]);
  const out = normalizedEach(wav);
  const peaks = framePeaks(out);
  [0, 1, 3].forEach((frame) => assert.ok(Math.abs(peaks[frame] - EACH_PEAK) < 1e-6, `${frame}`));
  assert.equal(peaks[2], 0);
  for (const id of ['fmt ', 'clm ', 'LIST']) assert.ok(part(out, id).equals(part(wav, id)), id);
  assert.equal(normalizedEach(out), out);
});
