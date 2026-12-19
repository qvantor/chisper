import { normalizePreset, presetHash } from '../../libs/preset-schema/src';
import { rehashPresets } from '../utils/rehash';

// a preset as the schema of now stores it
const stored = (data: unknown, id: string) => {
  const normalized = normalizePreset(data);
  return { id, hash: presetHash(normalized), data: normalized };
};

// the same preset as a schema before the filter stored it: no filter, its old order, another hash
const before = (data: unknown, id: string) => {
  const { fx, ...rest } = normalizePreset(data);
  const { fxfilter, o, ...effects } = fx;
  expect(fxfilter).toBeDefined();
  return {
    id,
    hash: `old-${id}`,
    data: { ...rest, fx: { ...effects, o: o.filter((type) => type !== 'fxfilter') } },
  };
};

const SOUND = { osc1: { u: 4 }, fx: { o: ['reverb', 'delay', 'distortion'], reverb: { a: true, decay: 3 } } };

describe('rehashPresets', () => {
  it('leaves the presets of the schema of now alone', () => {
    const rows = [stored({}, 'a'), stored(SOUND, 'b')];
    expect(rehashPresets(rows)).toEqual({ changes: [], invalid: [], collisions: [] });
  });

  it('a preset from before the filter gets it with its defaults, in its place, and its new hash', () => {
    const row = before(SOUND, 'b');
    const { changes, invalid, collisions } = rehashPresets([row]);
    expect(invalid).toEqual([]);
    expect(collisions).toEqual([]);
    expect(changes).toHaveLength(1);
    const [{ id, hash, data }] = changes;
    expect(id).toBe('b');
    expect(hash).toBe(stored(SOUND, 'b').hash);
    expect(data).toEqual(stored(SOUND, 'b').data);
    const { fx } = data as ReturnType<typeof normalizePreset>;
    // (before the first effect that comes after it by default: the chorus)
    expect(fx.o).toEqual(['fxfilter', 'chorus', 'compressor', 'reverb', 'delay', 'distortion', 'eq']);
    expect(fx.fxfilter).toMatchObject({
      a: false,
      on: true,
      mix: 1,
      type: 0,
      cutoff: 425,
      res: 0,
      pan: 50,
      level: 0.5,
    });
    // the sound itself is kept
    expect(fx.reverb).toMatchObject({ a: true, decay: 3 });
  });

  it('the order of the keys of a stored preset (jsonb has its own) is no change', () => {
    const row = stored(SOUND, 'b');
    const reversed = (value: unknown): unknown =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, inner]) => [key, reversed(inner)])
          )
        : value;
    expect(rehashPresets([{ ...row, data: reversed(row.data) }]).changes).toEqual([]);
  });

  it('a right hash over old data, or old data under a right hash, is a change too', () => {
    const now = stored(SOUND, 'b');
    expect(rehashPresets([{ ...now, hash: 'stale' }]).changes).toEqual([now]);
    expect(rehashPresets([{ ...before(SOUND, 'b'), hash: now.hash }]).changes).toEqual([now]);
  });

  it('a row the schema rejects is reported and left alone', () => {
    const { changes, invalid } = rehashPresets([
      { id: 'bad', hash: 'x', data: { osc1: { u: 99 } } },
      { id: 'null', hash: 'y', data: null },
      before({}, 'ok'),
    ]);
    expect(invalid.map(({ id }) => id)).toEqual(['bad', 'null']);
    invalid.forEach(({ error }) => expect(error).not.toBe(''));
    expect(changes.map(({ id }) => id)).toEqual(['ok']);
  });

  it('presets that become one sound are reported: their hash is unique among the public presets', () => {
    // the same sound saved twice by schemas apart: one with the filter at its defaults, one without it
    const rows = [stored(SOUND, 'new'), before(SOUND, 'old'), before({}, 'other')];
    const { collisions, changes } = rehashPresets(rows);
    expect(collisions).toEqual([['new', 'old']]);
    expect(changes.map(({ id }) => id)).toEqual(['old', 'other']);
  });

  // (012_private.sql: among the public presets, hidden ones too, among those of an account)
  it('presets that become one sound collide only where the hash is unique', () => {
    const apart = [
      // a public one, a private one of an account, one of another, a private one an account left (hidden, of no one)
      { ...stored(SOUND, 'public'), ownerId: null },
      { ...before(SOUND, 'private'), ownerId: 'a', private: true },
      { ...before(SOUND, 'other'), ownerId: 'b', private: true },
      { ...before(SOUND, 'left'), ownerId: null, private: true },
    ];
    expect(rehashPresets(apart).collisions).toEqual([]);
    const rows = [
      // a public one hidden by reports holds its sound
      { ...stored(SOUND, 'shown'), ownerId: null },
      { ...before(SOUND, 'reported'), ownerId: null },
      // the presets of an account, a private one among them
      { ...stored({}, 'mine'), ownerId: 'a', private: true },
      { ...before({}, 'also'), ownerId: 'a' },
    ];
    expect(rehashPresets(rows).collisions).toEqual([
      ['shown', 'reported'],
      ['mine', 'also'],
    ]);
    // the public presets of an account: once, colliding among the public ones and its own alike
    const both = [
      { ...stored(SOUND, 'one'), ownerId: 'a' },
      { ...before(SOUND, 'two'), ownerId: 'a' },
    ];
    expect(rehashPresets(both).collisions).toEqual([['one', 'two']]);
  });
});
