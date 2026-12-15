import { z } from 'zod';
import { MACRO_NAME_KEYS, macroLevels, MACROS, type MacroId, type PresetClip } from './schema';

// A pack: a set of presets with their clips (the loops of a genre, a set of sound effects), curated, made by the
// script scripts/packs/pack.mjs (no API writes it). A row of a pack is a preset and the clip it plays (a preset of
// several sounds, the start, the loop and the stop of an engine, is a row each, each with its clip). A preset is of one
// pack at most (a column of the preset), the presets of a pack stay in the list of every preset as they were.

// the genres of the packs (WAVEFORM-86: the genres of the presets are the same list), each with its subgenres; FX last,
// its subgenres what a set of sound effects is looked for by. A slug is unique among all the genres and subgenres and
// stays (the database and the links keep it), a label may change; the lists only grow
export const GENRES = [
  {
    slug: 'house',
    label: 'House',
    subgenres: [
      { slug: 'deep-house', label: 'Deep House' },
      { slug: 'melodic-house', label: 'Melodic House' },
      { slug: 'progressive-house', label: 'Progressive House' },
      { slug: 'tech-house', label: 'Tech House' },
      { slug: 'afro-house', label: 'Afro House' },
      { slug: 'organic-house', label: 'Organic House' },
      { slug: 'future-house', label: 'Future House' },
      { slug: 'bass-house', label: 'Bass House' },
      { slug: 'electro-house', label: 'Electro House' },
    ],
  },
  {
    slug: 'techno',
    label: 'Techno',
    subgenres: [
      { slug: 'melodic-techno', label: 'Melodic Techno' },
      { slug: 'peak-time', label: 'Peak Time' },
      { slug: 'dub-techno', label: 'Dub Techno' },
      { slug: 'hard-techno', label: 'Hard Techno' },
      { slug: 'minimal', label: 'Minimal' },
      { slug: 'acid', label: 'Acid' },
      { slug: 'electro', label: 'Electro' },
    ],
  },
  {
    slug: 'trance',
    label: 'Trance',
    subgenres: [
      { slug: 'progressive-trance', label: 'Progressive Trance' },
      { slug: 'uplifting', label: 'Uplifting' },
      { slug: 'psytrance', label: 'Psytrance' },
    ],
  },
  {
    slug: 'dnb',
    label: 'Drum & Bass',
    subgenres: [
      { slug: 'liquid', label: 'Liquid' },
      { slug: 'neurofunk', label: 'Neurofunk' },
      { slug: 'jungle', label: 'Jungle' },
    ],
  },
  {
    slug: 'bass-music',
    label: 'Bass Music',
    subgenres: [
      { slug: 'dubstep', label: 'Dubstep' },
      { slug: 'melodic-dubstep', label: 'Melodic Dubstep' },
      { slug: 'riddim', label: 'Riddim' },
      { slug: 'future-bass', label: 'Future Bass' },
      { slug: 'midtempo', label: 'Midtempo' },
    ],
  },
  {
    slug: 'ukg',
    label: 'UK Garage & Breaks',
    subgenres: [
      { slug: '2-step', label: '2-Step' },
      { slug: 'speed-garage', label: 'Speed Garage' },
      { slug: 'bassline', label: 'Bassline' },
      { slug: 'breakbeat', label: 'Breakbeat' },
    ],
  },
  {
    slug: 'hard-dance',
    label: 'Hard Dance',
    subgenres: [
      { slug: 'hardstyle', label: 'Hardstyle' },
      { slug: 'hardcore', label: 'Hardcore' },
    ],
  },
  {
    slug: 'disco',
    label: 'Disco & Funk',
    subgenres: [
      { slug: 'nu-disco', label: 'Nu Disco' },
      { slug: 'french-house', label: 'French House' },
      { slug: 'italo-disco', label: 'Italo Disco' },
      { slug: 'synth-funk', label: 'Synth Funk' },
    ],
  },
  {
    slug: 'synthwave',
    label: 'Synthwave',
    subgenres: [
      { slug: 'outrun', label: 'Outrun' },
      { slug: 'darksynth', label: 'Darksynth' },
      { slug: 'chillwave', label: 'Chillwave' },
      { slug: 'vaporwave', label: 'Vaporwave' },
    ],
  },
  {
    slug: 'pop',
    label: 'Pop & EDM',
    subgenres: [
      { slug: 'big-room', label: 'Big Room' },
      { slug: 'dance-pop', label: 'Dance Pop' },
      { slug: 'synth-pop', label: 'Synth Pop' },
      { slug: 'hyperpop', label: 'Hyperpop' },
      { slug: 'rnb', label: 'R&B' },
    ],
  },
  {
    slug: 'hiphop',
    label: 'Hip Hop & Trap',
    subgenres: [
      { slug: 'trap', label: 'Trap' },
      { slug: 'drill', label: 'Drill' },
      { slug: 'boom-bap', label: 'Boom Bap' },
      { slug: 'phonk', label: 'Phonk' },
      { slug: 'lo-fi', label: 'Lo-fi' },
    ],
  },
  {
    slug: 'downtempo',
    label: 'Downtempo & Electronica',
    subgenres: [
      { slug: 'chillout', label: 'Chillout' },
      { slug: 'trip-hop', label: 'Trip Hop' },
      { slug: 'idm', label: 'IDM' },
      { slug: 'glitch-hop', label: 'Glitch Hop' },
    ],
  },
  {
    slug: 'ambient',
    label: 'Ambient',
    subgenres: [
      { slug: 'drone', label: 'Drone' },
      { slug: 'dark-ambient', label: 'Dark Ambient' },
      { slug: 'space-ambient', label: 'Space Ambient' },
      { slug: 'new-age', label: 'New Age' },
    ],
  },
  {
    slug: 'soundtrack',
    label: 'Soundtrack',
    subgenres: [
      { slug: 'film-score', label: 'Film Score' },
      { slug: 'trailer-music', label: 'Trailer Music' },
      { slug: 'game-music', label: 'Game Music' },
      { slug: 'chiptune', label: 'Chiptune' },
    ],
  },
  {
    slug: 'fx',
    label: 'FX',
    subgenres: [
      { slug: 'game', label: 'Game & Arcade' },
      { slug: 'ui-alert', label: 'UI & Notifications' },
      { slug: 'alarm', label: 'Alarms & Sirens' },
      { slug: 'sci-fi', label: 'Sci-Fi & Tech' },
      { slug: 'weapon', label: 'Weapons & Combat' },
      { slug: 'magic', label: 'Magic & Fantasy' },
      { slug: 'cartoon', label: 'Cartoon & Comedy' },
      { slug: 'glitch', label: 'Glitch & Digital' },
      { slug: 'cinematic', label: 'Cinematic & Trailer' },
      { slug: 'transition', label: 'Whooshes & Transitions' },
      { slug: 'ambience', label: 'Ambience & Drones' },
      { slug: 'horror', label: 'Horror & Suspense' },
      { slug: 'nature', label: 'Nature & Weather' },
      { slug: 'jingle', label: 'Jingles & Logos' },
    ],
  },
] as const;

export type Genre = (typeof GENRES)[number]['slug'];
export const GENRE_SLUGS = GENRES.map(({ slug }) => slug) as [Genre, ...Genre[]];

export const genreOf = (slug: string) => GENRES.find((genre) => genre.slug === slug);

export const isSubgenreOf = (genre: string, subgenre: string) =>
  genreOf(genre)?.subgenres.some(({ slug }) => slug === subgenre) ?? false;

export const genreLabel = (slug: string) => genreOf(slug)?.label ?? slug;

export const subgenreLabel = (genre: string, subgenre: string) =>
  genreOf(genre)?.subgenres.find(({ slug }) => slug === subgenre)?.label ?? subgenre;

// what a preset of a pack of loops plays in it (not of its category: a pluck may play the chords)
export const PACK_ROLES = [
  { slug: 'bass', label: 'Bass' },
  { slug: 'lead', label: 'Lead' },
  { slug: 'pad', label: 'Pad' },
  { slug: 'pluck', label: 'Pluck' },
  { slug: 'keys', label: 'Keys' },
  { slug: 'chords', label: 'Chords' },
  { slug: 'arp', label: 'Arp' },
] as const;
export type PackRole = (typeof PACK_ROLES)[number]['slug'];
export const PACK_ROLE_SLUGS = PACK_ROLES.map(({ slug }) => slug) as [PackRole, ...PackRole[]];

export const roleLabel = (slug: string) => PACK_ROLES.find((role) => role.slug === slug)?.label ?? slug;

// loops: the clips of a genre, each a seamless loop of bars at its tempo; sfx: sound effects, each a clip played once
export const PACK_KINDS = ['loops', 'sfx'] as const;
export type PackKind = (typeof PACK_KINDS)[number];

// the slug of a pack: its link (?pack=), lower case words with hyphens
export const PACK_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PACK_SLUG_MAX_LENGTH = 80;
export const PACK_NAME_MAX_LENGTH = 80;
export const PACK_DESCRIPTION_MAX_LENGTH = 600;
export const PACK_SECTION_MAX_LENGTH = 60;
export const PACK_TITLE_MAX_LENGTH = 80;
// the title of the page of a pack in a language of the site (its h1 and its <title>)
export const PACK_PAGE_TITLE_MAX_LENGTH = 80;
export const PACK_PRESETS_MAX = 200;

// the cover of a pack: of loops a picture or drawn from its color and its text in two lines, of sfx a picture (its
// key in the bucket of the covers)
export type PackCover = { color: string; lines: [string, string] } | { image: string };

// the pack a preset is of (its card leads there)
export interface PresetPack {
  slug: string;
  name: string;
}

// a pack of the list (GET /api/packs): what its card and the filters of the browser need (its tempo, its roles, the
// names of its presets the search finds it by)
export interface PackListItem {
  slug: string;
  name: string;
  kind: PackKind;
  genre: Genre;
  subgenre: string;
  description: string;
  cover: PackCover;
  featured: boolean;
  createdAt: string;
  // its rows (of visible presets): its sounds or its loops; its presets (a preset of several rows once)
  count: number;
  presetCount: number;
  // the tempos of the clips of its rows, the slowest and the fastest (null: none, sfx)
  bpm: [number, number] | null;
  // the roles of its rows, in the order of PACK_ROLES
  roles: PackRole[];
  // the names of its rows (packRowName), in its order
  names: string[];
}

// a macro of a preset with routes: its name (null: none) and its level as the preset has it
export interface PackMacro {
  id: MacroId;
  name: string | null;
  level: number;
}

// the mp3 of a preset played (its key in the bucket, its seconds, the peaks of its wave); none yet
export interface PackPreview {
  key: string;
  duration: number;
  peaks: number[];
}

// a row of a pack, in its order: a preset and the clip it plays
export interface PackPreset {
  // the preset and its name
  id: string;
  name: string;
  // the name of the sound where the pack gives it one (a preset of several rows: "Spaceship Engine Start"; null: the
  // name of the preset)
  title: string | null;
  role: PackRole | null;
  // the group of a set of sound effects ("Coins and pickups"; null: none)
  section: string | null;
  // a sound effect that loops seamlessly: `duration` is one round of it
  loop: boolean;
  // the clip it plays, whole
  clip: PresetClip;
  // the seconds of a sound effect (null: of loops, the clip tells)
  duration: number | null;
  macros: PackMacro[];
  preview: PackPreview | null;
}

// the name a row shows: of its sound, else of its preset
export const packRowName = ({ title, name }: Pick<PackPreset, 'title' | 'name'>) => title ?? name;

// a pack with its presets (GET /api/packs/:slug); its description in the other languages of the site (the synth shows
// the English one) and the title of its page in each (none: a pack written before them, its page has its name)
export interface Pack extends Omit<PackListItem, 'names' | 'count' | 'presetCount'> {
  descriptions: { es: string; de: string };
  titles?: { en: string; es: string; de: string };
  presets: PackPreset[];
}

// the macros of a preset that move something (a route of theirs), with their names and levels
export const routedMacros = (data: Record<string, unknown>): PackMacro[] => {
  const mod = Object.keys((data['mod'] ?? {}) as Record<string, unknown>);
  const mac = (data['mac'] ?? {}) as Partial<Record<string, unknown>>;
  const levels = macroLevels(data);
  return MACROS.flatMap((id, k) => {
    if (!mod.some((key) => key.startsWith(`${id}:`))) return [];
    const name = mac[MACRO_NAME_KEYS[id]];
    return [{ id, name: typeof name === 'string' && name !== '' ? name : null, level: levels[k] }];
  });
};

// --- a pack as scripts/packs/pack.mjs writes it (tmp/packs/<slug>.json, not in git) ---

const packPresetFileSchema = z.object({
  id: z.string().uuid(),
  // the name it has (checked against the database: a file of another preset stops the run)
  name: z.string().min(1),
  // the clip it plays (none: the one the preset opens with, as the database has it when the pack is written)
  clip: z.string().uuid().optional(),
  // the name of its sound (none: the name of the preset); a preset of several rows has one in each
  title: z.string().trim().min(1).max(PACK_TITLE_MAX_LENGTH).optional(),
  role: z.enum(PACK_ROLE_SLUGS).optional(),
  section: z.string().min(1).max(PACK_SECTION_MAX_LENGTH).optional(),
  loop: z.boolean().optional(),
  // seconds
  duration: z.number().positive().max(600).optional(),
  // where in its clip a sound effect is (s; its preview, scripts/packs/previews.mjs): a sound cut out of a longer take
  // (the stop of an engine, a round of a hum) starts there (none: where its clip first sounds), its last `fade`
  // seconds faded out (a loop: its first crossfaded with what comes after its round), its first `fadeIn` faded in (a
  // cut that starts while it sounds)
  from: z.number().min(0).max(600).optional(),
  fade: z.number().positive().max(10).optional(),
  fadeIn: z.number().positive().max(10).optional(),
});

const description = z.string().trim().min(1).max(PACK_DESCRIPTION_MAX_LENGTH);
const pageTitle = z.string().trim().min(1).max(PACK_PAGE_TITLE_MAX_LENGTH);

export const packFileSchema = z
  .object({
    slug: z.string().max(PACK_SLUG_MAX_LENGTH).regex(PACK_SLUG),
    name: z.string().trim().min(1).max(PACK_NAME_MAX_LENGTH),
    kind: z.enum(PACK_KINDS),
    genre: z.enum(GENRE_SLUGS),
    subgenre: z.string(),
    description: z.object({ en: description, es: description, de: description }),
    // the title of its page on the site in each language (its h1 and its <title>; the name stays English everywhere)
    title: z.object({ en: pageTitle, es: pageTitle, de: pageTitle }),
    cover: z.union([
      z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i), lines: z.tuple([z.string(), z.string()]) }),
      z.object({ image: z.string().regex(/^[a-z0-9-]+\.(?:webp|png|jpg)$/) }),
    ]),
    featured: z.boolean().default(false),
    // the day it was made (the sort New): an ISO date or time (none: as the script writes it)
    createdAt: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
    presets: z.array(packPresetFileSchema).min(1).max(PACK_PRESETS_MAX),
  })
  .superRefine((pack, ctx) => {
    const issue = (message: string, path: (string | number)[] = []) =>
      ctx.addIssue({ code: 'custom', message, path });
    if (!isSubgenreOf(pack.genre, pack.subgenre)) issue('Unknown subgenre', ['subgenre']);
    if (pack.kind === 'sfx' && !('image' in pack.cover)) issue('Sound effects have a picture', ['cover']);
    // (the same preset in another row plays another clip, each named)
    const rows = new Map<string, number>();
    pack.presets.forEach(({ id }) => rows.set(id.toLowerCase(), (rows.get(id.toLowerCase()) ?? 0) + 1));
    const sounds = new Set<string>();
    pack.presets.forEach((preset, i) => {
      const id = preset.id.toLowerCase();
      const sound = `${id} ${preset.clip?.toLowerCase() ?? ''}`;
      if (sounds.has(sound)) issue('A preset and its clip twice', ['presets', i, 'clip']);
      sounds.add(sound);
      if ((rows.get(id) ?? 0) > 1 && preset.title === undefined)
        issue('A preset of several rows has a title in each', ['presets', i, 'title']);
      if (pack.kind === 'sfx' && preset.duration === undefined)
        issue('A sound effect has its duration', ['presets', i, 'duration']);
      if (pack.kind === 'sfx' && preset.role !== undefined)
        issue('A sound effect has no role', ['presets', i, 'role']);
      if (pack.kind === 'loops' && preset.loop) issue('Every preset of loops loops', ['presets', i, 'loop']);
      const cut = (['from', 'fade', 'fadeIn'] as const).find((key) => preset[key] !== undefined);
      if (pack.kind === 'loops' && cut) issue('A loop plays its clip whole', ['presets', i, cut]);
      if (preset.loop && preset.fadeIn !== undefined)
        issue('A loop fades in nowhere', ['presets', i, 'fadeIn']);
      if (preset.fade !== undefined && preset.duration !== undefined && preset.fade * 2 > preset.duration)
        issue('A fade of half its sound at most', ['presets', i, 'fade']);
    });
  });
