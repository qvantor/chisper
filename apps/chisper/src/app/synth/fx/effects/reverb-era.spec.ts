import { eraIndex, REVERB_ERAS } from './reverb-era';

describe('reverb eras', () => {
  it('goes from the clean now to the 70s', () => {
    expect(REVERB_ERAS.map(({ id, label }) => [id, label])).toEqual([
      ['now', 'Now'],
      ['80s', '80s'],
      ['70s', '70s'],
    ]);
    expect(REVERB_ERAS[0]).toMatchObject({ drive: 0, bandwidth: null, body: 0 });
  });

  it('the older the era, the more body and the narrower the band, only the 70s drive the tube', () => {
    const [, eighties, seventies] = REVERB_ERAS;
    expect(eighties.drive).toBe(0);
    expect(seventies.drive).toBeGreaterThan(0);
    expect(seventies.body).toBeGreaterThan(eighties.body);
    expect(eighties.body).toBeGreaterThan(0);
    expect(seventies.bandwidth).toBeLessThan(eighties.bandwidth ?? 0);
  });

  it.each([
    [-1, 0],
    [0, 0],
    [0.6, 1],
    [1.4, 1],
    [2, 2],
    [5, 2],
  ])('eraIndex(%p) is %p', (value, index) => {
    expect(eraIndex(value)).toBe(index);
  });
});
