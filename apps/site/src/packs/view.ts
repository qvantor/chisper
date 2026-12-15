import { CLIP_BAR, GENRES, genreLabel, roleLabel, subgenreLabel } from '@chisper/preset-schema';
import type { SitePack, SitePackPreset } from './api';

// What the pages of the packs show of them: the packs by genre and subgenre, the sounds of a pack in its sections,
// where a sound and a cover load from. The names of genres, subgenres and roles are those of the synth (English in
// every language).

// the buckets of the covers (as apps/chisper/src/app/synth/services/buckets.ts has them) and of the previews (the mp3
// of each sound of a pack: scripts/packs/pack.mjs; a key is never written twice, kept for good), the same files
// through the site (the rewrites of netlify.toml; tests/packs.test.mjs holds them all equal)
export const PACKS_ORIGIN = 'https://packs.chisper.qvantor.org';
export const PACKS_PROXY = '/files/packs';
export const PREVIEWS_ORIGIN = 'https://previews.chisper.qvantor.org';
export const PREVIEWS_PROXY = '/files/previews';

const fileUrl = (origin: string, key: string) => `${origin}/${encodeURIComponent(key)}`;

// where a preview plays from: its bucket, else the site
export const previewSources = (key: string) => [fileUrl(PREVIEWS_ORIGIN, key), fileUrl(PREVIEWS_PROXY, key)];

// the picture of a cover: its bucket, else the site (none: drawn)
export const coverSources = ({ cover }: Pick<SitePack, 'cover'>) =>
  'image' in cover ? [fileUrl(PACKS_ORIGIN, cover.image), fileUrl(PACKS_PROXY, cover.image)] : [];

// the link that opens a pack in the synth, and one of its presets with it
export const packInSynth = (slug: string) => `/?pack=${slug}`;
export const presetInSynth = (id: string, slug: string) => `/?preset=${id}&pack=${slug}`;

export interface GenreGroup {
  slug: string;
  label: string;
  subgenres: { slug: string; label: string; packs: SitePack[] }[];
}

// the packs by genre and subgenre in the order of the synth (GENRES), each of them in the order of the list; a genre
// or a subgenre the synth doesn't know comes last, by its slug
export const genreGroups = (packs: SitePack[]): GenreGroup[] => {
  const byOrder = (order: string[]) => (a: string, b: string) => {
    const rank = (slug: string) => (order.includes(slug) ? order.indexOf(slug) : order.length);
    return rank(a) - rank(b) || a.localeCompare(b);
  };
  const genres = [...new Set(packs.map(({ genre }) => genre))].sort(byOrder(GENRES.map(({ slug }) => slug)));
  return genres.map((genre) => {
    const order = GENRES.find(({ slug }) => slug === genre)?.subgenres.map(({ slug }) => slug) ?? [];
    const ofGenre = packs.filter((pack) => pack.genre === genre);
    return {
      slug: genre,
      label: genreLabel(genre),
      subgenres: [...new Set(ofGenre.map(({ subgenre }) => subgenre))]
        .sort(byOrder(order))
        .map((subgenre) => ({
          slug: subgenre,
          label: subgenreLabel(genre, subgenre),
          packs: ofGenre.filter((pack) => pack.subgenre === subgenre),
        })),
    };
  });
};

export interface PackSection {
  // its title (null: none, the loops of a pack of loops)
  title: string | null;
  rows: { preset: SitePackPreset; index: number }[];
}

// the sounds of a pack in its sections (those in a row of one), each with its place in the pack
export const packSections = ({ presets }: Pick<SitePack, 'presets'>): PackSection[] =>
  presets.reduce<PackSection[]>((sections, preset, index) => {
    const last = sections[sections.length - 1];
    if (last && last.title === preset.section) last.rows.push({ preset, index });
    else sections.push({ title: preset.section, rows: [{ preset, index }] });
    return sections;
  }, []);

// the name a row shows: of its sound, else of its preset
export const rowName = ({ title, name }: Pick<SitePackPreset, 'title' | 'name'>) => title ?? name;

export const roleName = (role: string | null) => (role === null ? null : roleLabel(role));

// the macros of a sound as the synth shows them: the name typed, else MACRO and its number
export const macroNames = ({ macros }: Pick<SitePackPreset, 'macros'>) =>
  macros.map(({ id, name }) => name ?? `MACRO ${id.replace(/^macro/, '')}`);

// the tempo of a pack of loops: 124 BPM, 120–125 BPM
export const bpmLabel = ([slowest, fastest]: [number, number]) =>
  slowest === fastest ? `${Math.round(slowest)} BPM` : `${Math.round(slowest)}–${Math.round(fastest)} BPM`;

// the length of a loop (a row of no seconds of its own: of a pack of loops): its bars and its tempo, 8 bars · 125 BPM
// (`bars`: the word of one bar and of more); a sound effect none (its player tells its seconds)
export const loopLength = ({ duration, clip: { clip } }: SitePackPreset, [bar, bars]: string[]) => {
  if (duration !== null) return null;
  const count = Math.round((clip.length / CLIP_BAR) * 10) / 10;
  return `${count} ${count === 1 ? bar : bars} · ${Math.round(clip.bpm)} BPM`;
};

// a description of a page out of a text: its first sentence where it is short enough, else the text cut at a word
// before `max` characters
export const shortDescription = (text: string, max = 160) => {
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:\s]+$/, '')}…`;
};
