import {
  AutoPoint,
  CLIP_AUTO_MAX,
  CLIP_BAR,
  CLIP_LENGTH_MAX,
  CLIP_POINTS_MAX,
  CLIP_PPQ,
  ClipAuto,
  normalizeAuto,
  TEMPO_MAX,
  TEMPO_MIN,
} from '@chisper/preset-schema';
import { MACRO_QUEUE } from '../common/chain/chain-params';
import { curveShape } from '../common/envelope/envelope-curve';
import { TICK_MS } from './track-clock';
import {
  autoEnd,
  autoWithLength,
  AutoPiece,
  CURVE_ERROR,
  Knot,
  knotsLevel,
  lineKnots,
  lineLevel,
  loopPieces,
  PIECE_GRID,
  playedLines,
  resumePieces,
  startPieces,
  stepTicks,
} from './track-auto';

const LENGTH = CLIP_BAR;
const LEAD = stepTicks(120);

// the level the macro is at at `tick` of a loop played along the pieces from its start (the step of tick 0 before it,
// from `from`): each from where the one before left it
const played = (pieces: readonly AutoPiece[], tick: number, from = 0) => {
  let level = from;
  for (const { at, until, level: target } of pieces) {
    if (tick <= at) break;
    level = tick >= until ? target : level + ((target - level) * (tick - at)) / (until - at);
  }
  return level;
};
const allPieces = (knots: readonly Knot[], length = LENGTH, loops = 1) =>
  startPieces(knots, length, 0, loops * length, 0, LEAD);

describe('lineLevel', () => {
  const points: AutoPoint[] = [
    [960, 200],
    [1920, 600, 'hold'],
    [2880, 1000, 2],
    [3360, 0],
    [3360, 500],
  ];

  it('holds the level of the first point before it and of the last one after it', () => {
    expect(lineLevel(points, 0)).toBe(0.2);
    expect(lineLevel(points, 959)).toBe(0.2);
    expect(lineLevel(points, 3361)).toBe(0.5);
    expect(lineLevel(points, LENGTH)).toBe(0.5);
  });

  it('goes along a line, a hold and a curve, at a jump the level after it', () => {
    expect(lineLevel(points, 1440)).toBeCloseTo(0.4, 12);
    expect(lineLevel(points, 2400)).toBe(0.6);
    expect(lineLevel(points, 2879)).toBe(0.6);
    expect(lineLevel(points, 2880)).toBe(1);
    expect(lineLevel(points, 3120)).toBeCloseTo(1 - curveShape(2, 0.5), 12);
    expect(lineLevel(points, 3360)).toBe(0.5);
  });
});

describe('lineKnots', () => {
  it('takes a line on the grid, no piece longer than PIECE_GRID, the polyline on the line', () => {
    const points: AutoPoint[] = [
      [0, 0],
      [3000, 1000],
    ];
    const knots = lineKnots(points, LENGTH, LEAD);
    const pieces = allPieces(knots).filter(({ seam }) => !seam);
    pieces.slice(1).forEach(({ at, until }) => expect(until - at).toBeLessThanOrEqual(PIECE_GRID));
    for (let tick = 0; tick <= 3000; tick += 7) expect(played(pieces, tick)).toBeCloseTo(tick / 3000, 12);
    expect(played(pieces, 3500)).toBe(1);
  });

  it.each([0.5, 2, -4, 10, -10])('takes a curve of k %s within CURVE_ERROR of it', (k) => {
    const points: AutoPoint[] = [
      [100, 1000, k],
      [2000, 0],
    ];
    const pieces = allPieces(lineKnots(points, LENGTH, LEAD));
    for (let tick = 100; tick <= 2000; tick++)
      expect(Math.abs(played(pieces, tick, 1) - lineLevel(points, tick))).toBeLessThanOrEqual(CURVE_ERROR);
  });

  it('cuts a curve no more than it takes', () => {
    const gentle = lineKnots(
      [
        [0, 0, 0.5],
        [CLIP_PPQ, 10],
      ],
      LENGTH,
      LEAD
    );
    expect(gentle.filter(({ tick }) => tick > 0 && tick < CLIP_PPQ)).toHaveLength(CLIP_PPQ / PIECE_GRID - 1);
  });

  it('steps from LEAD ticks before a hold ends to its tick: the level before up to there, the next one at it', () => {
    const points: AutoPoint[] = [
      [0, 200, 'hold'],
      [960, 800],
    ];
    const pieces = allPieces(lineKnots(points, LENGTH, LEAD));
    expect(pieces).toEqual([
      { at: -LEAD, until: 0, level: 0.2 },
      { at: 960 - LEAD, until: 960, level: 0.8 },
      { at: LENGTH - LEAD, until: LENGTH, level: 0.2, seam: true },
    ]);
  });

  it('steps at a jump of two points on a tick, the line before it ending where the step starts', () => {
    const points: AutoPoint[] = [
      [0, 0],
      [960, 1000],
      [960, 0],
    ];
    const knots = lineKnots(points, LENGTH, LEAD);
    const pieces = allPieces(knots);
    expect(played(pieces, 960 - LEAD)).toBeCloseTo((960 - LEAD) / 960, 12);
    expect(played(pieces, 960)).toBe(0);
    expect(knots.filter(({ tick }) => tick > 960 - LEAD && tick < 960)).toEqual([]);
  });

  it('ends the loop with the step to its start, a point at its end the end of the line before it', () => {
    const points: AutoPoint[] = [
      [0, 0],
      [LENGTH, 1000],
      [LENGTH, 300],
    ];
    const knots = lineKnots(points, LENGTH, LEAD);
    expect(knots[knots.length - 1]).toEqual({ tick: LENGTH, level: 0, seam: true });
    expect(knots[knots.length - 2].tick).toBe(LENGTH - LEAD);
    expect(knots[knots.length - 2].level).toBeCloseTo((LENGTH - LEAD) / LENGTH, 12);
    // a loop that ends at the level it starts at: no step
    const flat = lineKnots(
      [
        [0, 500, 'hold'],
        [960, 0],
        [LENGTH, 500],
      ],
      LENGTH,
      LEAD
    );
    expect(allPieces(flat, LENGTH, 2).filter(({ seam }) => seam)).toEqual([]);
  });

  it('sends nothing of a line that stays: its start alone', () => {
    const knots = lineKnots(
      [
        [0, 300],
        [960, 300],
        [1920, 300, 3],
      ],
      LENGTH,
      LEAD
    );
    expect(allPieces(knots, LENGTH, 3)).toEqual([{ at: -LEAD, until: 0, level: 0.3 }]);
  });

  it('ramps to a corner close after a knot from a step before it: the flat part before it stays flat', () => {
    const points: AutoPoint[] = [
      [0, 0],
      [1000, 0],
      [1003, 1000],
    ];
    const knots = lineKnots(points, LENGTH, LEAD);
    expect(knotsLevel(knots, 500)).toBe(0);
    expect(knotsLevel(knots, 1003 - LEAD)).toBe(0);
    expect(knotsLevel(knots, 1003)).toBe(1);
    // a step close after a corner, at 300 BPM
    const step: AutoPoint[] = [
      [7413, 477, -9.69],
      [7418, 253, 1.86],
      [9408, 986],
    ];
    const lead = stepTicks(300);
    const stepped = lineKnots(step, 4 * CLIP_BAR, lead);
    [0, 3000, 7418 - lead].forEach((tick) => expect(knotsLevel(stepped, tick)).toBe(0.477));
    expect(knotsLevel(stepped, 7418)).toBe(0.253);
  });

  it('keeps the polyline on the line away from its points, at every tempo', () => {
    // lines of random points, some close after the one before (a seeded generator: the same lines every run)
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let trial = 0; trial < 300; trial++) {
      const length = CLIP_BAR * (1 + Math.floor(random() * 4));
      const drawn: AutoPoint[] = [];
      for (let i = 1 + Math.floor(random() * 16); i > 0; i--) {
        const close = drawn.length > 0 && random() < 0.4;
        const tick = close
          ? Math.min(length, drawn[drawn.length - 1][0] + Math.floor(random() * 12))
          : Math.floor(random() * (length + 1));
        const value = Math.floor(random() * (CLIP_AUTO_MAX + 1));
        const kind = random();
        const shape = kind < 0.5 ? 'hold' : Math.round(random() * 2000 - 1000) / 100;
        drawn.push(kind < 0.3 ? [tick, value] : [tick, value, shape]);
      }
      const points = normalizeAuto({ macro1: { points: drawn } }, length)?.macro1?.points ?? [];
      const lead = stepTicks([TEMPO_MIN, 120, TEMPO_MAX][trial % 3]);
      const knots = lineKnots(points, length, lead);
      const near = (tick: number) =>
        length - tick <= 2 * lead + 2 || points.some(([at]) => Math.abs(at - tick) <= 2 * lead + 2);
      // (a steep curve is cut no finer than a step: its chords a little further from it than CURVE_ERROR)
      for (let tick = 0; tick < length; tick += 7)
        if (!near(tick))
          expect(Math.abs(knotsLevel(knots, tick) - lineLevel(points, tick))).toBeLessThan(0.05);
      loopPieces(knots, length, 0, length)
        .slice(1)
        .forEach(({ at, until }) => expect(until - at).toBeGreaterThan(lead - 1e-9));
    }
  });

  it('makes no piece that moves shorter than a step but the first: a burst of steps is a line through them', () => {
    const points: AutoPoint[] = Array.from({ length: 200 }, (_, i) => [100 + i, i % 2 ? 1000 : 0, 'hold']);
    [TEMPO_MIN, 120, TEMPO_MAX].forEach((bpm) => {
      const lead = stepTicks(bpm);
      const knots = lineKnots(points, LENGTH, lead);
      const pieces = loopPieces(knots, LENGTH, 0, LENGTH);
      pieces.slice(1).forEach(({ at, until }) => expect(until - at).toBeGreaterThan(lead - 1e-9));
    });
  });
});

describe('loopPieces and startPieces', () => {
  const points: AutoPoint[] = [
    [0, 0, -3],
    [700, 1000, 'hold'],
    [1500, 400],
    [3000, 900],
  ];
  const knots = lineKnots(points, LENGTH, LEAD);

  it('gives the pieces of the loops however the windows are cut, from an origin', () => {
    const origin = 123;
    const whole = loopPieces(knots, LENGTH, origin, origin + 3 * LENGTH, origin);
    const cut: AutoPiece[] = [];
    for (let from = origin; from < origin + 3 * LENGTH; from += 37.25)
      cut.push(...loopPieces(knots, LENGTH, from, Math.min(from + 37.25, origin + 3 * LENGTH), origin));
    expect(cut).toEqual(whole);
    expect(whole.filter(({ seam }) => seam)).toHaveLength(3);
    whole.slice(1).forEach((piece, i) => expect(piece.at).toBeGreaterThanOrEqual(whole[i].until));
  });

  it('starts a line anywhere: a step to the polyline there, the rest of its piece, then the pieces after it', () => {
    const tick = 2 * LENGTH + 2000.5;
    const pieces = startPieces(knots, LENGTH, tick, tick + 500, 0, LEAD);
    const level = knotsLevel(knots, 2000.5);
    expect(pieces[0]).toEqual({ at: tick - LEAD, until: tick, level });
    expect(pieces[1].at).toBe(tick);
    expect(pieces[1].until).toBe(2 * LENGTH + Math.ceil(2000.5 / PIECE_GRID) * PIECE_GRID);
    expect(pieces.slice(2)).toEqual(loopPieces(knots, LENGTH, tick, tick + 500));
    // (from there the macro goes along the polyline)
    expect(played(pieces.slice(1), tick + 300, level)).toBeCloseTo(knotsLevel(knots, 2300.5), 12);
  });

  it('starts on a knot without a rest of a piece', () => {
    const pieces = startPieces(knots, LENGTH, LENGTH + 1500, LENGTH + 1600, 0, LEAD);
    expect(pieces[0]).toEqual({ at: LENGTH + 1500 - LEAD, until: LENGTH + 1500, level: 0.4 });
    expect(pieces.slice(1)).toEqual(loopPieces(knots, LENGTH, LENGTH + 1500, LENGTH + 1600));
  });

  it('goes on along the knots of a new tempo: a step that starts before the pieces sent now is the rest of its piece', () => {
    const faster = lineKnots(points, LENGTH, stepTicks(300));
    // sent up to the middle of the step of 1500 at 300 BPM, before its start at 120
    const tick = LENGTH + 1500 - 2 * LEAD;
    expect(loopPieces(knots, LENGTH, tick, tick + 100)[0]).toEqual({
      at: LENGTH + 1500 - LEAD,
      until: LENGTH + 1500,
      level: 0.4,
    });
    // (the pieces from there alone never take the macro down)
    expect(loopPieces(faster, LENGTH, tick, tick + 100).some(({ level }) => level === 0.4)).toBe(false);
    const pieces = resumePieces(faster, LENGTH, tick, tick + 100, 0);
    expect(pieces[0]).toEqual({ at: tick, until: LENGTH + 1500, level: 0.4 });
    expect(pieces.slice(1)).toEqual(loopPieces(faster, LENGTH, tick, tick + 100));
    // on a flat part: the pieces from there
    expect(resumePieces(faster, LENGTH, LENGTH + 1000, LENGTH + 1600, 0)).toEqual(
      loopPieces(faster, LENGTH, LENGTH + 1000, LENGTH + 1600)
    );
  });
});

describe('the pieces in flight', () => {
  // the starts the engine may hold at once: the lead of the track, a tick of its clock and a block more
  const window = (bpm: number) => ((0.05 + TICK_MS / 1000 + 0.01) * bpm * CLIP_PPQ) / 60;
  const most = (pieces: readonly AutoPiece[], span: number) => {
    const starts = [...new Set(pieces.map(({ at }) => at))].sort((a, b) => a - b);
    let best = 0;
    for (let i = 0, j = 0; i < starts.length; i++) {
      while (starts[i] - starts[j] > span) j++;
      best = Math.max(best, i - j + 1);
    }
    return best;
  };

  it('stay within the queue of the engine at the worst: four lines of steps or steep curves at every tempo', () => {
    const steps: AutoPoint[] = Array.from({ length: CLIP_POINTS_MAX / 4 }, (_, i) => [
      i,
      (i % 2) * CLIP_AUTO_MAX,
      'hold',
    ]);
    const curves: AutoPoint[] = Array.from({ length: CLIP_POINTS_MAX / 4 }, (_, i) => [
      i * 7,
      (i % 2) * CLIP_AUTO_MAX,
      i % 4 < 2 ? 10 : -10,
    ]);
    [TEMPO_MIN, 120, TEMPO_MAX].forEach((bpm) => {
      [steps, curves].forEach((points) => {
        const knots = lineKnots(points, CLIP_LENGTH_MAX, stepTicks(bpm));
        // (four lines, each its own entries: the queue of the core holds one level a macro an entry at the worst)
        expect(4 * most(loopPieces(knots, CLIP_LENGTH_MAX, 0, CLIP_LENGTH_MAX), window(bpm))).toBeLessThan(
          MACRO_QUEUE / 2
        );
      });
    });
  });
});

describe('the lines of a clip', () => {
  it('plays the lines with points that are on', () => {
    const auto: ClipAuto = { macro1: { points: [[0, 1]] }, macro3: { points: [[0, 1]], off: true } };
    expect(playedLines(auto).map(Boolean)).toEqual([true, false, false, false]);
    expect(playedLines(undefined)).toEqual([null, null, null, null]);
  });

  it('ends at the last point of its lines', () => {
    expect(autoEnd(undefined)).toBe(0);
    expect(
      autoEnd({
        macro2: {
          points: [
            [0, 1],
            [5000, 1],
          ],
        },
        macro4: { points: [[7000, 1]], off: true },
      })
    ).toBe(7000);
  });

  it('cuts its lines at a shorter loop: a point at the end on the line as it was, the curve before it its part', () => {
    const auto: ClipAuto = {
      macro1: {
        points: [
          [0, 0],
          [2000, 1000],
        ],
      },
      macro2: {
        points: [
          [0, 1000, 4],
          [2000, 0],
          [3000, 500],
        ],
      },
      macro3: {
        points: [
          [0, 300, 'hold'],
          [2000, 900],
        ],
      },
      macro4: {
        points: [
          [1000, 700],
          [3000, 100],
        ],
        off: true,
      },
    };
    const cut = autoWithLength(auto, 960);
    expect(cut?.macro1?.points).toEqual([
      [0, 0],
      [960, 480],
    ]);
    expect(cut?.macro2?.points).toEqual([
      [0, 1000, 1.92],
      [960, Math.round((1 - curveShape(4, 0.48)) * 1000)],
    ]);
    expect(cut?.macro3?.points).toEqual([
      [0, 300, 'hold'],
      [960, 300],
    ]);
    expect(cut?.macro4).toEqual({ points: [[960, 700]], off: true });
    // (the part of the curve is the curve up to the rounding of its k)
    for (let tick = 0; tick <= 960; tick += 60)
      expect(lineLevel(cut?.macro2?.points ?? [], tick)).toBeCloseTo(
        lineLevel(auto.macro2?.points ?? [], tick),
        2
      );
    expect(autoWithLength(auto, 3000)).toEqual(auto);
    expect(autoWithLength(auto, 2000)?.macro1).toBe(auto.macro1);
  });
});
