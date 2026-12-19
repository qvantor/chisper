import type { PackPreset } from '../../libs/preset-schema/src';
import { BROWSER_REVALIDATE, PRESET_CDN_CACHE } from '../utils/cdn-cache';
import handler, { config } from '../functions/packs.mjs';
import { createFakeSql } from './fake-sql';
import { caller, ID, OTHER_ID } from './helpers';

const mockSql = createFakeSql();
jest.mock('../utils/db', () => ({ db: () => mockSql.sql }));

const call = caller(handler);
const PACK_ID = '5f1d2c3b-4a59-4687-9a0b-c1d2e3f4a5b6';
const CLIP_ID = 'a0000000-0000-4000-8000-00000000000a';
const OTHER_CLIP_ID = 'b0000000-0000-4000-8000-00000000000b';
const CREATED = new Date('2026-11-09T00:00:00Z');

// the rows of packs of visible presets, each with its clip, neither private
const ROWS =
  'pack_items i JOIN presets p ON p.id = i.preset_id AND NOT p.hidden AND NOT p.private ' +
  'JOIN clips c ON c.id = i.clip_id AND NOT c.private';
const Q = {
  list: /FROM packs pk JOIN pack_items i/,
  pack: /FROM packs pk WHERE pk\.slug = /,
  presets: /FROM pack_items i .* WHERE i\.pack_id = /,
};

// a pack as the DB gives it
const packRow = (row: Record<string, unknown> = {}) => ({
  id: PACK_ID,
  slug: 'deep-house-vol-1',
  name: 'Deep House Vol. 1',
  kind: 'loops',
  genre: 'house',
  subgenre: 'deep-house',
  description: 'Chords and bass.',
  descriptionEs: 'Acordes y bajo.',
  descriptionDe: 'Akkorde und Bass.',
  title: null,
  titleEs: null,
  titleDe: null,
  coverColor: '#1abc9c',
  coverLines: ['DEEP', 'HOUSE'],
  coverImage: null,
  featured: false,
  createdAt: CREATED,
  ...row,
});
const sfxRow = (row: Record<string, unknown> = {}) =>
  packRow({
    slug: 'retro-game-sounds',
    name: 'Retro Game Sounds',
    kind: 'sfx',
    genre: 'fx',
    subgenre: 'game',
    coverColor: null,
    coverLines: null,
    coverImage: 'retro-game-sounds.webp',
    ...row,
  });
// the pack of the answer
const answered = {
  slug: 'deep-house-vol-1',
  name: 'Deep House Vol. 1',
  kind: 'loops',
  genre: 'house',
  subgenre: 'deep-house',
  description: 'Chords and bass.',
  cover: { color: '#1abc9c', lines: ['DEEP', 'HOUSE'] },
  featured: false,
  createdAt: CREATED.toISOString(),
};

// a clip as the DB gives it, its name apart
const clipData = (bars: number, bpm: number) => ({ bpm, length: bars * 4 * 960, notes: [[0, 960, 60, 100]] });

// a row of a pack as the DB gives it: its preset and its clip
const presetRow = (row: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'Warm Chords',
  title: null,
  role: 'chords',
  section: null,
  loop: false,
  duration: null,
  mod: { 'macro2:filter.cutoff': 0.5 },
  mac: { m2: 0.4, n2: 'Open' },
  clipId: CLIP_ID,
  clipName: 'Chords',
  clipData: clipData(4, 122),
  previewKey: null,
  previewDuration: null,
  previewPeaks: null,
  ...row,
});

beforeEach(() => {
  mockSql.reset();
});

describe('routing', () => {
  it('serves /api/packs and its packs', () => {
    expect(config.path).toEqual(['/api/packs', '/api/packs/*']);
  });

  it('answers GET alone, nothing under a pack', async () => {
    expect((await call('POST', '/api/packs')).status).toBe(405);
    expect((await call('PUT', '/api/packs/deep-house-vol-1')).status).toBe(405);
    expect((await call('GET', '/api/packs/deep-house-vol-1/presets')).status).toBe(404);
    expect(mockSql.queries).toHaveLength(0);
  });
});

describe('GET /api/packs', () => {
  it('lists every visible pack of a visible row whole, in the order of popular, kept 5 minutes', async () => {
    mockSql.respond(Q.list, [
      {
        ...packRow(),
        count: 3,
        presetCount: 2,
        slowest: 120,
        fastest: 124,
        roles: ['pad', null, 'bass'],
        names: ['Sub', 'Air', 'Stab'],
      },
      {
        ...sfxRow(),
        count: 2,
        presetCount: 2,
        slowest: 60,
        fastest: 60,
        roles: [null],
        names: ['Coin', 'Jump'],
      },
    ]);
    const { status, body, headers } = await call('GET', '/api/packs');
    expect(status).toBe(200);
    expect(body).toEqual([
      {
        ...answered,
        count: 3,
        presetCount: 2,
        bpm: [120, 124],
        roles: ['bass', 'pad'],
        names: ['Sub', 'Air', 'Stab'],
      },
      {
        ...answered,
        slug: 'retro-game-sounds',
        name: 'Retro Game Sounds',
        kind: 'sfx',
        genre: 'fx',
        subgenre: 'game',
        cover: { image: 'retro-game-sounds.webp' },
        count: 2,
        presetCount: 2,
        // the clips of sound effects are no tempo
        bpm: null,
        roles: [],
        names: ['Coin', 'Jump'],
      },
    ]);
    expect(headers.get('Cache-Control')).toBe('public, s-maxage=300');
    // (purged by the script of the packs before the build of the site reads it)
    expect(headers.get('Netlify-Cache-Tag')).toBe('packs');

    const [query] = mockSql.find(Q.list);
    expect(query.text).toContain(
      `FROM packs pk JOIN ${ROWS} ON i.pack_id = pk.id WHERE NOT pk.hidden GROUP BY pk.id`
    );
    // its rows: a preset of several named by their sounds
    expect(query.text).toContain('count(*)::int AS count, count(DISTINCT p.id)::int AS "presetCount"');
    expect(query.text).toContain('array_agg(DISTINCT i.role) AS roles');
    expect(query.text).toContain('array_agg(COALESCE(i.title, p.name) ORDER BY i.position) AS names');
    // featured first, then the score, a pack not counted yet with the share of the presets of the synth
    expect(query.text).toMatch(
      /ORDER BY pk\.featured::int \+ COALESCE\(pk\.score, \(SELECT k\.share FROM kind_shares k WHERE k\.factory\), 0\) DESC, pk\.created_at DESC, pk\.slug$/
    );
  });

  it('lists none without packs', async () => {
    const { status, body } = await call('GET', '/api/packs/');
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });
});

describe('GET /api/packs/:slug', () => {
  it('gives a pack of loops with its rows in its order, each with its clip whole, kept by the CDN under its tag', async () => {
    mockSql.respond(Q.pack, [packRow()]);
    mockSql.respond(Q.presets, [
      presetRow(),
      presetRow({
        id: OTHER_ID,
        name: 'Round Bass',
        role: 'bass',
        mod: null,
        mac: null,
        clipId: OTHER_CLIP_ID,
        clipName: null,
        clipData: clipData(2, 124),
        previewKey: 'previews/round-bass.mp3',
        previewDuration: 15.5,
        previewPeaks: [0.1, 0.5],
      }),
    ]);
    const { status, body, headers } = await call('GET', '/api/packs/deep-house-vol-1');
    expect(status).toBe(200);
    expect(body).toEqual({
      ...answered,
      descriptions: { es: 'Acordes y bajo.', de: 'Akkorde und Bass.' },
      bpm: [122, 124],
      roles: ['bass', 'chords'],
      presets: [
        {
          id: ID,
          name: 'Warm Chords',
          title: null,
          role: 'chords',
          section: null,
          loop: false,
          clip: { id: CLIP_ID, clip: { ...clipData(4, 122), name: 'Chords' } },
          duration: null,
          macros: [{ id: 'macro2', name: 'Open', level: 0.4 }],
          preview: null,
        },
        {
          id: OTHER_ID,
          name: 'Round Bass',
          title: null,
          role: 'bass',
          section: null,
          loop: false,
          clip: { id: OTHER_CLIP_ID, clip: clipData(2, 124) },
          duration: null,
          macros: [],
          preview: { key: 'previews/round-bass.mp3', duration: 15.5, peaks: [0.1, 0.5] },
        },
      ],
    });
    expect(headers.get('Cache-Control')).toBe(BROWSER_REVALIDATE);
    expect(headers.get('Netlify-CDN-Cache-Control')).toBe(PRESET_CDN_CACHE);
    expect(headers.get('Netlify-Cache-Tag')).toBe(`pack-${PACK_ID}`);

    const [pack] = mockSql.find(Q.pack);
    expect(pack.values).toEqual(['deep-house-vol-1']);
    expect(pack.text).toMatch(/AND NOT pk\.hidden$/);
    const [presets] = mockSql.find(Q.presets);
    expect(presets.values).toEqual([PACK_ID]);
    expect(presets.text).toMatch(/FROM pack_items i .* WHERE i\.pack_id = \$1 ORDER BY i\.position$/);
    expect(presets.text).toContain(`FROM ${ROWS} WHERE`);
  });

  it('gives the titles of the pages of a pack where it has all three, else none', async () => {
    const titles = {
      title: 'Free Deep House Loops',
      titleEs: 'Loops de deep house gratis',
      titleDe: 'Kostenlose Loops',
    };
    mockSql.respond(Q.pack, [packRow(titles)]);
    mockSql.respond(Q.presets, [presetRow()]);
    const { body } = await call('GET', '/api/packs/deep-house-vol-1');
    expect(body.titles).toEqual({
      en: 'Free Deep House Loops',
      es: 'Loops de deep house gratis',
      de: 'Kostenlose Loops',
    });

    mockSql.respond(Q.pack, [packRow({ ...titles, titleDe: null })]);
    const { body: partial } = await call('GET', '/api/packs/deep-house-vol-1');
    expect(partial).not.toHaveProperty('titles');
  });

  it('gives a preset of several sounds a row each, with its title and its clip', async () => {
    mockSql.respond(Q.pack, [sfxRow()]);
    mockSql.respond(Q.presets, [
      presetRow({
        title: 'Engine Start',
        role: null,
        duration: 6.5,
        clipName: null,
        clipData: clipData(4, 60),
      }),
      presetRow({
        title: 'Engine Stop',
        role: null,
        duration: 5.8,
        clipId: OTHER_CLIP_ID,
        clipName: null,
        clipData: clipData(3, 60),
      }),
    ]);
    const { body } = await call('GET', '/api/packs/retro-game-sounds');
    expect(
      body.presets.map(({ id, name, title, clip }: PackPreset) => [
        id,
        name,
        title,
        clip.id,
        clip.clip.length,
      ])
    ).toEqual([
      [ID, 'Warm Chords', 'Engine Start', CLIP_ID, 4 * 4 * 960],
      [ID, 'Warm Chords', 'Engine Stop', OTHER_CLIP_ID, 3 * 4 * 960],
    ]);
  });

  it('gives the sections, the loops and the durations of sound effects, no tempo', async () => {
    mockSql.respond(Q.pack, [sfxRow()]);
    mockSql.respond(Q.presets, [
      presetRow({ role: null, section: 'Coins', duration: 0.8, mod: null, mac: null }),
      presetRow({
        id: OTHER_ID,
        name: 'Hum',
        role: null,
        section: 'Hums',
        loop: true,
        duration: 20,
        mod: null,
        mac: null,
      }),
    ]);
    const { body } = await call('GET', '/api/packs/retro-game-sounds');
    expect(body.bpm).toBeNull();
    expect(body.roles).toEqual([]);
    expect(body.cover).toEqual({ image: 'retro-game-sounds.webp' });
    expect(
      body.presets.map(({ section, loop, duration }: Record<string, unknown>) => [section, loop, duration])
    ).toEqual([
      ['Coins', false, 0.8],
      ['Hums', true, 20],
    ]);
  });

  it('answers 404 never cached for a missing or hidden pack', async () => {
    const { status, body, headers } = await call('GET', '/api/packs/deep-house-vol-1');
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'Pack not found' });
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(mockSql.find(Q.presets)).toHaveLength(0);
  });

  it('answers 404 for a pack of no row to show', async () => {
    mockSql.respond(Q.pack, [packRow()]);
    expect((await call('GET', '/api/packs/deep-house-vol-1')).status).toBe(404);
  });

  it.each(['Deep House', 'deep_house', '-deep', 'a'.repeat(81)])(
    'answers 404 for no slug without a query: %p',
    async (slug) => {
      expect((await call('GET', `/api/packs/${encodeURIComponent(slug)}`)).status).toBe(404);
      expect(mockSql.queries).toHaveLength(0);
    }
  );
});
