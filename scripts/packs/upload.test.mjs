import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cwebpArgs } from './cover.mjs';
import { coverFiles, coverPlan } from './upload.mjs';

const remote = new Map([
  ['retro.webp', 'retro'],
  ['alarm.webp', 'alarm'],
]);

test('a cover the bucket has not or has other bytes of is put', () => {
  const local = new Map([
    ['retro.webp', 'retro'],
    ['alarm.webp', 'new alarm'],
    ['ships.webp', 'ships'],
  ]);
  assert.deepEqual(coverPlan({ named: ['retro.webp', 'alarm.webp', 'ships.webp'], local, remote }), {
    puts: ['alarm.webp', 'ships.webp'],
    missing: [],
    strangers: [],
  });
});

test('nothing here: the covers of the bucket are enough', () => {
  assert.deepEqual(coverPlan({ named: ['retro.webp', 'alarm.webp'], local: new Map(), remote }), {
    puts: [],
    missing: [],
    strangers: [],
  });
});

test('a cover that is nowhere, a picture no pack names', () => {
  const { missing, strangers } = coverPlan({
    named: ['retro.webp', 'gone.webp'],
    local: new Map([['stray.webp', 'x']]),
    remote,
  });
  assert.deepEqual(missing, ['gone.webp']);
  assert.deepEqual(strangers, ['stray.webp']);
});

test('the covers of the folder are its pictures: the files of the packs beside them are no strangers', () => {
  assert.deepEqual(
    coverFiles([
      'retro.webp',
      'retro.json',
      'alarm.png',
      'ships.jpg',
      '.DS_Store',
      'notes.txt',
      'x.constructor',
    ]),
    ['retro.webp', 'alarm.png', 'ships.jpg']
  );
});

test('a cover is 600×600 whatever the picture', () => {
  assert.deepEqual(cwebpArgs('in.png', 'out.webp'), [
    '-quiet',
    '-q',
    '82',
    '-resize',
    '600',
    '600',
    'in.png',
    '-o',
    'out.webp',
  ]);
});
