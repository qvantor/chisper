import { CLIP_BAR, PackListItem, PackPreset, PresetClip } from '@chisper/preset-schema';
import {
  bpmLabel,
  contentsOf,
  genreCounts,
  lengthOf,
  matchesPack,
  NO_PACK_FILTER,
  packGroups,
  packSections,
  packTempos,
  rowIndex,
  secondsLabel,
  sortPacks,
} from './pack-list';

const pack = (slug: string, patch: Partial<PackListItem> = {}): PackListItem => ({
  slug,
  name: slug,
  kind: 'loops',
  genre: 'house',
  subgenre: 'deep-house',
  description: '',
  cover: { color: '#000000', lines: ['', ''] },
  featured: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  count: 1,
  presetCount: 1,
  bpm: null,
  roles: [],
  names: [],
  ...patch,
});

// a clip of these bars at this tempo
const clipOf = (bars: number, bpm: number, id = `c${bars}`): PresetClip => ({
  id,
  clip: { bpm, length: bars * CLIP_BAR, notes: [] },
});

const preset = (id: string, patch: Partial<PackPreset> = {}): PackPreset => ({
  id,
  name: id,
  title: null,
  role: null,
  section: null,
  loop: false,
  clip: clipOf(1, 120, `${id}-clip`),
  duration: null,
  macros: [],
  preview: null,
  ...patch,
});

describe('the list of the packs', () => {
  it('a range of tempos: from its start, under its end, every range the clips overlap', () => {
    const at = (bpm: [number, number]) => pack('a', { bpm });
    const tempos = (bpm: [number, number]) => packTempos([at(bpm)]).map(({ value }) => value);
    expect(tempos([120, 120])).toEqual(['120-130']);
    expect(tempos([118, 124])).toEqual(['100-120', '120-130']);
    expect(tempos([99, 100])).toEqual(['under-100', '100-120']);
    expect(tempos([174, 174])).toEqual(['150-up']);
    expect(packTempos([pack('sfx', { kind: 'sfx' })])).toEqual([]);
    expect(matchesPack(at([118, 124]), { ...NO_PACK_FILTER, tempos: ['120-130', '150-up'] })).toBe(true);
    expect(matchesPack(at([118, 119]), { ...NO_PACK_FILTER, tempos: ['120-130'] })).toBe(false);
  });

  it('every role chosen, the search in the names of the pack and of its presets (any case, trimmed)', () => {
    const one = pack('a', { name: 'Deep House', roles: ['bass', 'pad'], names: ['Rolling Bass'] });
    expect(matchesPack(one, { ...NO_PACK_FILTER, roles: ['bass', 'pad'] })).toBe(true);
    expect(matchesPack(one, { ...NO_PACK_FILTER, roles: ['bass', 'lead'] })).toBe(false);
    expect(matchesPack(one, NO_PACK_FILTER, '  rolling ')).toBe(true);
    expect(matchesPack(one, NO_PACK_FILTER, 'HOUSE')).toBe(true);
    expect(matchesPack(one, NO_PACK_FILTER, 'techno')).toBe(false);
    expect(matchesPack(one, { ...NO_PACK_FILTER, genre: 'house', subgenre: 'tech-house' })).toBe(false);
  });

  it('sorts as the server gave them, the newest first or by name', () => {
    const packs = [
      pack('b', { createdAt: '2026-11-01T00:00:00.000Z' }),
      pack('c', { createdAt: '2026-12-01T00:00:00.000Z' }),
      pack('a', { createdAt: '2026-10-01T00:00:00.000Z' }),
    ];
    const slugs = (sorted: PackListItem[]) => sorted.map(({ slug }) => slug);
    expect(slugs(sortPacks(packs, 'popular'))).toEqual(['b', 'c', 'a']);
    expect(slugs(sortPacks(packs, 'new'))).toEqual(['c', 'b', 'a']);
    expect(slugs(sortPacks(packs, 'name'))).toEqual(['a', 'b', 'c']);
  });

  it('groups by genre in the order of the genres, counts the genres and subgenres with packs', () => {
    const packs = [
      pack('fx1', { genre: 'fx', subgenre: 'game' }),
      pack('h1'),
      pack('fx2', { genre: 'fx', subgenre: 'game' }),
    ];
    expect(packGroups(packs, NO_PACK_FILTER).map(({ label, packs: of }) => [label, of.length])).toEqual([
      ['House', 1],
      ['FX', 2],
    ]);
    expect(packGroups(packs.slice(0, 1), { ...NO_PACK_FILTER, genre: 'fx', subgenre: 'game' })[0].label).toBe(
      'FX › Game & Arcade'
    );
    expect(packGroups([], { ...NO_PACK_FILTER, genre: 'fx' })).toEqual([]);
    expect(genreCounts(packs)).toEqual([
      {
        slug: 'house',
        label: 'House',
        count: 1,
        subgenres: [{ slug: 'deep-house', label: 'Deep House', count: 1 }],
      },
      { slug: 'fx', label: 'FX', count: 2, subgenres: [{ slug: 'game', label: 'Game & Arcade', count: 2 }] },
    ]);
  });

  it('tells the lengths of its sounds and loops, its tempo, what it has', () => {
    expect(secondsLabel(0.4774)).toBe('477 ms');
    expect(secondsLabel(2.29)).toBe('2.3 s');
    expect(lengthOf(preset('a', { duration: 1, clip: clipOf(3.5, 60) }))).toBe('1.0 s');
    expect(lengthOf(preset('a', { clip: clipOf(8, 122.4) }))).toBe('8 bars · 122');
    expect(lengthOf(preset('a', { clip: clipOf(1, 120) }))).toBe('1 bar · 120');
    expect(bpmLabel([122, 122])).toBe('122 BPM');
    expect(bpmLabel([118, 124])).toBe('118–124 BPM');
    expect(contentsOf({ kind: 'sfx' }, 1)).toBe('1 sound');
    expect(contentsOf({ kind: 'loops' }, 10)).toBe('10 loops');
  });

  it('cuts the presets of a pack into its sections, those in a row of one', () => {
    const sections = packSections({
      presets: [
        preset('a', { section: 'Coins' }),
        preset('b', { section: 'Coins' }),
        preset('c', { section: 'Jumps' }),
        preset('d', { section: 'Coins' }),
      ],
    });
    expect(
      sections.map(({ title, rows }) => [title, rows.map(({ preset: { id }, index }) => `${id}${index}`)])
    ).toEqual([
      ['Coins', ['a0', 'b1']],
      ['Jumps', ['c2']],
      ['Coins', ['d3']],
    ]);
    expect(packSections({ presets: [preset('a')] })[0].title).toBeNull();
  });

  it('selects the row heard of the selected preset, else the one of it chosen last, else its first', () => {
    // an engine of three sounds between two presets
    const rows = [
      preset('a'),
      preset('e', { clip: clipOf(1, 60, 'start') }),
      preset('e', { clip: clipOf(1, 60, 'loop') }),
      preset('e', { clip: clipOf(1, 60, 'stop') }),
      preset('b'),
    ];
    const at = (selectedId: string | undefined, heard: number, chosen: string | null) =>
      rowIndex(rows, { selectedId, heard, chosen });
    expect(at('e', 2, 'start')).toBe(2);
    expect(at('e', -1, 'stop')).toBe(3);
    expect(at('e', -1, null)).toBe(1);
    // a sound of another preset heard while this one opens; a chosen clip of another row
    expect(at('e', 0, 'loop')).toBe(2);
    expect(at('b', -1, 'loop')).toBe(4);
    expect(at('x', -1, null)).toBe(-1);
    expect(at(undefined, -1, null)).toBe(-1);
  });
});
