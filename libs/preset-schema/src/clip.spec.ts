import {
  CLIP_AUTO_MAX,
  CLIP_LENGTH_MAX,
  CLIP_NAME_REFUSED,
  CLIP_PPQ,
  CLIP_NOTES_MAX,
  CLIP_POINTS_MAX,
  ClipNote,
  clipHash,
  clipNameAllowed,
  clipSchema,
  emptyClip,
  hasContent,
  normalizeClip,
  saveClipRequestSchema,
  updateClipRequestSchema,
} from './clip';

const clip = {
  bpm: 128,
  length: 4 * 3840,
  notes: [
    [960, 480, 64, 100],
    [0, 960, 60, 90],
    [0, 960, 48, 80],
  ] as ClipNote[],
};

describe('clip schema', () => {
  it('takes a clip of whole ticks', () => {
    expect(clipSchema.parse(clip)).toEqual(clip);
  });

  it('puts the tempo on the grid of the field, refuses one out of range', () => {
    expect(clipSchema.parse({ ...clip, bpm: 128.123 }).bpm).toBe(128.12);
    expect(() => clipSchema.parse({ ...clip, bpm: 10 })).toThrow();
    expect(() => clipSchema.parse({ ...clip, bpm: 400 })).toThrow();
  });

  it('keeps the length within a beat and 32 bars', () => {
    expect(clipSchema.parse({ ...clip, length: CLIP_PPQ }).length).toBe(CLIP_PPQ);
    expect(clipSchema.parse({ ...clip, length: CLIP_LENGTH_MAX }).length).toBe(122880);
    expect(() => clipSchema.parse({ ...clip, length: CLIP_PPQ - 1 })).toThrow();
    expect(() => clipSchema.parse({ ...clip, length: CLIP_LENGTH_MAX + 1 })).toThrow();
    expect(() => clipSchema.parse({ ...clip, length: 1000.5 })).toThrow();
  });

  it.each([
    ['a fractional start', [0.5, 10, 60, 100]],
    ['a negative start', [-1, 10, 60, 100]],
    ['no duration', [0, 0, 60, 100]],
    ['a pitch over 127', [0, 10, 128, 100]],
    ['a pitch under C0', [0, 10, 11, 100]],
    ['velocity 0', [0, 10, 60, 0]],
    ['velocity over 127', [0, 10, 60, 128]],
    ['a missing value', [0, 10, 60]],
  ])('refuses %s', (_, note) => {
    expect(() => clipSchema.parse({ ...clip, notes: [note] })).toThrow();
  });

  it('takes at most CLIP_NOTES_MAX notes', () => {
    const notes = (count: number) => Array.from({ length: count }, (_, i) => [i, 1, 60, 100]);
    expect(
      clipSchema.parse({ ...clip, length: CLIP_LENGTH_MAX, notes: notes(CLIP_NOTES_MAX) }).notes
    ).toHaveLength(CLIP_NOTES_MAX);
    expect(() =>
      clipSchema.parse({ ...clip, length: CLIP_LENGTH_MAX, notes: notes(CLIP_NOTES_MAX + 1) })
    ).toThrow();
  });

  it('takes a name of up to 40 characters, trimmed, whatever its words (refused only on a save)', () => {
    expect(clipSchema.parse({ ...clip, name: '  Bass   line ' }).name).toBe('Bass line');
    expect(clipSchema.parse({ ...clip, name: '' }).name).toBe('');
    expect(() => clipSchema.parse({ ...clip, name: 'x'.repeat(41) })).toThrow();
    expect(clipSchema.parse({ ...clip, name: 'fuck' }).name).toBe('fuck');
    expect(clipSchema.parse({ ...clip, name: ' Sexy  pad' }).name).toBe('Sexy pad');
  });
});

describe('clipNameAllowed', () => {
  it('refuses a name the profanity filter refuses, its false matches too', () => {
    expect(clipNameAllowed('fuck')).toBe(false);
    expect(clipNameAllowed('  Sexy   pad ')).toBe(false);
    expect(clipNameAllowed('Pussycat')).toBe(false);
  });

  it('allows any other name, none and an empty one', () => {
    expect(clipNameAllowed('Bass line')).toBe(true);
    expect(clipNameAllowed(undefined)).toBe(true);
    expect(clipNameAllowed('')).toBe(true);
  });
});

describe('normalizeClip', () => {
  it('sorts the notes by start, pitch and duration', () => {
    const { notes } = normalizeClip({
      ...clip,
      notes: [
        [960, 480, 64, 100],
        [0, 960, 60, 90],
        [0, 480, 60, 90],
        [0, 960, 48, 80],
      ],
    });
    expect(notes).toEqual([
      [0, 960, 48, 80],
      [0, 480, 60, 90],
      [0, 960, 60, 90],
      [960, 480, 64, 100],
    ]);
  });

  it('drops exact duplicates, keeps a note of another velocity', () => {
    const { notes } = normalizeClip({
      ...clip,
      notes: [
        [0, 960, 60, 90],
        [0, 960, 60, 90],
        [0, 960, 60, 100],
      ],
    });
    expect(notes).toEqual([
      [0, 960, 60, 90],
      [0, 960, 60, 100],
    ]);
  });

  it('drops the notes that start at the end of the loop or after it, keeps one through its end', () => {
    const { notes } = normalizeClip({
      ...clip,
      length: 3840,
      notes: [
        [3000, 2000, 60, 90],
        [3840, 10, 60, 90],
        [5000, 10, 60, 90],
      ],
    });
    expect(notes).toEqual([[3000, 2000, 60, 90]]);
  });

  it('keeps the keys in a fixed order, drops an empty name', () => {
    expect(Object.keys(normalizeClip({ notes: [], name: 'A', length: 3840, bpm: 120 }))).toEqual([
      'bpm',
      'length',
      'notes',
      'name',
    ]);
    expect(normalizeClip({ ...clip, name: ' ' })).not.toHaveProperty('name');
  });

  it('does not change the notes it was given', () => {
    const notes: ClipNote[] = [
      [960, 480, 64, 100],
      [0, 960, 60, 90],
    ];
    normalizeClip({ ...clip, notes });
    expect(notes[0]).toEqual([960, 480, 64, 100]);
  });
});

describe('clipHash', () => {
  it('is the same for the same notes in another order, under another name', () => {
    const reversed = { ...clip, notes: [...clip.notes].reverse(), name: 'Other' };
    expect(clipHash(reversed)).toBe(clipHash(clip));
    expect(clipHash(clip)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes with the tempo, the length and a note', () => {
    const hash = clipHash(clip);
    expect(clipHash({ ...clip, bpm: 127 })).not.toBe(hash);
    expect(clipHash({ ...clip, length: 3840 })).not.toBe(hash);
    expect(clipHash({ ...clip, notes: [[0, 960, 60, 91]] })).not.toBe(hash);
  });

  it('takes a name the filter refuses: the hash of the same notes', () => {
    expect(clipHash({ ...clip, name: 'Sexy pad' })).toBe(clipHash(clip));
    expect(normalizeClip({ ...clip, name: 'fuck' }).name).toBe('fuck');
  });

  it('is the golden hash of a clip', () => {
    expect(clipHash(clip)).toBe(clipHash({ bpm: 128, length: 15360, notes: [...clip.notes] }));
    expect(clipHash(emptyClip(120))).toMatchInlineSnapshot(
      `"c5f822aabbdf9cac7dd2511571a5bbae4aa8a79e63ade9319844148c12800f9a"`
    );
  });

  it('keeps the hash of a clip without lines as it was before them, an empty auto none', () => {
    // (the clips saved before the lines: their links and the presets that name them)
    expect(clipHash(clip)).toMatchInlineSnapshot(
      `"fe89e7292249d838777e439fd36daab0a9803123c0b0717b02f3a5102914f04f"`
    );
    expect(clipHash({ ...clip, auto: {} })).toBe(clipHash(clip));
    expect(clipHash({ ...clip, auto: { macro1: { points: [] } } })).toBe(clipHash(clip));
  });

  it('changes with a point, its shape and a line switched off', () => {
    const line = {
      points: [
        [0, 0],
        [960, 500],
      ],
    };
    const hashes = [
      clipHash(clip),
      clipHash({ ...clip, auto: { macro1: line } }),
      clipHash({ ...clip, auto: { macro2: line } }),
      clipHash({
        ...clip,
        auto: {
          macro1: {
            points: [
              [0, 0, 2],
              [960, 500],
            ],
          },
        },
      }),
      clipHash({
        ...clip,
        auto: {
          macro1: {
            points: [
              [0, 0, 'hold'],
              [960, 500],
            ],
          },
        },
      }),
      clipHash({ ...clip, auto: { macro1: { ...line, off: true } } }),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
    expect(clipHash({ ...clip, auto: { macro1: { ...line, off: false } } })).toBe(hashes[1]);
    expect(
      clipHash({
        ...clip,
        auto: {
          macro1: {
            points: [
              [0, 0, 0],
              [960, 500],
            ],
          },
        },
      })
    ).toBe(hashes[1]);
  });
});

describe('the lines of a clip (auto)', () => {
  const withAuto = (auto: unknown, length = 4 * 3840) => normalizeClip({ ...clip, length, auto });

  it('takes points of whole ticks up to the end of the loop and levels of 0..1000', () => {
    const parse = (point: unknown[]) =>
      clipSchema.safeParse({ ...clip, auto: { macro1: { points: [point] } } });
    expect(parse([0, 0]).success).toBe(true);
    expect(parse([CLIP_LENGTH_MAX, CLIP_AUTO_MAX]).success).toBe(true);
    expect(parse([0, 0, 'hold']).success).toBe(true);
    expect(parse([0, 0, -10]).success).toBe(true);
    expect(parse([0, 0, 10.5]).success).toBe(false);
    expect(parse([0, 0, 'step']).success).toBe(false);
    expect(parse([0.5, 0]).success).toBe(false);
    expect(parse([-1, 0]).success).toBe(false);
    expect(parse([CLIP_LENGTH_MAX + 1, 0]).success).toBe(false);
    expect(parse([0, 0.5]).success).toBe(false);
    expect(parse([0, CLIP_AUTO_MAX + 1]).success).toBe(false);
    expect(parse([0]).success).toBe(false);
    expect(parse([0, 0, 1, 2]).success).toBe(false);
  });

  it('takes at most CLIP_POINTS_MAX points in all its lines', () => {
    const points = (n: number) => Array.from({ length: n }, (_, i) => [i, 0]);
    const parse = (a: number, b: number) =>
      clipSchema.safeParse({
        ...clip,
        length: CLIP_LENGTH_MAX,
        auto: { macro1: { points: points(a) }, macro4: { points: points(b) } },
      }).success;
    expect(parse(CLIP_POINTS_MAX / 2, CLIP_POINTS_MAX / 2)).toBe(true);
    expect(parse(CLIP_POINTS_MAX / 2, CLIP_POINTS_MAX / 2 + 1)).toBe(false);
  });

  it('leaves out a key of no macro and a key of a line it does not know', () => {
    const { auto } = withAuto({ macro1: { points: [[0, 10]], color: 'red' }, bend: { points: [[0, 1]] } });
    expect(auto).toEqual({ macro1: { points: [[0, 10]] } });
  });

  it('round-trips 0, a hold, a curve, a jump of two points on a tick, a point at the end of the loop and off', () => {
    const auto = {
      macro2: {
        points: [
          [0, 0, 'hold'],
          [960, 1000],
          [960, 0, 1.5],
          [1920, 250, -10],
          [3840, 1000],
        ],
        off: true,
      },
    };
    const normalized = withAuto(auto, 3840);
    expect(normalized.auto).toEqual(auto);
    expect(normalizeClip(JSON.parse(JSON.stringify(normalized)))).toEqual(normalized);
  });

  it('sorts the points by tick as they were given, keeps the first and the last of a tick', () => {
    const { auto } = withAuto({
      macro1: {
        points: [
          [960, 3],
          [0, 0],
          [960, 1],
          [960, 2],
          [480, 5],
        ],
      },
    });
    expect(auto?.macro1?.points).toEqual([
      [0, 0],
      [480, 5],
      [960, 3],
      [960, 2],
    ]);
  });

  it('puts a curve on the grid of 0.01, writes none of k 0', () => {
    const { auto } = withAuto({
      macro1: {
        points: [
          [0, 0, 1.234],
          [10, 0, 0.004],
          [20, 0, -0.006],
        ],
      },
    });
    expect(auto?.macro1?.points).toEqual([
      [0, 0, 1.23],
      [10, 0],
      [20, 0, -0.01],
    ]);
  });

  it('drops the points past the end of the loop, a line left without points, an auto left without lines', () => {
    expect(
      withAuto(
        {
          macro1: {
            points: [
              [3840, 1],
              [3841, 2],
            ],
          },
        },
        3840
      ).auto
    ).toEqual({
      macro1: { points: [[3840, 1]] },
    });
    expect('auto' in withAuto({ macro1: { points: [[3841, 2]], off: true } }, 3840)).toBe(false);
    expect('auto' in withAuto({ macro1: { points: [] } })).toBe(false);
  });

  it('keeps the lines in the order of the macros, the keys of a clip in a fixed order', () => {
    const normalized = normalizeClip({
      name: 'A',
      auto: { macro3: { off: true, points: [[0, 1]] }, macro1: { points: [[0, 2]] } },
      notes: clip.notes,
      length: clip.length,
      bpm: clip.bpm,
    });
    expect(Object.keys(normalized)).toEqual(['bpm', 'length', 'notes', 'auto', 'name']);
    expect(Object.keys(normalized.auto ?? {})).toEqual(['macro1', 'macro3']);
    expect(Object.keys(normalized.auto?.macro3 ?? {})).toEqual(['points', 'off']);
  });

  it('has content with notes or with points', () => {
    expect(hasContent({ notes: [] })).toBe(false);
    expect(hasContent({ notes: [], auto: {} })).toBe(false);
    expect(hasContent({ notes: [], auto: { macro2: { points: [[0, 1]], off: true } } })).toBe(true);
    expect(hasContent({ notes: clip.notes })).toBe(true);
  });
});

describe('the requests of the clips', () => {
  it('takes a clip and a token', () => {
    expect(saveClipRequestSchema.safeParse({ clip, turnstileToken: 't' }).success).toBe(true);
    expect(saveClipRequestSchema.safeParse({ clip }).success).toBe(false);
    expect(updateClipRequestSchema.safeParse({ clip, editToken: 'x'.repeat(32) }).success).toBe(true);
    expect(updateClipRequestSchema.safeParse({ clip, editToken: 'short' }).success).toBe(false);
    // no secret: the owner of the session edits it
    expect(updateClipRequestSchema.safeParse({ clip }).success).toBe(true);
    expect(saveClipRequestSchema.parse({ clip, turnstileToken: 't', private: true }).private).toBe(true);
  });

  it('refuse a name the filter refuses, the issue on the name of the clip', () => {
    const named = { ...clip, name: 'Sexy pad' };
    const requests = [
      saveClipRequestSchema.safeParse({ clip: named, turnstileToken: 't' }),
      updateClipRequestSchema.safeParse({ clip: named, editToken: 'x'.repeat(32) }),
    ];
    requests.forEach((parsed) => {
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues).toEqual([
        expect.objectContaining({ code: 'custom', path: ['clip', 'name'], message: CLIP_NAME_REFUSED }),
      ]);
    });
    expect(
      saveClipRequestSchema.safeParse({ clip: { ...clip, name: 'Pad' }, turnstileToken: 't' }).success
    ).toBe(true);
  });
});
