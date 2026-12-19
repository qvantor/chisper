import React from 'react';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { LONG_PRESS, theme } from '@chisper/ui-kit';
import { cssColor } from '@chisper/ui-kit/test-utils';
import { fakeAccount, fakeTrack } from '../../../test-utils/models';
import { listItem } from '../../../test-utils/presets-fixtures';
import {
  answerPresets,
  card,
  CLIP,
  listing,
  listKey,
  renderBrowser,
  rowKey,
  rowOf,
  openedPreset,
  ownItem,
  top,
  withMacros,
} from '../../../test-utils/preset-browser';
import {
  deletePresets,
  getMine,
  getPreset,
  getPresetsByIds,
  listPresets,
  setPresetsVisibility,
} from '../services';
import { PhonePresetBrowser } from './preset-browser';

jest.mock('../services', () => ({
  ...jest.requireActual('../services'),
  claimBrowser: jest.fn(),
  deletePresets: jest.fn(),
  getMine: jest.fn(),
  setPresetsVisibility: jest.fn(),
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

const getPresetMock = jest.mocked(getPreset);
const listPresetsMock = jest.mocked(listPresets);

// the browser of a phone in place of the screen of its mode, opened on the preset opened on start (the first
// popular one)
const setup = async ({
  portrait = true,
  track = fakeTrack(),
  account,
}: {
  portrait?: boolean;
  track?: ReturnType<typeof fakeTrack>;
  account?: ReturnType<typeof fakeAccount>;
} = {}) => {
  const result = renderBrowser(
    <PhonePresetBrowser portrait={portrait}>
      <div data-testid='mode-screen' />
    </PhonePresetBrowser>,
    { track, account }
  );
  await waitFor(() => expect(result.presets[0].$current.value?.id).toBe('t1'));
  await rowOf('Top one');
  return result;
};

const player = () => within(screen.getByRole('region', { name: 'Player' }));
const sheet = () => within(screen.getByRole('dialog', { name: 'Filters' }));
const group = (name: string) => within(screen.getByRole('group', { name }));

beforeEach(() => {
  jest.useFakeTimers();
  answerPresets();
  getPresetMock.mockImplementation(openedPreset);
});
afterEach(() => jest.useRealTimers());

describe('PhonePresetBrowser', () => {
  it('takes the place of the screen of the mode while open, the screen hidden under it and back as it closes', async () => {
    const { user, presets } = await setup();
    expect(screen.getByTestId('phone-browser')).toBeInTheDocument();
    expect(screen.getByTestId('mode-screen')).not.toBeVisible();

    await user.click(within(screen.getByTestId('phone-browser')).getByRole('button', { name: 'Close' }));
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(screen.queryByTestId('phone-browser')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-screen')).toBeVisible();
  });

  it('keeps the screen of the mode as it is under it: an editor open there stays open', async () => {
    // (a screen with a state of its own: the editor of a wavetable open)
    const Editor = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <button type='button' onClick={() => setOpen(true)}>
          {open ? 'Editor open' : 'Open the editor'}
        </button>
      );
    };
    const { user, presets } = renderBrowser(
      <PhonePresetBrowser portrait>
        <Editor />
      </PhonePresetBrowser>
    );
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
    act(() => presets[1].setBrowserOpen(false));
    await user.click(screen.getByRole('button', { name: 'Open the editor' }));

    act(() => presets[1].setBrowserOpen(true));
    expect(await screen.findByTestId('phone-browser')).toBeInTheDocument();
    act(() => presets[1].setBrowserOpen(false));
    expect(screen.getByRole('button', { name: 'Editor open' })).toBeVisible();
  });

  it('names the list chosen in its strip, the others by their icons', async () => {
    const { user } = await setup();
    const label = (name: string) => listKey(name as 'Favorites').querySelector('.label') as HTMLElement;
    expect(label('All presets')).toBeVisible();
    expect(label('Favorites')).not.toBeVisible();
    await user.click(listKey('Favorites'));
    expect(label('Favorites')).toBeVisible();
    expect(label('All presets')).not.toBeVisible();
    expect(screen.getByPlaceholderText('Search Favorites')).toBeInTheDocument();
  });

  it('shows the categories in a row with their counts, the subcategories of the one chosen under it', async () => {
    const { user } = await setup();
    const categories = group('Categories');
    expect(await categories.findByRole('button', { name: 'FX 30' })).toBeInTheDocument();
    expect(categories.getByRole('button', { name: 'All 40' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('group', { name: 'Subcategories' })).not.toBeInTheDocument();

    await user.click(categories.getByRole('button', { name: 'FX 30' }));
    const subcategories = group('Subcategories');
    expect(subcategories.getAllByRole('button').map((chip) => chip.textContent)).toEqual([
      'All FX',
      'Game 20',
      'Magic 10',
    ]);
    expect(subcategories.getByRole('button', { name: 'All FX' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(subcategories.getByRole('button', { name: 'Game 20' }));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fx', subcategory: 'game' })
      )
    );
    // All of the category: the whole of it
    await user.click(group('Subcategories').getByRole('button', { name: 'All FX' }));
    expect(group('Subcategories').getByRole('button', { name: 'Game 20' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(categories.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'true');
  });

  describe('a row', () => {
    it('tells the name, the badge of the synth, what it does, its type and character', async () => {
      await setup();
      const row = within(await rowOf('Top two'));
      expect(row.getByText('Factory')).toBeInTheDocument();
      expect(row.getByText('Pad › Warm · Warm · Dark')).toBeInTheDocument();
      expect(row.getAllByRole('img').map((mark) => mark.getAttribute('aria-label'))).toEqual([
        'AI generated',
        'Tempo-sync',
        'Mono',
        'Glide',
      ]);
      // Play of its clip first; none without a clip
      expect(row.getAllByRole('button')[0]).toHaveAccessibleName('Play its clip');
      expect(
        within(await rowOf('Top one'))
          .getAllByRole('button')
          .map((key) => key.getAttribute('aria-label'))
      ).toEqual(['Add to Favorites']);
    });

    it('opens its preset with a tap, its star adds it to Favorites', async () => {
      const { user, presets } = await setup();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(await rowOf('Top two')).toHaveAttribute('aria-current', 'true');

      await user.click(await rowKey('Top three', 'Add to Favorites'));
      expect(presets[0].$favorites.value).toEqual(['t3']);
      // the star opens nothing
      expect(presets[0].$current.value?.id).toBe('t2');
    });

    it('plays its clip with its key', async () => {
      const { user, presets, track } = await setup();
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      expect(track[1].auditionClip).toHaveBeenCalledWith(CLIP);
    });
  });

  describe('the player', () => {
    it('tells the selected preset: its name, its type, the length of its clip; NO CLIP without one', async () => {
      const { user } = await setup();
      expect(player().getByText('Top one')).toBeInTheDocument();
      expect(player().getByText('NO CLIP')).toBeInTheDocument();
      // no clip, no notes in the track: nothing to play
      expect(player().getByRole('button', { name: 'Play' })).toBeDisabled();

      await user.click(await rowOf('Top two'));
      expect(await player().findByText('Pad › Warm · 2 bars')).toBeInTheDocument();
      expect(player().getByText('Top two')).toBeInTheDocument();
      expect(player().queryByText('NO CLIP')).not.toBeInTheDocument();
    });

    it('Play plays the clip of the preset, the bar it plays told; Stop ends it', async () => {
      const { user, presets, track } = await setup();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      await user.click(player().getByRole('button', { name: 'Play' }));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      expect(await player().findByText('Playing · bar 1 of 2')).toBeInTheDocument();
      expect(player().getByRole('button', { name: 'Stop' })).toHaveAttribute('aria-pressed', 'true');
      // (a key of the player opens no card)
      expect(screen.queryByRole('region', { name: 'Preset card' })).not.toBeInTheDocument();

      await user.click(player().getByRole('button', { name: 'Stop' }));
      expect(track[1].endAudition).toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
      expect(await player().findByText('Pad › Warm · 2 bars')).toBeInTheDocument();
    });

    it('stays a Stop while Play is on over a preset with nothing to play: the card has STOP, a tap turns it off', async () => {
      const { user, presets } = await setup();
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      // a step to a preset without a clip, no notes in the track: silent, Play stays on (the next clip plays)
      await user.click(card().getByRole('button', { name: 'Previous preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(card().getByRole('button', { name: 'STOP' })).toHaveAttribute('aria-pressed', 'true');

      await user.click(card().getByRole('button', { name: 'Back to the list' }));
      const stop = player().getByRole('button', { name: 'Stop' });
      expect(stop).toBeEnabled();
      await user.click(stop);
      expect(presets[0].$browserPlay.value).toBe(false);
      expect(player().getByRole('button', { name: 'Play' })).toBeDisabled();

      // a step opens the next one silent
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      expect(card().queryByRole('button', { name: 'STOP' })).not.toBeInTheDocument();
      await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$auditioning.value).toBeNull();
    });

    it('Play plays the loop of the track under a preset without a clip', async () => {
      const track = fakeTrack();
      track[0].$clip.next({ ...track[0].$clip.value, notes: [[0, 480, 60, 100]] });
      const { user } = await setup({ track });
      await user.click(player().getByRole('button', { name: 'Play' }));
      expect(track[1].play).toHaveBeenCalledTimes(1);
      expect(player().getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    });
  });

  describe('the card', () => {
    it('opens by the player, in place of the list: back to it, the place in the list, the steps', async () => {
      const { user, presets } = await setup();
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      expect(card().getByRole('heading', { name: 'Top one' })).toBeInTheDocument();
      expect(screen.queryByTestId('preset-list')).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Player' })).not.toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Back to the list' })).toHaveTextContent('All');
      expect(card().getByText('1 of 3')).toBeInTheDocument();
      // short labels: no room
      expect(card().getByRole('button', { name: 'Copy link' })).toHaveTextContent('LINK');
      expect(card().getByRole('note')).toHaveTextContent(/^NO CLIP$/);

      await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(await card().findByText('2 of 3')).toBeInTheDocument();
      expect(card().getByRole('heading', { name: 'Top two' })).toBeInTheDocument();
      expect(await card().findByRole('button', { name: 'PLAY CLIP' })).toBeInTheDocument();
      // (the bar it plays beside it: a phone has no files of the clip there)
      expect(await within(card().getByLabelText('Clip')).findByText('Bar 1 of 2')).toBeInTheDocument();
      await user.click(card().getByRole('button', { name: 'Previous preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));

      await user.click(card().getByRole('button', { name: 'Back to the list' }));
      expect(screen.queryByRole('region', { name: 'Preset card' })).not.toBeInTheDocument();
      expect(await rowOf('Top one')).toBeInTheDocument();
    });

    it('steps past the last row loaded: the next page of the list first, its first preset opens', async () => {
      listPresetsMock
        .mockResolvedValueOnce({ items: top, nextCursor: 'cursor-1', total: 4 })
        .mockResolvedValueOnce({ items: [listItem('a4', 'All four')], nextCursor: null });
      const { user, presets } = await setup();
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      expect(card().getByText('1 of 4')).toBeInTheDocument();
      for (const id of ['t2', 't3']) {
        await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
        await waitFor(() => expect(presets[0].$current.value?.id).toBe(id));
      }
      // (the list under the card: the end of it never seen)
      expect(listPresetsMock).toHaveBeenCalledTimes(1);

      await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('a4'));
      expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
      expect(await card().findByText('4 of 4')).toBeInTheDocument();
      // ◀ ▶ of the header walk the rows with that page
      expect(presets[0].$list.value.map(({ id }) => id)).toEqual(['t1', 't2', 't3', 'a4']);
    });

    it('closes with no preset (Init), not back over the list as the next one is selected', async () => {
      const { user, presets } = await setup();
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      expect(screen.queryByTestId('preset-list')).not.toBeInTheDocument();
      act(() => presets[1].reset());
      // no card of no preset: the list
      await waitFor(() => expect(screen.getByTestId('preset-list')).toBeInTheDocument());
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(screen.getByTestId('preset-list')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Preset card' })).not.toBeInTheDocument();
    });

    it('opens by a tap on the player, names the category of the list', async () => {
      const { user } = await setup();
      await user.click(await group('Categories').findByRole('button', { name: 'FX 30' }));
      listing(top);
      await user.click(player().getByText('Top one'));
      expect(card().getByRole('button', { name: 'Back to the list' })).toHaveTextContent('All · FX');
    });
  });

  describe('the filters', () => {
    it('open in a sheet: the sort, the character, the features, the origin; its last key tells how many and closes it', async () => {
      listing(top, 120);
      const { user } = await setup();
      const filters = screen.getByRole('button', { name: 'Filters' });
      expect(filters).toHaveAttribute('aria-expanded', 'false');
      await user.click(filters);
      expect(filters).toHaveAttribute('aria-expanded', 'true');
      expect(sheet().getByRole('button', { name: 'Clear all' })).toBeDisabled();
      expect(
        within(sheet().getByRole('group', { name: 'Sort' }))
          .getAllByRole('button')
          .map((key) => key.textContent)
      ).toEqual(['Popular', 'New', 'A–Z']);

      await user.click(
        within(sheet().getByRole('group', { name: 'Sort' })).getByRole('button', { name: 'New' })
      );
      await user.click(
        within(sheet().getByRole('group', { name: 'Character' })).getByRole('button', { name: 'Dark' })
      );
      await user.click(
        within(sheet().getByRole('group', { name: 'Features' })).getByRole('button', { name: 'Glide' })
      );
      await user.click(
        within(sheet().getByRole('group', { name: 'Origin' })).getByRole('button', { name: 'Factory' })
      );
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ sort: 'new', tags: ['dark'], features: ['glide'], origin: 'factory' })
        )
      );
      expect(await sheet().findByRole('button', { name: 'SHOW 120 PRESETS' })).toBeInTheDocument();

      await user.click(sheet().getByRole('button', { name: 'SHOW 120 PRESETS' }));
      expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
      // how many filters are on
      expect(filters).toHaveTextContent('FILTERS3');
      expect(filters).toHaveAttribute('aria-pressed', 'true');
    });

    it('close with a tap on the list under them, tell a filter that leaves no preset', async () => {
      const { user } = await setup();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      listPresetsMock.mockResolvedValue({ items: [], nextCursor: null, total: 0 });
      await user.click(
        within(sheet().getByRole('group', { name: 'Character' })).getByRole('button', { name: 'Dark' })
      );
      expect(await sheet().findByRole('button', { name: 'NO PRESETS MATCH' })).toBeInTheDocument();
      await user.click(screen.getByTestId('filter-shade'));
      expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
    });

    it('close alone with Escape of a keyboard, the browser open', async () => {
      const { user, presets } = await setup();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      const escape = createEvent.keyDown(document.body, { key: 'Escape' });
      fireEvent(document.body, escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
      expect(presets[0].$browserOpen.value).toBe(true);
    });

    it('stay open under an Escape that drops what an input method composes', async () => {
      const { user } = await setup();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true });
      expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    });

    it('have no sort in a list of this browser', async () => {
      const { user } = await setup();
      await user.click(listKey('Recent'));
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      expect(sheet().queryByRole('group', { name: 'Sort' })).not.toBeInTheDocument();
    });

    it('show those on over the list, each taken off by its ×, all by Clear all', async () => {
      const { user } = await setup();
      expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      await user.click(
        within(sheet().getByRole('group', { name: 'Character' })).getByRole('button', { name: 'Dark' })
      );
      await user.click(
        within(sheet().getByRole('group', { name: 'Features' })).getByRole('button', { name: 'Glide' })
      );
      await user.click(
        within(sheet().getByRole('group', { name: 'Origin' })).getByRole('button', { name: 'Community' })
      );
      await user.click(screen.getByTestId('filter-shade'));

      const active = group('Active filters');
      expect(
        active.getAllByRole('button').map((chip) => chip.getAttribute('aria-label') ?? chip.textContent)
      ).toEqual(['Remove Dark', 'Remove Glide', 'Remove Community', 'Clear all']);
      await user.click(active.getByRole('button', { name: 'Remove Dark' }));
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ tags: [], features: ['glide'], origin: 'community' })
        )
      );
      await user.click(group('Active filters').getByRole('button', { name: 'Clear all' }));
      expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Filters' })).toHaveTextContent(/^FILTERS$/);
    });
  });

  describe('the macros of the card', () => {
    it('in a frame of their own under its clip, as on NO CLIP', async () => {
      getPresetMock.mockImplementation((id) => (id === 't2' ? withMacros(id) : openedPreset(id)));
      const { user } = await setup();
      await user.click(player().getByRole('button', { name: 'Open the card' }));
      const macros = () => within(card().getByRole('region', { name: 'Macros' }));
      expect(macros().getAllByTestId('macro-unused')).toHaveLength(4);
      expect(card().getByRole('note').nextElementSibling).toBe(
        card().getByRole('region', { name: 'Macros' })
      );

      await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
      expect(await macros().findByText('Bright')).toBeInTheDocument();
      expect(macros().getByText('MACRO 1')).toBeInTheDocument();
      expect(card().getByLabelText('Clip')).not.toContainElement(
        card().getByRole('region', { name: 'Macros' })
      );
      // (no files of its clip on a phone)
      expect(card().queryByRole('group', { name: 'Download' })).not.toBeInTheDocument();
    });
  });

  describe('in landscape', () => {
    it('shows the card beside the list, no player', async () => {
      const { user } = await setup({ portrait: false });
      expect(card().getByRole('heading', { name: 'Top one' })).toBeInTheDocument();
      expect(screen.getByTestId('preset-list')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Player' })).not.toBeInTheDocument();
      // no way back: the list is there
      expect(card().queryByRole('button', { name: 'Back to the list' })).not.toBeInTheDocument();
      // a phone's: no Space to tell, its short labels; nothing plays, no STOP
      expect(card().getByRole('note')).toHaveTextContent(/^NO CLIP$/);
      expect(card().queryByRole('button', { name: 'STOP' })).not.toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Copy link' })).toHaveTextContent(/^LINK$/);

      await user.click(await rowOf('Top two'));
      expect(await card().findByRole('heading', { name: 'Top two' })).toBeInTheDocument();
    });
  });

  it('stops the clip heard as it closes', async () => {
    const { user, presets } = await setup();
    await user.click(await rowKey('Top two', 'Play its clip'));
    await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
    act(() => presets[1].setBrowserOpen(false));
    expect(presets[0].$auditioning.value).toBeNull();
  });

  describe('Mine', () => {
    const user = { email: 'a@b.c', name: null, method: 'email' as const };
    const DAY_MS = 24 * 60 * 60 * 1000;
    const own = [
      ownItem('m1', 'Night lock', { private: true, category: 'pad', subcategory: 'warm' }),
      ownItem('m2', 'Sun pad', { uniqueUsers: 12, category: 'pad', subcategory: 'warm' }),
      ownItem('m3', 'Quiet bass', { uniqueUsers: 1 }),
    ];
    const openMine = async (signedIn: boolean) => {
      const account = fakeAccount(signedIn ? user : null);
      const result = await setup({ account });
      await result.user.click(listKey('Mine'));
      return { ...result, account };
    };
    // a finger held still on a row
    const longPress = async (name: string) => {
      const row = await rowOf(name);
      fireEvent.pointerDown(row, { clientX: 10, clientY: 10, pointerType: 'touch' });
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      fireEvent.pointerUp(row);
      fireEvent.click(row);
    };

    beforeEach(() => jest.mocked(getMine).mockResolvedValue({ presets: own, favorites: [] }));

    it('of a guest: invites to sign in, tells in each row when it is deleted', async () => {
      localStorage.setItem('presetEditTokens', JSON.stringify({ g1: 'token-of-g1', g2: 'token-of-g2' }));
      jest.mocked(getPresetsByIds).mockResolvedValue([
        listItem('g1', 'Fading pad', {
          category: 'pad',
          subcategory: 'warm',
          expires: new Date(Date.now() + 11.5 * DAY_MS).toISOString(),
        }),
        listItem('g2', 'Loved lead', { expires: null }),
      ]);
      const { account, user: events } = await openMine(false);
      const invite = within(screen.getByTestId('mine-invite'));
      await events.click(invite.getByRole('button', { name: 'Sign in' }));
      expect(account[1].openSignIn).toHaveBeenCalled();
      const soon = within(await rowOf('Fading pad')).getByText('deleted in 12 days');
      expect(soon.closest('span')?.parentElement).toHaveTextContent('Pad › Warm · deleted in 12 days');
      expect(getComputedStyle(soon).color).toBe(cssColor(theme.colors.fifthAccent));
      const kept = within(await rowOf('Loved lead')).getByText('kept: it has listeners');
      expect(getComputedStyle(kept).color).toBe(cssColor(theme.colors.accent));
      localStorage.clear();
    });

    it('of an account: who sees each in place of its star, its listeners, chips of who sees them', async () => {
      jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: ['m1'], taken: [], duplicate: [] });
      const { user: events } = await openMine(true);
      const locked = within(await rowOf('Night lock'));
      expect(locked.getByText('Pad › Warm · Private')).toBeInTheDocument();
      expect(locked.queryByRole('button', { name: /Favorites/ })).not.toBeInTheDocument();
      const key = locked.getByRole('button', { name: 'Private, make it public' });
      expect(getComputedStyle(key).color).toBe(cssColor(theme.colors.secondAccent));
      expect(within(await rowOf('Sun pad')).getByText('Pad › Warm · 12 listeners')).toBeInTheDocument();
      expect(within(await rowOf('Quiet bass')).getByText('1 listener')).toBeInTheDocument();

      // (Public and Private, no All: a press on the lit one takes it off)
      expect(group('Who sees it').queryByRole('button', { name: /All/ })).not.toBeInTheDocument();
      const hidden = group('Who sees it').getByRole('button', { name: 'Private 1' });
      await events.click(hidden);
      expect(hidden).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByText('Sun pad', { selector: '[data-preset] *' })).not.toBeInTheDocument();
      await events.click(hidden);
      expect(hidden).toHaveAttribute('aria-pressed', 'false');
      await rowOf('Sun pad');

      await events.click(key);
      expect(setPresetsVisibility).toHaveBeenCalledWith(['m1'], false);
    });

    it('chooses several by a long press: boxes in place of Play, ALL, what to do with them in place of the player', async () => {
      jest
        .mocked(setPresetsVisibility)
        .mockResolvedValue({ changed: ['m1', 'm3'], taken: [], duplicate: [] });
      jest.mocked(deletePresets).mockResolvedValue({ deleted: ['m3'] });
      const { user: events, presets } = await openMine(true);
      const current = presets[0].$current.value?.id;
      await longPress('Night lock');
      // (the press opened nothing)
      expect(presets[0].$current.value?.id).toBe(current);
      const head = within(screen.getByRole('toolbar', { name: 'Choosing presets' }));
      expect(head.getByRole('status')).toHaveTextContent('1 selected');
      expect(screen.getByRole('checkbox', { name: 'Select “Night lock”' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      expect(
        within(await rowOf('Sun pad')).queryByRole('button', { name: 'Play its clip' })
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Player' })).not.toBeInTheDocument();

      // a tap chooses another, ALL every one
      await events.click(await rowOf('Quiet bass'));
      expect(head.getByRole('status')).toHaveTextContent('2 selected');
      await events.click(head.getByRole('button', { name: 'ALL' }));
      expect(head.getByRole('status')).toHaveTextContent('3 selected');
      await events.click(head.getByRole('button', { name: 'ALL' }));
      expect(head.getByRole('status')).toHaveTextContent('None selected');
      await events.click(screen.getByRole('checkbox', { name: 'Select “Night lock”' }));
      await events.click(screen.getByRole('checkbox', { name: 'Select “Quiet bass”' }));

      const keys = group('Selected presets');
      expect(keys.getByRole('button', { name: /MAKE PRIVATE/ })).toBeEnabled();
      await events.click(keys.getByRole('button', { name: /MAKE PUBLIC/ }));
      expect(setPresetsVisibility).toHaveBeenCalledWith(['m1'], false);

      await events.click(keys.getByRole('button', { name: 'Delete' }));
      await events.click(
        within(screen.getByRole('dialog', { name: 'Delete' })).getByRole('button', { name: 'Delete' })
      );
      expect(deletePresets).toHaveBeenCalledWith(['m1', 'm3']);
      // done: the player back
      await waitFor(() => expect(screen.getByRole('region', { name: 'Player' })).toBeInTheDocument());
      expect(screen.queryByRole('toolbar', { name: 'Choosing presets' })).not.toBeInTheDocument();
    });

    it('chooses nothing by a long press on a key of a row: its Play, who sees it', async () => {
      jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: [], taken: [], duplicate: [] });
      jest.mocked(getMine).mockResolvedValue({ presets: [{ ...own[0], features: ['clip'] }], favorites: [] });
      await openMine(true);
      const row = within(await rowOf('Night lock'));
      for (const key of [
        row.getByRole('button', { name: 'Private, make it public' }),
        row.getByRole('button', { name: 'Play its clip' }),
      ]) {
        fireEvent.pointerDown(key, { clientX: 10, clientY: 10, pointerType: 'touch' });
        act(() => jest.advanceTimersByTime(LONG_PRESS));
        fireEvent.contextMenu(key);
        fireEvent.pointerUp(key);
      }
      expect(screen.queryByRole('toolbar', { name: 'Choosing presets' })).not.toBeInTheDocument();
    });

    it('deletes no preset of a pack: its trash off where it alone is chosen', async () => {
      jest.mocked(getMine).mockResolvedValue({
        presets: [{ ...own[1], pack: { slug: 'house', name: 'House Loops' } }],
        favorites: [],
      });
      await openMine(true);
      await longPress('Sun pad');
      expect(group('Selected presets').getByRole('button', { name: 'Delete' })).toBeDisabled();
    });

    it('stops choosing by its ×', async () => {
      const { user: events } = await openMine(true);
      await longPress('Sun pad');
      await events.click(screen.getByRole('button', { name: 'Stop choosing' }));
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Player' })).toBeInTheDocument();
    });

    it('shows an own preset on its card: who sees it, its trash, EDIT INFO, back to Mine', async () => {
      const { user: events, presets } = await openMine(true);
      await events.click(await rowOf('Night lock'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('m1'));
      await events.click(player().getByRole('button', { name: /Open the card/ }));
      expect(card().getByRole('radio', { name: 'Private' })).toHaveAttribute('aria-checked', 'true');
      expect(card().getByText('no listeners while private')).toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Delete preset' })).toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled();
      expect(card().getByRole('button', { name: 'Back to the list' })).toHaveTextContent('Mine');
    });
  });
});
