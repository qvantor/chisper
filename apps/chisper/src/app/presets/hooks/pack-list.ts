import {
  CLIP_BAR,
  genreLabel,
  GENRES,
  Pack,
  PACK_ROLES,
  PackListItem,
  PackPreset,
  PackRole,
  PresetSort,
  subgenreLabel,
  type Genre,
} from '@chisper/preset-schema';

// What the tab of the packs shows of the list of the server (every pack whole): filtered, searched, sorted and counted
// here

// the sorts of the presets: Popular, New, A–Z
export type PackSort = PresetSort;

// the tempos a pack of loops is found by: one whose clips go from a tempo to another is of every range they overlap
// (from it on, under its end); a pack of sound effects has none
export const PACK_TEMPOS = [
  { value: 'under-100', label: 'Under 100', from: 0, to: 100 },
  { value: '100-120', label: '100–120', from: 100, to: 120 },
  { value: '120-130', label: '120–130', from: 120, to: 130 },
  { value: '130-150', label: '130–150', from: 130, to: 150 },
  { value: '150-up', label: '150+', from: 150, to: Infinity },
] as const;
export type PackTempo = (typeof PACK_TEMPOS)[number]['value'];

// the filter of the packs (the search apart): a genre, a subgenre of it, the tempos (any of them), the roles (all of
// them)
export interface PackFilter {
  genre?: Genre;
  subgenre?: string;
  tempos: PackTempo[];
  roles: PackRole[];
}

export const NO_PACK_FILTER: PackFilter = { tempos: [], roles: [] };

const inTempo = ({ bpm }: PackListItem, { from, to }: (typeof PACK_TEMPOS)[number]) =>
  bpm !== null && bpm[0] < to && bpm[1] >= from;

// the search (trimmed, any case) finds a pack by its name and the names of its presets
const found = ({ name, names }: PackListItem, q: string) =>
  q === '' || [name, ...names].some((text) => text.toLowerCase().includes(q));

export const matchesPack = (pack: PackListItem, { genre, subgenre, tempos, roles }: PackFilter, q = '') =>
  (genre === undefined || pack.genre === genre) &&
  (subgenre === undefined || pack.subgenre === subgenre) &&
  (tempos.length === 0 ||
    PACK_TEMPOS.some((tempo) => tempos.includes(tempo.value) && inTempo(pack, tempo))) &&
  roles.every((role) => pack.roles.includes(role)) &&
  found(pack, q.trim().toLowerCase());

// Popular: the order of the server (featured first, then the score); New: the newest first; A–Z: by name
export const sortPacks = (packs: readonly PackListItem[], sort: PackSort) => {
  if (sort === 'popular') return [...packs];
  if (sort === 'new') return [...packs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return [...packs].sort((a, b) => a.name.localeCompare(b.name));
};

export interface PackGroup {
  // GENRE, or GENRE › SUBGENRE
  label: string;
  packs: PackListItem[];
}

// the packs shown in groups: of every genre each its own (those with none left out), of a genre (and a subgenre)
// one
export const packGroups = (packs: readonly PackListItem[], { genre, subgenre }: PackFilter): PackGroup[] => {
  if (genre !== undefined)
    return packs.length === 0
      ? []
      : [
          {
            label: [genreLabel(genre), subgenre && subgenreLabel(genre, subgenre)]
              .filter(Boolean)
              .join(' › '),
            packs: [...packs],
          },
        ];
  return GENRES.flatMap(({ slug, label }) => {
    const of = packs.filter((pack) => pack.genre === slug);
    return of.length > 0 ? [{ label, packs: of }] : [];
  });
};

export interface GenreCount {
  slug: Genre;
  label: string;
  count: number;
  subgenres: { slug: string; label: string; count: number }[];
}

// the genres with packs, how many each has, its subgenres with packs (a genre or a subgenre with none: not shown)
export const genreCounts = (packs: readonly PackListItem[]): GenreCount[] =>
  GENRES.flatMap(({ slug, label, subgenres }) => {
    const of = packs.filter((pack) => pack.genre === slug);
    if (of.length === 0) return [];
    return [
      {
        slug,
        label,
        count: of.length,
        subgenres: subgenres.flatMap((sub) => {
          const count = of.filter((pack) => pack.subgenre === sub.slug).length;
          return count > 0 ? [{ ...sub, count }] : [];
        }),
      },
    ];
  });

// the tempos and the roles some pack has (none: not shown, the packs of sound effects have neither)
export const packTempos = (packs: readonly PackListItem[]) =>
  PACK_TEMPOS.filter((tempo) => packs.some((pack) => inTempo(pack, tempo)));
export const packRoles = (packs: readonly PackListItem[]) =>
  PACK_ROLES.filter(({ slug }) => packs.some((pack) => pack.roles.includes(slug)));

// 118–124 BPM, 122 BPM
export const bpmLabel = ([slowest, fastest]: [number, number]) =>
  slowest === fastest ? `${Math.round(slowest)} BPM` : `${Math.round(slowest)}–${Math.round(fastest)} BPM`;

// the length of a sound: 477 ms, 2.3 s
export const secondsLabel = (seconds: number) =>
  seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(1)} s`;

// what a row of a pack tells of its sound: the seconds of a sound effect (of one round of one that loops), the bars
// and the tempo of a loop
export const lengthOf = ({ duration, clip: { clip } }: PackPreset) => {
  if (duration !== null) return secondsLabel(duration);
  const bars = Math.round((clip.length / CLIP_BAR) * 10) / 10;
  return `${bars} ${bars === 1 ? 'bar' : 'bars'} · ${Math.round(clip.bpm)}`;
};

// the row of a pack selected (-1: none of it): the one heard where it is of the selected preset, else the one of that
// preset chosen last in the pack (clicked, stepped to, heard: `chosen`, the id of its clip), else its first row (a
// preset of several rows opened elsewhere)
export const rowIndex = (
  rows: PackPreset[],
  { selectedId, heard, chosen }: { selectedId: string | undefined; heard: number; chosen: string | null }
) => {
  if (heard >= 0 && rows[heard].id === selectedId) return heard;
  const at = rows.findIndex(({ id, clip }) => id === selectedId && clip.id === chosen);
  return at >= 0 ? at : rows.findIndex(({ id }) => id === selectedId);
};

export interface PackSection {
  // its title (null: none, the presets of a pack of loops)
  title: string | null;
  rows: { preset: PackPreset; index: number }[];
}

// the presets of a pack in its sections (those in a row of one), each with its place in the pack
export const packSections = ({ presets }: Pick<Pack, 'presets'>): PackSection[] =>
  presets.reduce<PackSection[]>((sections, preset, index) => {
    const last = sections[sections.length - 1];
    if (last && last.title === preset.section) last.rows.push({ preset, index });
    else sections.push({ title: preset.section, rows: [{ preset, index }] });
    return sections;
  }, []);

// what a pack has: its sounds (a set of sound effects) or its loops
export const contentsOf = ({ kind }: Pick<Pack, 'kind'>, count: number) =>
  `${count} ${kind === 'sfx' ? (count === 1 ? 'sound' : 'sounds') : count === 1 ? 'loop' : 'loops'}`;

export const packCount = (count: number) => `${count} ${count === 1 ? 'pack' : 'packs'}`;

// the placeholder of the search of the packs
export const PACK_SEARCH_HINT = 'Search packs and their sounds';
