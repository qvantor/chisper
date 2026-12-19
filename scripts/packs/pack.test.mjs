import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  applyEnv,
  applyPacks,
  cacheTags,
  isLocalDatabase,
  listingOf,
  loadSchema,
  packColumns,
  plan,
  readPacks,
  soundOf,
  write,
} from './pack.mjs';
import { CACHE_DIR } from './previews.mjs';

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
  title: { en: 'Free Retro Sounds', es: 'Sonidos retro gratis', de: 'Kostenlose Retro-Sounds' },
  cover: { image: 'retro.webp' },
  presets,
  ...rest,
});
const row = (id, name, rest = {}) => ({
  id,
  name,
  hidden: false,
  private: false,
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

const assignment = (id, clip, position, name, rest = {}) => ({
  id,
  slug: 'retro',
  clip,
  position,
  title: null,
  role: null,
  section: null,
  loop: false,
  duration: 1,
  name,
  kind: 'sfx',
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
    assignment(A, CLIP_A, 0, 'Coin', { section: 'Coins', duration: 0.5 }),
    assignment(B, CLIP_B, 1, 'Hum', { section: 'Hums', loop: true, duration: 20 }),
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
    assignment(A, OTHER_CLIP, 0, 'Engine Start', { title: 'Engine Start', duration: 6.5 }),
    assignment(B, CLIP_B, 1, 'Hum', { duration: 20 }),
    assignment(A, CLIP_A, 2, 'Engine Stop', { title: 'Engine Stop', duration: 5.8 }),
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

test('stops at a private clip, the one the file names or the one its preset opens with', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Engine', clip: OTHER_CLIP, duration: 1 },
      { id: B, name: 'Hum', duration: 1 },
      { id: C, name: 'Beep', duration: 1 },
    ])
  );
  const result = plan([pack], [row(A, 'Engine'), row(B, 'Hum'), row(C, 'Beep')], {
    clips: [OTHER_CLIP],
    privateClips: [OTHER_CLIP.toUpperCase(), CLIP_B],
  });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(1), [
    `  retro #1 Engine: its clip ${OTHER_CLIP} is private`,
    `  retro #2 Hum: its clip ${CLIP_B} is private`,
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

test('stops at a preset missing, of another name, hidden, private, of a user, of another pack too', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Coin', duration: 1 },
      { id: B, name: 'Hum', duration: 1 },
      { id: C, name: 'Gone', duration: 1 },
    ])
  );
  const other = parsed(sfx([{ id: A, name: 'Coin', duration: 1 }], { slug: 'other', name: 'Other' }));
  const result = plan(
    [pack, other],
    [row(A, 'Coin', { hidden: true }), row(B, 'Hum 2', { factory: false, private: true })]
  );
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(2), [
    '  retro #1 Coin: hidden',
    '  retro #2 Hum: the preset 7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6 is “Hum 2”',
    '  retro #2 Hum: private',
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

test('the columns of a pack: its translations, the titles of its pages, its cover in the folder of the covers of the bucket', () => {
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
    title: 'Free Retro Sounds',
    title_es: 'Sonidos retro gratis',
    title_de: 'Kostenlose Retro-Sounds',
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

test('carries how a sound effect is cut out of its clip to its preview', () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Engine', title: 'Engine Stop', duration: 5.8, from: 6.7, fadeIn: 0.02 },
      { id: B, name: 'Hum', loop: true, duration: 20, from: 3, fade: 2 },
    ])
  );
  const seconds = { [CLIP_A]: 14, [CLIP_B]: 29 };
  const result = plan([pack], [row(A, 'Engine'), row(B, 'Hum')], { seconds });
  assert.equal(result.blocked, false);
  assert.deepEqual(result.assignments, [
    assignment(A, CLIP_A, 0, 'Engine Stop', { title: 'Engine Stop', duration: 5.8, from: 6.7, fadeIn: 0.02 }),
    assignment(B, CLIP_B, 1, 'Hum', { loop: true, duration: 20, from: 3, fade: 2 }),
  ]);
});

test('stops at a sound cut out of its clip past its end', () => {
  const pack = parsed(sfx([{ id: A, name: 'Engine', duration: 5.8, from: 9 }]));
  const result = plan([pack], [row(A, 'Engine')], { seconds: { [CLIP_A]: 14 } });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines.slice(1), [
    `  retro #1 Engine: its clip ${CLIP_A} plays 14 s, its sound 9 s + 5.8 s`,
  ]);
});

// --- --apply ---

const IDS = new Map([['retro', 'p1']]);
const applied = (steps = {}) => {
  const calls = [];
  const step =
    (name, answer) =>
    async (...args) => {
      calls.push([name, ...args]);
      if (steps[name]) return steps[name](...args);
      return answer;
    };
  return {
    calls,
    steps: {
      upload: step('upload'),
      write: step('write', IDS),
      purge: step('purge'),
      build: step('build'),
    },
  };
};
const result = {
  assignments: [
    { id: A, slug: 'retro', clip: CLIP_A },
    { id: A, slug: 'retro', clip: OTHER_CLIP },
    { id: B, slug: 'retro', clip: CLIP_B },
  ],
  leaving: [{ id: C, slug: 'retro' }],
};
const previews = new Map([[soundOf(result.assignments[0]), { key: 'a.mp3' }]]);

test('a dry run puts no mp3, writes nothing, purges nothing, builds nothing', async () => {
  const { calls, steps } = applied();
  assert.equal(await applyPacks({ apply: false, result, previews, local: false }, steps), null);
  assert.deepEqual(calls, []);
});

test('--apply puts the mp3s, then writes the database, then purges the CDN, then builds the site', async () => {
  const { calls, steps } = applied();
  const { ids, tags } = await applyPacks({ apply: true, result, previews, local: false }, steps);
  assert.deepEqual(
    calls.map(([name]) => name),
    ['upload', 'write', 'purge', 'build']
  );
  assert.deepEqual(calls[0][1], [{ key: 'a.mp3' }]);
  assert.deepEqual(calls[1].slice(1), [result, previews]);
  assert.deepEqual(calls[2][1], tags);
  assert.deepEqual(calls[3][1], 'packs: retro');
  assert.equal(ids, IDS);
});

test('--apply stops at a step that fails: no build after a write or a purge that failed', async () => {
  for (const failing of ['upload', 'write', 'purge']) {
    const { calls, steps } = applied({
      [failing]: () => {
        throw new Error(failing);
      },
    });
    await assert.rejects(
      applyPacks({ apply: true, result, previews, local: false }, steps),
      new RegExp(failing)
    );
    const names = calls.map(([name]) => name);
    assert.equal(names.at(-1), failing);
    assert.ok(!names.includes('build'));
  }
});

test('--apply on a database of this machine puts and writes, purges nothing, builds nothing', async () => {
  const { calls, steps } = applied();
  assert.deepEqual(await applyPacks({ apply: true, result, previews, local: true }, steps), {
    ids: IDS,
    tags: [],
  });
  assert.deepEqual(
    calls.map(([name]) => name),
    ['upload', 'write']
  );
  assert.equal(isLocalDatabase('postgres://postgres:secret@localhost:5432/waveform'), true);
  assert.equal(isLocalDatabase('postgres://u:p@127.0.0.1/w'), true);
  assert.equal(isLocalDatabase('postgres://u:p@db.example.supabase.co:5432/postgres'), false);
  assert.deepEqual(applyEnv(true), [
    'R2_ACCOUNT_ID',
    'R2_PREVIEWS_BUCKET',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
  ]);
  assert.deepEqual(applyEnv(false).slice(-2), ['NETLIFY_SITE_ID', 'NETLIFY_BUILD_HOOK']);
});

test('purges the list of the packs, each pack written, each preset of them and each that left', () => {
  assert.deepEqual(
    cacheTags(
      result,
      new Map([
        ['retro', 'p1'],
        ['other', 'p2'],
      ])
    ),
    ['packs', 'pack-p1', 'pack-p2', `preset-${A}`, `preset-${B}`, `preset-${C}`]
  );
});

// a transaction of postgres.js that records what it is given: a query (its text, its values) or the columns of a
// helper (an object)
const recordingSql = () => {
  const queries = [];
  const transaction = (first, ...values) => {
    if (!Array.isArray(first) || !('raw' in first)) return { helper: first };
    const text = first.join('?');
    queries.push({ text, values });
    if (/RETURNING id/.test(text)) return Promise.resolve([{ id: `id-of-${values[0].helper.slug}` }]);
    return Promise.resolve([]);
  };
  return { queries, sql: { begin: (run) => run(transaction) } };
};

test('writes the preview of each row with it, a row of none keeps its own', async () => {
  const pack = parsed(
    sfx([
      { id: A, name: 'Coin', duration: 0.5 },
      { id: B, name: 'Hum', duration: 1 },
    ])
  );
  const rows = plan([pack], [row(A, 'Coin'), row(B, 'Hum')]);
  const { queries, sql } = recordingSql();
  const preview = { key: `${A}-0123456789abcdef.mp3`, duration: 0.5, peaks: [0.5, 1, 0.25] };
  const ids = await write(sql, rows, new Map([[soundOf(rows.assignments[0]), preview]]));
  assert.deepEqual([...ids], [['retro', 'id-of-retro']]);
  const items = queries.filter(({ text }) => text.includes('INSERT INTO pack_items'));
  assert.deepEqual(
    items.map(({ values }) => values[0].helper),
    [
      {
        pack_id: 'id-of-retro',
        preset_id: A,
        clip_id: CLIP_A,
        position: 0,
        title: null,
        role: null,
        section: null,
        loop: false,
        duration: 0.5,
        preview_key: preview.key,
        preview_duration: 0.5,
        preview_peaks: [0.5, 1, 0.25],
      },
      {
        pack_id: 'id-of-retro',
        preset_id: B,
        clip_id: CLIP_B,
        position: 1,
        title: null,
        role: null,
        section: null,
        loop: false,
        duration: 1,
      },
    ]
  );
  // (a row written again: its columns, its preview with them where it has one)
  assert.deepEqual(Object.keys(items[0].values[1].helper), Object.keys(items[0].values[0].helper).slice(3));
  assert.ok(!Object.keys(items[1].values[1].helper).includes('preview_key'));
});

test('lists the previews of a run row by row, their files in the cache', () => {
  const rows = [assignment(A, CLIP_A, 0, 'Coin'), assignment(B, CLIP_B, 1, 'Hum')];
  const preview = {
    key: `${A}-0123456789abcdef.mp3`,
    file: path.join(CACHE_DIR, 'abc.mp3'),
    duration: 0.5,
    peaks: [1],
    lufs: -16,
    truePeak: -2,
    gain: 3,
  };
  assert.deepEqual(listingOf(rows, new Map([[soundOf(rows[0]), preview]])), [
    {
      slug: 'retro',
      position: 0,
      name: 'Coin',
      id: A,
      clip: CLIP_A,
      key: preview.key,
      file: 'abc.mp3',
      duration: 0.5,
      peaks: [1],
      lufs: -16,
      truePeak: -2,
    },
  ]);
});
