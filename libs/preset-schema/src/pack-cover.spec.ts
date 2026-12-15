import { drawnCover } from './pack-cover';

describe('drawnCover', () => {
  it('draws a cover of its color and its own lines, its title as wide as its longest line allows', () => {
    const cover = drawnCover({
      slug: 'deep-house',
      name: 'Deep House Loops',
      cover: { color: '#1abc9c', lines: ['DEEP', 'HOUSE'] },
    });
    expect(cover.ink).toBe('#1abc9c');
    expect(cover.lines).toEqual(['DEEP', 'HOUSE']);
    // the ink at 16 % over the dark of the screen
    expect(cover.background).toBe('rgb(16, 47, 48)');
    // short lines: the largest title
    expect(cover.size).toBe(14);
    expect(
      drawnCover({ slug: 'a', name: 'A', cover: { color: '#000000', lines: ['A LONG LONG LINE', ''] } }).size
    ).toBeCloseTo(82 / (16 * 0.64));
  });

  it('draws a pack whose picture is not there by its slug and the words of its name before a colon', () => {
    const pack = {
      slug: 'progressive-house-loops',
      name: 'Progressive House Loops: Bass, Arps, Leads',
      cover: { image: 'progressive-house-loops.webp' },
    };
    const cover = drawnCover(pack);
    expect(cover.lines).toEqual(['Progressive', 'House Loops']);
    expect(cover.ink).toMatch(/^#[0-9a-f]{6}$/);
    // the same pack, the same cover
    expect(drawnCover(pack)).toEqual(cover);
    expect(drawnCover({ ...pack, slug: 'other-loops' }).notes).not.toEqual(cover.notes);
  });

  it('draws the notes of a roll, each starting inside it', () => {
    const { notes } = drawnCover({ slug: 'retro', name: 'Retro', cover: { image: 'retro.webp' } });
    expect(notes.length).toBeGreaterThan(5);
    for (const { x, y, width } of notes) {
      expect(x).toBeGreaterThanOrEqual(0);
      // (the last may run off its edge: hidden)
      expect(x).toBeLessThan(100);
      expect(width).toBeGreaterThan(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(90);
    }
    expect(notes.filter(({ dim }) => !dim).length).toBe(Math.ceil(notes.length / 3));
  });
});
