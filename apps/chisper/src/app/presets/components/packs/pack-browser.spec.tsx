import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { CLIP_BAR, Pack, PackListItem, PackPreset, Preset, PresetClip } from '@chisper/preset-schema';
import { sizedElements } from '@chisper/ui-kit/test-utils';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { fakeTrack } from '../../../../test-utils/models';
import { answerPresets, CLIP, renderBrowser } from '../../../../test-utils/preset-browser';
import { renderWithPresets } from '../../../../test-utils/presets-wrapper';
import { fakePreset, listItem } from '../../../../test-utils/presets-fixtures';
import { getPack, getPacks, getPreset, listPresets } from '../../services';
import { PhonePresetBrowser, PresetBrowser } from '../preset-browser';

jest.mock('../../services', () => ({
  ...jest.requireActual('../../services'),
  getPack: jest.fn(),
  getPacks: jest.fn(),
  getPreset: jest.fn(),
  getPresetCounts: jest.fn(),
  getPresetsByIds: jest.fn(),
  getTopPresets: jest.fn(),
  listPresets: jest.fn(),
  queryPreset: jest.fn(),
  reportPreset: jest.fn(),
  sharePreset: jest.fn(),
  updatePresetInfo: jest.fn(),
}));

const getPackMock = jest.mocked(getPack);
const getPresetMock = jest.mocked(getPreset);

const item = (slug: string, name: string, patch: Partial<PackListItem> = {}): PackListItem => ({
  slug,
  name,
  kind: 'sfx',
  genre: 'fx',
  subgenre: 'game',
  description: `The sounds of ${name}`,
  cover: { image: `${slug}.webp` },
  featured: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  count: 3,
  presetCount: 3,
  bpm: null,
  roles: [],
  names: [],
  ...patch,
});

// two sets of sound effects and a pack of loops, in the order of the server (Popular)
const PACKS = [
  item('retro', '8-Bit Retro Game Sounds', {
    names: ['8-Bit Coin', '8-Bit Jump', 'Engine Loop'],
    createdAt: '2026-11-08T00:00:00.000Z',
  }),
  item('ships', 'Spaceship & UFO SFX', {
    subgenre: 'sci-fi',
    names: ['Engine Start', 'Engine Loop', 'Engine Stop', 'UFO Hover'],
    count: 4,
    presetCount: 2,
  }),
  item('deep', 'Deep House Loops', {
    kind: 'loops',
    genre: 'house',
    subgenre: 'deep-house',
    cover: { color: '#1abc9c', lines: ['DEEP', 'HOUSE'] },
    bpm: [118, 123],
    roles: ['pad', 'chords'],
    names: ['Deep Chord Memory'],
    count: 2,
    presetCount: 2,
    createdAt: '2026-12-01T00:00:00.000Z',
  }),
];

// a clip of a row: its bars at its tempo
const clipOf = (id: string, bars: number, bpm: number): PresetClip => ({
  id,
  clip: { bpm, length: bars * CLIP_BAR, notes: [[0, 480, 60, 100]] },
});

// a sound of a pack of sound effects
const sfx = (id: string, name: string, patch: Partial<PackPreset>): PackPreset => ({
  id,
  name,
  title: null,
  role: null,
  section: null,
  loop: false,
  clip: clipOf(`${id}c`, 1, 60),
  duration: 3,
  macros: [],
  preview: null,
  ...patch,
});

const RETRO: Pack = {
  ...PACKS[0],
  descriptions: { es: '', de: '' },
  presets: [
    {
      id: 'r1',
      name: '8-Bit Coin',
      role: null,
      section: 'Coins and pickups',
      loop: false,
      title: null,
      clip: clipOf('r1c', 1, 120),
      duration: 0.477,
      macros: [],
      preview: null,
    },
    {
      id: 'r2',
      name: '8-Bit Jump',
      role: null,
      section: 'Jumps',
      loop: false,
      title: null,
      clip: clipOf('r2c', 1, 120),
      duration: 2.29,
      macros: [],
      preview: null,
    },
    {
      id: 'r3',
      name: 'Engine Loop',
      role: null,
      section: 'Jumps',
      loop: true,
      title: null,
      clip: clipOf('r3c', 2, 120),
      duration: 4,
      macros: [],
      preview: null,
    },
  ],
};

const DEEP: Pack = {
  ...PACKS[2],
  descriptions: { es: '', de: '' },
  presets: [
    {
      id: 'd1',
      name: 'Deep Chord Memory',
      role: 'chords',
      section: null,
      loop: false,
      title: null,
      clip: clipOf('d1c', 4, 122),
      duration: null,
      macros: [],
      preview: null,
    },
    {
      id: 'd2',
      name: 'Velvet Vowel Pump',
      role: 'pad',
      section: null,
      loop: false,
      title: null,
      clip: clipOf('d2c', 8, 123),
      duration: null,
      macros: [],
      preview: null,
    },
  ],
};

// a preset of three sounds: an engine's start, loop and stop, each a clip of its own
const SHIPS: Pack = {
  ...PACKS[1],
  descriptions: { es: '', de: '' },
  presets: [
    sfx('s1', 'Spaceship Engine', { title: 'Engine Start', clip: clipOf('start', 1, 60) }),
    sfx('s1', 'Spaceship Engine', { title: 'Engine Loop', clip: clipOf('loop', 2, 60), loop: true }),
    sfx('s1', 'Spaceship Engine', { title: 'Engine Stop', clip: clipOf('stop', 1, 60) }),
    sfx('s2', 'UFO Hover', {}),
  ],
};

const PACK_LIST = [RETRO, SHIPS, DEEP];

const packOf = async (slug: string) => {
  const pack = PACK_LIST.find((one) => one.slug === slug);
  if (!pack) throw new Error('Pack not found');
  return pack;
};

// a preset of a pack as the server gives it: its name, its clip, its pack
const packPreset = async (id: string): Promise<Preset> => {
  const pack = PACK_LIST.find((one) => one.presets.some((preset) => preset.id === id));
  const name = pack?.presets.find((preset) => preset.id === id)?.name ?? `Preset ${id}`;
  return {
    ...(await fakePreset(id)),
    name,
    clip: CLIP,
    pack: pack ? { slug: pack.slug, name: pack.name } : null,
  };
};

const setup = ({ track = fakeTrack(), packs = PACKS } = {}) =>
  renderBrowser(<PresetBrowser bottom={101} />, { track, packs });

// the tab of the packs open
const openPacks = async () => {
  const result = setup();
  await result.user.click(screen.getByRole('radio', { name: 'Packs' }));
  return result;
};

const cover = (name: RegExp) => screen.getByRole('button', { name });
const card = () => within(screen.getByRole('region', { name: 'Pack card' }));
// the presets of the card of the pack and a row of them
const presetsOfPack = async () => within(await screen.findByRole('group', { name: 'Presets of the pack' }));
const row = async (name: string) =>
  (await (await presetsOfPack()).findByText(name)).closest('[data-preset]') as HTMLElement;
// the rows of the card, in their order
const rowsOfPack = () =>
  Array.from(
    screen.getByRole('group', { name: 'Presets of the pack' }).querySelectorAll<HTMLElement>('[data-preset]')
  );
const selectedRows = () => rowsOfPack().map((one) => one.getAttribute('aria-current'));
const playAllKey = () => card().getByRole('button', { name: 'PLAY ALL' });
// the actions of the presets model
type Actions = ReturnType<typeof setup>['presets'][1];

beforeEach(() => {
  jest.useFakeTimers();
  answerPresets();
  getPackMock.mockImplementation(packOf);
  getPresetMock.mockImplementation(packPreset);
});
afterEach(() => {
  jest.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('the packs of the browser', () => {
  it('no packs: no tab of them, PRESETS alone', async () => {
    setup({ packs: [] });
    expect(await screen.findByText('Top one', { selector: '[data-preset] *' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Browse' })).not.toBeInTheDocument();
    expect(screen.getByText('PRESETS')).toBeInTheDocument();
  });

  it('PRESETS and PACKS in the header with how many each has; the packs: what they have instead of the lists', async () => {
    const { user } = setup();
    const browse = within(screen.getByRole('radiogroup', { name: 'Browse' }));
    await waitFor(() =>
      expect(browse.getByRole('radio', { name: 'Presets' })).toHaveTextContent('PRESETS40')
    );
    expect(browse.getByRole('radio', { name: 'Packs' })).toHaveTextContent('PACKS3');
    expect(browse.getByRole('radio', { name: 'Presets' })).toHaveAttribute('aria-checked', 'true');

    await user.click(browse.getByRole('radio', { name: 'Packs' }));
    expect(screen.queryByRole('radiogroup', { name: 'Lists' })).not.toBeInTheDocument();
    expect(screen.getByText('3 packs · 7 presets with clips')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('3 packs');
    // (the lists of the presets as they were)
    await user.click(browse.getByRole('radio', { name: 'Presets' }));
    expect(screen.getByRole('radiogroup', { name: 'Lists' })).toBeInTheDocument();
  });

  it('the genres with packs and how many each has, the subgenres with packs of the one chosen', async () => {
    const { user } = await openPacks();
    const genres = within(screen.getByRole('group', { name: 'Genres' }));
    expect(genres.getAllByRole('button').map((key) => key.textContent)).toEqual([
      'All packs 3',
      'House 1',
      'FX 2',
    ]);
    // (the covers in their groups, of every genre)
    expect(screen.getByRole('region', { name: 'House' })).toHaveTextContent('1 pack');
    expect(screen.getByRole('region', { name: 'FX' })).toHaveTextContent('2 packs');

    await user.click(genres.getByRole('button', { name: 'FX 2' }));
    const subgenres = within(screen.getByRole('group', { name: 'Subgenres' }));
    expect(subgenres.getAllByRole('button').map((key) => key.textContent)).toEqual([
      'Game & Arcade 1',
      'Sci-Fi & Tech 1',
    ]);
    expect(screen.queryByRole('region', { name: 'House' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'FX' })).toBeInTheDocument();

    await user.click(subgenres.getByRole('button', { name: 'Sci-Fi & Tech 1' }));
    expect(screen.getByRole('region', { name: 'FX › Sci-Fi & Tech' })).toBeInTheDocument();
    expect(cover(/^Spaceship/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^8-Bit/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/^1 pack$/);
  });

  it('filters by the tempos and the roles some pack has, searches the names of the packs and of their presets', async () => {
    const { user } = await openPacks();
    const tempo = within(screen.getByRole('group', { name: 'Tempo' }));
    expect(tempo.getAllByRole('button').map((key) => key.textContent)).toEqual(['100–120', '120–130']);
    const contains = within(screen.getByRole('group', { name: 'Contains' }));
    expect(contains.getAllByRole('button').map((key) => key.textContent)).toEqual(['Pad', 'Chords']);

    await user.click(tempo.getByRole('button', { name: '120–130' }));
    expect(screen.getByRole('status')).toHaveTextContent(/^1 pack$/);
    expect(cover(/^Deep House/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.getByRole('status')).toHaveTextContent('3 packs');

    await user.click(contains.getByRole('button', { name: 'Chords' }));
    expect(screen.getByRole('status')).toHaveTextContent(/^1 pack$/);
    await user.click(contains.getByRole('button', { name: 'Chords' }));

    await user.type(screen.getByPlaceholderText('Search packs and their sounds'), 'engine');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 packs'));
    expect(cover(/^8-Bit/)).toBeInTheDocument();
    expect(cover(/^Spaceship/)).toBeInTheDocument();
  });

  it('no tempo or role of any pack: no group of them (the sets of sound effects)', async () => {
    const { user } = setup({ packs: PACKS.slice(0, 2) });
    await user.click(screen.getByRole('radio', { name: 'Packs' }));
    expect(screen.queryByRole('group', { name: 'Tempo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Contains' })).not.toBeInTheDocument();
  });

  it('sorts by Popular (the order of the server), New, A–Z', async () => {
    const { user } = await openPacks();
    await user.click(
      within(screen.getByRole('group', { name: 'Genres' })).getByRole('button', { name: 'FX 2' })
    );
    const names = () =>
      screen.getAllByRole('button', { name: /(sounds|loops)$/ }).map((key) => key.dataset['pack']);
    expect(names()).toEqual(['retro', 'ships']);
    await user.click(screen.getByText('NEW'));
    expect(names()).toEqual(['retro', 'ships']);
    await user.click(screen.getByText('A–Z'));
    expect(names()).toEqual(['retro', 'ships']);
    await user.click(
      within(screen.getByRole('group', { name: 'Genres' })).getByRole('button', { name: 'All packs 3' })
    );
    await user.click(screen.getByText('NEW'));
    // (each group in its order)
    expect(names()).toEqual(['deep', 'retro', 'ships']);
  });

  it('a cover opens its pack and plays all of it from its first preset (PLAY ALL on); clicked again it stops', async () => {
    const { user, presets, track } = await openPacks();
    const { features } = recordAnalytics();
    await user.click(cover(/^8-Bit Retro/));

    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    expect(cover(/^8-Bit Retro/)).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(track[1].playAudition).toHaveBeenCalledWith(true));
    expect(presets[0].$current.value?.id).toBe('r1');
    // ◀ ▶ of the header walk the pack
    expect(presets[0].$list.value.map(({ id }) => id)).toEqual(['r1', 'r2', 'r3']);
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'true');
    expect(presets[0].$playAll.value).toEqual(RETRO.presets);
    expect(features()).toEqual(['pack:open', 'pack:play_all']);
    expect(card().getByRole('status')).toHaveTextContent('Playing 1 of 3');

    await user.click(cover(/^8-Bit Retro/));
    expect(presets[0].$auditioning.value).toBeNull();
    expect(track[1].endAudition).toHaveBeenCalledTimes(1);
    // (PLAY ALL stays on)
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'true');

    // again: all of it from its selected preset, PLAY ALL counted once
    await user.click(await row('8-Bit Jump'));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r2'));
    await user.click(within(await row('8-Bit Jump')).getByRole('button', { name: 'Stop its clip' }));
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r2'));
    expect(presets[0].$playAll.value).toEqual(RETRO.presets);
    // (the row clicked: a Play of a row)
    expect(features()).toEqual(['pack:open', 'pack:play_all', 'pack:play']);
  });

  it.each([
    ['heard from the presets', (actions: Actions) => actions.audition('r2')],
    ['selected', (actions: Actions) => actions.loadById('r2')],
  ])(
    'a cover of a pack not chosen plays all of it from its first sound, one of its presets %s',
    async (_, before) => {
      const { user, presets } = await openPacks();
      await act(async () => {
        await before(presets[1]);
      });
      expect(presets[0].$current.value?.id).toBe('r2');
      await user.click(cover(/^8-Bit Retro/));

      await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
      expect(presets[0].$playAll.value).toEqual(RETRO.presets);
      expect(card().getByRole('status')).toHaveTextContent('Playing 1 of 3');
    }
  );

  it('a cover turned PLAY ALL off back on; under REC it opens the first preset of its pack, nothing heard', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    await user.click(playAllKey());
    expect(presets[0].$playAll.value).toBeNull();
    await user.click(cover(/^8-Bit Retro/));
    expect(presets[0].$auditioning.value).toBeNull();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$playAll.value).toEqual(RETRO.presets));
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'true');
    await user.click(cover(/^8-Bit Retro/));
    await user.click(playAllKey());

    act(() => track[0].$auditionBlocked.next('rec'));
    await user.click(cover(/^Deep House/));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('d1'));
    expect(presets[0].$auditioning.value).toBeNull();
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'false');
  });

  it('the card of a set of sound effects: its genre, its name, its sections, the lengths, LOOP on a sound that loops', async () => {
    const { user } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
    expect(card().getByText('FX › Game & Arcade')).toBeInTheDocument();
    expect(card().getByText('3 sounds, each a preset with its clip')).toBeInTheDocument();
    expect(card().getByText('The sounds of 8-Bit Retro Game Sounds')).toBeInTheDocument();
    expect(
      (await presetsOfPack()).getAllByRole('heading', { level: 4 }).map((head) => head.textContent)
    ).toEqual(['Coins and pickups', 'Jumps']);
    expect(within(await row('8-Bit Coin')).getByText('477 ms')).toBeInTheDocument();
    expect(within(await row('8-Bit Jump')).getByText('2.3 s')).toBeInTheDocument();
    expect(within(await row('8-Bit Jump')).queryByText('LOOP')).not.toBeInTheDocument();
    expect(within(await row('Engine Loop')).getByText('LOOP')).toBeInTheDocument();
    expect(within(await row('Engine Loop')).getByText('4.0 s')).toBeInTheDocument();
    // the macros of the preset open
    expect(card().getByRole('region', { name: 'Macros' })).toHaveTextContent('8-Bit Coin');
  });

  it('the card of a pack of loops: its tempo and its roles, the role and the bars of each; its cover plays each once', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^Deep House/));
    expect(await card().findByText('118–123 BPM')).toBeInTheDocument();
    expect(within(await row('Velvet Vowel Pump')).getByText('Pad')).toBeInTheDocument();
    expect(card().getAllByText('Pad')).toHaveLength(2);
    expect(card().getByText('2 loops, each a preset with its clip')).toBeInTheDocument();
    expect(within(await row('Velvet Vowel Pump')).getByText('8 bars · 123')).toBeInTheDocument();
    expect(within(await row('Deep Chord Memory')).getByText('Chords')).toBeInTheDocument();
    // (PLAY ALL: the loop once, then the next)
    await waitFor(() => expect(track[1].playAudition).toHaveBeenCalledWith(true));
    act(() => track[0].$passes.next());
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('d2'));
  });

  it('a row opens its preset and plays its clip as the Play of a row of the presets; the clip of the track back at Stop', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    await user.click(playAllKey());

    await user.click(await row('8-Bit Jump'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('r2'));
    expect(presets[0].$auditioning.value).toBe('r2');
    // (the clip of its row)
    expect(track[1].auditionClip).toHaveBeenLastCalledWith(RETRO.presets[1].clip);
    expect(await row('8-Bit Jump')).toHaveAttribute('aria-current', 'true');
    // (heard once: the clip of the track back after its pass)
    act(() => track[0].$passes.next());
    expect(presets[0].$auditioning.value).toBeNull();
    expect(track[1].endAudition).toHaveBeenCalledTimes(1);

    await user.click(within(await row('Engine Loop')).getByRole('button', { name: 'Play Engine Loop' }));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r3'));
    await user.click(within(await row('Engine Loop')).getByRole('button', { name: 'Stop its clip' }));
    expect(presets[0].$auditioning.value).toBeNull();
    expect(track[1].endAudition).toHaveBeenCalledTimes(2);
  });

  it('a Play of a row is a use of the pack, its Stop none', async () => {
    const { user, presets } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    const { features } = recordAnalytics();

    await user.click(within(await row('8-Bit Coin')).getByRole('button', { name: 'Stop its clip' }));
    expect(presets[0].$auditioning.value).toBeNull();
    expect(features()).toEqual([]);

    await user.click(within(await row('8-Bit Jump')).getByRole('button', { name: 'Play 8-Bit Jump' }));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r2'));
    expect(features()).toEqual(['pack:play']);
  });

  it('a sound effect heard to its end: Space plays it again, an arrow opens the next without a sound', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    await user.click(playAllKey());
    act(() => track[0].$passes.next());
    expect(presets[0].$auditioning.value).toBeNull();
    expect(card().getByRole('button', { name: 'Play' })).toBeInTheDocument();
    await user.keyboard(' ');
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    act(() => track[0].$passes.next());
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('r2'));
    expect(presets[0].$auditioning.value).toBeNull();
  });

  it('PLAY ALL: each preset after the one before at the end of its pass, then the end; turned on by the user alone', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    // (off, then on by its key)
    await user.click(playAllKey());
    const { features } = recordAnalytics();
    await user.click(playAllKey());
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'true');
    expect(features()).toEqual(['pack:play_all']);

    act(() => track[0].$passes.next());
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('r2'));
    // (opened by PLAY ALL: no stay of it is counted)
    expect(presets[0].$current.value?.advanced).toBe(true);
    expect(card().getByRole('status')).toHaveTextContent('Playing 2 of 3');
    act(() => track[0].$passes.next());
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r3'));
    act(() => track[0].$passes.next());
    expect(presets[0].$auditioning.value).toBeNull();
    expect(features()).toEqual(['pack:play_all']);
    // the mode stays on: a row plays the pack from it
    await user.click(await row('8-Bit Jump'));
    await waitFor(() => expect(presets[0].$playAll.value).toEqual(RETRO.presets));
  });

  it('PLAY ALL ends as the window closes, with Stop; turned on as one of the pack plays it goes on from it', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    await user.click(playAllKey());
    expect(presets[0].$playAll.value).toBeNull();
    expect(presets[0].$auditioning.value).toBe('r1');
    await user.click(playAllKey());
    expect(presets[0].$playAll.value).toEqual(RETRO.presets);
    await user.click(card().getByRole('button', { name: 'Stop' }));
    expect(presets[0].$playAll.value).toBeNull();
    expect(presets[0].$auditioning.value).toBeNull();

    await user.click(card().getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(presets[0].$playAll.value).not.toBeNull());
    act(() => presets[1].setBrowserOpen(false));
    expect(presets[0].$playAll.value).toBeNull();
    expect(track[1].keepAudition).toHaveBeenCalled();
  });

  it('PLAY ALL turned off as a loop of the pack plays: it plays on', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^Deep House/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('d1'));
    await user.click(playAllKey());
    expect(track[1].setAuditionOnce).toHaveBeenLastCalledWith(false);
    await user.click(playAllKey());
    expect(track[1].setAuditionOnce).toHaveBeenLastCalledWith(true);
    await user.click(playAllKey());
    expect(presets[0].$playAll.value).toBeNull();
    expect(track[1].setAuditionOnce).toHaveBeenLastCalledWith(false);
    act(() => track[0].$passes.next());
    expect(presets[0].$auditioning.value).toBe('d1');
  });

  it('a preset of several sounds: a row each by its name and with its clip, the preset opened once', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^Spaceship/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('s1'));
    expect(rowsOfPack().map((one) => one.dataset['preset'])).toEqual(['s1', 's1', 's1', 's2']);
    expect(rowsOfPack()[1]).toHaveTextContent('Engine Loop');
    expect(rowsOfPack()[3]).toHaveTextContent('UFO Hover');
    await waitFor(() => expect(track[1].auditionClip).toHaveBeenLastCalledWith(SHIPS.presets[0].clip));
    expect(selectedRows()).toEqual(['true', 'false', 'false', 'false']);
    // ◀ ▶ of the header walk its presets, each once
    expect(presets[0].$list.value.map(({ id }) => id)).toEqual(['s1', 's2']);

    await user.click(await row('Engine Stop'));
    await waitFor(() => expect(track[1].auditionClip).toHaveBeenLastCalledWith(SHIPS.presets[2].clip));
    expect(presets[0].$auditioning.value).toBe('s1');
    expect(card().getByRole('status')).toHaveTextContent('Playing 3 of 4');
    expect(selectedRows()).toEqual(['false', 'false', 'true', 'false']);
    // its sound as it is
    expect(getPresetMock.mock.calls.filter(([id]) => id === 's1')).toHaveLength(1);

    // the row played stays selected
    await user.click(within(await row('Engine Stop')).getByRole('button', { name: 'Stop its clip' }));
    expect(presets[0].$auditioning.value).toBeNull();
    expect(selectedRows()).toEqual(['false', 'false', 'true', 'false']);
    expect(card().getByRole('status')).toHaveTextContent(/^3 of 4$/);
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('s2'));
    await user.keyboard('{ArrowUp}');
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('s1'));
    await waitFor(() => expect(selectedRows()).toEqual(['false', 'false', 'true', 'false']));
    // a row of the preset open: chosen alone
    await user.keyboard('{ArrowUp}');
    expect(selectedRows()).toEqual(['false', 'true', 'false', 'false']);
    expect(presets[0].$current.value?.id).toBe('s1');
    expect(presets[0].$auditioning.value).toBeNull();
  });

  it('PLAY ALL goes through the sounds of a preset of several, the preset not opened again', async () => {
    const { user, presets, track } = await openPacks();
    await user.click(cover(/^Spaceship/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('s1'));
    expect(playAllKey()).toHaveAttribute('aria-pressed', 'true');

    act(() => track[0].$passes.next());
    await waitFor(() => expect(track[1].auditionClip).toHaveBeenLastCalledWith(SHIPS.presets[1].clip));
    expect(card().getByRole('status')).toHaveTextContent('Playing 2 of 4');
    expect(selectedRows()).toEqual(['false', 'true', 'false', 'false']);
    // (opened by a hand: its stay counts)
    expect(presets[0].$current.value?.advanced).toBeUndefined();
    act(() => track[0].$passes.next());
    await waitFor(() => expect(track[1].auditionClip).toHaveBeenLastCalledWith(SHIPS.presets[2].clip));
    act(() => track[0].$passes.next());
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('s2'));
    expect(presets[0].$current.value?.advanced).toBe(true);
    expect(card().getByRole('status')).toHaveTextContent('Playing 4 of 4');
    expect(getPresetMock.mock.calls.filter(([id]) => id === 's1')).toHaveLength(1);
  });

  it('the keys: the arrows step the pack, Space plays or stops, Escape closes', async () => {
    const { user, presets } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r2'));
    await user.keyboard(' ');
    expect(presets[0].$auditioning.value).toBeNull();
    await user.keyboard('{ArrowDown}');
    // (nothing plays: it opens)
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('r3'));
    expect(presets[0].$auditioning.value).toBeNull();
    await user.keyboard(' ');
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r3'));
    await user.keyboard('{Escape}');
    expect(presets[0].$browserOpen.value).toBe(false);
  });

  it('a link of a pack opens the window on it, no use counted; the url has the pack shown while it is', async () => {
    window.history.replaceState(null, '', '/?pack=retro');
    const { features } = recordAnalytics();
    const { presets } = renderWithPresets(<PresetBrowser bottom={101} />, { packs: PACKS });
    expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
    expect(presets[0].$browserOpen.value).toBe(true);
    expect(screen.getByRole('radio', { name: 'Packs' })).toHaveAttribute('aria-checked', 'true');
    expect(window.location.search).toBe('?pack=retro');
    // nothing plays by itself
    expect(presets[0].$auditioning.value).toBeNull();
    expect(features()).toEqual([]);

    act(() => presets[1].setBrowserOpen(false));
    expect(window.location.search).toBe('');
    act(() => presets[1].setBrowserOpen(true));
    expect(window.location.search).toBe('?pack=retro');
    fireEvent.click(screen.getByRole('radio', { name: 'Presets' }));
    expect(window.location.search).toBe('');
  });

  it('a link of a pack in a narrow window opens its card, not the covers', async () => {
    const size = sizedElements(800, 600);
    try {
      window.history.replaceState(null, '', '/?pack=retro');
      renderWithPresets(<PresetBrowser bottom={101} />, { packs: PACKS });
      expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Back to the packs' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Deep House/ })).toBeNull();
    } finally {
      size.restore();
    }
  });

  it('a link of a pack before there are packs: the presets', async () => {
    window.history.replaceState(null, '', '/?pack=retro');
    renderWithPresets(<PresetBrowser bottom={101} />);
    expect(await screen.findByText('Top one', { selector: '[data-preset] *' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Pack card' })).not.toBeInTheDocument();
  });

  it('a link of no pack (`?pack=`): the presets, no pack asked for', async () => {
    window.history.replaceState(null, '', '/?pack=');
    const { presets } = renderWithPresets(<PresetBrowser bottom={101} />, { packs: PACKS });
    expect(presets[0].$browserOpen.value).toBe(false);
    act(() => presets[1].setBrowserOpen(true));
    expect(await screen.findByText('Top one', { selector: '[data-preset] *' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Presets' })).toHaveAttribute('aria-checked', 'true');
    expect(getPackMock).not.toHaveBeenCalled();
  });

  it('a link of a pack whose list fails: its screen with Retry, reported; the packs once it loads', async () => {
    window.history.replaceState(null, '', '/?pack=retro');
    const { fingerprints } = recordAnalytics();
    jest.mocked(getPacks).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderWithPresets(<PresetBrowser bottom={101} />, { packs: null });
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent("Couldn't load the packs");
    expect(screen.getByRole('radio', { name: 'Packs' })).toHaveAttribute('aria-checked', 'true');
    expect(window.location.search).toBe('?pack=retro');
    expect(fingerprints()).toContain('load:pack_list:TypeError');

    jest.mocked(getPacks).mockResolvedValue(PACKS);
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /^8-Bit Retro/ })).toBeInTheDocument();
  });

  it('the card of a preset of a pack leads into it', async () => {
    jest.mocked(listPresets).mockResolvedValue({
      items: [listItem('r2', '8-Bit Jump', { pack: { slug: 'retro', name: RETRO.name } })],
      nextCursor: null,
    });
    const { user } = setup();
    const { features } = recordAnalytics();
    await user.click(await screen.findByText('8-Bit Jump', { selector: '[data-preset] *' }));
    const presetCard = within(screen.getByRole('region', { name: 'Preset card' }));
    await user.click(await presetCard.findByRole('button', { name: `Pack: ${RETRO.name}` }));
    expect(await card().findByRole('heading', { name: RETRO.name })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Packs' })).toHaveAttribute('aria-checked', 'true');
    expect(await row('8-Bit Jump')).toHaveAttribute('aria-current', 'true');
    expect(features()).toEqual(['preset:open', 'pack:open']);
  });

  it('a cover of a picture that loads from neither the bucket nor the site is drawn; a pack of loops drawn', async () => {
    await openPacks();
    const art = cover(/^8-Bit Retro/).querySelector('img') as HTMLImageElement;
    expect(art.src).toBe('https://packs.chisper.qvantor.org/retro.webp');
    fireEvent.error(art);
    const proxied = cover(/^8-Bit Retro/).querySelector('img') as HTMLImageElement;
    expect(proxied.getAttribute('src')).toBe('/files/packs/retro.webp');
    fireEvent.error(proxied);
    const drawn = within(cover(/^8-Bit Retro/)).getByTestId('drawn-cover');
    expect(drawn).toHaveTextContent('3 sounds');
    expect(drawn).toHaveTextContent('8-Bit Retro Game Sounds');
    expect(within(cover(/^Deep House/)).getByTestId('drawn-cover')).toHaveTextContent(
      '2 loops · 118–123 BPM'
    );
  });

  it('a long description: its first lines, More the rest, Less them again', async () => {
    const long = 'A set of sounds for a game. '.repeat(8).trim();
    getPackMock.mockImplementation(async (slug) => ({ ...(await packOf(slug)), description: long }));
    const { user } = await openPacks();
    await user.click(cover(/^8-Bit Retro/));
    const more = await card().findByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(card().getByText(long)).toHaveClass('clamped');
    await user.click(more);
    expect(card().getByText(long)).not.toHaveClass('clamped');
    expect(card().getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('the pack that fails to load: its error and Retry on the card', async () => {
    getPackMock.mockRejectedValueOnce(new Error('Pack not found'));
    const { user } = await openPacks();
    await user.click(cover(/^Spaceship/));
    expect(await card().findByRole('alert')).toHaveTextContent('Pack not found');
  });

  it('a cover whose pack fails to load: reported as the load of a pack', async () => {
    const { fingerprints } = recordAnalytics();
    getPackMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { user } = await openPacks();
    await user.click(cover(/^Spaceship/));
    expect(await card().findByRole('alert')).toHaveTextContent('Failed to fetch');
    expect(fingerprints()).toEqual(['load:pack:TypeError']);
  });
});

describe('the packs of a phone', () => {
  const phone = (portrait = true) => (
    <PhonePresetBrowser portrait={portrait}>
      <div />
    </PhonePresetBrowser>
  );
  const setupPhone = async ({ track = fakeTrack() } = {}) => {
    const result = renderBrowser(phone(), { track, packs: PACKS });
    await result.user.click(screen.getByRole('radio', { name: 'Packs' }));
    return result;
  };
  const playOn = (name: string) => screen.getByRole('button', { name: `Play ${name}` });
  const sheet = () => within(screen.getByRole('dialog', { name: 'Filters' }));

  it('PRESETS and PACKS in its strip; the genres in a row, the subgenres of the one chosen under it', async () => {
    const { user } = await setupPhone();
    expect(screen.getByRole('radio', { name: 'Presets' })).toHaveTextContent(/^PRESETS$/);
    expect(screen.getByText('3 packs · 7 presets with clips')).toBeInTheDocument();
    const genres = within(screen.getByRole('group', { name: 'Genres' }));
    expect(genres.getAllByRole('button').map((key) => key.textContent)).toEqual(['All 3', 'House 1', 'FX 2']);
    await user.click(genres.getByRole('button', { name: 'FX 2' }));
    const subgenres = within(screen.getByRole('group', { name: 'Subgenres' }));
    expect(subgenres.getAllByRole('button').map((key) => key.textContent)).toEqual([
      'All FX',
      'Game & Arcade 1',
      'Sci-Fi & Tech 1',
    ]);
    await user.click(subgenres.getByRole('button', { name: 'Game & Arcade 1' }));
    expect(screen.queryByRole('button', { name: /^Spaceship/ })).not.toBeInTheDocument();
    await user.click(subgenres.getByRole('button', { name: 'All FX' }));
    expect(cover(/^Spaceship/)).toBeInTheDocument();
  });

  it('a cover opens the card of its pack, nothing heard; back to the covers, the player of the pack under them', async () => {
    const { user, presets } = await setupPhone();
    const { features } = recordAnalytics();
    await user.click(cover(/^8-Bit Retro/));
    expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deep House/ })).not.toBeInTheDocument();
    expect(presets[0].$auditioning.value).toBeNull();
    expect(features()).toEqual(['pack:open']);
    // its place among the packs shown (FX after House), ◀ ▶ through them
    expect(card().getByText('2 of 3')).toBeInTheDocument();
    await user.click(card().getByRole('button', { name: 'Next pack' }));
    expect(card().getByText('3 of 3')).toBeInTheDocument();
    expect(card().getByRole('button', { name: 'Next pack' })).toBeDisabled();
    await user.click(card().getByRole('button', { name: 'Previous pack' }));
    expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();

    await user.click(card().getByRole('button', { name: 'Back to the packs' }));
    expect(cover(/^8-Bit Retro/)).toHaveAttribute('aria-pressed', 'true');
    const player = within(screen.getByRole('region', { name: 'Player' }));
    expect(player.getByText('8-Bit Coin')).toBeInTheDocument();
    expect(player.getByText('1 of 3 · 8-Bit Retro Game Sounds')).toBeInTheDocument();
    await user.click(player.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('r1'));
    expect(player.getByText('Playing 1 of 3 · 8-Bit Retro Game Sounds')).toBeInTheDocument();
    await user.click(player.getByRole('button', { name: 'Open the pack' }));
    expect(card().getByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
  });

  it('the Play on a cover plays all of its pack (PLAY ALL on), a second tap stops it', async () => {
    const { user, presets } = await setupPhone();
    await user.click(playOn('Deep House Loops'));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('d1'));
    expect(presets[0].$playAll.value).toEqual(DEEP.presets);
    expect(screen.getByRole('button', { name: 'Stop Deep House Loops' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    // (the covers stay)
    expect(screen.queryByRole('region', { name: 'Pack card' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop Deep House Loops' }));
    expect(presets[0].$auditioning.value).toBeNull();
  });

  it('the player names a sound of a preset of several by its row', async () => {
    const { user, presets } = await setupPhone();
    await user.click(playOn('Spaceship & UFO SFX'));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('s1'));
    const player = within(screen.getByRole('region', { name: 'Player' }));
    expect(player.getByText('Engine Start')).toBeInTheDocument();
    expect(player.getByText('Playing 1 of 4 · Spaceship & UFO SFX')).toBeInTheDocument();
  });

  it('the filters in a sheet: the sort, the tempos and the roles, how many packs they leave; those on in a row', async () => {
    const { user } = await setupPhone();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    expect(sheet().getByRole('group', { name: 'Sort packs' })).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: '120–130' }));
    expect(sheet().getByRole('button', { name: 'SHOW 1 PACK' })).toBeInTheDocument();
    await user.click(sheet().getByRole('button', { name: 'Pad' }));
    await user.click(sheet().getByRole('button', { name: 'SHOW 1 PACK' }));
    expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveTextContent('FILTERS2');

    const active = within(screen.getByRole('group', { name: 'Active filters' }));
    await user.click(active.getByRole('button', { name: 'Remove 120–130 BPM' }));
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveTextContent('FILTERS1');
    await user.click(active.getByRole('button', { name: 'Clear all' }));
    expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Search packs and their sounds'), 'nothing like it');
    expect(await screen.findByText('No packs found')).toBeInTheDocument();
  });

  it('keeps the screen, the pack and its card, the filters and the search as it turns', async () => {
    const { user, rerender } = await setupPhone();
    await user.type(screen.getByPlaceholderText('Search packs and their sounds'), 'bit');
    await user.click(cover(/^8-Bit Retro/));
    expect(await card().findByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();

    rerender(phone(false));
    // in landscape the covers and the card beside them
    expect(screen.getByPlaceholderText('Search packs and their sounds')).toHaveValue('bit');
    expect(cover(/^8-Bit Retro/)).toHaveAttribute('aria-pressed', 'true');
    expect(card().getByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();

    rerender(phone(true));
    expect(screen.getByRole('radio', { name: 'Packs' })).toHaveAttribute('aria-checked', 'true');
    expect(card().getByRole('heading', { name: '8-Bit Retro Game Sounds' })).toBeInTheDocument();
    await user.click(card().getByRole('button', { name: 'Back to the packs' }));
    expect(screen.getByPlaceholderText('Search packs and their sounds')).toHaveValue('bit');
  });

  it('a link of a pack opens its card; the pack of the card of a preset opens its card', async () => {
    window.history.replaceState(null, '', '/?pack=deep');
    jest.mocked(listPresets).mockResolvedValue({
      items: [listItem('r2', '8-Bit Jump', { pack: { slug: 'retro', name: RETRO.name } })],
      nextCursor: null,
    });
    const { user, presets } = renderBrowser(phone(), { packs: PACKS });
    expect(await card().findByRole('heading', { name: 'Deep House Loops' })).toBeInTheDocument();
    expect(presets[0].$browserOpen.value).toBe(true);

    await user.click(card().getByRole('button', { name: 'Back to the packs' }));
    await user.click(screen.getByRole('radio', { name: 'Presets' }));
    expect(window.location.search).toBe('');
    await user.click(await screen.findByText('8-Bit Jump', { selector: '[data-preset] *' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Player' })).getByRole('button', { name: 'Open the card' })
    );
    await user.click(await screen.findByRole('button', { name: `Pack: ${RETRO.name}` }));
    expect(await card().findByRole('heading', { name: RETRO.name })).toBeInTheDocument();
    expect(card().getByRole('button', { name: 'Back to the packs' })).toHaveTextContent('Packs');
  });
});
