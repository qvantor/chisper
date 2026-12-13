import assert from 'node:assert/strict';
import { test } from 'node:test';
import { letters, manifestErrors, nameErrors, readManifest, tableOrder } from './manifest.mjs';

const library = (tables, more = []) => ({
  categories: [{ slug: 'basic', label: 'Basic', about: '', tables }, ...more],
});

test('the manifest of the repository keeps the rules: 13 categories, Basic first, every name once', () => {
  const manifest = readManifest();
  assert.deepEqual(manifestErrors(manifest), []);
  assert.equal(manifest.categories.length, 13);
  const order = tableOrder(manifest);
  assert.equal(order.length, 424);
  assert.equal(new Set(order).size, order.length);
  assert.equal(order[0], 'Basic/Basic Shapes.wav');
  assert.ok(order.includes('Keys & Mallets/Crystal Marimba.wav'));
});

test('the order: the categories as the manifest has them, the tables of each by key', () => {
  const order = tableOrder(
    library(['Saw', 'Sine 10', 'Sine 2', 'saw'], [{ slug: 'analog', label: 'Analog', tables: ['Brass'] }])
  );
  assert.deepEqual(order, [
    'Basic/Saw.wav',
    'Basic/Sine 10.wav',
    'Basic/Sine 2.wav',
    'Basic/saw.wav',
    'Analog/Brass.wav',
  ]);
});

test('a name: Title Case of letters, digits, spaces, quotes and dashes, 28 at most, no maker', () => {
  for (const name of ['Saw Ladder 1', "Devil's Fifth", 'Sine-Tri', '5th Stack'])
    assert.deepEqual(nameErrors(name), [], name);
  for (const name of ['saw', 'Saw.', 'Saw ', 'Saw & Sine', 'A Name Of Twenty Nine Letters!', 'S'.repeat(29)])
    assert.equal(nameErrors(name).length, 1, name);
  assert.match(nameErrors('Moog Saw')[0], /maker/);
});

test('a name twice in the library (any case, any category), a slug or a label twice', () => {
  const errors = manifestErrors(
    library(
      ['Saw'],
      [
        { slug: 'analog', label: 'Analog', tables: ['SAW'] },
        { slug: 'analog', label: 'basic', tables: [] },
        { slug: 'Bad Slug', label: 'A/B', tables: [] },
      ]
    )
  );
  assert.deepEqual(errors, [
    'SAW: twice (Basic, Analog)',
    'analog: a slug twice',
    'basic: a label twice',
    'Bad Slug: a slug of lower case letters, digits and -',
    'Bad Slug: a label, no /',
  ]);
});

test('a name of the letters of a table of others is refused, its digits and tags left out', () => {
  assert.equal(letters('Saw Stack 02 [FM]'), 'sawstack');
  assert.deepEqual(manifestErrors(library(['Saw Stack 1', 'Sine']), ['SawStack 02 [FM]']), [
    'Saw Stack 1: the name of SawStack 02 [FM]',
  ]);
});
