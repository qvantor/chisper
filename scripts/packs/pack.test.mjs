import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadSchema, packColumns, plan, readPacks } from './pack.mjs';

const schema = await loadSchema('pack-test');

const A = '0b5c7c8e-4a52-4d7e-9b0e-1f2a3b4c5d6e';
const B = '7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6';
const C = '5f1d2c3b-4a59-4687-9a0b-c1d2e3f4a5b6';
// the clips the presets open with, and one more
const CLIP_A = 'a0000000-0000-4000-8000-00000000000a';
const CLIP_B = 'b0000000-0000-4000-8000-00000000000b';
const CLIP_C = 'c0000000-0000-4000-8000-00000000000c';
const OTHER_CLIP = 'd0000000-0000-4000-8000-00000000000d';
const CLIP_OF = { [A]: CLIP_A, [B]: CLIP_B, [C]: CLIP_C };

const sfx = (presets, rest = {}) => ({
  slug: 'retro',
  name: 'Retro',
  kind: 'sfx',
  genre: 'fx',
  subgenre: 'game',
  description: { en: 'Coins.', es: 'Monedas.', de: 'Münzen.' },
  cover: { image: 'retro.webp' },
  presets,
  ...rest,
});
const row = (id, name, rest = {}) => ({
  id,
  name,
  hidden: false,
  factory: true,
  clipId: CLIP_OF[id],
  packSlug: null,
  ...rest,
});
const parsed = (pack) => ({ slug: pack.slug, pack: schema.packFileSchema.parse(pack) });

test('the files of the folder, each checked: one of another slug or of no schema is its errors', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'packs-'));
  try {
    writeFileSync(path.join(dir, 'retro.json'), JSON.stringify(sfx([{ id: A, name: 'Coin', duration: 1 }])));
    writeFileSync(path.join(dir, 'other.json'), JSON.stringify(sfx([{ id: A, name: 'Coin', duration: 1 }])));
    writeFileSync(
      path.join(dir, 'bad.json'),
      JSON.stringify(sfx([{ id: A, name: 'Coin' }], { slug: 'bad' }))
    );
    const read = readPacks(schema, undefined, dir);
    assert.deepEqual(
      read.map(({ slug, pack, errors }) => [slug, pack?.presets.length, errors]),
      [
        ['bad', undefined, ['presets.0.duration: A sound effect has its duration']],
        ['other', undefined, ["slug: retro, not its file's"]],
        ['retro', 1, undefined],
      ]
    );
    assert.equal(readPacks(schema, ['retro'], dir)[0].pack.slug, 'retro');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

const assignment = (id, clip, position, rest = {}) => ({
  id,
  slug: 'retro',
  clip,
  position,
  title: null,
  role: null,
  section: null,
  loop: false,
  duration: 1,
  ...rest,
});

test('a new pack: its presets in its order, each with its clip, section, loop and duration', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Coin', section: 'Coins', duration: 0.5 },
      { id: B.toUpperCase(), name: 'Hum', section: 'Hums', loop: true, duration: 20 },
    ])
  );
  const result = plan([pack], [row(A, 'Coin'), row(B, 'Hum')]);
  assert.equal(result.blocked, false);
  assert.deepEqual(result.lines, ['make retro: 2 sounds of 2 presets, 1 loops']);
  assert.deepEqual(result.assignments, [
    assignment(A, CLIP_A, 0, { section: 'Coins', duration: 0.5 }),
    assignment(B, CLIP_B, 1, { section: 'Hums', loop: true, duration: 20 }),
  ]);
  assert.deepEqual(result.leaving, []);
});

test('a preset of several sounds: a row each, with the clip the file names or its own, and its title', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Engine', title: 'Engine Start', clip: OTHER_CLIP.toUpperCase(), duration: 6.5 },
      { id: B, name: 'Hum', duration: 20 },
      { id: A, name: 'Engine', title: 'Engine Stop', duration: 5.8 },
    ])
  );
  const result = plan([pack], [row(A, 'Engine'), row(B, 'Hum')], { clips: [OTHER_CLIP] });
  assert.equal(result.blocked, false);
  assert.deepEqual(result.lines, ['make retro: 3 sounds of 2 presets']);
  assert.deepEqual(result.assignments, [
    assignment(A, OTHER_CLIP, 0, { title: 'Engine Start', duration: 6.5 }),
    assignment(B, CLIP_B, 1, { duration: 20 }),
    assignment(A, CLIP_A, 2, { title: 'Engine Stop', duration: 5.8 }),
  ]);
});

test('stops at a clip the database has not, at a preset without a clip, at a clip in two rows', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Engine', title: 'Engine Start', clip: OTHER_CLIP, duration: 1 },
      { id: B, name: 'Hum', duration: 1 },
      { id: C, name: 'Beep', title: 'Beep 1', duration: 1 },
      { id: C, name: 'Beep', title: 'Beep 2', clip: CLIP_C, duration: 1 },
    ])
  );
  const result = plan([pack], [row(A, 'Engine'), row(B, 'Hum', { clipId: null }), row(C, 'Beep')], {
    clips: [CLIP_C],
  });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(1), [
    `  retro #1 Engine Start: no clip ${OTHER_CLIP}`,
    '  retro #2 Hum: no clip',
    `  retro #4 Beep 2: its clip ${CLIP_C} in another row`,
  ]);
});

test('stops at a sound longer than its clip (PLAY ALL goes on at the end of the clip: its tail cut)', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Boom', duration: 2 },
      { id: B, name: 'Hum', loop: true, duration: 2 },
      { id: C, name: 'Beep', duration: 0.5 },
    ])
  );
  const seconds = { [CLIP_A]: 1.5, [CLIP_B]: 2 };
  const result = plan([pack], [row(A, 'Boom'), row(B, 'Hum'), row(C, 'Beep')], { seconds });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(1), [`  retro #1 Boom: its clip ${CLIP_A} plays 1.5 s, its sound 2 s`]);
});

test('a pack written again: a preset its file has not any more leaves it', () => {
  const pack = parsed(sfx([{ id: A, name: 'Coin', duration: 0.5 }]));
  const result = plan(
    [pack],
    [
      row(A, 'Coin', { packSlug: 'retro' }),
      row(B, 'Hum', { packSlug: 'retro' }),
      row(C, 'Else', { packSlug: 'x' }),
    ],
    { known: ['retro'] }
  );
  assert.equal(result.blocked, false);
  assert.deepEqual(result.lines, ['change retro: 1 sounds of 1 presets, 1 presets out of it']);
  assert.deepEqual(result.leaving, [{ id: B, slug: 'retro' }]);
});

test('stops at a preset missing, of another name, hidden, of a user, of another pack too', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Coin', duration: 1 },
      { id: B, name: 'Hum', duration: 1 },
      { id: C, name: 'Gone', duration: 1 },
    ])
  );
  const other = parsed(sfx([{ id: A, name: 'Coin', duration: 1 }], { slug: 'other', name: 'Other' }));
  const result = plan([pack, other], [row(A, 'Coin', { hidden: true }), row(B, 'Hum 2', { factory: false })]);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(2), [
    '  retro #1 Coin: hidden',
    '  retro #2 Hum: the preset 7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6 is “Hum 2”',
    '  retro #2 Hum: not a preset of the synth (factory)',
    '  retro #3 Gone: no preset 5f1d2c3b-4a59-4687-9a0b-c1d2e3f4a5b6',
    '  other #1 Coin: hidden',
    '  other #1 Coin: of retro too',
  ]);
});

test('stops at a preset of another pack, unless that pack is written too', () => {
  const pack = parsed(sfx([{ id: A, name: 'Coin', duration: 1 }]));
  const moved = plan([pack], [row(A, 'Coin', { packSlug: 'other' })]);
  assert.equal(moved.blocked, true);
  assert.deepEqual(moved.lines, [
    'make retro: 1 sounds of 1 presets',
    '  retro #1 Coin: of the pack other, which is not written',
  ]);
  const other = parsed(sfx([{ id: B, name: 'Hum', duration: 1 }], { slug: 'other', name: 'Other' }));
  const both = plan([pack, other], [row(A, 'Coin', { packSlug: 'other' }), row(B, 'Hum')], {
    known: ['other'],
  });
  assert.equal(both.blocked, false);
  assert.deepEqual(both.leaving, []);
});

test('stops at a file of errors', () => {
  const result = plan([{ slug: 'bad', errors: ['subgenre: Unknown subgenre'] }], []);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines, ['  bad: subgenre: Unknown subgenre']);
});

test('the columns of a pack: its translations, its cover in the folder of the covers of the bucket', () => {
  const columns = packColumns(schema.packFileSchema.parse(sfx([{ id: A, name: 'Coin', duration: 1 }])));
  assert.deepEqual(columns, {
    slug: 'retro',
    name: 'Retro',
    kind: 'sfx',
    genre: 'fx',
    subgenre: 'game',
    description: 'Coins.',
    description_es: 'Monedas.',
    description_de: 'Münzen.',
    cover_color: null,
    cover_lines: null,
    cover_image: 'retro.webp',
    featured: false,
  });
  const loops = schema.packFileSchema.parse({
    ...sfx([{ id: A, name: 'Chords', role: 'chords' }]),
    kind: 'loops',
    genre: 'house',
    subgenre: 'deep-house',
    cover: { color: '#123456', lines: ['DEEP', 'HOUSE'] },
  });
  assert.deepEqual(
    [packColumns(loops).cover_color, packColumns(loops).cover_lines, packColumns(loops).cover_image],
    ['#123456', ['DEEP', 'HOUSE'], null]
  );
});
