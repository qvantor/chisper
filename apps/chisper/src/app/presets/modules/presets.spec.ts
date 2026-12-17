import { BehaviorSubject } from 'rxjs';
import toast from 'react-hot-toast';
import {
  CLIP_BAR,
  DEFAULT_WAVETABLE_PATH,
  EMPTY_PRESET_INFO,
  ENVELOPE_DEFAULTS,
  ENVELOPE_DIVISIONS,
  normalizePreset,
  presetHash,
  Preset,
  PresetListItem,
} from '@chisper/preset-schema';
import {
  createEnvelopes,
  createFx,
  createModulation,
  createSynth,
  fakeTrack,
  immediateSoundSwitch,
  initModel,
  stopModels,
} from '../../../test-utils/models';
import * as app from '../../app';
import { getSnapshot } from '../../app';
import type { SoundSwitchModule } from '../../synth/common/modules/sound-switch';
import { recordAnalytics } from '../../../test-utils/analytics';
import { listItem as presetListItem } from '../../../test-utils/presets-fixtures';
import {
  $presetTokensRemoved,
  clearUrlPresetId,
  editTokenIds,
  getEditToken,
  getPreset,
  getTopPresets,
  getUrlPresetId,
  markPresetOpened,
  preloadSound,
  setEditToken,
  setUrlPresetId,
} from '../services';
import { CurrentPreset, HeardSound, INIT_NAME, keepOrder, presets, RECENT_MAX } from './presets';

jest.mock('../services', () => ({
  $presetTokensRemoved: new (jest.requireActual('rxjs').Subject)(),
  clearUrlPresetId: jest.fn(),
  editTokenIds: jest.fn(() => []),
  getEditToken: jest.fn(),
  getPreset: jest.fn(),
  getTopPresets: jest.fn(),
  getUrlPresetId: jest.fn(() => null),
  markPresetOpened: jest.fn(),
  preloadSound: jest.fn(async () => []),
  setEditToken: jest.fn(),
  setUrlPresetId: jest.fn(),
}));

const getEditTokenMock = jest.mocked(getEditToken);
const markPresetOpenedMock = jest.mocked(markPresetOpened);
const getPresetMock = getPreset as jest.MockedFunction<typeof getPreset>;
const getTopPresetsMock = getTopPresets as jest.MockedFunction<typeof getTopPresets>;
const getUrlPresetIdMock = getUrlPresetId as jest.MockedFunction<typeof getUrlPresetId>;

const preset = (id: string, attack: number): Preset =>
  ({ id, name: `Preset ${id}`, data: { env: { e1: { attack } } } }) as unknown as Preset;

// resolved by the test, for requests that must still be pending
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const listItem = (id: string) => ({ id, name: id }) as PresetListItem;
// a row with all its fields
const fullItem = (id: string) => presetListItem(id, id);

// the state of the tab before a reload: its preset (the hash it was loaded with) and the attack of its sound
const storeTabState = (current: CurrentPreset | null, attack: number, loadedAttack?: number) =>
  sessionStorage.setItem(
    'presetTabState',
    JSON.stringify({
      current,
      loadedHash: loadedAttack === undefined ? null : presetHash(preset('', loadedAttack).data),
      data: preset('', attack).data,
    })
  );
const tabState = () => JSON.parse(sessionStorage.getItem('presetTabState') ?? 'null');

// resolves pending getPreset promises
const flush = () => new Promise((resolve) => jest.requireActual('timers').setImmediate(resolve));

const setup = (soundSwitch = immediateSoundSwitch()) => {
  const env = createEnvelopes();
  const track = fakeTrack();
  const model = initModel(presets({ soundSwitch, track }), 'presets', undefined);
  return { env, model, track };
};

// a sound switch that applies once a test calls the next of `pending` (once the sound before has faded out), its
// progress set by the test
const deferredSwitch = () => {
  const pending: (() => void)[] = [];
  const $progress = new BehaviorSubject<number | null>(null);
  const soundSwitch = [
    { $progress },
    { switchSound: (apply: () => void) => pending.push(apply) },
  ] as unknown as SoundSwitchModule;
  return { pending, soundSwitch, $progress };
};

// the popular list is still loading on start; resolveTop delivers ['a']
const setupPendingTop = () => {
  const top = deferred<PresetListItem[]>();
  getTopPresetsMock.mockReturnValue(top.promise);
  const resolveTop = () => {
    top.resolve(['a'].map(listItem));
    return flush();
  };
  return { ...setup(), resolveTop };
};

beforeEach(() => {
  getUrlPresetIdMock.mockReturnValue(null);
  getTopPresetsMock.mockResolvedValue([]);
  getEditTokenMock.mockReturnValue(undefined);
  markPresetOpenedMock.mockResolvedValue(undefined);
  // the preset opened on start is random, the first one unless a test picks another
  jest.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => jest.useRealTimers());

describe('presets model', () => {
  it('loads a preset: applies the snapshot and becomes clean', async () => {
    const {
      env: [{ $envelopes }],
      model: [{ $current, $loadedHash, $dirty }, { loadById }],
    } = setup();
    getPresetMock.mockResolvedValue(preset('p1', 0.5));

    await loadById('p1');

    expect(getPresetMock).toHaveBeenCalledWith('p1');
    expect($envelopes.value.env1.attack).toBe(0.5);
    expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
    expect($loadedHash.value).toBe(presetHash(getSnapshot()));
    expect($dirty.value).toBe(false);
    expect(setUrlPresetId).toHaveBeenCalledWith('p1');
  });

  it('applies a preset and Init through the sound switch: the sound and the current preset change in it', async () => {
    const { pending, soundSwitch } = deferredSwitch();
    const {
      env: [{ $envelopes }],
      model: [{ $current }, { loadById, reset }],
    } = setup(soundSwitch);
    getPresetMock.mockResolvedValue(preset('p1', 0.5));

    await loadById('p1');
    expect($current.value).toBeNull();
    expect($envelopes.value.env1.attack).toBe(ENVELOPE_DEFAULTS.env1.attack);
    pending.shift()?.();
    expect($current.value?.id).toBe('p1');
    expect($envelopes.value.env1.attack).toBe(0.5);

    reset();
    expect($current.value?.id).toBe('p1');
    pending.shift()?.();
    expect($current.value).toBeNull();
    expect($envelopes.value.env1.attack).toBe(ENVELOPE_DEFAULTS.env1.attack);
  });

  it('a preset that throws as it is applied shows an error, is reported and does not become current', async () => {
    const { errors, fingerprints } = recordAnalytics();
    // the switch applies it from its poll, after loadById returned
    const { pending, soundSwitch } = deferredSwitch();
    const {
      model: [{ $current }, { loadById }],
    } = setup(soundSwitch);
    getPresetMock.mockResolvedValue(preset('p1', 0.5));
    jest.spyOn(app, 'applySnapshot').mockImplementationOnce(() => {
      throw new TypeError('Broken preset');
    });

    await loadById('p1');
    expect(() => pending.shift()?.()).not.toThrow();
    expect(toast.error).toHaveBeenCalledWith('Broken preset');
    expect($current.value).toBeNull();
    expect(fingerprints()).toEqual(['load:preset:TypeError']);
    expect(errors[0].properties).toMatchObject({ source: 'load', what: 'preset', file: 'p1' });
  });

  it('a preset of a link the schema refuses shows an error and is reported once (not its request)', async () => {
    const { errors, fingerprints } = recordAnalytics();
    const data = { osc1: { u: 1.5 } };
    const {
      model: [{ $current }, { loadById }],
    } = setup();
    getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), data } as unknown as Preset);

    await loadById('p1');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect($current.value).toBeNull();
    expect(fingerprints()).toEqual(['load:preset:ZodError']);
    expect(errors[0].properties).toMatchObject({ what: 'preset', file: 'p1' });
  });

  it('applies only the last requested preset', async () => {
    const {
      env: [{ $envelopes }],
      model: [{ $current }, { loadById }],
    } = setup();
    const p1 = deferred<Preset>();
    getPresetMock.mockReturnValueOnce(p1.promise).mockResolvedValueOnce(preset('p2', 0.2));

    const first = loadById('p1');
    await loadById('p2');
    p1.resolve(preset('p1', 0.9));
    await first;

    expect($current.value?.id).toBe('p2');
    expect($envelopes.value.env1.attack).toBe(0.2);
  });

  it('shows an error when loading fails', async () => {
    const {
      model: [{ $current }, { loadById }],
    } = setup();
    getPresetMock.mockRejectedValue(new Error('Not found'));

    await loadById('p1');
    expect(toast.error).toHaveBeenCalledWith('Not found');

    await loadById('p1', { errorMessage: 'Custom message' });
    expect(toast.error).toHaveBeenLastCalledWith('Custom message');
    expect($current.value).toBeNull();
  });

  it('steps through the list with wrap-around', async () => {
    const {
      model: [{ $current }, { setList, next, prev }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));

    setList(['a', 'b', 'c'].map(listItem));
    next(); // no current preset → the first one
    await flush();
    expect($current.value?.id).toBe('a');

    prev();
    await flush();
    expect($current.value?.id).toBe('c');

    next();
    await flush();
    expect($current.value?.id).toBe('a');

    next();
    await flush();
    expect($current.value?.id).toBe('b');
  });

  it('◀ ▶ step from the preset opening (a row of the browser clicked, its sound still to come), not the current one', async () => {
    const { pending, soundSwitch } = deferredSwitch();
    const {
      model: [{ $current, $opening }, { setList, loadById, next, prev }],
    } = setup(soundSwitch);
    await flush();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    setList(['a', 'b', 'c', 'd', 'e', 'f'].map(listItem));
    await loadById('a');
    pending.shift()?.();
    expect($current.value?.id).toBe('a');

    await loadById('e');
    expect($opening.value?.id).toBe('e');
    await next();
    expect($opening.value?.id).toBe('f');
    // fast clicks walk the list
    await prev();
    await prev();
    expect($opening.value?.id).toBe('d');
    expect($current.value?.id).toBe('a');
  });

  it('loads the popular presets once on init', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b'].map(listItem));
    const {
      model: [{ $top }],
    } = setup();
    await flush();

    expect(getTopPresetsMock).toHaveBeenCalledTimes(1);
    expect($top.value?.map(({ id }) => id)).toEqual(['a', 'b']);
  });

  it('a failed init load shows no error and leaves the list empty', async () => {
    getTopPresetsMock.mockRejectedValue(new Error('Server down'));
    const {
      model: [{ $top }],
    } = setup();
    await flush();

    expect(toast.error).not.toHaveBeenCalled();
    expect($top.value).toBeNull();
    expect(getPresetMock).not.toHaveBeenCalled(); // stays in Init
  });

  it('without a list walks the preloaded popular presets from the one opened on start', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b', 'c'].map(listItem));
    const {
      model: [{ $current, $list }, { next }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    await flush();
    expect($current.value?.id).toBe('a');

    await next();
    expect($list.value.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
    expect($current.value).toEqual({ id: 'b', name: 'Preset b' }); // chosen, not auto
    expect(setUrlPresetId).toHaveBeenCalledWith('b');
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1); // only the init request
  });

  it('◀ ▶ from Init start from the least and the most popular', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b', 'c'].map(listItem));
    const {
      model: [{ $current }, { prev, next, reset }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    await flush();

    reset();
    await prev();
    expect($current.value?.id).toBe('c');

    reset();
    await next();
    expect($current.value?.id).toBe('a');
  });

  it('drops ◀ ▶ clicks while the popular presets are loading', async () => {
    const top = deferred<PresetListItem[]>();
    getTopPresetsMock.mockReturnValue(top.promise);
    const {
      model: [{ $current }, { next }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));

    await next();
    expect(getPresetMock).not.toHaveBeenCalled();
    top.resolve(['a', 'b'].map(listItem));
    await flush();

    // only the one opened on start
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1);
    expect(getPresetMock).toHaveBeenCalledTimes(1);
    expect($current.value?.id).toBe('a');

    await next();
    expect($current.value?.id).toBe('b');
  });

  it('shares one request between parallel loadTop calls', async () => {
    getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
    const {
      model: [, { loadTop }],
    } = setup();

    const [first, second] = await Promise.all([loadTop(), loadTop()]);
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1); // the init one
    expect(first).toBe(second);
  });

  it('keeps the list chosen in the browser', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b'].map(listItem));
    const {
      model: [{ $current }, { setList, next }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    await flush();
    setList(['x', 'y'].map(listItem));

    await next();
    expect($current.value?.id).toBe('x');
  });

  it('continues from the current preset when it is in the popular list', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b', 'c'].map(listItem));
    const {
      model: [{ $current }, { setSaved, next }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    await flush();
    setSaved({ id: 'b', name: 'B' });

    await next();
    expect($current.value?.id).toBe('c');
  });

  it('reports what the user did: a save, ◀ ▶; not a preset of the link, of the tab or of the random start', async () => {
    const { features } = recordAnalytics();
    getUrlPresetIdMock.mockReturnValue('x');
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    const linked = setup();
    await flush();
    expect(linked.model[0].$current.value?.id).toBe('x');
    stopModels();
    // reloaded: its state restored from the tab
    storeTabState({ id: 'x', name: 'Preset x' }, 0.3, 0.1);
    setup();
    await flush();
    stopModels();
    getUrlPresetIdMock.mockReturnValue(null);
    sessionStorage.clear();
    getTopPresetsMock.mockResolvedValue(['a', 'b'].map(listItem));
    const {
      model: [{ $current }, { setSaved, next, prev }],
    } = setup();
    await flush();
    expect($current.value?.auto).toBe(true);
    expect(features()).toEqual([]);
    await next();
    await prev();
    setSaved({ id: 'b', name: 'B' });
    expect(features()).toEqual(['preset:open', 'preset:save']);
  });

  it('◀ ▶ after a failed init retry the load and show an error if it fails again', async () => {
    getTopPresetsMock.mockRejectedValueOnce(new Error('Server down'));
    const {
      model: [{ $current, $list }, { next }],
    } = setup();
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.1)));
    await flush();

    getTopPresetsMock.mockRejectedValueOnce(new Error('Still down'));
    await next();
    expect(toast.error).toHaveBeenCalledWith('Still down');
    expect($current.value).toBeNull();

    getTopPresetsMock.mockResolvedValueOnce(['a'].map(listItem));
    await next();
    expect($current.value?.id).toBe('a');
    expect($list.value.map(({ id }) => id)).toEqual(['a']);
    expect(getTopPresetsMock).toHaveBeenCalledTimes(3);
  });

  it('an empty popular list is loaded: ◀ ▶ do nothing and do not request it again', async () => {
    const {
      model: [{ $top }, { next }],
    } = setup();
    await flush();
    expect($top.value).toEqual([]);

    await next();
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1);
    expect(getPresetMock).not.toHaveBeenCalled();
  });

  it('opens a popular preset on start without a link', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b'].map(listItem));
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    const {
      env: [{ $envelopes }],
      model: [{ $current, $dirty, $loadedHash }],
    } = setup();
    await flush();

    expect(getPresetMock).toHaveBeenCalledTimes(1);
    expect(getPresetMock).toHaveBeenCalledWith('a');
    expect($current.value).toEqual({ id: 'a', name: 'Preset a', auto: true });
    expect($envelopes.value.env1.attack).toBe(0.5);
    expect($loadedHash.value).toBe(presetHash(getSnapshot()));
    expect($dirty.value).toBe(false);
    // not in the url: a reload opens a random popular one again, not this one as chosen
    expect(setUrlPresetId).not.toHaveBeenCalled();
    expect(clearUrlPresetId).toHaveBeenCalledTimes(1);
  });

  it.each([
    [0.5, 'b'],
    [0.99, 'c'],
  ])('opens a random one of the popular presets on start (%s: %s)', async (random, id) => {
    getTopPresetsMock.mockResolvedValue(['a', 'b', 'c'].map(listItem));
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    jest.mocked(Math.random).mockReturnValue(random);
    const {
      model: [{ $current }],
    } = setup();
    await flush();
    expect(getPresetMock).toHaveBeenCalledTimes(1);
    expect($current.value).toEqual({ id, name: `Preset ${id}`, auto: true });
  });

  it('▶ continues from the random preset opened on start', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b', 'c'].map(listItem));
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    jest.mocked(Math.random).mockReturnValue(0.99);
    const {
      model: [{ $current }, { next }],
    } = setup();
    await flush();
    expect($current.value?.id).toBe('c');

    await next();
    expect($current.value).toEqual({ id: 'a', name: 'Preset a' });
  });

  it('the preset opened on start becomes chosen and goes to the url when it is opened again', async () => {
    getTopPresetsMock.mockResolvedValue(['a', 'b'].map(listItem));
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    const {
      model: [{ $current }, { loadById }],
    } = setup();
    await flush();
    expect($current.value?.auto).toBe(true);

    await loadById('a');
    expect($current.value).toEqual({ id: 'a', name: 'Preset a' });
    expect(setUrlPresetId).toHaveBeenCalledWith('a');
  });

  it('a failed load of the popular preset stays in Init without an error', async () => {
    getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
    getPresetMock.mockRejectedValue(new Error('Not found'));
    const {
      model: [{ $current }],
    } = setup();
    await flush();

    expect(getPresetMock).toHaveBeenCalledWith('a');
    expect(toast.error).not.toHaveBeenCalled();
    expect($current.value).toBeNull();
  });

  it('a popular preset the schema refuses stays in Init without an error, its opening ends; reported', async () => {
    const { fingerprints, errors } = recordAnalytics();
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const data = { osc1: { u: 1.5 } };
    expect(() => normalizePreset(data)).toThrow();
    getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
    getPresetMock.mockResolvedValue({ ...preset('a', 0.5), data } as unknown as Preset);
    const {
      model: [{ $current, $opening, $loadProgress }],
    } = setup();
    const before = getSnapshot();
    await flush();

    expect(getPresetMock).toHaveBeenCalledWith('a');
    expect(toast.error).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('The popular preset could not be applied', expect.any(Error));
    expect($current.value).toBeNull();
    expect($opening.value).toBeNull();
    expect($loadProgress.value).toBe('failed');
    expect(getSnapshot()).toEqual(before);
    expect(fingerprints()).toEqual(['load:preset:ZodError']);
    expect(errors[0].properties).toMatchObject({ what: 'preset', file: 'a' });
    error.mockRestore();
  });

  it('with a link opens only the preset of the link, even when it is not found', async () => {
    getUrlPresetIdMock.mockReturnValue('from-url');
    getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
    getPresetMock.mockRejectedValue(new Error('404'));
    const {
      model: [{ $current, $top }],
    } = setup();
    await flush();

    expect($top.value?.map(({ id }) => id)).toEqual(['a']);
    expect(getPresetMock).toHaveBeenCalledTimes(1);
    expect(getPresetMock).toHaveBeenCalledWith('from-url');
    expect($current.value).toBeNull();
  });

  it('does not open a popular preset when params were changed before the list arrived', async () => {
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    const {
      env: [{ $envelopes }, { setEnvelopeValue }],
      model: [{ $current }],
      resolveTop,
    } = setupPendingTop();

    setEnvelopeValue('env1', 'attack', 0.3);
    await resolveTop();

    expect(getPresetMock).not.toHaveBeenCalled();
    expect($current.value).toBeNull();
    expect($envelopes.value.env1.attack).toBe(0.3);
  });

  it('does not apply the popular preset when params were changed while it loaded', async () => {
    getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
    const loading = deferred<Preset>();
    getPresetMock.mockReturnValue(loading.promise);
    const {
      env: [{ $envelopes }, { setEnvelopeValue }],
      model: [{ $current }],
    } = setup();
    await flush();
    expect(getPresetMock).toHaveBeenCalledWith('a');

    setEnvelopeValue('env1', 'attack', 0.3);
    loading.resolve(preset('a', 0.5));
    await flush();

    expect($current.value).toBeNull();
    expect($envelopes.value.env1.attack).toBe(0.3);
    expect(setUrlPresetId).not.toHaveBeenCalled();
  });

  it('a preset chosen before the list arrived is kept', async () => {
    getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    const {
      model: [{ $current }, { loadById }],
      resolveTop,
    } = setupPendingTop();

    await loadById('x');
    await resolveTop();

    expect(getPresetMock).toHaveBeenCalledTimes(1);
    expect($current.value).toEqual({ id: 'x', name: 'Preset x' });
  });

  it('a preset saved before the list arrived is kept', async () => {
    const {
      model: [{ $current }, { setSaved }],
      resolveTop,
    } = setupPendingTop();

    setSaved({ id: 's1', name: 'Saved' });
    await resolveTop();

    expect(getPresetMock).not.toHaveBeenCalled();
    expect($current.value).toEqual({ id: 's1', name: 'Saved' });
  });

  it('Init before the list arrived keeps Init', async () => {
    const {
      model: [{ $current }, { reset }],
      resolveTop,
    } = setupPendingTop();

    reset();
    await resolveTop();

    expect(getPresetMock).not.toHaveBeenCalled();
    expect($current.value).toBeNull();
  });

  it('Init resets the sound to the defaults and leaves the preset', async () => {
    jest.useFakeTimers();
    const {
      env: [{ $envelopes }, { setEnvelopeValue }],
      model: [{ $current, $loadedHash, $dirty }, { loadById, reset }],
    } = setup();
    // sustain 0, decay 0 and a curve of 0 are falsy: the defaults come back, not the preset values
    getPresetMock.mockResolvedValue({
      id: 'p1',
      name: 'Pluck',
      data: {
        env: { e1: { attack: 0.5, hold: 0, decay: 0.3, sustain: 0, release: 0.2, curves: { release: 0 } } },
      },
    } as unknown as Preset);
    await loadById('p1');
    setEnvelopeValue('env1', 'decay', 0);
    jest.advanceTimersByTime(200);
    expect($dirty.value).toBe(true);

    reset();

    expect($envelopes.value.env1).toEqual({
      attack: 0.005,
      hold: 0.1,
      decay: 0,
      sustain: 1,
      release: 0.005,
      curves: { attack: 0, decay: 3.49, release: 3.49 },
      bpm: false,
      divs: ENVELOPE_DIVISIONS.env1,
    });
    expect(presetHash(getSnapshot())).toBe(presetHash({}));
    expect($current.value).toBeNull();
    expect($loadedHash.value).toBeNull();
    expect($dirty.value).toBe(false);
    expect(clearUrlPresetId).toHaveBeenCalledTimes(1);

    // changes on Init never make it dirty
    jest.advanceTimersByTime(200);
    setEnvelopeValue('env1', 'attack', 0.3);
    jest.advanceTimersByTime(200);
    expect($dirty.value).toBe(false);
  });

  it('a preset still loading is not applied over Init', async () => {
    const {
      env: [{ $envelopes }],
      model: [{ $current }, { loadById, reset }],
    } = setup();
    const loading = deferred<Preset>();
    getPresetMock.mockReturnValue(loading.promise);

    const load = loadById('p1');
    reset();
    loading.resolve(preset('p1', 0.5));
    await load;

    expect($current.value).toBeNull();
    expect($envelopes.value.env1.attack).toBe(0.005);
  });

  it('the start state of the synth is Init', () => {
    const { synthCore, modulation, lfos, transport } = createSynth(DEFAULT_WAVETABLE_PATH);
    createFx(synthCore, modulation, lfos, transport);

    // every snapshot model is registered: nothing is filled in by the schema (the macros at 0 are an empty mac,
    // which the schema leaves out: the hash of Init is that of the presets without macros)
    expect(getSnapshot()).toEqual({ ...normalizePreset({}), mac: {} });
    expect(presetHash(getSnapshot())).toBe(presetHash({}));
  });

  it('marks the preset dirty when params change and clean when they return', () => {
    jest.useFakeTimers();
    const {
      env: [, { setEnvelopeValue }],
      model: [{ $dirty, $current }, { setSaved }],
    } = setup();

    // nothing is loaded: never dirty
    setEnvelopeValue('env1', 'attack', 0.3);
    jest.advanceTimersByTime(200);
    expect($dirty.value).toBe(false);

    setSaved({ id: 's1', name: 'Saved' });
    expect($current.value).toEqual({ id: 's1', name: 'Saved' });
    expect(setUrlPresetId).toHaveBeenCalledWith('s1');

    setEnvelopeValue('env1', 'attack', 0.4);
    jest.advanceTimersByTime(199);
    expect($dirty.value).toBe(false);
    jest.advanceTimersByTime(1);
    expect($dirty.value).toBe(true);

    setEnvelopeValue('env1', 'attack', 0.3);
    jest.advanceTimersByTime(200);
    expect($dirty.value).toBe(false);
  });

  it('loads the preset from the url on init', async () => {
    getUrlPresetIdMock.mockReturnValue('from-url');
    getPresetMock.mockRejectedValue(new Error('404'));
    setup();
    await flush();
    expect(getPresetMock).toHaveBeenCalledWith('from-url');
    expect(toast.error).toHaveBeenCalledWith('Preset from the link was not found');
  });

  it('does not load anything without a preset in the url', () => {
    setup();
    expect(getPresetMock).not.toHaveBeenCalled();
  });

  describe('a preset opening', () => {
    it('shows the name from the list at once, then the one of the preset until it is applied', async () => {
      const { pending, soundSwitch } = deferredSwitch();
      const {
        model: [{ $opening, $current }, { loadById, setList }],
      } = setup(soundSwitch);
      await flush();
      const loading = deferred<Preset>();
      getPresetMock.mockReturnValue(loading.promise);

      setList([{ ...fullItem('p1'), name: 'Listed name' }]);
      const load = loadById('p1');
      expect($opening.value).toEqual({ id: 'p1', name: 'Listed name', requested: true });
      loading.resolve({ ...preset('p1', 0.5), name: 'Renamed' });
      await load;
      expect($opening.value).toEqual({ id: 'p1', name: 'Renamed', requested: false });
      expect($current.value).toBeNull();

      pending.shift()?.();
      expect($current.value?.name).toBe('Renamed');
      expect($opening.value).toBeNull();
    });

    it('has no name before the response without a list (a link)', async () => {
      const {
        model: [{ $opening }, { loadById }],
      } = setup();
      await flush();
      const loading = deferred<Preset>();
      getPresetMock.mockReturnValue(loading.promise);
      const load = loadById('p1');
      expect($opening.value).toEqual({ id: 'p1', name: null, requested: true });
      loading.resolve(preset('p1', 0.5));
      await load;
      expect($opening.value).toBeNull();
    });

    it('ends with a failed request: the current preset again', async () => {
      const {
        model: [{ $opening }, { loadById, setSaved }],
      } = setup();
      await flush();
      setSaved({ id: 's1', name: 'Saved' });
      getPresetMock.mockRejectedValue(new Error('Not found'));
      await loadById('p1');
      expect($opening.value).toBeNull();
    });

    it('ends with a preset that throws as it is applied', async () => {
      const {
        model: [{ $opening, $current }, { loadById }],
      } = setup();
      await flush();
      jest.spyOn(app, 'applySnapshot').mockImplementationOnce(() => {
        throw new Error('broken');
      });
      getPresetMock.mockResolvedValue(preset('p1', 0.5));
      await loadById('p1');
      expect($opening.value).toBeNull();
      expect($current.value).toBeNull();
    });

    it('belongs to the last click: an earlier preset applied or failing later changes it not', async () => {
      const { pending, soundSwitch } = deferredSwitch();
      const {
        model: [{ $opening, $current }, { loadById, setList }],
      } = setup(soundSwitch);
      await flush();
      setList(['a', 'b', 'c'].map((id) => ({ ...fullItem(id), name: id.toUpperCase() })));
      const failing = deferred<Preset>();
      getPresetMock
        .mockResolvedValueOnce(preset('a', 0.1))
        .mockReturnValueOnce(failing.promise.then(() => Promise.reject(new Error('gone'))))
        .mockReturnValueOnce(new Promise(() => undefined));

      await loadById('a');
      const b = loadById('b');
      loadById('c');
      expect($opening.value).toEqual({ id: 'c', name: 'C', requested: true });
      // a fades out after the clicks: applied, c still opening
      pending.shift()?.();
      expect($current.value?.id).toBe('a');
      expect($opening.value).toEqual({ id: 'c', name: 'C', requested: true });
      failing.resolve(preset('b', 0.2));
      await b;
      expect($opening.value).toEqual({ id: 'c', name: 'C', requested: true });
    });

    it('steps ◀ ▶ with the names of the list', async () => {
      const {
        model: [{ $opening }, { next, setList }],
      } = setup();
      await flush();
      getPresetMock.mockReturnValue(new Promise(() => undefined));
      setList([listItem('x'), listItem('y')]);
      next();
      await flush();
      expect($opening.value).toEqual({ id: 'x', name: 'x', requested: true });
    });

    it('shows Init at once on reset, until it is applied', () => {
      const { pending, soundSwitch } = deferredSwitch();
      const {
        model: [{ $opening }, { reset }],
      } = setup(soundSwitch);
      reset();
      expect($opening.value).toEqual({ id: null, name: INIT_NAME, requested: false });
      pending.shift()?.();
      expect($opening.value).toBeNull();
    });

    it('opens the popular preset on start: its request in the progress, its name once picked', async () => {
      const top = deferred<PresetListItem[]>();
      getTopPresetsMock.mockReturnValue(top.promise);
      const loading = deferred<Preset>();
      getPresetMock.mockReturnValue(loading.promise);
      const {
        env: [, { setEnvelopeValue }],
        model: [{ $opening, $current, $loadProgress }],
      } = setup();
      // (the name stays Init: a preset saved meanwhile shows its own)
      expect($opening.value).toBeNull();
      expect($loadProgress.value).toBe(0.1);
      top.resolve([listItem('a')]);
      await flush();
      expect($opening.value).toEqual({ id: 'a', name: 'a', requested: true });
      expect($loadProgress.value).toBe(0.1);

      // changed meanwhile: the popular one isn't applied over the change (its bar fades where it is)
      setEnvelopeValue('env1', 'attack', 0.7);
      loading.resolve(preset('a', 0.5));
      await flush();
      expect($current.value).toBeNull();
      expect($opening.value).toBeNull();
      expect($loadProgress.value).toBe('failed');
    });

    it('ends on start without popular presets', async () => {
      const {
        model: [{ $opening, $loadProgress }],
      } = setup();
      await flush();
      expect($opening.value).toBeNull();
      expect($loadProgress.value).toBeNull();
    });

    describe('its progress', () => {
      it('is the request, then the switch: its fade and the loads of the sound, until they are played', async () => {
        const { pending, soundSwitch, $progress } = deferredSwitch();
        const {
          model: [{ $loadProgress }, { loadById }],
        } = setup(soundSwitch);
        await flush();
        expect($loadProgress.value).toBeNull();
        const loading = deferred<Preset>();
        getPresetMock.mockReturnValue(loading.promise);

        const load = loadById('p1');
        expect($loadProgress.value).toBe(0.1);
        loading.resolve(preset('p1', 0.5));
        await load;
        // (the switch reports its fade)
        expect($loadProgress.value).toBe(0.15);
        $progress.next(0);
        expect($loadProgress.value).toBe(0.15);
        pending.shift()?.();
        $progress.next(0.5);
        expect($loadProgress.value).toBeCloseTo(0.575);
        $progress.next(1);
        expect($loadProgress.value).toBe(1);
        $progress.next(null);
        expect($loadProgress.value).toBeNull();
      });

      it('restarts with a click while the sound before still loads', async () => {
        const { soundSwitch, $progress } = deferredSwitch();
        const {
          model: [{ $loadProgress }, { loadById }],
        } = setup(soundSwitch);
        await flush();
        $progress.next(0.8);
        getPresetMock.mockReturnValue(new Promise(() => undefined));
        loadById('p2');
        expect($loadProgress.value).toBe(0.1);
      });

      it('fails with a failed request, the next opening starts it again', async () => {
        const {
          model: [{ $loadProgress }, { loadById }],
        } = setup();
        await flush();
        getPresetMock.mockRejectedValue(new Error('Not found'));
        await loadById('p1');
        expect($loadProgress.value).toBe('failed');

        getPresetMock.mockReturnValue(new Promise(() => undefined));
        loadById('p2');
        expect($loadProgress.value).toBe(0.1);
      });

      it('fails with a preset that throws as it is applied', async () => {
        const { pending, soundSwitch } = deferredSwitch();
        const {
          model: [{ $loadProgress, $current }, { loadById }],
        } = setup(soundSwitch);
        await flush();
        getPresetMock.mockResolvedValue(preset('p1', 0.5));
        await loadById('p1');
        expect($loadProgress.value).toBe(0.15);
        const apply = pending.shift();
        jest.spyOn(app, 'applySnapshot').mockImplementationOnce(() => {
          throw new Error('broken preset');
        });
        apply?.();
        expect($current.value).toBeNull();
        expect($loadProgress.value).toBe('failed');
      });

      it('follows an opening started while the popular presets are requested, the request no more', async () => {
        const top = deferred<PresetListItem[]>();
        getTopPresetsMock.mockReturnValue(top.promise);
        const { pending, soundSwitch, $progress } = deferredSwitch();
        const {
          model: [{ $loadProgress }, { reset }],
        } = setup(soundSwitch);
        expect($loadProgress.value).toBe(0.1);

        reset();
        expect($loadProgress.value).toBe(0.15);
        $progress.next(0);
        pending.shift()?.();
        $progress.next(0.5);
        expect($loadProgress.value).toBeCloseTo(0.575);
        $progress.next(null);
        expect($loadProgress.value).toBeNull();

        // (the popular one isn't opened over Init)
        top.resolve([listItem('a')]);
        await flush();
        expect($loadProgress.value).toBeNull();
        expect(getPresetMock).not.toHaveBeenCalled();
      });
    });
  });

  describe('the state of the tab', () => {
    it('a reload keeps the edits of the preset of the link', async () => {
      getUrlPresetIdMock.mockReturnValue('p1');
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      storeTabState({ id: 'p1', name: 'Preset p1' }, 0.3, 0.5);
      const {
        env: [{ $envelopes }],
        model: [{ $current, $loadedHash, $dirty, $top }],
      } = setup();

      expect($envelopes.value.env1.attack).toBe(0.3);
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
      expect($loadedHash.value).toBe(presetHash(preset('p1', 0.5).data));
      expect($dirty.value).toBe(true);
      expect(setUrlPresetId).toHaveBeenCalledWith('p1');
      await flush();
      expect(getPresetMock).not.toHaveBeenCalled();
      // for ◀ ▶
      expect($top.value?.map(({ id }) => id)).toEqual(['a']);
    });

    it("a reload plays no PLAY ALL: the preset it opened is the user's", async () => {
      getUrlPresetIdMock.mockReturnValue('p2');
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      storeTabState({ id: 'p2', name: 'Preset p2', advanced: true }, 0.5, 0.5);
      const {
        model: [{ $current }],
      } = setup();
      await flush();
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2' });
    });

    it('the preset opened on start stays after a reload, still out of the url', async () => {
      getTopPresetsMock.mockResolvedValue(['b'].map(listItem));
      storeTabState({ id: 'a', name: 'Preset a', auto: true }, 0.5, 0.5);
      const {
        env: [{ $envelopes }],
        model: [{ $current, $dirty }],
      } = setup();
      await flush();

      expect($current.value).toEqual({ id: 'a', name: 'Preset a', auto: true });
      expect($envelopes.value.env1.attack).toBe(0.5);
      expect($dirty.value).toBe(false);
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(setUrlPresetId).not.toHaveBeenCalled();
    });

    it('a reload keeps the edits of Init and opens no popular preset', async () => {
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      storeTabState(null, 0.3);
      const {
        env: [{ $envelopes }],
        model: [{ $current, $dirty }],
      } = setup();
      await flush();

      expect($current.value).toBeNull();
      expect($envelopes.value.env1.attack).toBe(0.3);
      expect($dirty.value).toBe(false);
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it.each<[string, CurrentPreset | null]>([
      ['another preset', { id: 'p1', name: 'Preset p1' }],
      ['the preset opened on start', { id: 'a', name: 'Preset a', auto: true }],
      ['Init', null],
    ])('a link opens its preset over the state of %s', async (_, current) => {
      getUrlPresetIdMock.mockReturnValue('p2');
      getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
      storeTabState(current, 0.3, 0.4);
      const {
        env: [{ $envelopes }],
        model: [{ $current }],
      } = setup();
      await flush();

      expect(getPresetMock).toHaveBeenCalledWith('p2');
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2' });
      expect($envelopes.value.env1.attack).toBe(0.5);
    });

    it.each([
      ['broken json', 'broken'],
      ['a wrong preset', JSON.stringify({ current: { id: 1 }, loadedHash: null, data: {} })],
      [
        'params out of the schema',
        JSON.stringify({ current: null, loadedHash: null, data: { env: 'slow' } }),
      ],
    ])('%s in the storage is ignored', async (_, raw) => {
      getUrlPresetIdMock.mockReturnValue('p1');
      getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
      sessionStorage.setItem('presetTabState', raw);
      const {
        model: [{ $current }],
      } = setup();
      await flush();

      expect(getPresetMock).toHaveBeenCalledWith('p1');
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
    });

    // the key of before 2026-12-16: its tables were of the old library, gone, a 404 at every reload
    describe('a state under the old key is forgotten', () => {
      const storeOld = (current: CurrentPreset) =>
        sessionStorage.setItem(
          'presetState',
          JSON.stringify({
            current,
            loadedHash: null,
            data: {
              env: { e1: { attack: 0.3 } },
              osc1: { p: ['ESW Core Tables', 'ESW Core Tables/Basics/Basic Shapes.wav'] },
            },
          })
        );

      it('the preset opened on start: a popular one opens again', async () => {
        getTopPresetsMock.mockResolvedValue(['b'].map(listItem));
        getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
        storeOld({ id: 'a', name: 'Preset a', auto: true });
        const {
          env: [{ $envelopes }],
          model: [{ $current }],
        } = setup();
        await flush();

        expect(getPresetMock).toHaveBeenCalledWith('b');
        expect($current.value).toEqual({ id: 'b', name: 'Preset b', auto: true });
        expect($envelopes.value.env1.attack).toBe(0.5);
      });

      it('the preset of the link: loaded again', async () => {
        getUrlPresetIdMock.mockReturnValue('p1');
        getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
        storeOld({ id: 'p1', name: 'Preset p1' });
        const {
          model: [{ $current }],
        } = setup();
        await flush();

        expect(getPresetMock).toHaveBeenCalledWith('p1');
        expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
      });
    });

    it('keeps the edits of a preset, not a clean one: its link opens it', () => {
      jest.useFakeTimers();
      const {
        env: [, { setEnvelopeValue }],
        model: [, { setSaved }],
      } = setup();
      setSaved({ id: 's1', name: 'Saved' });
      jest.advanceTimersByTime(200);
      expect(tabState()).toBeNull();

      setEnvelopeValue('env1', 'attack', 0.4);
      jest.advanceTimersByTime(199);
      expect(tabState()).toBeNull();
      jest.advanceTimersByTime(1);
      expect(tabState()).toEqual({
        current: { id: 's1', name: 'Saved' },
        loadedHash: presetHash({}),
        data: getSnapshot(),
        macros: [0, 0, 0, 0],
      });

      setEnvelopeValue('env1', 'attack', ENVELOPE_DEFAULTS.env1.attack);
      jest.advanceTimersByTime(200);
      expect(tabState()).toBeNull();
    });

    it('keeps the preset opened on start, untouched too', async () => {
      jest.useFakeTimers();
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
      setup();
      await flush();
      jest.advanceTimersByTime(200);
      expect(tabState()).toEqual({
        current: { id: 'a', name: 'Preset a', auto: true },
        loadedHash: presetHash(preset('a', 0.5).data),
        data: getSnapshot(),
        macros: [0, 0, 0, 0],
      });
    });

    it('keeps the edits of Init, not Init itself: a start opens a popular preset', () => {
      jest.useFakeTimers();
      const {
        env: [, { setEnvelopeValue }],
        model: [, { reset }],
      } = setup();
      jest.advanceTimersByTime(200);
      expect(tabState()).toBeNull();

      setEnvelopeValue('env1', 'attack', 0.4);
      jest.advanceTimersByTime(200);
      expect(tabState()).toEqual({ current: null, loadedHash: null, data: getSnapshot() });

      reset();
      jest.advanceTimersByTime(200);
      expect(tabState()).toBeNull();
    });

    it('a page hidden before the debounce keeps the last edit', () => {
      jest.useFakeTimers();
      const {
        env: [, { setEnvelopeValue }],
      } = setup();
      setEnvelopeValue('env1', 'attack', 0.4);
      window.dispatchEvent(new Event('pagehide'));
      expect(tabState()?.data.env.e1.attack).toBe(0.4);
    });
  });

  describe('the levels of the macros of the preset', () => {
    // a preset of the levels of its macros (MACRO 1 and 3)
    const withMacros = (id: string, m1: number, m3: number) =>
      ({ id, name: `Preset ${id}`, data: { mac: { m1, m3 } } }) as unknown as Preset;
    // (the modulation first: the state of the tab is restored as the presets model starts)
    const setupMacros = () => {
      const mod = createModulation();
      return { ...setup(), mod };
    };

    it('are those it opened with: a turn leaves them, a save takes the levels saved, Init none', async () => {
      const {
        mod: [, { setMacro }],
        model: [{ $presetMacros }, { loadById, setSaved, reset }],
      } = setupMacros();
      expect($presetMacros.value).toBeNull();
      getPresetMock.mockResolvedValue(withMacros('p1', 0.25, 0.75));
      await loadById('p1');
      expect($presetMacros.value).toEqual([0.25, 0, 0.75, 0]);

      setMacro('macro2', 0.4);
      expect($presetMacros.value).toEqual([0.25, 0, 0.75, 0]);
      setSaved({ id: 's1', name: 'Saved' });
      expect($presetMacros.value).toEqual([0.25, 0.4, 0.75, 0]);

      reset();
      expect($presetMacros.value).toBeNull();
    });

    it('a reload keeps them, not the levels as edited (a state of before: none known)', async () => {
      jest.useFakeTimers();
      getUrlPresetIdMock.mockReturnValue('p1');
      sessionStorage.setItem(
        'presetTabState',
        JSON.stringify({
          current: { id: 'p1', name: 'Preset p1' },
          loadedHash: presetHash(withMacros('p1', 0.25, 0.75).data),
          data: withMacros('p1', 0.5, 0.75).data,
          macros: [0.25, 0, 0.75, 0],
        })
      );
      const {
        mod: [{ $macros }],
        model: [{ $presetMacros, $dirty }],
      } = setupMacros();
      expect($macros.value).toEqual([0.5, 0, 0.75, 0]);
      expect($presetMacros.value).toEqual([0.25, 0, 0.75, 0]);
      expect($dirty.value).toBe(true);
      jest.advanceTimersByTime(200);
      expect(tabState().macros).toEqual([0.25, 0, 0.75, 0]);
      stopModels();

      const { macros: _, ...before } = tabState();
      sessionStorage.setItem('presetTabState', JSON.stringify(before));
      const {
        model: [{ $current, $presetMacros: $restored }],
      } = setupMacros();
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
      expect($restored.value).toBeNull();
    });

    it('levels out of 0..1 in the storage are refused with the state', async () => {
      getUrlPresetIdMock.mockReturnValue('p1');
      getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
      sessionStorage.setItem(
        'presetTabState',
        JSON.stringify({
          current: { id: 'p1', name: 'Preset p1' },
          loadedHash: null,
          data: {},
          macros: [2, 0, 0, 0],
        })
      );
      setupMacros();
      await flush();
      expect(getPresetMock).toHaveBeenCalledWith('p1');
    });
  });

  describe('the clip of a preset', () => {
    const clip = { id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [], name: 'Riff' } };
    const withClip = (id: string, attack: number): Preset => ({ ...preset(id, attack), clip });

    it('goes to the track with the sound, in the switch: the preset knows its clip', async () => {
      const { pending, soundSwitch } = deferredSwitch();
      const {
        env: [{ $envelopes }],
        model: [{ $current }, { loadById }],
        track: [, { openPresetClip }],
      } = setup(soundSwitch);
      // the sound is applied first: the clip opens as the preset is applied
      jest.mocked(openPresetClip).mockImplementation(() => expect($envelopes.value.env1.attack).toBe(0.5));
      getPresetMock.mockResolvedValue(withClip('p1', 0.5));

      await loadById('p1');
      expect(openPresetClip).not.toHaveBeenCalled();
      pending.shift()?.();
      expect(openPresetClip).toHaveBeenCalledWith(clip);
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
    });

    it('a preset without a clip leaves the track as it is', async () => {
      const {
        model: [{ $current }, { loadById }],
        track: [, { openPresetClip }],
      } = setup();
      getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), clip: null });
      await loadById('p1');
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1' });
      expect(openPresetClip).not.toHaveBeenCalled();
    });

    it('the preset opened on start brings its clip too', async () => {
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      getPresetMock.mockResolvedValue(withClip('a', 0.5));
      const {
        model: [{ $current }],
        track: [, { openPresetClip }],
      } = setup();
      await flush();
      expect($current.value).toEqual({ id: 'a', name: 'Preset a', auto: true, clipId: 'c1' });
      expect(openPresetClip).toHaveBeenCalledWith(clip);
    });

    it('a preset that throws as it is applied opens no clip', async () => {
      const {
        model: [, { loadById }],
        track: [, { openPresetClip }],
      } = setup();
      getPresetMock.mockResolvedValue(withClip('p1', 0.5));
      jest.spyOn(app, 'applySnapshot').mockImplementationOnce(() => {
        throw new Error('Broken preset');
      });
      await loadById('p1');
      expect(openPresetClip).not.toHaveBeenCalled();
    });

    it('a reload keeps the clip of the preset, the track keeps its own state', async () => {
      getUrlPresetIdMock.mockReturnValue('p1');
      storeTabState({ id: 'p1', name: 'Preset p1', clipId: 'c1' }, 0.3, 0.5);
      const {
        model: [{ $current }],
        track: [, { openPresetClip }],
      } = setup();
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      await flush();
      expect(openPresetClip).not.toHaveBeenCalled();
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it('a saved preset keeps the clip it was saved with, in the tab too', () => {
      const {
        env: [, { setEnvelopeValue }],
        model: [{ $current }, { setSaved }],
      } = setup();
      setSaved({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      setEnvelopeValue('env1', 'attack', 0.4);
      window.dispatchEvent(new Event('pagehide'));
      expect(tabState()?.current).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
    });

    it('a tab state of a clip id that is not a string is dropped', () => {
      getUrlPresetIdMock.mockReturnValue('p1');
      storeTabState({ id: 'p1', name: 'Preset p1', clipId: 42 } as unknown as CurrentPreset, 0.3, 0.5);
      getPresetMock.mockResolvedValue(preset('p1', 0.5));
      setup();
      expect(getPresetMock).toHaveBeenCalledWith('p1');
    });
  });

  describe('own presets', () => {
    // presets saved from this browser have edit tokens
    const ownPresets = (...ids: string[]) =>
      getEditTokenMock.mockImplementation((id) => (ids.includes(id) ? `token-${id}` : undefined));

    beforeEach(() => {
      getPresetMock.mockImplementation((id) => Promise.resolve(preset(id, 0.5)));
    });

    it('opening an own preset keeps it from the cleanup, once a session', async () => {
      ownPresets('own');
      const {
        model: [, { loadById }],
      } = setup();

      await loadById('own');
      await loadById('other');
      await loadById('own');

      expect(markPresetOpenedMock).toHaveBeenCalledTimes(1);
      expect(markPresetOpenedMock).toHaveBeenCalledWith('own', { editToken: 'token-own' });
    });

    it('an own preset from the link and the one opened on start are kept too', async () => {
      ownPresets('from-url', 'a');
      getUrlPresetIdMock.mockReturnValue('from-url');
      setup();
      await flush();
      expect(markPresetOpenedMock).toHaveBeenCalledWith('from-url', { editToken: 'token-from-url' });

      getUrlPresetIdMock.mockReturnValue(null);
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      const {
        model: [{ $current }],
      } = setup();
      await flush();
      expect($current.value?.auto).toBe(true);
      expect(markPresetOpenedMock).toHaveBeenLastCalledWith('a', { editToken: 'token-a' });
    });

    it('a failed request is sent again on the next opening, without an error', async () => {
      ownPresets('own');
      markPresetOpenedMock.mockRejectedValueOnce(new Error('offline'));
      const {
        model: [{ $current }, { loadById }],
      } = setup();

      await loadById('own');
      await flush();
      expect($current.value?.id).toBe('own');
      expect(toast.error).not.toHaveBeenCalled();

      await loadById('own');
      await loadById('own');
      expect(markPresetOpenedMock).toHaveBeenCalledTimes(2);
    });

    it('an own preset kept by the tab is kept from the cleanup after a reload', () => {
      ownPresets('own');
      getUrlPresetIdMock.mockReturnValue('own');
      storeTabState({ id: 'own', name: 'Preset own' }, 0.3, 0.5);
      setup();
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(markPresetOpenedMock).toHaveBeenCalledWith('own', { editToken: 'token-own' });
    });

    it('saving does not send it: a saved or updated preset is kept by its own dates', () => {
      ownPresets('s1');
      const {
        model: [, { setSaved }],
      } = setup();
      setSaved({ id: 's1', name: 'Saved' });
      expect(markPresetOpenedMock).not.toHaveBeenCalled();
    });
  });

  describe('its info', () => {
    const info = {
      category: 'pad' as const,
      subcategory: 'warm',
      description: 'Soft',
      tags: ['warm' as const],
    };

    it('knows the info of a preset opened or saved, none of Init', async () => {
      const {
        model: [{ $currentInfo }, { loadById, setSaved, reset }],
      } = setup();
      getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), info });
      await loadById('p1');
      expect($currentInfo.value).toEqual(info);

      setSaved({ id: 's1', name: 'Saved', info: EMPTY_PRESET_INFO });
      expect($currentInfo.value).toEqual(EMPTY_PRESET_INFO);
      reset();
      expect($currentInfo.value).toBeNull();
    });

    it('keeps it in the tab: a reload knows it', async () => {
      jest.useFakeTimers();
      const first = setup();
      const [, { setSaved }] = first.model;
      const [, { setEnvelopeValue }] = first.env;
      setEnvelopeValue('env1', 'attack', 0.4);
      setSaved({ id: 's1', name: 'Saved', info });
      setEnvelopeValue('env1', 'attack', 0.6);
      jest.advanceTimersByTime(200);
      expect(tabState().info).toEqual(info);
      stopModels();

      getUrlPresetIdMock.mockReturnValue('s1');
      const [{ $currentInfo }] = setup().model;
      expect($currentInfo.value).toEqual(info);
    });

    it('takes the info of an Edit info: the current preset and the popular presets know it', async () => {
      getTopPresetsMock.mockResolvedValue([fullItem('p1'), fullItem('p2')]);
      const {
        model: [{ $currentInfo, $top }, { loadById, setInfo }],
      } = setup();
      await flush();
      getPresetMock.mockResolvedValue(preset('p1', 0.5));
      await loadById('p1');

      setInfo('p1', info);
      expect($currentInfo.value).toEqual(info);
      expect($top.value?.[0]).toMatchObject(info);
      expect($top.value?.[1]).toEqual(fullItem('p2'));
      // of another preset: the current one keeps its own
      setInfo('p2', EMPTY_PRESET_INFO);
      expect($currentInfo.value).toEqual(info);
    });

    it('takes the info of an Edit info of the preset opening: it becomes current with it, not with its answer', async () => {
      const { pending, soundSwitch } = deferredSwitch();
      const {
        model: [{ $current, $currentInfo, $opened }, { loadById, setInfo }],
      } = setup(soundSwitch);
      await flush();
      getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), info: EMPTY_PRESET_INFO });
      await loadById('p1');
      expect($opened.value?.id).toBe('p1');

      setInfo('p1', info);
      // (the card shows the answer of its opening)
      expect($opened.value?.info).toEqual(info);
      expect($current.value).toBeNull();
      pending.shift()?.();
      expect($current.value?.id).toBe('p1');
      expect($currentInfo.value).toEqual(info);
    });
  });

  describe('the lists of this browser', () => {
    it('lists the presets saved from it in Mine (the last first), a new one with its edit token kept', () => {
      jest.mocked(editTokenIds).mockReturnValueOnce(['m1', 'm2']);
      const {
        model: [{ $mine }, { setSaved }],
      } = setup();
      expect($mine.value).toEqual(['m1', 'm2']);
      setSaved({ id: 'm2', name: 'Saved', editToken: 'token-of-m2' });
      expect(setEditToken).toHaveBeenCalledWith('m2', 'token-of-m2');
      expect($mine.value).toEqual(['m2', 'm1']);
      // an overwrite has no token: Mine stays
      setSaved({ id: 'm1', name: 'Updated' });
      expect(setEditToken).toHaveBeenCalledTimes(1);
      expect($mine.value).toEqual(['m2', 'm1']);
    });

    it('leaves out of Mine the presets whose tokens are gone (their account deleted)', () => {
      jest.mocked(editTokenIds).mockReturnValueOnce(['m1', 'm2', 'm3']);
      const {
        model: [{ $mine }],
      } = setup();
      $presetTokensRemoved.next(['m2', 'x']);
      expect($mine.value).toEqual(['m1', 'm3']);
    });

    it('stars a preset into Favorites (the last first) and out of it, kept by the browser', () => {
      const { features } = recordAnalytics();
      const {
        model: [{ $favorites }, { toggleFavorite }],
      } = setup();
      toggleFavorite('a');
      toggleFavorite('b');
      expect($favorites.value).toEqual(['b', 'a']);
      expect(JSON.parse(localStorage.getItem('presetFavorites') ?? '')).toEqual(['b', 'a']);
      toggleFavorite('b');
      expect($favorites.value).toEqual(['a']);
      // a star added is a use, one taken off isn't
      expect(features()).toEqual(['preset:favorites']);

      stopModels();
      expect(setup().model[0].$favorites.value).toEqual(['a']);
    });

    it.each(['not json', '{"a":1}', '[1,2]'])('reads %s of the storage as no favorites', (raw) => {
      localStorage.setItem('presetFavorites', raw);
      expect(setup().model[0].$favorites.value).toEqual([]);
    });

    it('keeps the presets opened by the user and saved in Recent, the last first, 50 at most', async () => {
      const {
        model: [{ $recent }, { loadById, setSaved }],
      } = setup();
      getPresetMock.mockImplementation(async (id) => preset(id, 0.5));
      await loadById('a');
      await loadById('b');
      await loadById('a');
      setSaved({ id: 's', name: 'Saved' });
      expect($recent.value).toEqual(['s', 'a', 'b']);
      expect(JSON.parse(localStorage.getItem('presetRecent') ?? '')).toEqual(['s', 'a', 'b']);

      for (let i = 0; i < 60; i++) setSaved({ id: `p${i}`, name: `P${i}` });
      expect($recent.value).toHaveLength(RECENT_MAX);
      expect($recent.value[0]).toBe('p59');
    });

    it('changes a list as it is stored now: what another tab added or took off since stays so', async () => {
      const {
        model: [{ $favorites, $recent }, { toggleFavorite, loadById }],
      } = setup();
      getPresetMock.mockImplementation(async (id) => preset(id, 0.5));
      toggleFavorite('a');
      await loadById('a');
      // another tab, since: a star added, Recent of its own
      localStorage.setItem('presetFavorites', JSON.stringify(['x', 'a']));
      localStorage.setItem('presetRecent', JSON.stringify(['y']));

      toggleFavorite('b');
      expect($favorites.value).toEqual(['b', 'x', 'a']);
      expect(JSON.parse(localStorage.getItem('presetFavorites') ?? '')).toEqual(['b', 'x', 'a']);
      await loadById('c');
      expect($recent.value).toEqual(['c', 'y']);
      expect(JSON.parse(localStorage.getItem('presetRecent') ?? '')).toEqual(['c', 'y']);

      // a star the other tab took off: a click adds it, not takes it off
      localStorage.setItem('presetFavorites', JSON.stringify(['x']));
      toggleFavorite('b');
      expect($favorites.value).toEqual(['b', 'x']);
    });

    it('shows what another tab stored in a list, all of them cleared too', () => {
      const {
        model: [{ $favorites, $recent }],
      } = setup();
      const stored = (key: string | null, ids?: string[]) => {
        if (key && ids) localStorage.setItem(key, JSON.stringify(ids));
        window.dispatchEvent(new StorageEvent('storage', { key }));
      };
      stored('presetFavorites', ['x']);
      expect($favorites.value).toEqual(['x']);
      expect($recent.value).toEqual([]);
      stored('presetRecent', ['y', 'z']);
      expect($recent.value).toEqual(['y', 'z']);
      // (a key of another kind changes neither)
      localStorage.setItem('presetFavorites', JSON.stringify(['w']));
      stored('presetTabState');
      expect($favorites.value).toEqual(['x']);

      localStorage.clear();
      stored(null);
      expect($favorites.value).toEqual([]);
      expect($recent.value).toEqual([]);
    });

    it('keeps the order of a list shown: ids moved stay, new ones first, those gone out', () => {
      const shown = ['a', 'b', 'c'];
      expect(keepOrder(shown, ['b', 'a', 'c'])).toBe(shown);
      expect(keepOrder(shown, ['d', 'c', 'a', 'b'])).toEqual(['d', 'a', 'b', 'c']);
      expect(keepOrder(shown, ['c', 'a'])).toEqual(['a', 'c']);
      expect(keepOrder([], ['a', 'b'])).toEqual(['a', 'b']);
    });

    it('keeps the list in memory while the storage can’t be read', () => {
      const {
        model: [{ $favorites }, { toggleFavorite }],
      } = setup();
      const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      toggleFavorite('a');
      toggleFavorite('b');
      expect($favorites.value).toEqual(['b', 'a']);
      getItem.mockRestore();
    });

    it('leaves the preset opened on start by itself out of Recent', async () => {
      getTopPresetsMock.mockResolvedValue(['a'].map(listItem));
      getPresetMock.mockResolvedValue(preset('a', 0.5));
      const {
        model: [{ $current, $recent }],
      } = setup();
      await flush();
      expect($current.value?.auto).toBe(true);
      expect($recent.value).toEqual([]);
    });
  });

  describe('the clip of a row heard', () => {
    const clip = { id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [], name: 'Riff' } };
    const withClip = (id: string): Preset => ({ ...preset(id, 0.5), clip });

    // a switch the test applies and ends: on from a switch to its end
    const endingSwitch = () => {
      const pending: (() => void)[] = [];
      const $switching = new BehaviorSubject<boolean>(false);
      const soundSwitch = [
        { $progress: new BehaviorSubject<number | null>(null), $switching },
        {
          switchSound: (apply: () => void) => {
            $switching.next(true);
            pending.push(apply);
          },
        },
      ] as unknown as SoundSwitchModule;
      return { pending, soundSwitch, $switching };
    };

    it('opens the preset and plays its clip once its sound plays: the track stops at once, takes it in the switch', async () => {
      const { features } = recordAnalytics();
      const { pending, soundSwitch, $switching } = endingSwitch();
      const {
        model: [{ $auditioning, $current }, { audition }],
        track: [, { holdAudition, auditionClip, playAudition, openPresetClip }],
      } = setup(soundSwitch);
      getPresetMock.mockResolvedValue(withClip('p1'));

      await audition('p1');
      expect($auditioning.value).toBe('p1');
      expect(holdAudition).toHaveBeenCalledTimes(1);
      expect(auditionClip).not.toHaveBeenCalled();

      pending.shift()?.();
      expect(auditionClip).toHaveBeenCalledWith(clip);
      expect(openPresetClip).not.toHaveBeenCalled();
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      // not in the fade: once the output opens
      expect(playAudition).not.toHaveBeenCalled();
      $switching.next(false);
      expect(playAudition).toHaveBeenCalledTimes(1);
      expect(features()).toEqual(['preset:audition']);
    });

    it('a Play of another row takes its place: only the last one plays', async () => {
      const { pending, soundSwitch, $switching } = endingSwitch();
      const {
        model: [{ $auditioning, $current }, { audition }],
        track: [, { auditionClip, playAudition, endAudition }],
      } = setup(soundSwitch);
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await audition('p1');
      pending.shift()?.();
      await audition('p2');
      expect($auditioning.value).toBe('p2');
      $switching.next(false);
      expect(playAudition).not.toHaveBeenCalled();

      pending.shift()?.();
      $switching.next(false);
      expect(auditionClip).toHaveBeenCalledTimes(2);
      expect(playAudition).toHaveBeenCalledTimes(1);
      expect(endAudition).not.toHaveBeenCalled();
      expect($current.value?.id).toBe('p2');
    });

    it('hears the clip of the current preset as it sounds: not opened again, its knobs turned stay', async () => {
      const { pending, soundSwitch, $switching } = endingSwitch();
      const {
        env: [{ $envelopes }, { setEnvelopeValue }],
        model: [{ $auditioning, $current, $opening }, { loadById, audition }],
        track: [, { auditionClip, playAudition }],
      } = setup(soundSwitch);
      getPresetMock.mockResolvedValue(withClip('p1'));
      await loadById('p1');
      pending.shift()?.();
      $switching.next(false);
      setEnvelopeValue('env1', 'attack', 0.3);
      // (spied by a test before: its calls of the opening above)
      const applySnapshot = jest.spyOn(app, 'applySnapshot');
      applySnapshot.mockClear();

      await audition('p1');
      expect(pending).toHaveLength(0);
      expect($opening.value).toBeNull();
      expect(applySnapshot).not.toHaveBeenCalled();
      // the clip it opened with: not asked for again
      expect(getPresetMock).toHaveBeenCalledTimes(1);
      expect(auditionClip).toHaveBeenCalledWith(clip);
      expect(playAudition).toHaveBeenCalledTimes(1);
      expect($auditioning.value).toBe('p1');
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      expect($envelopes.value.env1.attack).toBe(0.3);
    });

    it('asks for the clip of a current preset it does not know (saved), a failed request ends it, said', async () => {
      const {
        model: [{ $auditioning }, { setSaved, audition }],
        track: [, { auditionClip, playAudition, endAudition }],
      } = setup();
      setSaved({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      getPresetMock.mockRejectedValueOnce(new Error('Server down'));

      await audition('p1');
      expect(getPresetMock).toHaveBeenCalledWith('p1');
      expect(auditionClip).not.toHaveBeenCalled();
      expect($auditioning.value).toBeNull();
      expect(playAudition).not.toHaveBeenCalled();
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith('Server down');
    });

    it('hears the clip a save of the current preset wrote, not asked for (the CDN answers the one of before)', async () => {
      const {
        model: [, { setSaved, audition }],
        track: [, { auditionClip }],
      } = setup();
      const written = { data: normalizePreset({}), clip };
      setSaved({ id: 'p1', name: 'Preset p1', clipId: 'c1', info: EMPTY_PRESET_INFO, written });

      await audition('p1');
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(auditionClip).toHaveBeenCalledWith(clip);
    });

    it('knows a preset saved as the save wrote it: factory, AI and the pack of the one overwritten; nothing of a sound saved before', async () => {
      const {
        model: [{ $opened }, { loadById, setSaved }],
      } = setup();
      const pack = { slug: 'retro', name: 'Retro' };
      getPresetMock.mockResolvedValue({
        ...withClip('p1'),
        info: EMPTY_PRESET_INFO,
        factory: true,
        features: ['clip', 'ai'],
        pack,
      });
      await loadById('p1');
      const data = normalizePreset({});
      const info = { ...EMPTY_PRESET_INFO, description: 'Now' };
      setSaved({
        id: 'p1',
        name: 'Renamed',
        clipId: null,
        info,
        dataFeatures: ['mono'],
        written: { data, clip: null },
      });
      expect($opened.value).toEqual({
        id: 'p1',
        name: 'Renamed',
        data,
        clip: null,
        info,
        factory: true,
        features: ['ai', 'mono'],
        pack,
      });

      // (a sound saved before: the server keeps its clip)
      setSaved({ id: 'p2', name: 'Saved before', clipId: 'c9', info: EMPTY_PRESET_INFO });
      expect($opened.value).toBeNull();
    });

    it('Stop gives the track its clip back; a start still to come never plays', async () => {
      const { pending, soundSwitch, $switching } = endingSwitch();
      const {
        model: [{ $auditioning }, { audition, stopAudition }],
        track: [, { playAudition, endAudition }],
      } = setup(soundSwitch);
      getPresetMock.mockResolvedValue(withClip('p1'));
      await audition('p1');
      pending.shift()?.();
      stopAudition();
      expect($auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);
      $switching.next(false);
      expect(playAudition).not.toHaveBeenCalled();
    });

    it('closed before the clip heard plays (its sound still fading in), the clip never plays', async () => {
      const { pending, soundSwitch, $switching } = endingSwitch();
      const {
        model: [{ $auditioning }, { toggleBrowser, audition }],
        track: [, { auditionClip, playAudition, keepAudition }],
      } = setup(soundSwitch);
      toggleBrowser();
      getPresetMock.mockResolvedValue(withClip('p1'));
      await audition('p1');
      pending.shift()?.();
      expect(auditionClip).toHaveBeenCalledWith(clip);
      toggleBrowser();
      expect($auditioning.value).toBeNull();
      expect(keepAudition).toHaveBeenCalledTimes(1);
      $switching.next(false);
      expect(playAudition).not.toHaveBeenCalled();
    });

    it('a preset the list closed on before it came opens without its clip heard', async () => {
      const { soundSwitch, pending } = endingSwitch();
      const {
        model: [{ $auditioning }, { audition, stopAudition }],
        track: [, { auditionClip, openPresetClip }],
      } = setup(soundSwitch);
      const request = deferred<Preset>();
      getPresetMock.mockReturnValue(request.promise);
      const opening = audition('p1');
      stopAudition();
      request.resolve(withClip('p1'));
      await opening;
      pending.shift()?.();
      expect(auditionClip).not.toHaveBeenCalled();
      expect(openPresetClip).toHaveBeenCalledWith(clip);
      expect($auditioning.value).toBeNull();
    });

    it.each([
      ['has no clip any more', () => Promise.resolve(preset('p1', 0.5)), false],
      ['is refused by the track (REC, a MIDI Clock)', () => Promise.resolve(withClip('p1')), true],
      ['fails to load', () => Promise.reject(new Error('gone')), false],
    ])('ends when its preset %s', async (_, load, refuse) => {
      const track = fakeTrack();
      track[0].$auditionBlocked.next(refuse ? 'rec' : null);
      createEnvelopes();
      const [{ $auditioning }, { audition }] = initModel(
        presets({ soundSwitch: immediateSoundSwitch(), track }),
        'presets',
        undefined
      );
      getPresetMock.mockImplementation(load);
      await audition('p1');
      expect($auditioning.value).toBeNull();
      expect(track[1].playAudition).not.toHaveBeenCalled();
    });

    it('knows the answer of the preset opening at once, its clip, before its sound plays; none after a save', async () => {
      const { pending, soundSwitch } = endingSwitch();
      const {
        model: [{ $opened, $current }, { loadById, setSaved }],
      } = setup(soundSwitch);
      getPresetMock.mockResolvedValue(withClip('p1'));
      await loadById('p1');
      // in the fade: the card of the browser shows it
      expect($opened.value).toMatchObject({ id: 'p1', clip });
      expect($current.value).toBeNull();
      pending.shift()?.();
      expect($current.value?.id).toBe('p1');

      setSaved({ id: 'p2', name: 'Preset p2' });
      expect($opened.value).toBeNull();
    });

    it('ends with the clip the track stops itself (its Stop, REC, a MIDI Clock)', async () => {
      const {
        model: [{ $auditioning }, { audition }],
        track,
      } = setup();
      getPresetMock.mockResolvedValue(withClip('p1'));
      await audition('p1');
      expect($auditioning.value).toBe('p1');
      expect(track[1].playAudition).toHaveBeenCalledTimes(1);
      track[1].endAudition();
      expect($auditioning.value).toBeNull();
    });

    it('ends as ◀ ▶ or Init of the header open another sound, Play of the browser off; its clip opens as it would', async () => {
      const {
        model: [{ $auditioning, $current, $browserPlay }, { audition, setList, next, reset, setBrowserPlay }],
        track: [, { endAudition, openPresetClip }],
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      setList(['p1', 'p2'].map(listItem));
      setBrowserPlay(true);
      await audition('p1');
      expect($auditioning.value).toBe('p1');
      expect(openPresetClip).not.toHaveBeenCalled();

      await next();
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect($auditioning.value).toBeNull();
      expect($browserPlay.value).toBe(false);
      expect($current.value?.id).toBe('p2');
      expect(openPresetClip).toHaveBeenCalledWith(clip);

      setBrowserPlay(true);
      await audition('p1');
      reset();
      expect(endAudition).toHaveBeenCalledTimes(2);
      expect($auditioning.value).toBeNull();
      expect($browserPlay.value).toBe(false);
      expect($current.value).toBeNull();
    });
  });

  describe('PLAY ALL of a pack, a clip heard once', () => {
    const clip = { id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [], name: 'Riff' } };
    const withClip = (id: string): Preset => ({ ...preset(id, 0.5), clip });
    // the rows of a pack: each preset with its clip
    const sound = (id: string): HeardSound => ({ id, clip });
    const sounds = (...ids: string[]) => ids.map(sound);

    it('plays the clip of each preset once, the next one asked for and loaded ahead, then ends', async () => {
      const { features } = recordAnalytics();
      const {
        model: [{ $auditioning, $current, $playAll, $recent }, { playPack, heardOnce }],
        track,
      } = setup();
      const [{ $passes, $playing }, { playAudition, endAudition }] = track;
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await playPack(sound('p1'), { queue: sounds('p1', 'p2', 'p3') });
      await flush();
      expect($auditioning.value).toBe('p1');
      expect(playAudition).toHaveBeenLastCalledWith(true);
      // (its notes heard, not played)
      expect(heardOnce()).toBe(true);
      // chosen by a hand: its stay counts
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });
      // (the next asked for at once)
      expect(getPresetMock.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2']);
      expect(preloadSound).toHaveBeenCalledWith(normalizePreset(withClip('p2').data));

      $passes.next();
      expect($playing.value).toBe(false);
      await flush();
      expect($auditioning.value).toBe('p2');
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2', clipId: 'c1', advanced: true });
      expect(playAudition).toHaveBeenLastCalledWith(true);
      // its answer was there already
      expect(getPresetMock.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2', 'p3']);
      expect(endAudition).not.toHaveBeenCalled();

      $passes.next();
      await flush();
      expect($auditioning.value).toBe('p3');
      expect($current.value?.advanced).toBe(true);
      $passes.next();
      await flush();
      // the end of the list: the clip of the track back, the last one the user's (its count from a note played)
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect($auditioning.value).toBeNull();
      expect($playAll.value).toBeNull();
      expect($current.value).toEqual({ id: 'p3', name: 'Preset p3', clipId: 'c1' });
      expect(heardOnce()).toBe(false);
      // (the browser counts what the user did)
      expect(features()).toEqual([]);
      // those PLAY ALL went on to are not of Recent
      expect($recent.value).toEqual(['p1']);
    });

    it.each([
      ['Stop', ({ stopAudition }: { stopAudition: () => void }) => stopAudition()],
      [
        'the browser closed',
        ({ setBrowserOpen }: { setBrowserOpen: (open: boolean) => void }) => setBrowserOpen(false),
      ],
      [
        'PLAY ALL off',
        ({ setPlayAll }: { setPlayAll: (queue: HeardSound[] | null) => void }) => setPlayAll(null),
      ],
    ])("the preset it went on to is the user's once %s ends it", async (_, end) => {
      const {
        model: [{ $current, $recent }, actions],
        track,
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      actions.setBrowserOpen(true);
      await actions.playPack(sound('p1'), { queue: sounds('p1', 'p2', 'p3') });
      await flush();
      track[0].$passes.next();
      await flush();
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2', clipId: 'c1', advanced: true });
      end(actions as never);
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2', clipId: 'c1' });
      expect($recent.value).toEqual(['p1']);
    });

    it("a preset opening as PLAY ALL is stopped is the user's", async () => {
      const {
        model: [{ $current, $recent }, { playPack, stopAudition }],
        track,
      } = setup();
      const next = deferred<Preset>();
      getPresetMock.mockImplementation(async (id) => (id === 'p2' ? next.promise : withClip(id)));
      await playPack(sound('p1'), { queue: sounds('p1', 'p2') });
      await flush();
      track[0].$passes.next();
      stopAudition();
      next.resolve(withClip('p2'));
      await flush();
      expect($current.value).toEqual({ id: 'p2', name: 'Preset p2', clipId: 'c1' });
      expect($recent.value).toEqual(['p2', 'p1']);
    });

    it('plays each row of a preset of several sounds with its clip, the preset opened once', async () => {
      const {
        model: [{ $auditioning, $auditionClip, $current }, { playPack, stopAudition }],
        track,
      } = setup();
      const [{ $passes }, { auditionClip }] = track;
      const start = { id: 'c2', clip: { ...clip.clip, name: 'Start' } };
      const stop = { id: 'c3', clip: { ...clip.clip, name: 'Stop' } };
      getPresetMock.mockImplementation(async (id) => withClip(id));
      const queue = [{ id: 'p1', clip: start }, { id: 'p1', clip: stop }, sound('p2')];
      await playPack(queue[0], { queue });
      await flush();
      // the clip of the row, not the one the preset opens with
      expect(auditionClip).toHaveBeenLastCalledWith(start);
      expect($auditionClip.value).toBe('c2');
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });

      $passes.next();
      await flush();
      expect($auditioning.value).toBe('p1');
      expect($auditionClip.value).toBe('c3');
      expect(auditionClip).toHaveBeenLastCalledWith(stop);
      // its sound as it is: asked for once, the next preset ahead
      expect(getPresetMock.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2']);
      expect($current.value).toEqual({ id: 'p1', name: 'Preset p1', clipId: 'c1' });

      $passes.next();
      await flush();
      expect($auditioning.value).toBe('p2');
      expect($auditionClip.value).toBe('c1');
      expect(auditionClip).toHaveBeenLastCalledWith(clip);
      stopAudition();
      expect($auditioning.value).toBeNull();
      expect($auditionClip.value).toBeNull();
    });

    it('starts from the preset chosen in the list', async () => {
      const {
        model: [{ $auditioning }, { playPack }],
        track,
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await playPack(sound('p3'), { queue: sounds('p1', 'p2', 'p3') });
      await flush();
      expect($auditioning.value).toBe('p3');
      track[0].$passes.next();
      await flush();
      expect($auditioning.value).toBeNull();
      expect(track[1].endAudition).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['Stop', ({ stopAudition }: { stopAudition: () => void }) => stopAudition()],
      [
        'the browser closed',
        ({ setBrowserOpen }: { setBrowserOpen: (open: boolean) => void }) => setBrowserOpen(false),
      ],
      ['a Play of a preset', ({ audition }: { audition: (id: string) => void }) => audition('p9')],
    ])('goes off by %s', async (_, end) => {
      const {
        model: [{ $playAll, $current }, actions],
        track,
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      actions.setBrowserOpen(true);
      await actions.playPack(sound('p1'), { queue: sounds('p1', 'p2') });
      expect($playAll.value).toEqual(sounds('p1', 'p2'));
      end(actions as never);
      expect($playAll.value).toBeNull();
      await flush();
      track[0].$passes.next();
      await flush();
      expect($current.value?.id).not.toBe('p2');
    });

    it('goes off with the Stop of the track and the clip the track ends (REC, a MIDI Clock)', async () => {
      const {
        model: [{ $playAll }, { playPack }],
        track,
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await playPack(sound('p1'), { queue: sounds('p1', 'p2') });
      track[1].stop();
      expect($playAll.value).toBeNull();
      await playPack(sound('p1'), { queue: sounds('p1', 'p2') });
      track[1].endAudition();
      expect($playAll.value).toBeNull();
    });

    type Track = ReturnType<typeof setup>['track'];
    it.each([
      // (its request ahead too)
      ['its request fails', { fails: 'p3', current: 'p2' }, () => undefined],
      [
        'the track can no longer play it (REC)',
        { fails: null, current: 'p3' },
        (track: Track) => track[0].$auditionBlocked.next('rec'),
      ],
    ])(
      "ends as the next sound is not heard after all (%s): the Plays off, the preset it opened the user's",
      async (_, { fails, current }, block) => {
        const {
          model: [{ $auditioning, $browserPlay, $current, $playAll }, { playPack, setBrowserPlay }],
          track,
        } = setup();
        getPresetMock.mockImplementation(async (id) => {
          if (id === fails) throw new Error('Not found');
          return withClip(id);
        });
        setBrowserPlay(true);
        await playPack(sound('p1'), { queue: sounds('p1', 'p2', 'p3') });
        await flush();
        track[0].$passes.next();
        await flush();
        expect($current.value).toEqual({ id: 'p2', name: 'Preset p2', clipId: 'c1', advanced: true });

        block(track);
        track[0].$passes.next();
        await flush();
        expect(track[1].endAudition).toHaveBeenCalledTimes(1);
        expect($auditioning.value).toBeNull();
        expect($playAll.value).toBeNull();
        expect($browserPlay.value).toBe(false);
        expect($current.value).toEqual({ id: current, name: `Preset ${current}`, clipId: 'c1' });
      }
    );

    it('turned on as a preset of the pack loops: the next after its pass; off: the loop plays on', async () => {
      const {
        model: [{ $auditioning, $playAll }, { playPack, setPlayAll }],
        track,
      } = setup();
      const [{ $passes }, { endAudition }] = track;
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await playPack(sound('p1'));
      $passes.next();
      expect($auditioning.value).toBe('p1');
      setPlayAll(sounds('p1', 'p2', 'p3'));
      await flush();
      expect(getPresetMock.mock.calls.map(([id]) => id)).toEqual(['p1', 'p2']);
      $passes.next();
      await flush();
      expect($auditioning.value).toBe('p2');

      setPlayAll(null);
      expect($playAll.value).toBeNull();
      $passes.next();
      expect($auditioning.value).toBe('p2');
      expect(endAudition).not.toHaveBeenCalled();
    });

    it('turned off as a loop plays in it: the loop plays on, a sound effect ends after its pass', async () => {
      const {
        model: [{ $auditioning }, { playPack, setPlayAll, heardOnce }],
        track,
      } = setup();
      const [{ $passes, $playing }, { playAudition, setAuditionOnce, endAudition }] = track;
      getPresetMock.mockImplementation(async (id) => withClip(id));
      await playPack(sound('p1'), { queue: sounds('p1', 'p2') });
      await flush();
      expect(playAudition).toHaveBeenLastCalledWith(true);
      setPlayAll(null);
      expect(setAuditionOnce).toHaveBeenLastCalledWith(false);
      // (a loop the user's: its notes played)
      expect(heardOnce()).toBe(false);
      $passes.next();
      expect($playing.value).toBe(true);
      expect($auditioning.value).toBe('p1');
      // on again: one pass, then the next
      setPlayAll(sounds('p1', 'p2'));
      expect(setAuditionOnce).toHaveBeenLastCalledWith(true);
      expect(heardOnce()).toBe(true);
      $passes.next();
      await flush();
      expect($auditioning.value).toBe('p2');

      await playPack(sound('p3'), { once: true, queue: sounds('p3', 'p4') });
      await flush();
      setPlayAll(null);
      expect(setAuditionOnce).toHaveBeenLastCalledWith(true);
      expect(heardOnce()).toBe(true);
      $passes.next();
      expect($auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(heardOnce()).toBe(false);
    });

    it('the end of a clip heard once, of PLAY ALL: the Play of the browser off (nothing plays)', async () => {
      const {
        model: [{ $auditioning, $browserPlay }, { playPack, setBrowserPlay }],
        track,
      } = setup();
      getPresetMock.mockImplementation(async (id) => withClip(id));
      setBrowserPlay(true);
      await playPack(sound('p1'), { once: true });
      await flush();
      track[0].$passes.next();
      expect($auditioning.value).toBeNull();
      expect($browserPlay.value).toBe(false);

      setBrowserPlay(true);
      await playPack(sound('p1'), { queue: sounds('p1') });
      await flush();
      track[0].$passes.next();
      expect($auditioning.value).toBeNull();
      expect($browserPlay.value).toBe(false);
    });

    it('a clip heard once ends at the end of its pass, a loop plays on', async () => {
      const {
        model: [{ $auditioning }, { audition, playPack, stopAudition, heardOnce }],
        track,
      } = setup();
      const [{ $passes }, { playAudition, endAudition }] = track;
      getPresetMock.mockImplementation(async (id) => withClip(id));
      expect(heardOnce()).toBe(false);
      await audition('p1');
      expect(playAudition).toHaveBeenLastCalledWith(false);
      expect(heardOnce()).toBe(false);
      $passes.next();
      expect($auditioning.value).toBe('p1');
      expect(endAudition).not.toHaveBeenCalled();

      await playPack(sound('p2'), { once: true });
      expect(playAudition).toHaveBeenLastCalledWith(true);
      expect(heardOnce()).toBe(true);
      $passes.next();
      expect($auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(heardOnce()).toBe(false);

      // stopped on its way: nothing heard
      await playPack(sound('p2'), { once: true });
      expect(heardOnce()).toBe(true);
      stopAudition();
      expect(heardOnce()).toBe(false);
    });
  });

  describe('the clip of a preset taken by hand (a click on it in the browser)', () => {
    const clip = { id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [], name: 'Riff' } };

    it('the one heard plays on as the clip of the track: no clip heard from the browser, its Play off', async () => {
      const { features } = recordAnalytics();
      const {
        model: [{ $auditioning, $browserPlay }, { audition, setBrowserPlay, takeClip }],
        track: [{ $playing }, { takeClip: takeTrackClip, endAudition }],
      } = setup();
      getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), clip });
      setBrowserPlay(true);
      await audition('p1');
      expect($playing.value).toBe(true);

      expect(takeClip(clip)).toBe(true);
      expect(takeTrackClip).toHaveBeenCalledWith(clip);
      expect($auditioning.value).toBeNull();
      expect($browserPlay.value).toBe(false);
      expect($playing.value).toBe(true);
      expect(endAudition).not.toHaveBeenCalled();
      expect(features()).toEqual(['preset:audition', 'preset:take_clip']);
    });

    it('taken before its sound plays, it does not start once it does', async () => {
      const pending: (() => void)[] = [];
      const $switching = new BehaviorSubject<boolean>(false);
      const soundSwitch = [
        { $progress: new BehaviorSubject<number | null>(null), $switching },
        {
          switchSound: (apply: () => void) => {
            $switching.next(true);
            pending.push(apply);
          },
        },
      ] as unknown as SoundSwitchModule;
      const {
        model: [{ $auditioning }, { audition, takeClip }],
        track: [, { auditionClip, playAudition }],
      } = setup(soundSwitch);
      getPresetMock.mockResolvedValue({ ...preset('p1', 0.5), clip });
      await audition('p1');
      pending.shift()?.();
      expect(auditionClip).toHaveBeenCalledWith(clip);

      expect(takeClip(clip)).toBe(true);
      $switching.next(false);
      expect(playAudition).not.toHaveBeenCalled();
      expect($auditioning.value).toBeNull();
    });

    it('not now (REC records): nothing changes, no use', () => {
      const { features } = recordAnalytics();
      const {
        model: [{ $browserPlay }, { setBrowserPlay, takeClip }],
        track: [{ $auditionBlocked }],
      } = setup();
      setBrowserPlay(true);
      $auditionBlocked.next('rec');
      expect(takeClip(clip)).toBe(false);
      expect($browserPlay.value).toBe(true);
      expect(features()).toEqual([]);
    });
  });

  describe('the browser', () => {
    it('opens and closes, closing the piano roll as it opens; closed, the clip heard from it is left to the track', async () => {
      const {
        model: [{ $browserOpen, $auditioning }, { setBrowserOpen, toggleBrowser, audition }],
        track: [{ $rollOpen }, { setRollOpen, endAudition, keepAudition }],
      } = setup();
      $rollOpen.next(true);
      toggleBrowser();
      expect($browserOpen.value).toBe(true);
      expect(setRollOpen).toHaveBeenCalledWith(false);
      expect($rollOpen.value).toBe(false);

      getPresetMock.mockResolvedValue({
        ...preset('p1', 0.5),
        clip: { id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [] } },
      });
      await audition('p1');
      expect($auditioning.value).toBe('p1');
      toggleBrowser();
      expect($browserOpen.value).toBe(false);
      expect($auditioning.value).toBeNull();
      expect(keepAudition).toHaveBeenCalledTimes(1);
      expect(endAudition).not.toHaveBeenCalled();

      // closed again: nothing heard, nothing left
      setBrowserOpen(false);
      expect(keepAudition).toHaveBeenCalledTimes(1);

      // the piano roll opened (the clip right of the keys clicked) closes it so
      toggleBrowser();
      await audition('p1');
      expect($auditioning.value).toBe('p1');
      $rollOpen.next(true);
      expect($browserOpen.value).toBe(false);
      expect($auditioning.value).toBeNull();
      expect(keepAudition).toHaveBeenCalledTimes(2);
      expect(endAudition).not.toHaveBeenCalled();
    });

    it('turns its Play off as it closes', () => {
      const {
        model: [{ $browserPlay }, { setBrowserOpen, setBrowserPlay }],
      } = setup();
      setBrowserOpen(true);
      setBrowserPlay(true);
      setBrowserOpen(false);
      expect($browserPlay.value).toBe(false);
    });

    it('closes as the piano roll opens (its preview, Automate in clip)', () => {
      const {
        model: [{ $browserOpen }, { setBrowserOpen }],
        track: [{ $rollOpen }],
      } = setup();
      setBrowserOpen(true);
      $rollOpen.next(true);
      expect($browserOpen.value).toBe(false);
    });
  });
});
