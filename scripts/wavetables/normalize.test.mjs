import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePlan } from './normalize.mjs';

test('a run normalizes the tables off 0 dBFS, keeps those as they are, names a stranger', () => {
  const plan = normalizePlan({
    order: ['Basic/Basic Shapes.wav', 'Basic/Saw.wav', 'Analog/Loud.wav', 'Analog/Done.wav'],
    off: new Map([
      ['Basic/Basic Shapes.wav', true],
      ['Basic/Saw.wav', true],
      ['Analog/Loud.wav', true],
      ['Analog/Done.wav', false],
      ['Other/Stray.wav', true],
    ]),
  });
  assert.deepEqual(plan, {
    strangers: ['Other/Stray.wav'],
    skipped: ['Basic/Basic Shapes.wav'],
    done: ['Analog/Done.wav'],
    changes: ['Basic/Saw.wav', 'Analog/Loud.wav', 'Other/Stray.wav'],
  });
});
