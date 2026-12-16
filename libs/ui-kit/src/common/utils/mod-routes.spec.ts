import { rangeText, routedShare, routeEnds, routeRange, routeSpans, sameValues } from './mod-routes';

// a travel of the routes over half of the travel of a control: their scale twice as long
const half = (share: number) => share / 2;

// spans equal to `expected` within float rounding
const expectSpans = (spans: [number, number][], expected: [number, number][]) => {
  expect(spans).toHaveLength(expected.length);
  spans.forEach(([from, to], i) => {
    expect(from).toBeCloseTo(expected[i][0], 12);
    expect(to).toBeCloseTo(expected[i][1], 12);
  });
};

describe('routeSpans', () => {
  it('without a travel spans from the position to the position + amount, clamped to the travel', () => {
    expectSpans(routeSpans(0.2, { amount: 0.4 }), [[0.2, 0.6]]);
    expect(routeSpans(0.8, { amount: 0.4 })).toEqual([[0.8, 1]]);
    expect(routeSpans(0.2, { amount: 0 })).toEqual([]);
  });

  it('with a travel maps its ends from the scale of the routes, then clamps them', () => {
    expectSpans(routeSpans(0.2, { amount: 0.4 }, false, half), [[0.1, 0.3]]);
    // bipolar: ±amount / 2 around the position, mapped
    expectSpans(routeSpans(0.4, { amount: 0.4, bipolar: true }, false, half), [[0.1, 0.3]]);
    // a position over the travel of the control (32 bars of 64 s on a scale of 32 s): clamped after the map
    expect(routeSpans(1.5, { amount: 1 }, false, half)).toEqual([[0.75, 1]]);
    expect(routeSpans(-0.4, { amount: -0.4 }, false, half)).toEqual([]);
    // wrap changes nothing with it
    expectSpans(routeSpans(0.2, { amount: 0.4 }, true, half), [[0.1, 0.3]]);
  });
});

describe('routedShare', () => {
  const level = () => 1;

  it('moves the share by the sum of the routes, clamped; null without a level', () => {
    expect(routedShare(0.2, [{ amount: 0.4, level }])).toBe(0.6);
    expect(routedShare(0.2, [{ amount: 0.4, level: () => null }])).toBeNull();
  });

  it('with a travel maps the share the routes move the position to', () => {
    expect(routedShare(0.2, [{ amount: 0.4, level }], false, half)).toBe(0.3);
    expect(routedShare(0.2, [{ amount: 0.4, level: () => 0.5, bipolar: true }], false, half)).toBe(0.1);
    expect(routedShare(1.5, [{ amount: 1, level }], false, half)).toBe(1);
  });
});

describe('routeEnds', () => {
  const close = (ends: [number, number], expected: [number, number]) => {
    expect(ends[0]).toBeCloseTo(expected[0], 12);
    expect(ends[1]).toBeCloseTo(expected[1], 12);
  };

  it('from where the source at 0 puts the control to where it puts it at 1, clamped to the travel', () => {
    close(routeEnds(0.2, { amount: 0.4 }), [0.2, 0.6]);
    close(routeEnds(0.6, { amount: -0.4 }), [0.6, 0.2]);
    // bipolar: half the amount under the value at 0, half over it at 1; a negative amount the other way
    close(routeEnds(0.5, { amount: 0.4, bipolar: true }), [0.3, 0.7]);
    close(routeEnds(0.5, { amount: -0.4, bipolar: true }), [0.7, 0.3]);
    expect(routeEnds(0.8, { amount: 0.4 })).toEqual([0.8, 1]);
    close(routeEnds(0.1, { amount: 0.4, bipolar: true }), [0, 0.3]);
  });

  it('around the travel (wrap): an end past 1 from 0 on, under 0 from 1 down', () => {
    close(routeEnds(0.9, { amount: 0.2 }, true), [0.9, 0.1]);
    close(routeEnds(0.1, { amount: 0.4, bipolar: true }, true), [0.9, 0.3]);
  });

  it('with a travel maps its ends from the scale of the routes, then clamps them', () => {
    close(routeEnds(0.2, { amount: 0.4 }, false, half), [0.1, 0.3]);
    expect(routeEnds(1.5, { amount: 1 }, true, half)).toEqual([0.75, 1]);
  });
});

describe('routeRange', () => {
  const percent = (share: number) => `${Math.round(share * 100)}%`;

  it('the values at the ends, as the control shows them', () => {
    expect(routeRange(0.2, percent)({ amount: 0.4 })).toEqual(['20%', '60%']);
    expect(routeRange(0.5, percent)({ amount: -0.4, bipolar: true })).toEqual(['70%', '30%']);
    expect(routeRange(0.9, percent, true)({ amount: 0.2 })).toEqual(['90%', '10%']);
  });

  it('as a line: one value where both read alike (an amount of 0, at an end)', () => {
    expect(rangeText(['20%', '60%'])).toBe('20% → 60%');
    expect(rangeText(routeRange(1, percent)({ amount: 0.5 }))).toBe('100%');
    expect(sameValues(routeRange(0.2, percent)({ amount: 0 }))).toBe(true);
    // numbers as they are
    expect(rangeText(routeRange(0.5, (share) => share * 10)({ amount: 0.5, bipolar: true }))).toBe(
      '2.5 → 7.5'
    );
  });
});
