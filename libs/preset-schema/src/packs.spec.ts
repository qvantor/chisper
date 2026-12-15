import {
  GENRE_SLUGS,
  GENRES,
  genreLabel,
  isSubgenreOf,
  PACK_ROLE_SLUGS,
  packFileSchema,
  packRowName,
  routedMacros,
  subgenreLabel,
} from './packs';

const ID = '0b5c7c8e-4a52-4d7e-9b0e-1f2a3b4c5d6e';
const OTHER = '7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6';
const CLIP = '5f1d2c3b-4a59-4687-9a0b-c1d2e3f4a5b6';

describe('the genres of the packs', () => {
  // slugs live in the database and the links: they only grow, never renamed
  it('are 14 genres of music with 63 subgenres and FX with 14, FX last', () => {
    const music = GENRES.slice(0, -1);
    expect(music).toHaveLength(14);
    expect(music.reduce((count, { subgenres }) => count + subgenres.length, 0)).toBe(63);
    expect(GENRE_SLUGS).toEqual([
      'house',
      'techno',
      'trance',
      'dnb',
      'bass-music',
      'ukg',
      'hard-dance',
      'disco',
      'synthwave',
      'pop',
      'hiphop',
      'downtempo',
      'ambient',
      'soundtrack',
      'fx',
    ]);
    expect(GENRES.at(-1)?.subgenres.map(({ slug }) => slug)).toEqual([
      'game',
      'ui-alert',
      'alarm',
      'sci-fi',
      'weapon',
      'magic',
      'cartoon',
      'glitch',
      'cinematic',
      'transition',
      'ambience',
      'horror',
      'nature',
      'jingle',
    ]);
  });

  it('have every slug once among the genres and the subgenres', () => {
    const slugs = GENRES.flatMap(({ slug, subgenres }) => [slug, ...subgenres.map((sub) => sub.slug)]);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs.every((slug) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))).toBe(true);
  });

  it('keep the same slugs as the subcategories of FX where they mean the same', () => {
    const fx = GENRES.at(-1)?.subgenres.map(({ slug }) => slug) ?? [];
    ['game', 'ui-alert', 'magic', 'sci-fi', 'transition', 'ambience'].forEach((slug) =>
      expect(fx).toContain(slug)
    );
  });

  it('tell a subgenre of its own genre and their labels', () => {
    expect(isSubgenreOf('house', 'deep-house')).toBe(true);
    expect(isSubgenreOf('techno', 'deep-house')).toBe(false);
    expect(isSubgenreOf('fx', 'game')).toBe(true);
    expect(isSubgenreOf('nope', 'game')).toBe(false);
    expect(genreLabel('dnb')).toBe('Drum & Bass');
    expect(subgenreLabel('fx', 'sci-fi')).toBe('Sci-Fi & Tech');
    expect(subgenreLabel('fx', 'unknown')).toBe('unknown');
  });

  it('have the roles of a preset of loops', () => {
    expect(PACK_ROLE_SLUGS).toEqual(['bass', 'lead', 'pad', 'pluck', 'keys', 'chords', 'arp']);
  });
});

describe('routedMacros', () => {
  it('gives the macros with routes, their names and levels as the preset has them', () => {
    expect(
      routedMacros({
        mod: { 'macro1:filter.cutoff': 0.5, 'macro3:osc1.wave': 0.2, 'lfo1:osc1.wave': 1 },
        mac: { m1: 0.25, m2: 0.5, n1: 'Bright', n2: 'Unused' },
      })
    ).toEqual([
      { id: 'macro1', name: 'Bright', level: 0.25 },
      { id: 'macro3', name: null, level: 0 },
    ]);
    expect(routedMacros({})).toEqual([]);
  });
});

it('names a row of a pack by its sound, else by its preset', () => {
  expect(packRowName({ name: 'Engine', title: 'Engine Start' })).toBe('Engine Start');
  expect(packRowName({ name: 'Engine', title: null })).toBe('Engine');
});

describe('packFileSchema', () => {
  const sfx = {
    slug: 'retro-game-sounds',
    name: 'Retro Game Sounds',
    kind: 'sfx',
    genre: 'fx',
    subgenre: 'game',
    description: { en: 'Coins.', es: 'Monedas.', de: 'Münzen.' },
    title: { en: 'Free Retro Game Sounds', es: 'Sonidos retro gratis', de: 'Kostenlose Retro-Sounds' },
    cover: { image: 'retro-game-sounds.webp' },
    presets: [
      { id: ID, name: 'Coin', section: 'Coins', duration: 0.5 },
      { id: OTHER, name: 'Hum', section: 'Hums', duration: 20, loop: true },
    ],
  };
  const loops = {
    ...sfx,
    kind: 'loops',
    genre: 'house',
    subgenre: 'deep-house',
    cover: { color: '#1abc9c', lines: ['DEEP', 'HOUSE'] },
    presets: [{ id: ID, name: 'Chords', role: 'chords' }],
  };

  it('takes a pack of sound effects and one of loops, not featured by default', () => {
    expect(packFileSchema.parse(sfx).featured).toBe(false);
    expect(packFileSchema.parse(loops).presets[0].role).toBe('chords');
    expect(packFileSchema.parse({ ...sfx, createdAt: '2026-11-09' }).createdAt).toBe('2026-11-09');
  });

  it('takes a preset in several rows, each with its clip and its title', () => {
    const presets = [
      { id: ID, name: 'Engine', title: 'Engine Start', clip: CLIP, duration: 6.5 },
      { id: ID, name: 'Engine', title: 'Engine Stop', duration: 5.8 },
    ];
    expect(packFileSchema.parse({ ...sfx, presets }).presets.map(({ title }) => title)).toEqual([
      'Engine Start',
      'Engine Stop',
    ]);
  });

  it.each([
    ['a subgenre of another genre', { subgenre: 'deep-house' }],
    ['a slug that is no link', { slug: 'Retro Game' }],
    ['sound effects without a picture', { cover: { color: '#000000', lines: ['A', 'B'] } }],
    ['a sound without its duration', { presets: [{ id: ID, name: 'Coin' }] }],
    ['a sound with a role', { presets: [{ id: ID, name: 'Coin', duration: 1, role: 'bass' }] }],
    [
      'a preset and its clip twice',
      {
        presets: [
          { id: ID, name: 'Coin', title: 'Coin 1', duration: 1 },
          { id: ID.toUpperCase(), name: 'Coin', title: 'Coin 2', duration: 1 },
        ],
      },
    ],
    [
      'a preset of several rows without a title in each',
      {
        presets: [
          { id: ID, name: 'Coin', clip: CLIP, title: 'Coin 1', duration: 1 },
          { id: ID, name: 'Coin', duration: 1 },
        ],
      },
    ],
    ['a clip that is no id', { presets: [{ id: ID, name: 'Coin', clip: 'c1', duration: 1 }] }],
    ['no presets', { presets: [] }],
    ['no title of its page', { title: undefined }],
    ['no title of its page in a language', { title: { en: 'Retro Game Sounds', es: 'Sonidos retro' } }],
    ['a title of its page too long', { title: { en: 'A'.repeat(81), es: 'B', de: 'C' } }],
    ['an unknown role', { presets: [{ id: ID, name: 'Coin', duration: 1, role: 'drums' }] }],
  ])('refuses %s', (_, change) => {
    expect(packFileSchema.safeParse({ ...sfx, ...change }).success).toBe(false);
  });

  it('takes where a sound effect is in its clip and its fade', () => {
    const presets = [
      { id: ID, name: 'Engine', title: 'Engine Stop', duration: 5.8, from: 6.4, fade: 1.2, fadeIn: 0.02 },
      { id: OTHER, name: 'Hum', duration: 20, loop: true, from: 3, fade: 2 },
    ];
    expect(
      packFileSchema.parse({ ...sfx, presets }).presets.map(({ from, fade, fadeIn }) => [from, fade, fadeIn])
    ).toEqual([
      [6.4, 1.2, 0.02],
      [3, 2, undefined],
    ]);
  });

  it.each([
    ['a loop of a pack of loops from a second', { from: 2 }],
    ['a loop of a pack of loops faded', { fade: 0.1 }],
    ['a loop of a pack of loops faded in', { fadeIn: 0.1 }],
  ])('refuses %s: a loop plays its clip whole', (_, change) => {
    const presets = [{ id: ID, name: 'Chords', role: 'chords', ...change }];
    expect(packFileSchema.safeParse({ ...loops, presets }).success).toBe(false);
  });

  it.each([
    ['a fade over half its sound', { fade: 0.3 }],
    ['a place before its clip', { from: -1 }],
    ['no fade', { fade: 0 }],
    ['a loop faded in', { loop: true, fadeIn: 0.1 }],
  ])('refuses %s', (_, change) => {
    const presets = [{ id: ID, name: 'Coin', duration: 0.5, ...change }];
    expect(packFileSchema.safeParse({ ...sfx, presets }).success).toBe(false);
  });

  it('takes a picture for the cover of loops, and refuses a loop mark on a loop', () => {
    expect(packFileSchema.safeParse({ ...loops, cover: { image: 'a.webp' } }).success).toBe(true);
    expect(
      packFileSchema.safeParse({ ...loops, presets: [{ id: ID, name: 'Chords', loop: true }] }).success
    ).toBe(false);
  });
});
