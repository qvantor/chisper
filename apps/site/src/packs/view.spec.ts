import { pack, sound } from './fixtures';
import {
  coverSources,
  genreGroups,
  loopLength,
  macroNames,
  packInSynth,
  packSections,
  presetInSynth,
  previewSources,
  rowName,
  shortDescription,
} from './view';

describe('the packs on the pages of the site', () => {
  it('groups them by genre and subgenre in the order of the synth, each in the order of the list', () => {
    const packs = [
      pack({ slug: 'alarms', genre: 'fx', subgenre: 'alarm' }),
      pack({ slug: 'retro', genre: 'fx', subgenre: 'game' }),
      pack({ slug: 'prog', genre: 'house', subgenre: 'progressive-house' }),
      pack({ slug: 'deep', genre: 'house', subgenre: 'deep-house' }),
      pack({ slug: 'coins', genre: 'fx', subgenre: 'game' }),
    ];
    const groups = genreGroups(packs);
    expect(groups.map(({ label }) => label)).toEqual(['House', 'FX']);
    expect(groups[0].subgenres.map(({ label }) => label)).toEqual(['Deep House', 'Progressive House']);
    const fx = groups[1].subgenres.map(({ slug, packs: inIt }) => [slug, inIt.map((p) => p.slug)]);
    expect(fx).toEqual([
      ['game', ['retro', 'coins']],
      ['alarm', ['alarms']],
    ]);
  });

  it('puts a genre or a subgenre the synth doesn’t know last', () => {
    const groups = genreGroups([
      pack({ slug: 'odd', genre: 'polka', subgenre: 'fast' }),
      pack({ slug: 'retro' }),
    ]);
    expect(groups.map(({ slug, label }) => [slug, label])).toEqual([
      ['fx', 'FX'],
      ['polka', 'polka'],
    ]);
  });

  it('keeps the sounds of a pack in its sections, numbered across them', () => {
    const presets = [
      sound({ name: 'A', section: 'Coins' }),
      sound({ name: 'B', section: 'Coins' }),
      sound({ name: 'C', section: 'Jumps' }),
    ];
    expect(
      packSections({ presets }).map(({ title, rows }) => [title, rows.map(({ index }) => index)])
    ).toEqual([
      ['Coins', [0, 1]],
      ['Jumps', [2]],
    ]);
    expect(packSections({ presets: [sound({ section: null })] })[0].title).toBeNull();
    expect(rowName(sound({ title: 'Engine Start' }))).toBe('Engine Start');
    expect(rowName(sound())).toBe('Coin');
  });

  it('loads a preview and a cover from their buckets, else through the site', () => {
    expect(previewSources('abc-0123456789abcdef.mp3')).toEqual([
      'https://previews.chisper.qvantor.org/abc-0123456789abcdef.mp3',
      '/files/previews/abc-0123456789abcdef.mp3',
    ]);
    expect(coverSources(pack())).toEqual([
      'https://packs.chisper.qvantor.org/retro.webp',
      '/files/packs/retro.webp',
    ]);
    expect(coverSources(pack({ cover: { color: '#1abc9c', lines: ['Deep', 'House'] } }))).toEqual([]);
  });

  it('opens a pack and its presets in the synth', () => {
    expect(packInSynth('retro')).toBe('/?pack=retro');
    expect(presetInSynth('abc', 'retro')).toBe('/?preset=abc&pack=retro');
  });

  it('tells the length of a loop in bars and its tempo, none of a sound effect', () => {
    const loop = sound({ duration: null, clip: { id: 'c', clip: { bpm: 124.6, length: 8 * 3840 } } });
    expect(loopLength(loop, ['bar', 'bars'])).toBe('8 bars · 125 BPM');
    const bar = sound({ duration: null, clip: { id: 'c', clip: { bpm: 120, length: 3840 } } });
    expect(loopLength(bar, ['Takt', 'Takte'])).toBe('1 Takt · 120 BPM');
    expect(loopLength(sound(), ['bar', 'bars'])).toBeNull();
  });

  it('names the macros of a sound as the synth does: the name typed, else MACRO and its number', () => {
    const macros = [
      { id: 'macro1', name: 'Cutoff' },
      { id: 'macro3', name: null },
    ];
    expect(macroNames(sound({ macros }))).toEqual(['Cutoff', 'MACRO 3']);
    expect(macroNames(sound())).toEqual([]);
  });

  it('describes a page by the first sentence of a text, a long one cut at a word', () => {
    expect(shortDescription('Retro sounds. Coins and jumps.')).toBe('Retro sounds.');
    const long = `Sounds for games: ${'coins, jumps, '.repeat(20)}and hits.`;
    const short = shortDescription(long);
    expect(short.length).toBeLessThanOrEqual(160);
    expect(short).toMatch(/^Sounds for games: coins, jumps, .*jumps…$/);
    expect(shortDescription('No end')).toBe('No end');
  });
});
