import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadApp } from '../bench-perf/util.mjs';
import { moved, plan } from './retable.mjs';

const { rehashPresets } = await loadApp({
  contents: `export { rehashPresets } from './netlify/utils/rehash';`,
  name: 'retable-test',
});

const MAP = {
  'Pack/Basics/Basic Shapes.wav': 'Basic/Basic Shapes.wav',
  'Pack/Basics/Old Saw.wav': 'Basic/Saw.wav',
  'Pack/Keys/Old Vibes.wav': 'Keys & Mallets/Vibes.wav',
  'Pack/Keys/Old Vibes Again.wav': 'Keys & Mallets/Vibes.wav',
};
const path = (key) => ['Pack', key.split('/')[1], key];
const preset = (id, key1, key2) => ({
  id,
  hash: `hash of ${id}`,
  data: { osc1: { p: path(key1) }, ...(key2 && { osc2: { p: path(key2), a: true } }) },
});

test('the key of each oscillator goes through the map, its path the folder of the new key and the key', () => {
  const { changes, lines, unknown, collided } = plan(
    [preset('a', 'Pack/Basics/Old Saw.wav', 'Pack/Keys/Old Vibes.wav')],
    MAP,
    rehashPresets
  );
  assert.equal(unknown, false);
  assert.equal(collided, false);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].data.osc1.p, ['Basic', 'Basic/Saw.wav']);
  assert.deepEqual(changes[0].data.osc2.p, ['Keys & Mallets', 'Keys & Mallets/Vibes.wav']);
  assert.match(lines[0], /^1 presets, 2 tables moved, 1 to rewrite, 0 the schema rejects$/);
});

test('a second run moves nothing and rewrites nothing', () => {
  const [{ id, hash, data }] = plan([preset('a', 'Pack/Basics/Old Saw.wav')], MAP, rehashPresets).changes;
  const again = plan([{ id, hash, data }], MAP, rehashPresets);
  assert.equal(again.changes.length, 0);
  assert.equal(again.unknown, false);
  assert.match(again.lines[0], /^1 presets, 0 tables moved, 0 to rewrite/);
});

test('a table of ours the map has not stays, its preset listed; the row is the same object', () => {
  const rows = [preset('own', 'Pack/Keys/Chisper Glass.wav')];
  const result = moved(rows, MAP);
  assert.equal(result.rows[0], rows[0]);
  assert.deepEqual(result.own, [['own', 'Pack/Keys/Chisper Glass.wav']]);
  assert.deepEqual(result.unknown, []);
  const { lines, unknown } = plan(rows, MAP, rehashPresets);
  assert.equal(unknown, false);
  assert.ok(lines.includes('  a table of ours, left: own Pack/Keys/Chisper Glass.wav'));
});

test('any other key the map has not stops the run, each named once', () => {
  const { lines, unknown } = plan(
    [preset('a', 'Pack/Basics/Gone.wav', 'Pack/Basics/Old Saw.wav'), preset('b', 'Pack/Basics/Gone.wav')],
    MAP,
    rehashPresets
  );
  assert.equal(unknown, true);
  assert.deepEqual(
    lines.filter((line) => line.includes('not in the map')),
    ['  not in the map: Pack/Basics/Gone.wav']
  );
});

test('presets apart only by two keys that are one table now become one sound: the run is blocked', () => {
  const { lines, collided } = plan(
    [preset('a', 'Pack/Keys/Old Vibes.wav'), preset('b', 'Pack/Keys/Old Vibes Again.wav')],
    MAP,
    rehashPresets
  );
  assert.equal(collided, true);
  assert.ok(lines.includes('  the same sound: a, b'));
});

test('a preset without a path takes the default table of the schema, no key of the map', () => {
  const { changes, unknown } = plan([{ id: 'a', hash: 'x', data: {} }], MAP, rehashPresets);
  assert.equal(unknown, false);
  assert.deepEqual(changes[0].data.osc1.p, ['Basic', 'Basic/Basic Shapes.wav']);
});

test('a table of the library the map has not is a key of now: nothing stops, nothing moves', () => {
  const rows = [{ id: 'a', hash: 'x', data: { osc1: { p: ['Additive', 'Additive/Whole Tone.wav'] } } }];
  assert.equal(plan(rows, MAP, rehashPresets).unknown, true);
  const { lines, unknown } = plan(rows, MAP, rehashPresets, ['Additive/Whole Tone.wav']);
  assert.equal(unknown, false);
  assert.match(lines[0], /^1 presets, 0 tables moved/);
  assert.equal(moved(rows, MAP, ['Additive/Whole Tone.wav']).rows[0], rows[0]);
});

test('a preset the schema rejects whose table the map moves stops the run: it would stay on the table of before', () => {
  const rejected = (id, key) => ({ id, hash: 'x', data: { osc1: { p: path(key) }, v: 'not a section' } });
  const { changes, lines, stuck } = plan([rejected('a', 'Pack/Basics/Old Saw.wav')], MAP, rehashPresets);
  assert.equal(stuck, true);
  assert.equal(changes.length, 0);
  assert.match(lines[0], /1 the schema rejects$/);
  assert.ok(lines.includes('  rejected, its table of before stays: a'));
  // one on a table of now is only listed, as rehash.mjs leaves it
  const there = plan(
    [{ id: 'b', hash: 'x', data: { osc1: { p: ['Basic', 'Basic/Saw.wav'] }, v: 'not a section' } }],
    MAP,
    rehashPresets
  );
  assert.equal(there.stuck, false);
  assert.equal(there.unknown, false);
  assert.match(there.lines[0], /1 the schema rejects$/);
});
