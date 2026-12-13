import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uploadPlan } from './upload.mjs';

const order = ['Basic/Saw.wav', 'Basic/Sine.wav', 'FM/Bell.wav'];
const remote = new Map([
  ['Basic/Saw.wav', 'saw'],
  ['Basic/Sine.wav', 'sine'],
  ['FM/Bell.wav', 'bell'],
  ['order.json', 'order'],
]);

test('nothing to do: the bucket has the tables and the order of the manifest, no file here', () => {
  assert.deepEqual(uploadPlan({ order, local: new Map(), remote, orderMd5: 'order' }), {
    puts: [],
    deletes: [],
    gone: [],
    strangers: [],
    missing: [],
  });
});

test('a table here the bucket has not or has other bytes of is put, and order.json when it changed', () => {
  const local = new Map([
    ['Basic/Saw.wav', 'saw'],
    ['Basic/Sine.wav', 'new sine'],
    ['FM/New.wav', 'new'],
  ]);
  const { puts, missing, strangers } = uploadPlan({
    order: [...order, 'FM/New.wav'],
    local,
    remote,
    orderMd5: 'new order',
  });
  assert.deepEqual(puts, ['Basic/Sine.wav', 'FM/New.wav', 'order.json']);
  assert.deepEqual(missing, []);
  assert.deepEqual(strangers, []);
});

test('a file the manifest has not, a table that is nowhere', () => {
  const { strangers, missing } = uploadPlan({
    order: [...order, 'FM/Nowhere.wav'],
    local: new Map([['FM/Stray.wav', 'x']]),
    remote,
    orderMd5: 'order',
  });
  assert.deepEqual(strangers, ['FM/Stray.wav']);
  assert.deepEqual(missing, ['FM/Nowhere.wav']);
});

test('a key of the bucket the manifest has not is removed only with --delete; a folder and order.json stay', () => {
  const more = new Map([...remote, ['Old/Gone.wav', 'x'], ['Old/', '']]);
  const kept = uploadPlan({ order, local: new Map(), remote: more, orderMd5: 'order' });
  assert.deepEqual(kept.gone, ['Old/Gone.wav']);
  assert.deepEqual(kept.deletes, []);
  const removed = uploadPlan({ order, local: new Map(), remote: more, orderMd5: 'order', remove: true });
  assert.deepEqual(removed.deletes, ['Old/Gone.wav']);
});
