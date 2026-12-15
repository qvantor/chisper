import type { PackListItem } from './packs';

// the cover of a pack drawn where it has no picture (yet, or it doesn't load): the synth and the pages of the packs of
// the site draw the same one. Its ink (its color, else one of INKS by its slug), the dark of the screen under it, its
// title in two lines (its own, else of its name), the bars of its notes (of its slug: a roll as the clips have them,
// no clip read), the size of its title (a share of the width of the cover)

const INKS = ['#c08be0', '#1abc9c', '#e67e22', '#3498db', '#2ecc71', '#f1c40f', '#e74c3c', '#5dade2'];

const hashOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);

// the ink on the dark of the screen at a share of it
const tint = (ink: string, share: number) => {
  const value = parseInt(ink.slice(1), 16);
  const dark = [14, 20, 27];
  const rgb = [value >> 16, (value >> 8) & 255, value & 255].map((part, k) =>
    Math.round(dark[k] + (part - dark[k]) * share)
  );
  return `rgb(${rgb.join(', ')})`;
};

// the two lines of the title of a pack without its own: the words of its name before a colon, cut where the lines are
// the most even
const linesOf = (name: string): [string, string] => {
  const title = name.split(':')[0].trim();
  const words = title.split(/\s+/);
  const off = (cut: number) => Math.abs(words.slice(0, cut).join(' ').length - title.length / 2);
  const cut = words.slice(2).reduce((best, _, k) => (off(k + 2) < off(best) ? k + 2 : best), 1);
  return [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
};

// a bar of a note: its left and top, its width, in % of the roll
export interface CoverNote {
  x: number;
  y: number;
  width: number;
  dim: boolean;
}

const notesOf = (slug: string) => {
  let seed = (hashOf(slug) % 2147483646) + 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const notes: CoverNote[] = [];
  let pitch = 12;
  for (let step = 0; step < 24;) {
    const length = random() < 0.7 ? 1 : 2;
    if (random() < 0.72) {
      pitch = Math.max(2, Math.min(20, pitch + Math.round((random() - 0.5) * 7)));
      notes.push({
        x: (step / 24) * 100,
        y: 90 - (pitch / 28) * 84,
        width: (length / 24) * 100 - 0.6,
        dim: notes.length % 3 !== 0,
      });
    }
    step += length;
  }
  return notes;
};

export interface DrawnCover {
  ink: string;
  background: string;
  lines: [string, string];
  // of the title, in % of the width of the cover (cqw)
  size: number;
  notes: CoverNote[];
}

export const drawnCover = ({
  slug,
  name,
  cover,
}: Pick<PackListItem, 'slug' | 'name' | 'cover'>): DrawnCover => {
  const ink = 'color' in cover ? cover.color : INKS[hashOf(slug) % INKS.length];
  const lines = 'lines' in cover ? cover.lines : linesOf(name);
  const longest = Math.max(...lines.map((line) => line.length), 1);
  return {
    ink,
    background: tint(ink, 0.16),
    lines,
    size: Math.min(14, 82 / (longest * 0.64)),
    notes: notesOf(slug),
  };
};
