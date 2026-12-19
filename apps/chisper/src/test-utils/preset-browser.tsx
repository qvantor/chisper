import React from 'react';
import { act, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  EMPTY_PRESET_INFO,
  OwnPresetItem,
  PackListItem,
  Preset,
  PresetClip,
  PresetCounts,
  presetDataSchema,
  PresetListItem,
} from '@chisper/preset-schema';
import type { AccountModule } from '../app/account/modules/account';
import type { TrackModule } from '../app/synth/track/modules/track';
import type { SoundSwitchModule } from '../app/synth/common/modules/sound-switch';
import {
  getPreset,
  getPresetCounts,
  getPresetsByIds,
  getTopPresets,
  listPresets,
  queryPreset,
} from '../app/presets/services';
import { fakeTrack } from './models';
import { fakePreset, listItem } from './presets-fixtures';
import { renderWithPresets } from './presets-wrapper';

// what the specs of the browser of the presets share: its presets and their counts, a clip, the services the spec
// mocks (jest.mock of '…/presets/services' in the spec: getPreset, getPresetCounts, getPresetsByIds, getTopPresets,
// listPresets, queryPreset) answering them, the browser rendered open

export const top = [
  listItem('t1', 'Top one', { uniqueUsers: 12 }),
  listItem('t2', 'Top two', {
    factory: true,
    category: 'pad',
    subcategory: 'warm',
    tags: ['warm', 'dark'],
    description: 'A warm pad for chords',
    features: ['clip', 'ai', 'tempo-sync', 'mono', 'glide'],
  }),
  listItem('t3', 'Top three', { features: ['clip'] }),
];

export const counts: PresetCounts = {
  total: 40,
  categories: {
    fx: { count: 30, subcategories: { game: 20, magic: 10 } },
    pad: { count: 5, subcategories: {} },
  },
};

export const CLIP = {
  id: 'c1',
  clip: { bpm: 100, length: 2 * 3840, notes: [[0, 480, 60, 100]] },
} as Preset['clip'];

// a preset as the server gives it named: by its row of `top`, as the list names it
const namedPreset = async (id: string): Promise<Preset> => ({
  ...(await fakePreset(id)),
  name: top.find((item) => item.id === id)?.name ?? `Preset ${id}`,
});

// a preset with its clip
export const withClip = async (id: string): Promise<Preset> => ({ ...(await namedPreset(id)), clip: CLIP });

// a preset as the server gives it: the name and the info of its row of `top`, its clip where the row has one
export const openedPreset = async (id: string): Promise<Preset> => {
  const row = top.find((item) => item.id === id);
  const { category, subcategory, description, tags } = row ?? EMPTY_PRESET_INFO;
  return {
    ...(await namedPreset(id)),
    info: { category, subcategory, description, tags },
    clip: row?.features.includes('clip') ? CLIP : null,
  };
};

// a preset as the server gives it (`openedPreset`) with macros: MACRO 1 at 25 % on the cutoff, MACRO 3 'Bright' at 50 % on
// the wave; its clip (where it has one) with a line of MACRO 1
export const withMacros = async (id: string): Promise<Preset> => {
  const preset = await openedPreset(id);
  const clip = preset.clip as PresetClip | null;
  return {
    ...preset,
    data: presetDataSchema.parse({
      mod: { 'macro1:filter.cutoff': 0.5, 'macro3:osc1.wave': 0.25 },
      mac: { m1: 0.25, m3: 0.5, n3: 'Bright' },
    }),
    clip: clip && {
      ...clip,
      clip: {
        ...clip.clip,
        auto: {
          macro1: {
            points: [
              [0, 0],
              [3840, 1000],
            ],
          },
        },
      },
    },
  };
};

// the presets of the list of every preset, the popular ones of the start the same (the first opened on start)
export const listing = (items: PresetListItem[], total?: number) => {
  jest.mocked(getTopPresets).mockResolvedValue(items);
  jest
    .mocked(listPresets)
    .mockResolvedValue({ items, nextCursor: null, ...(total !== undefined && { total }) });
};

// the answers of the services by default: the presets above, a list of this browser by its ids, the counts
export const answerPresets = () => {
  listing(top);
  jest.mocked(getPresetsByIds).mockImplementation(async (ids) => ids.map((id) => listItem(id, `Own ${id}`)));
  jest.mocked(getPresetCounts).mockResolvedValue(counts);
  jest.mocked(getPreset).mockImplementation(namedPreset);
  jest.mocked(queryPreset).mockImplementation(namedPreset);
  // the preset opened on start is random: the first one
  jest.spyOn(Math, 'random').mockReturnValue(0);
};

// a row by its name and a key of it by its name
export const rowOf = async (name: string) =>
  (await screen.findByText(name, { selector: '[data-preset] *' })).closest('[data-preset]') as HTMLElement;
export const rowKey = async (name: string, key: string | RegExp) =>
  within(await rowOf(name)).getByRole('button', { name: key });

// the tab of a list in the header (All presets: every preset)
export const listKey = (name: 'All presets' | 'Favorites' | 'Recent' | 'Mine') =>
  screen.getByRole('radio', { name });

// the card of the selected preset
export const card = () => within(screen.getByRole('region', { name: 'Preset card' }));

// an own preset of an account (Mine): its row, who sees it, when it was saved
export const ownItem = (
  id: string,
  name: string,
  { private: isPrivate = false, ...item }: Partial<OwnPresetItem> = {}
): OwnPresetItem => ({
  ...listItem(id, name, item),
  private: isPrivate,
  savedAt: '2026-12-01T10:00:00.000Z',
});

// the browser (`ui`: the one of a layout) rendered and opened, on fake timers (debounces: waitFor/findBy advance them);
// `account` of an account signed in or a guest where accounts are (fakeAccount of the models; none: no accounts)
export const renderBrowser = (
  ui: React.ReactElement,
  {
    track = fakeTrack(),
    soundSwitch,
    packs,
    account,
  }: {
    track?: TrackModule;
    soundSwitch?: SoundSwitchModule;
    packs?: PackListItem[] | null;
    account?: AccountModule;
  } = {}
) => {
  const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
  const result = renderWithPresets(ui, { track, soundSwitch, packs, account });
  act(() => result.presets[1].setBrowserOpen(true));
  return { ...result, user, track };
};
