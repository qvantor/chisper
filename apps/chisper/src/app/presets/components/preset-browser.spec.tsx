import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { InfiniteData } from '@tanstack/react-query';
import { EMPTY_PRESET_INFO, Preset, PresetListItem, PresetsPage } from '@chisper/preset-schema';
import { theme } from '@chisper/ui-kit';
import { cssColor } from '@chisper/ui-kit/test-utils';
import { recordAnalytics } from '../../../test-utils/analytics';
import { fakeTrack } from '../../../test-utils/models';
import {
  answerPresets,
  card,
  CLIP,
  listing,
  listKey,
  renderBrowser,
  rowKey,
  rowOf,
  top,
  withClip,
} from '../../../test-utils/preset-browser';
import { fakePreset, listItem } from '../../../test-utils/presets-fixtures';
import {
  getPreset,
  getPresetCounts,
  getPresetsByIds,
  getTopPresets,
  listPresets,
  setEditToken,
  updatePresetInfo,
} from '../services';
import { PresetBrowser } from './preset-browser';

jest.mock('../services', () => ({
  ...jest.requireActual('../services'),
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
const getTopPresetsMock = jest.mocked(getTopPresets);
const listPresetsMock = jest.mocked(listPresets);
const getPresetsByIdsMock = jest.mocked(getPresetsByIds);
const getPresetCountsMock = jest.mocked(getPresetCounts);

const nameColor = async (name: string) =>
  getComputedStyle(await screen.findByText(name, { selector: '[data-preset] *' })).color;

const setup = ({ track = fakeTrack() } = {}) => renderBrowser(<PresetBrowser bottom={101} />, { track });

// a group of the column of the filters and a chip of it
const chip = (group: string, name: string) =>
  within(screen.getByRole('group', { name: group })).getByRole('button', { name });

// debounces run on fake timers, waitFor/findBy advance them
beforeEach(() => {
  jest.useFakeTimers();
  answerPresets();
});
afterEach(() => jest.useRealTimers());

describe('PresetBrowser', () => {
  it('is a window over the synth from under the header to the keys while open, nothing while closed', async () => {
    const { presets } = setup();
    const window = screen.getByTestId('preset-window');
    expect(window).toHaveStyle({ position: 'fixed', top: '80px', bottom: '101px' });
    expect(screen.getByRole('region', { name: 'Presets' })).toBe(window);
    // no dialog: the keys of the synth play on
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Top one', { selector: '[data-preset] *' })).toBeInTheDocument();

    act(() => presets[1].setBrowserOpen(false));
    expect(screen.queryByTestId('preset-window')).not.toBeInTheDocument();
  });

  it('lists every preset by Popular on open: numbered, their listeners, how many presets there are', async () => {
    listing(top, 120);
    setup();
    expect(await rowOf('Top one')).toBeInTheDocument();
    expect(await rowOf('Top two')).toBeInTheDocument();
    // numbered as the programs of a synth
    expect(within(await rowOf('Top one')).getByText('001')).toBeInTheDocument();
    expect(within(await rowOf('Top two')).getByText('002')).toBeInTheDocument();
    expect(within(await rowOf('Top one')).getByText('12')).toBeInTheDocument();
    // the number of the server: every preset, not the rows of its first page
    expect(screen.getByRole('status')).toHaveTextContent('120 presets');
    expect(listPresetsMock).toHaveBeenCalledTimes(1);
    expect(listPresetsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '', sort: 'popular', cursor: undefined })
    );
    expect(screen.getByRole('button', { name: 'Popular' })).toHaveAttribute('aria-pressed', 'true');
    // the popular presets of the start: the model's request alone
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1);
  });

  it('counts the rows of a list without its number (an older server), one preset said so', async () => {
    listing([top[0]]);
    setup();
    await rowOf('Top one');
    expect(screen.getByRole('status')).toHaveTextContent(/^1 preset$/);
  });

  it('has the columns of a table: the number, the clip, the name, its type and character, what it does, its listeners, its star', async () => {
    setup();
    await rowOf('Top two');
    const heads = screen
      .getAllByRole('columnheader')
      .map((head) => head.textContent || head.getAttribute('aria-label'));
    expect(heads).toEqual(['#', 'Clip', 'Name', 'Type', 'Character', 'Features', 'Listeners', 'Favorite']);
    const row = within(await rowOf('Top two'));
    expect(row.getByText('Pad › Warm')).toBeInTheDocument();
    expect(row.getByText('Warm · Dark')).toBeInTheDocument();
    // the row tells no description: the card does
    expect(row.queryByText('A warm pad for chords')).not.toBeInTheDocument();
  });

  it('tells the keys of the browser under the list', async () => {
    setup();
    await rowOf('Top one');
    const window = within(screen.getByTestId('preset-window'));
    expect(window.getByText('Step')).toBeInTheDocument();
    expect(window.getByText('Play clip')).toBeInTheDocument();
    expect(window.getByText('Esc')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    listPresetsMock.mockResolvedValue({ items: [], nextCursor: null });
    setup();
    expect(await screen.findByText('No presets')).toBeInTheDocument();
  });

  describe('a list that fails to load', () => {
    const failure = () => Promise.reject(new TypeError('Failed to fetch'));
    const retryKey = () => screen.findByRole('button', { name: 'Retry' });

    it('tells it with Retry, not as empty: the list of every preset', async () => {
      listPresetsMock.mockImplementation(failure);
      const { user } = setup();
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the presets");
      expect(screen.queryByText('No presets')).not.toBeInTheDocument();

      const asked = listPresetsMock.mock.calls.length;
      listPresetsMock.mockResolvedValue({ items: top, nextCursor: null });
      await user.click(await retryKey());
      expect(await rowOf('Top one')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(listPresetsMock).toHaveBeenCalledTimes(asked + 1);
    });

    it('Favorites: Retry asks for it again, the spinner meanwhile; reported once', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['t1']));
      const { fingerprints } = recordAnalytics();
      getPresetsByIdsMock.mockImplementationOnce(failure);
      const { user } = setup();
      await user.click(listKey('Favorites'));
      const retry = await retryKey();
      expect(screen.queryByText(/No favorites yet/)).not.toBeInTheDocument();
      expect(fingerprints()).toEqual(['load:preset_list:TypeError']);

      let resolve: (items: PresetListItem[]) => void = () => undefined;
      getPresetsByIdsMock.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await user.click(retry);
      expect(await screen.findByLabelText('Loading')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(async () => resolve([listItem('t1', 'Own t1')]));
      expect(await rowOf('Own t1')).toBeInTheDocument();
    });

    it('a next page of all presets: the rows loaded stay, Retry asks for that page', async () => {
      const observers: Array<(entries: Partial<IntersectionObserverEntry>[]) => void> = [];
      const original = globalThis.IntersectionObserver;
      globalThis.IntersectionObserver = jest.fn(
        (callback: (entries: Partial<IntersectionObserverEntry>[]) => void) => {
          observers.push(callback);
          return { observe: jest.fn(), disconnect: jest.fn() };
        }
      ) as unknown as typeof IntersectionObserver;
      listPresetsMock
        .mockResolvedValueOnce({ items: [listItem('a1', 'All one')], nextCursor: 'cursor-1', total: 2 })
        .mockImplementationOnce(failure)
        .mockResolvedValueOnce({ items: [listItem('a2', 'All two')], nextCursor: null });

      try {
        const { user } = setup();
        await rowOf('All one');
        await waitFor(() => expect(observers).not.toHaveLength(0));
        const watching = observers.length;
        await act(async () => observers[observers.length - 1]([{ isIntersecting: true }]));
        const retry = await retryKey();
        expect(await rowOf('All one')).toBeInTheDocument();
        // no end of the list watched while it failed: no page asked for again by itself
        expect(observers).toHaveLength(watching);

        await user.click(retry);
        expect(await rowOf('All two')).toBeInTheDocument();
        expect(listPresetsMock).toHaveBeenCalledTimes(3);
        expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
        // the number of the first page stays
        expect(screen.getByRole('status')).toHaveTextContent('2 presets');
      } finally {
        globalThis.IntersectionObserver = original;
      }
    });
  });

  it('opens the preset of a row and uses the list for ◀ ▶, the window open', async () => {
    const { user, presets } = setup();
    const { features } = recordAnalytics();
    await user.click(await rowOf('Top two'));

    await waitFor(() => expect(presets[0].$current.value).toEqual({ id: 't2', name: 'Top two' }));
    expect(getPresetMock).toHaveBeenCalledWith('t2');
    expect(presets[0].$list.value).toEqual(top);
    expect(presets[0].$browserOpen.value).toBe(true);
    // opened from the list by the user
    expect(features()).toEqual(['preset:open']);
  });

  it('sorts by the order chosen: Popular, New, A–Z', async () => {
    const { user } = setup();
    await rowOf('Top one');
    const sort = within(screen.getByRole('group', { name: 'Sort' }));
    expect(sort.getAllByRole('button').map((key) => key.getAttribute('aria-label'))).toEqual([
      'Popular',
      'New',
      'A–Z',
    ]);

    await user.click(screen.getByText('NEW'));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: '', sort: 'new', cursor: undefined })
      )
    );
    await user.click(screen.getByText('A–Z'));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: '', sort: 'name', cursor: undefined })
      )
    );
    expect(screen.getByRole('button', { name: 'A–Z' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Popular' })).toHaveAttribute('aria-pressed', 'false');
    // lit in the blue of the chips
    expect(getComputedStyle(screen.getByRole('button', { name: 'A–Z' })).color).toBe(
      cssColor(theme.colors.secondAccent)
    );
  });

  it('sorts a category by Popular too, a sort chosen kept across categories', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'FX 30' }));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fx', sort: 'popular', cursor: undefined })
      )
    );

    // A–Z chosen stays in a subcategory, another category and out of one
    await user.click(screen.getByText('A–Z'));
    await user.click(screen.getByRole('button', { name: 'Game 20' }));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fx', subcategory: 'game', sort: 'name' })
      )
    );
    await user.click(screen.getByRole('button', { name: 'Pad 5' }));
    await user.click(screen.getByRole('button', { name: 'All 40' }));
    await waitFor(() =>
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: undefined, sort: 'name' })
      )
    );
    expect(screen.getByRole('button', { name: 'A–Z' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('gives each list its own scroll: the scroll of one never moves to the other', async () => {
    const { user } = setup();
    await rowOf('Top one');
    const every = screen.getByTestId('preset-list');
    await user.click(listKey('Recent'));
    expect(screen.getByTestId('preset-list')).not.toBe(every);
  });

  it('searches all presets after typing stops, the search kept while the window is closed', async () => {
    listPresetsMock.mockImplementation(async ({ q }) => ({
      items: [listItem('s1', `Found ${q || 'nothing'}`)],
      nextCursor: null,
    }));
    const { user, presets } = setup();
    expect(await rowOf('Found nothing')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Search all presets'), '  bass ');

    expect(await rowOf('Found bass')).toBeInTheDocument();
    expect(listPresetsMock).toHaveBeenCalledTimes(2);
    expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'bass', sort: 'popular' }));

    act(() => presets[1].setBrowserOpen(false));
    act(() => presets[1].setBrowserOpen(true));
    expect(screen.getByPlaceholderText('Search all presets')).toHaveValue('  bass ');
    expect(await rowOf('Found bass')).toBeInTheDocument();
  });

  it('loads the next page when the end of the list is visible; a preset given again shown once', async () => {
    const observers: Array<(entries: Partial<IntersectionObserverEntry>[]) => void> = [];
    const original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = jest.fn(
      (callback: (entries: Partial<IntersectionObserverEntry>[]) => void) => {
        observers.push(callback);
        return { observe: jest.fn(), disconnect: jest.fn() };
      }
    ) as unknown as typeof IntersectionObserver;
    // the score of the first one moved between the pages (counted again): the next page gives it again
    listPresetsMock
      .mockResolvedValueOnce({ items: [listItem('a1', 'All one')], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({
        items: [listItem('a1', 'All one'), listItem('a2', 'All two')],
        nextCursor: null,
      });

    try {
      setup();
      await rowOf('All one');
      await waitFor(() => expect(observers).not.toHaveLength(0));

      await act(async () => observers[observers.length - 1]([{ isIntersecting: true }]));
      expect(await rowOf('All two')).toBeInTheDocument();
      expect(screen.getAllByText('All one', { selector: '[data-preset] *' })).toHaveLength(1);
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: '', sort: 'popular', cursor: 'cursor-1' })
      );
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  it('lights the selected preset on the dark screen: the one opening at once', async () => {
    const { user, presets } = setup();
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
    expect(await rowOf('Top one')).toHaveAttribute('aria-current', 'true');
    expect(await nameColor('Top one')).toBe(cssColor(theme.colors.secondAccent));
    expect(await nameColor('Top two')).toBe(cssColor(theme.colors.white));

    await user.click(await rowOf('Top two'));
    await waitFor(async () => expect(await nameColor('Top two')).toBe(cssColor(theme.colors.secondAccent)));
    expect(await nameColor('Top one')).toBe(cssColor(theme.colors.white));
  });

  it('closes with its close key, the clip heard stopped', async () => {
    const { user, presets } = setup();
    await user.click(within(screen.getByTestId('preset-window')).getByRole('button', { name: 'Close' }));
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(screen.queryByTestId('preset-window')).not.toBeInTheDocument();
  });

  describe('a row', () => {
    it('shows the badge of a preset of the synth', async () => {
      setup();
      expect(within(await rowOf('Top two')).getByText('Factory')).toBeInTheDocument();
      expect(within(await rowOf('Top one')).queryByText('Factory')).not.toBeInTheDocument();
    });

    it('shows the icons of what it does in one order, each named, its meaning on hover', async () => {
      const { user } = setup();
      const row = await rowOf('Top two');
      const marks = within(row)
        .getAllByRole('img')
        .map((mark) => mark.getAttribute('aria-label'));
      expect(marks).toEqual(['AI generated', 'Tempo-sync', 'Mono', 'Glide']);
      // the clip: the key that plays it, first, before the name
      const keys = within(row).getAllByRole('button');
      expect(keys[0]).toHaveAccessibleName('Play its clip');
      expect(
        keys[0].compareDocumentPosition(within(row).getByText('Top two')) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(within(await rowOf('Top one')).queryByRole('img')).not.toBeInTheDocument();
      expect(within(await rowOf('Top one')).queryByRole('button', { name: 'Play its clip' })).toBeNull();

      await user.hover(within(row).getByRole('img', { name: 'Mono' }));
      expect(await screen.findByText('Mono: One note at a time')).toBeInTheDocument();
      // (its name says it)
      await user.hover(within(row).getByRole('img', { name: 'AI generated' }));
      await waitFor(() =>
        expect(screen.getAllByRole('tooltip').map((tip) => tip.textContent)).toContain('AI generated')
      );
      expect(screen.queryByText(/Made with AI/)).not.toBeInTheDocument();
    });

    it('has its star alone of the keys of a preset (the others on the card)', async () => {
      setup();
      const keys = within(await rowOf('Top one'))
        .getAllByRole('button')
        .map((key) => key.getAttribute('aria-label'));
      expect(keys).toEqual(['Add to Favorites']);
    });
  });

  describe('categories and filters', () => {
    it('shows the categories with presets and their counts, the subcategories of the one chosen', async () => {
      const { user } = setup();
      const categories = within(screen.getByRole('group', { name: 'Categories' }));
      expect(await categories.findByRole('button', { name: 'FX 30' })).toBeInTheDocument();
      expect(categories.getByRole('button', { name: 'All 40' })).toHaveAttribute('aria-pressed', 'true');
      expect(categories.getByRole('button', { name: 'Pad 5' })).toBeInTheDocument();
      // none: hidden
      expect(categories.queryByRole('button', { name: /^Bass/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Subcategories' })).not.toBeInTheDocument();

      await user.click(categories.getByRole('button', { name: 'FX 30' }));
      const subcategories = within(screen.getByRole('group', { name: 'Subcategories' }));
      expect(subcategories.getByRole('button', { name: 'Game 20' })).toBeInTheDocument();
      expect(subcategories.getByRole('button', { name: 'Magic 10' })).toBeInTheDocument();
      expect(subcategories.queryByRole('button', { name: /^Impact/ })).not.toBeInTheDocument();
      // a pad has no subcategories with presets
      await user.click(categories.getByRole('button', { name: 'Pad 5' }));
      expect(screen.queryByRole('group', { name: 'Subcategories' })).not.toBeInTheDocument();
    });

    it('shows the subcategories in the column under their category: the category chosen again is the whole of it', async () => {
      const { user } = setup();
      const categories = within(screen.getByRole('group', { name: 'Categories' }));
      await user.click(await categories.findByRole('button', { name: 'FX 30' }));
      // under its category, before the next one
      const rows = categories.getAllByRole('button').map((row) => row.textContent);
      expect(rows.slice(rows.indexOf('FX 30'), rows.indexOf('FX 30') + 3)).toEqual([
        'FX 30',
        'Game 20',
        'Magic 10',
      ]);

      await user.click(categories.getByRole('button', { name: 'Game 20' }));
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ category: 'fx', subcategory: 'game' })
        )
      );
      // its category still on
      expect(categories.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'true');
      expect(categories.getByRole('button', { name: 'Game 20' })).toHaveAttribute('aria-pressed', 'true');

      // (the list of the whole category asked for before: kept)
      listPresetsMock.mockClear();
      await user.click(categories.getByRole('button', { name: 'FX 30' }));
      expect(categories.getByRole('button', { name: 'Game 20' })).toHaveAttribute('aria-pressed', 'false');
      // again: it stays
      await user.click(categories.getByRole('button', { name: 'FX 30' }));
      expect(categories.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'true');

      // a subcategory chosen again: the whole category
      await user.click(categories.getByRole('button', { name: 'Magic 10' }));
      await user.click(categories.getByRole('button', { name: 'Magic 10' }));
      expect(categories.getByRole('button', { name: 'Magic 10' })).toHaveAttribute('aria-pressed', 'false');
      expect(categories.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'true');
      expect(listPresetsMock.mock.calls.map(([filter]) => filter.subcategory)).toEqual(['magic']);

      // All: no category
      await user.click(categories.getByRole('button', { name: 'All 40' }));
      expect(categories.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByRole('group', { name: 'Subcategories' })).not.toBeInTheDocument();
    });

    it('asks the list of a category of the server, the presets of ◀ ▶ those', async () => {
      const { user, presets } = setup();
      await rowOf('Top one');
      const { features } = recordAnalytics();
      listPresetsMock.mockResolvedValue({ items: [listItem('f1', 'Coin Grab')], nextCursor: null });
      await user.click(await screen.findByRole('button', { name: 'FX 30' }));
      expect(await rowOf('Coin Grab')).toBeInTheDocument();
      expect(screen.queryByText('Top one', { selector: '[data-preset] *' })).not.toBeInTheDocument();
      expect(listPresetsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'fx', subcategory: undefined, tags: [], features: [] })
      );

      await user.click(screen.getByRole('button', { name: 'Game 20' }));
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ category: 'fx', subcategory: 'game' })
        )
      );
      await user.click(await rowOf('Coin Grab'));
      await waitFor(() => expect(presets[0].$list.value.map(({ id }) => id)).toEqual(['f1']));
      expect(features()).toEqual(['preset:category', 'preset:open']);

      // All: every preset again (the list asked for before)
      await user.click(screen.getByRole('button', { name: 'All 40' }));
      expect(await rowOf('Top one')).toBeInTheDocument();
    });

    it('filters the lists by their character, what the presets do and whose they are: always open', async () => {
      const { user } = setup();
      const { features } = recordAnalytics();
      await rowOf('Top one');
      // what a filter does in its chips: in the order of the card, AI last
      expect(
        within(screen.getByRole('group', { name: 'Features' }))
          .getAllByRole('button')
          .map((key) => key.textContent)
      ).toEqual(['With clip', 'Tempo-sync', 'Mono', 'Glide', 'AI generated']);
      expect(
        within(screen.getByRole('group', { name: 'Origin' }))
          .getAllByRole('button')
          .map((key) => key.textContent)
      ).toEqual(['Any', 'Factory', 'Community']);

      await user.click(chip('Character', 'Dark'));
      await user.click(chip('Features', 'With clip'));
      await user.click(chip('Origin', 'Factory'));

      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ tags: ['dark'], features: ['clip'], origin: 'factory' })
        )
      );
      expect(chip('Origin', 'Any')).toHaveAttribute('aria-pressed', 'false');
      // (a feature told once)
      expect(features()).toEqual(['preset:tag', 'preset:filter']);
    });

    it('tells what a feature of the filter means on hover', async () => {
      const { user } = setup();
      await user.hover(chip('Features', 'Tempo-sync'));
      expect(
        await screen.findByText('Its LFOs, envelopes or effects move with the tempo')
      ).toBeInTheDocument();
      // (the card has no line under it: its name says it)
      await user.hover(chip('Features', 'AI generated'));
      expect(await screen.findByText('Made with AI')).toBeInTheDocument();
    });

    it('keeps the tags and features of a filter in the order of their lists, whatever the order chosen', async () => {
      const { user } = setup();
      await rowOf('Top one');
      await user.click(chip('Character', 'Wide'));
      await user.click(chip('Character', 'Dark'));
      await user.click(chip('Features', 'Mono'));
      await user.click(chip('Features', 'With clip'));
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ tags: ['dark', 'wide'], features: ['clip', 'mono'] })
        )
      );
      // one taken off: the others stay in their order
      await user.click(chip('Character', 'Dark'));
      await waitFor(() =>
        expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ tags: ['wide'] }))
      );
    });

    it('Clear all takes the character, the features and the origin off, the category stays', async () => {
      const { user } = setup();
      await rowOf('Top one');
      const clear = screen.getByRole('button', { name: 'Clear all' });
      expect(clear).toBeDisabled();
      await user.click(await screen.findByRole('button', { name: 'FX 30' }));
      await user.click(chip('Character', 'Dark'));
      await user.click(chip('Features', 'Glide'));
      await user.click(chip('Origin', 'Community'));
      expect(clear).toBeEnabled();

      // (the list of the whole category asked for before: kept)
      const asked = listPresetsMock.mock.calls.length;
      await user.click(clear);
      expect(chip('Character', 'Dark')).toHaveAttribute('aria-pressed', 'false');
      expect(chip('Features', 'Glide')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'FX 30' })).toHaveAttribute('aria-pressed', 'true');
      expect(listPresetsMock).toHaveBeenCalledTimes(asked);
      expect(chip('Origin', 'Any')).toHaveAttribute('aria-pressed', 'true');
      expect(clear).toBeDisabled();
    });
  });

  describe('the lists of this browser', () => {
    it('chooses a list by the tabs of the header, the one chosen lit and named in the search', async () => {
      const { user } = setup();
      await rowOf('Top one');
      const header = within(screen.getByTestId('preset-window')).getByRole('radiogroup', { name: 'Lists' });
      expect(
        within(header)
          .getAllByRole('radio')
          .map((key) => key.getAttribute('aria-label'))
      ).toEqual(['All presets', 'Favorites', 'Recent', 'Mine']);
      expect(listKey('All presets')).toHaveAttribute('aria-checked', 'true');

      for (const name of ['Favorites', 'Recent', 'Mine'] as const) {
        await user.click(listKey(name));
        expect(within(header).getAllByRole('radio', { checked: true })).toEqual([listKey(name)]);
        expect(screen.getByPlaceholderText(`Search ${name}`)).toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Sort' })).not.toBeInTheDocument();
      }
      // the one chosen again: it stays
      await user.click(listKey('Mine'));
      expect(listKey('Mine')).toHaveAttribute('aria-checked', 'true');

      await user.click(listKey('All presets'));
      expect(await rowOf('Top one')).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Sort' })).toBeInTheDocument();
    });

    it('adds a preset to Favorites with its star, lists them by its tab, the last first', async () => {
      const { user, presets } = setup();
      const { features } = recordAnalytics();
      await user.click(await rowKey('Top two', 'Add to Favorites'));
      await user.click(await rowKey('Top one', 'Add to Favorites'));
      expect(presets[0].$favorites.value).toEqual(['t1', 't2']);
      expect(JSON.parse(localStorage.getItem('presetFavorites') ?? '')).toEqual(['t1', 't2']);
      const star = await rowKey('Top one', 'Remove from Favorites');
      expect(star).toHaveAttribute('aria-pressed', 'true');
      // yellow
      expect(getComputedStyle(star).color).toBe(cssColor(theme.colors.thirdAccent));

      await user.click(listKey('Favorites'));
      expect(await rowOf('Own t1')).toBeInTheDocument();
      expect(getPresetsByIdsMock).toHaveBeenLastCalledWith(['t1', 't2']);
      expect(
        screen.getAllByText(/^Own/, { selector: '[data-preset] *' }).map((name) => name.textContent)
      ).toEqual(['Own t1', 'Own t2']);
      expect(features()).toEqual(['preset:favorites']);
      // how many it has
      expect(screen.getByRole('status')).toHaveTextContent('2 presets');

      await user.click(await rowKey('Own t1', 'Remove from Favorites'));
      expect(presets[0].$favorites.value).toEqual(['t2']);
    });

    it('keeps the rows it has while a changed list is asked for, a spinner under them for the rest', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['t1', 't2']));
      localStorage.setItem('presetRecent', JSON.stringify(['t2', 't3']));
      const { user } = setup();
      await user.click(listKey('Favorites'));
      expect(await rowOf('Own t1')).toBeInTheDocument();
      const never = () => new Promise<never>(() => undefined);

      // a star taken off: the rest as it was, no spinner
      getPresetsByIdsMock.mockImplementationOnce(never);
      await user.click(await rowKey('Own t1', 'Remove from Favorites'));
      expect(getPresetsByIdsMock).toHaveBeenLastCalledWith(['t2']);
      expect(screen.queryByText('Own t1', { selector: '[data-preset] *' })).not.toBeInTheDocument();
      expect(await rowOf('Own t2')).toBeInTheDocument();
      expect(screen.queryByLabelText('Loading')).not.toBeInTheDocument();

      // another list: the rows known, the spinner for those to come, never the note of an empty list
      getPresetsByIdsMock.mockImplementationOnce(never);
      await user.click(listKey('Recent'));
      expect(await screen.findByLabelText('Loading')).toBeInTheDocument();
      expect(await rowOf('Own t2')).toBeInTheDocument();
      expect(screen.queryByText('No presets opened yet')).not.toBeInTheDocument();
      // no number while it loads
      expect(screen.getByRole('status')).toHaveTextContent(/^$/);
    });

    it('lists the presets opened in Recent, those saved from this browser in Mine', async () => {
      setEditToken('m1', 'token-of-m1-0123456789');
      const { user } = setup();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(getPresetMock).toHaveBeenCalledWith('t2'));

      await user.click(listKey('Recent'));
      expect(await rowOf('Own t2')).toBeInTheDocument();
      // (the preset opened on start by itself is not)
      expect(getPresetsByIdsMock).toHaveBeenLastCalledWith(['t2']);

      await user.click(listKey('Mine'));
      expect(await rowOf('Own m1')).toBeInTheDocument();
      expect(getPresetsByIdsMock).toHaveBeenLastCalledWith(['m1']);
    });

    it('keeps the order of Recent while it is open, asked for as a set: an opening moves no row, asks nothing', async () => {
      localStorage.setItem('presetRecent', JSON.stringify(['t1', 't2']));
      const { user, presets } = setup();
      const names = () =>
        screen.getAllByText(/^Own/, { selector: '[data-preset] *' }).map((name) => name.textContent);
      await user.click(listKey('Recent'));
      expect(await rowOf('Own t1')).toBeInTheDocument();
      await user.click(await rowOf('Own t2'));
      await waitFor(() => expect(presets[0].$recent.value).toEqual(['t2', 't1']));
      expect(names()).toEqual(['Own t1', 'Own t2']);

      // open again: the last opened first
      await user.click(listKey('All presets'));
      await user.click(listKey('Recent'));
      expect(await rowOf('Own t2')).toBeInTheDocument();
      expect(names()).toEqual(['Own t2', 'Own t1']);
      expect(getPresetsByIdsMock).toHaveBeenCalledTimes(1);
    });

    it('shows a list of this browser in place of every preset, without the sort: filtered here, by its category and the search', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['p1', 'p2']));
      getPresetsByIdsMock.mockResolvedValue([
        listItem('p1', 'Deep Sub', { category: 'pad' }),
        listItem('p2', 'Laser', { category: 'fx', description: 'pew pew' }),
      ]);
      const { user } = setup();
      await rowOf('Top one');
      const asked = listPresetsMock.mock.calls.length;

      await user.click(listKey('Favorites'));
      expect(await rowOf('Deep Sub')).toBeInTheDocument();
      expect(screen.queryByText('Top one', { selector: '[data-preset] *' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'FX 1' }));
      expect(screen.queryByText('Deep Sub', { selector: '[data-preset] *' })).not.toBeInTheDocument();
      expect(await rowOf('Laser')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^1 preset$/);

      await user.click(screen.getByRole('button', { name: 'All 2' }));
      await user.type(screen.getByPlaceholderText('Search Favorites'), 'pew');
      await waitFor(() =>
        expect(screen.queryByText('Deep Sub', { selector: '[data-preset] *' })).not.toBeInTheDocument()
      );
      expect(await rowOf('Laser')).toBeInTheDocument();
      expect(listPresetsMock).toHaveBeenCalledTimes(asked);

      // All: every preset, by the sort chosen
      await user.clear(screen.getByPlaceholderText('Search Favorites'));
      await user.click(listKey('All presets'));
      expect(screen.getByPlaceholderText('Search all presets')).toBeInTheDocument();
      expect(await rowOf('Top one')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Popular' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('shows the categories of a list of this browser: those it has, how many of it in each', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['p1', 'p2', 'p3', 'p4']));
      getPresetsByIdsMock.mockResolvedValue([
        listItem('p1', 'Deep Sub', { category: 'pad' }),
        listItem('p2', 'Coin', { category: 'fx', subcategory: 'game' }),
        listItem('p3', 'Laser', { category: 'fx' }),
        listItem('p4', 'Plain'),
      ]);
      const { user } = setup();
      const categories = within(screen.getByRole('group', { name: 'Categories' }));
      expect(await categories.findByRole('button', { name: 'FX 30' })).toBeInTheDocument();

      await user.click(listKey('Favorites'));
      expect(await categories.findByRole('button', { name: 'FX 2' })).toBeInTheDocument();
      expect(categories.getAllByRole('button').map((row) => row.textContent)).toEqual([
        'All 4',
        'Pad 1',
        'FX 2',
      ]);
      await user.click(categories.getByRole('button', { name: 'FX 2' }));
      const subcategories = within(screen.getByRole('group', { name: 'Subcategories' }));
      expect(subcategories.getAllByRole('button').map((row) => row.textContent)).toEqual(['Game 1']);

      // a category chosen that the list hasn't: shown, none of it
      await user.click(categories.getByRole('button', { name: 'Pad 1' }));
      await user.click(listKey('Recent'));
      expect(await categories.findByRole('button', { name: 'Pad 0' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      expect(categories.getAllByRole('button').map((row) => row.textContent)).toEqual(['All 0', 'Pad 0']);

      // every preset: its counts again
      await user.click(listKey('All presets'));
      expect(await categories.findByRole('button', { name: 'FX 30' })).toBeInTheDocument();
    });

    it('shows no counts while another list is asked for, not those of the presets both lists have', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['p1', 'p2']));
      localStorage.setItem('presetRecent', JSON.stringify(['p2', 'p3']));
      const rows: Record<string, PresetListItem> = {
        p1: listItem('p1', 'Deep Sub', { category: 'pad' }),
        p2: listItem('p2', 'Coin', { category: 'fx' }),
        p3: listItem('p3', 'Growl', { category: 'bass' }),
      };
      let answer = () => undefined as void;
      getPresetsByIdsMock.mockImplementation((ids) => {
        const found = ids.map((id) => rows[id]);
        if (!ids.includes('p3')) return Promise.resolve(found);
        return new Promise((resolve) => (answer = () => resolve(found)));
      });
      const { user } = setup();
      const categories = within(screen.getByRole('group', { name: 'Categories' }));
      await user.click(listKey('Favorites'));
      expect(await categories.findByRole('button', { name: 'Pad 1' })).toBeInTheDocument();

      // Recent asked for: every category, no counts (the rows of Favorites stand in for it)
      await user.click(listKey('Recent'));
      expect(await categories.findByRole('button', { name: 'All' })).toBeInTheDocument();
      expect(categories.getByRole('button', { name: 'Bass' })).toBeInTheDocument();

      await act(async () => answer());
      expect(await categories.findByRole('button', { name: 'All 2' })).toBeInTheDocument();
      expect(categories.getAllByRole('button').map((row) => row.textContent)).toEqual([
        'All 2',
        'Bass 1',
        'FX 1',
      ]);
    });

    it('filters a list of this browser by its character too, the note of no presets', async () => {
      localStorage.setItem('presetFavorites', JSON.stringify(['p1']));
      getPresetsByIdsMock.mockResolvedValue([listItem('p1', 'Deep Sub', { category: 'pad' })]);
      const { user } = setup();
      await user.click(listKey('Favorites'));
      expect(await rowOf('Deep Sub')).toBeInTheDocument();
      await user.click(chip('Character', 'Dark'));
      expect(screen.queryByText('Deep Sub', { selector: '[data-preset] *' })).not.toBeInTheDocument();
      expect(screen.getByText('No presets')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('0 presets');
    });

    it('tells an empty list of this browser how to fill it', async () => {
      const { user } = setup();
      await user.click(listKey('Favorites'));
      expect(
        await screen.findByText('No favorites yet: the star of a preset adds it here')
      ).toBeInTheDocument();
      expect(getPresetsByIdsMock).not.toHaveBeenCalled();
    });
  });

  describe('Edit info', () => {
    it('is offered for the presets saved from this browser: it saves the info of the one selected', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const info = { ...EMPTY_PRESET_INFO, category: 'pad' as const, tags: ['warm' as const] };
      jest.mocked(updatePresetInfo).mockResolvedValue({ id: 't2', name: 'Top two', info, private: false });
      const opened = { ...EMPTY_PRESET_INFO, description: 'A warm pad for chords' };
      getPresetMock.mockImplementation(async (id) => ({ ...(await fakePreset(id)), info: opened }));
      const { user, presets } = setup();
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
      expect(card().getByRole('button', { name: 'Edit info' })).toBeDisabled();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled());
      await user.click(card().getByRole('button', { name: 'Edit info' }));

      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      // its description as it is
      expect(dialog.getByLabelText('Description')).toHaveValue('A warm pad for chords');
      await user.click(
        within(dialog.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Pad' })
      );
      await user.click(
        within(dialog.getByRole('group', { name: 'Tags' })).getByRole('button', { name: 'Dark' })
      );
      await user.clear(dialog.getByLabelText('Description'));
      await user.click(dialog.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(updatePresetInfo).toHaveBeenCalledWith('t2', {
          editToken: 'token-of-t2-0123456789',
          info: { category: 'pad', subcategory: null, description: null, tags: ['dark'] },
        })
      );
      await waitFor(() =>
        expect(presets[0].$top.value?.find(({ id }) => id === 't2')).toMatchObject({ tags: ['warm'] })
      );
    });

    it('edits the preset opened with its info as known, not as its row loaded before a Save changed it', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const { user, presets } = setup();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      const info = {
        category: 'pad' as const,
        subcategory: 'warm',
        description: 'Soft and slow',
        tags: ['dark' as const],
      };
      act(() => presets[1].setSaved({ id: 't2', name: 'Preset t2', info }));
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      expect(dialog.getByLabelText('Description')).toHaveValue('Soft and slow');
    });

    it('waits for the info of the preset opening that no row has: never edited as empty', async () => {
      setEditToken('m1', 'token-of-m1-0123456789');
      const { user, presets } = setup();
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
      let resolve: (preset: Preset) => void = () => undefined;
      getPresetMock.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      // (a link, ◀ ▶ of the header: no row of the list nor of the popular ones)
      act(() => void presets[1].loadById('m1'));
      await waitFor(() => expect(presets[0].$opening.value?.id).toBe('m1'));
      const edit = card().getByRole('button', { name: 'Edit info' });
      expect(edit).toBeDisabled();
      await user.hover(edit.parentElement as HTMLElement);
      expect(await screen.findByText('Loading its info…')).toBeInTheDocument();

      const info = { ...EMPTY_PRESET_INFO, description: 'Mine to edit' };
      await act(async () => resolve({ ...(await fakePreset('m1')), info }));
      await waitFor(() => expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled());
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      expect(dialog.getByLabelText('Description')).toHaveValue('Mine to edit');
    });

    it('changes its rows in the lists loaded, not asked for again; the counts again where it moved', async () => {
      setEditToken('a1', 'token-of-a1-0123456789');
      const info = { ...EMPTY_PRESET_INFO, category: 'pad' as const };
      jest.mocked(updatePresetInfo).mockResolvedValue({ id: 'a1', name: 'All one', info, private: false });
      listPresetsMock.mockResolvedValue({ items: [listItem('a1', 'All one')], nextCursor: null });
      const { user, queryClient } = setup();
      await user.click(await rowOf('All one'));
      await waitFor(() => expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled());
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      await user.click(
        within(dialog.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Pad' })
      );
      await user.click(dialog.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(getPresetCountsMock).toHaveBeenCalledTimes(2));
      const [[, list]] = queryClient.getQueriesData<InfiniteData<PresetsPage>>({
        queryKey: ['presets', 'list'],
      });
      expect(list?.pages[0].items[0]).toMatchObject({ id: 'a1', category: 'pad' });
      expect(listPresetsMock).toHaveBeenCalledTimes(1);
      // the card tells it
      expect(card().getByText('Pad')).toBeInTheDocument();
    });

    it('refuses a description with a link', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const { user } = setup();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled());
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      await user.type(dialog.getByLabelText('Description'), ' at www.spam.io');
      expect(dialog.getByText('No links in the description, please')).toBeInTheDocument();
      expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    });
  });

  describe('the clip of a row', () => {
    beforeEach(() => getPresetMock.mockImplementation((id) => (id === 't1' ? fakePreset(id) : withClip(id))));

    it('opens the preset and plays its clip once its sound plays, the window open; Stop ends it', async () => {
      const { user, presets, track } = setup();
      const { features } = recordAnalytics();
      const [, { auditionClip, playAudition, endAudition }] = track;
      await user.click(await rowKey('Top two', 'Play its clip'));

      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(auditionClip).toHaveBeenCalledWith(CLIP);
      expect(playAudition).toHaveBeenCalledTimes(1);
      expect(presets[0].$list.value).toEqual(top);
      expect(await rowKey('Top two', 'Stop its clip')).toHaveAttribute('aria-pressed', 'true');
      expect(features()).toEqual(['preset:audition']);

      await user.click(await rowKey('Top two', 'Stop its clip'));
      expect(endAudition).toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
      expect(await rowKey('Top two', 'Play its clip')).toHaveAttribute('aria-pressed', 'false');
      // the preset stays
      expect(presets[0].$current.value?.id).toBe('t2');
      expect(presets[0].$browserOpen.value).toBe(true);
    });

    it('switches to the clip of another row with its Play', async () => {
      const { user, presets, track } = setup();
      const [, { auditionClip, endAudition }] = track;
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      await user.click(await rowKey('Top three', 'Play its clip'));

      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(auditionClip).toHaveBeenCalledTimes(2);
      // (the clip of the track stays aside: not given back between them)
      expect(endAudition).not.toHaveBeenCalled();
      expect(await rowKey('Top three', 'Stop its clip')).toBeInTheDocument();
      expect(await rowKey('Top two', 'Play its clip')).toBeInTheDocument();
    });

    it('stops with a click on a row; the window closed leaves it to the track (it plays on where the track was free)', async () => {
      const { user, presets, track } = setup();
      const [{ $playing }, { endAudition, keepAudition }] = track;
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));

      await user.click(await rowOf('Top one'));
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(presets[0].$auditioning.value).toBeNull();
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));

      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect($playing.value).toBe(true));
      act(() => presets[1].setBrowserOpen(false));
      expect(keepAudition).toHaveBeenCalledTimes(1);
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(presets[0].$auditioning.value).toBeNull();
      expect($playing.value).toBe(true);
    });

    it('is left to the track as the piano roll opens over the synth: the window closes', async () => {
      const { user, presets, track } = setup();
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      act(() => track[1].setRollOpen(true));
      expect(screen.queryByTestId('preset-window')).not.toBeInTheDocument();
      expect(track[1].keepAudition).toHaveBeenCalledTimes(1);
      expect(track[1].endAudition).not.toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
    });

    it('has no tooltip of its own', async () => {
      const { user } = setup();
      await user.hover(await rowKey('Top two', 'Play its clip'));
      act(() => jest.advanceTimersByTime(3000));
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    it('is off while REC records or a MIDI Clock leads the tempo, saying why', async () => {
      const track = fakeTrack();
      const { user } = setup({ track });
      act(() => track[0].$auditionBlocked.next('rec'));
      const key = await rowKey('Top two', 'Play its clip');
      expect(key).toBeDisabled();
      await user.hover(key.parentElement as HTMLElement);
      expect(await screen.findByText('Not while REC records')).toBeInTheDocument();

      act(() => track[0].$auditionBlocked.next('midi'));
      await user.hover(key.parentElement as HTMLElement);
      expect(await screen.findByText('Not while a MIDI Clock leads the tempo')).toBeInTheDocument();
      expect(key).toBeDisabled();
    });
  });

  describe('keys', () => {
    beforeEach(() => getPresetMock.mockImplementation((id) => (id === 't1' ? fakePreset(id) : withClip(id))));

    // the browser open on the preset opened on start (the first popular one)
    const ready = async (id = 't1', track = fakeTrack()) => {
      const result = setup({ track });
      await waitFor(() => expect(result.presets[0].$current.value?.id).toBe(id));
      getPresetMock.mockClear();
      return result;
    };
    const isLit = async (name: string) => expect(await rowOf(name)).toHaveAttribute('aria-current', 'true');

    it('the arrows open the next and the one before of the list, lit at once, the row shown', async () => {
      const scrollIntoView = jest.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      const { user, presets } = await ready();
      const { features } = recordAnalytics();
      let resolve: (preset: Preset) => void = () => undefined;
      getPresetMock.mockImplementationOnce(() => new Promise((r) => (resolve = r)));

      await user.keyboard('{ArrowDown}');
      expect(getPresetMock).toHaveBeenLastCalledWith('t2');
      // lit while it opens, the current one still the first
      await isLit('Top two');
      expect(presets[0].$current.value?.id).toBe('t1');
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(await rowOf('Top two'));
      await act(async () => resolve(await withClip('t2')));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$list.value).toEqual(top);
      expect(features()).toEqual(['preset:open']);

      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      // the end of the list: no step
      await user.keyboard('{ArrowRight}');
      expect(getPresetMock).toHaveBeenCalledTimes(2);
      await user.keyboard('{ArrowUp}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      await user.keyboard('{ArrowLeft}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
      await user.keyboard('{ArrowLeft}');
      expect(getPresetMock).toHaveBeenCalledTimes(4);
      // (no clip played: Play is off)
      expect(presets[0].$auditioning.value).toBeNull();
      // @ts-expect-error jsdom has none
      delete Element.prototype.scrollIntoView;
    });

    it('↓ on the last row loaded loads the next page first, its first preset opens; the presses meanwhile none', async () => {
      let resolve: (page: PresetsPage) => void = () => undefined;
      listPresetsMock
        .mockResolvedValueOnce({ items: top, nextCursor: 'cursor-1', total: 5 })
        .mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      const { user, presets } = await ready();
      await rowOf('Top three');
      for (const id of ['t2', 't3']) {
        await user.keyboard('{ArrowDown}');
        await waitFor(() => expect(presets[0].$current.value?.id).toBe(id));
      }
      getPresetMock.mockClear();

      await user.keyboard('{ArrowDown}');
      await user.keyboard('{ArrowDown}');
      expect(listPresetsMock).toHaveBeenCalledTimes(2);
      expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
      expect(getPresetMock).not.toHaveBeenCalled();
      await act(async () =>
        resolve({ items: [listItem('a4', 'All four'), listItem('a5', 'All five')], nextCursor: null })
      );
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('a4'));
      await isLit('All four');
      // one step: the press while it loaded took none
      expect(getPresetMock.mock.calls).toEqual([['a4']]);
    });

    it('↓ on the last row loaded opens nothing if another list is chosen while the next page loads', async () => {
      let resolve: (page: PresetsPage) => void = () => undefined;
      listPresetsMock
        .mockResolvedValueOnce({ items: top, nextCursor: 'cursor-1', total: 5 })
        .mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      const { user, presets } = await ready();
      await rowOf('Top three');
      for (const id of ['t2', 't3']) {
        await user.keyboard('{ArrowDown}');
        await waitFor(() => expect(presets[0].$current.value?.id).toBe(id));
      }
      getPresetMock.mockClear();
      const list = presets[0].$list.value;

      await user.keyboard('{ArrowDown}');
      expect(listPresetsMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cursor-1' }));
      await user.click(listKey('Favorites'));
      await act(async () =>
        resolve({ items: [listItem('a4', 'All four'), listItem('a5', 'All five')], nextCursor: null })
      );
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(presets[0].$current.value?.id).toBe('t3');
      // ◀ ▶ keep the list they had
      expect(presets[0].$list.value).toBe(list);
    });

    it('the arrows go down Recent as it was when it opened: an opening takes no row up', async () => {
      localStorage.setItem('presetRecent', JSON.stringify(['r1', 'r2', 'r3']));
      const { user, presets } = await ready();
      await user.click(listKey('Recent'));
      expect(await rowOf('Own r1')).toBeInTheDocument();
      for (const id of ['r1', 'r2', 'r3']) {
        await user.keyboard('{ArrowDown}');
        await waitFor(() => expect(presets[0].$current.value?.id).toBe(id));
      }
      expect(presets[0].$recent.value).toEqual(['r3', 'r2', 'r1']);
    });

    it('a list without the preset opened starts from its first or its last', async () => {
      localStorage.setItem('presetRecent', JSON.stringify(['r1', 'r2']));
      const { user, presets } = await ready();
      await user.click(listKey('Recent'));
      expect(await rowOf('Own r2')).toBeInTheDocument();
      await user.keyboard('{ArrowUp}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('r2'));
    });

    it('the search field takes all but the up and down arrows', async () => {
      const { user, presets } = await ready();
      await user.click(screen.getByPlaceholderText('Search all presets'));
      await user.keyboard('{ArrowRight}');
      expect(getPresetMock).not.toHaveBeenCalled();
      await user.keyboard(' ');
      expect(screen.getByPlaceholderText('Search all presets')).toHaveValue(' ');
      expect(presets[0].$auditioning.value).toBeNull();

      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
    });

    it('another field (the value typed into a knob of the card) keeps its up and down arrows', async () => {
      const { user, presets } = await ready();
      const knobField = document.body.appendChild(document.createElement('input'));
      await user.click(knobField);
      await user.keyboard('{ArrowDown}{ArrowUp}');
      knobField.remove();
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(presets[0].$current.value?.id).toBe('t1');
    });

    // a track with notes in its loop
    const looping = () => {
      const track = fakeTrack();
      track[0].$clip.next({ ...track[0].$clip.value, notes: [[0, 480, 60, 100]] });
      return track;
    };

    it('Space plays the clip of the selected preset and stops it; nothing without one nor notes in the track', async () => {
      const { user, presets, track } = await ready();
      const [, { auditionClip, playAudition, holdAudition, endAudition, play }] = track;
      await user.keyboard(' ');
      expect(holdAudition).not.toHaveBeenCalled();
      expect(play).not.toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();

      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      const { features } = recordAnalytics();
      await user.keyboard(' ');
      await waitFor(() => expect(playAudition).toHaveBeenCalledTimes(1));
      expect(auditionClip).toHaveBeenCalledWith(CLIP);
      expect(presets[0].$auditioning.value).toBe('t2');
      expect(await rowKey('Top two', 'Stop its clip')).toHaveAttribute('aria-pressed', 'true');
      expect(features()).toEqual(['preset:audition']);

      await user.keyboard(' ');
      expect(presets[0].$auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);
    });

    it('keeps playing as the arrows step: a preset without a clip opens silent, the next one plays', async () => {
      listing([
        listItem('c1', 'Clip one', { features: ['clip'] }),
        listItem('n1', 'No clip'),
        listItem('c2', 'Clip two', { features: ['clip'] }),
      ]);
      getPresetMock.mockImplementation((id) => (id === 'n1' ? fakePreset(id) : withClip(id)));
      const { user, presets, track } = await ready('c1');
      const [, { auditionClip, endAudition }] = track;
      await user.keyboard(' ');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('c1'));

      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('n1'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);

      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('c2'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('c2'));
      expect(auditionClip).toHaveBeenCalledTimes(2);

      // Space: Play off, the arrows open alone
      await user.keyboard(' ');
      expect(presets[0].$auditioning.value).toBeNull();
      await user.keyboard('{ArrowUp}{ArrowUp}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('c1'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(auditionClip).toHaveBeenCalledTimes(2);
    });

    it('Space plays the loop of the track under a preset without a clip, and stops it', async () => {
      const { user, presets, track } = await ready('t1', looping());
      const [{ $armed }, { play, stop, holdAudition }] = track;
      await user.keyboard(' ');
      expect(play).toHaveBeenCalledTimes(1);
      expect($armed.value).toBe(true);
      expect(holdAudition).not.toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();

      await user.keyboard(' ');
      expect(stop).toHaveBeenCalledTimes(1);
      expect($armed.value).toBe(false);
    });

    it('keeps playing as the arrows step: the loop of the track under a preset without a clip', async () => {
      listing([
        listItem('c1', 'Clip one', { features: ['clip'] }),
        listItem('n1', 'No clip'),
        listItem('n2', 'No clip two'),
        listItem('c2', 'Clip two', { features: ['clip'] }),
      ]);
      getPresetMock.mockImplementation((id) => (id.startsWith('n') ? fakePreset(id) : withClip(id)));
      const { user, presets, track } = await ready('c1', looping());
      const [{ $armed }, { play, stop, endAudition, holdAudition }] = track;
      await user.keyboard(' ');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('c1'));

      // the clip heard ends, the loop of the track plays
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('n1'));
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(play).toHaveBeenCalledTimes(1);
      expect($armed.value).toBe(true);
      // it plays on
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('n2'));
      expect(play).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();

      // the clip of the next one takes its place
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('c2'));
      expect(holdAudition).toHaveBeenCalledTimes(2);

      await user.keyboard(' ');
      expect(presets[0].$auditioning.value).toBeNull();
      expect($armed.value).toBe(false);
    });

    it('leaves a loop the track plays already to the arrows; Space stops it', async () => {
      const track = looping();
      track[0].$armed.next(true);
      const { user, presets } = await ready('t1', track);
      const [{ $armed }, { play, stop }] = track;
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(play).not.toHaveBeenCalled();
      expect($armed.value).toBe(true);

      await user.keyboard(' ');
      expect(stop).toHaveBeenCalledTimes(1);
      expect($armed.value).toBe(false);
    });

    it('Play goes off with a click on a row and with its Stop', async () => {
      const { user, presets } = await ready();
      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      await user.click(await rowOf('Top one'));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t1'));
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$auditioning.value).toBeNull();

      await user.click(await rowKey('Top two', 'Play its clip'));
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      await user.click(await rowKey('Top two', 'Stop its clip'));
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(presets[0].$auditioning.value).toBeNull();
    });

    it('Play goes off with ◀ ▶ of the header: the clip heard ends, the arrows open alone', async () => {
      const { user, presets, track } = await ready();
      const [, { endAudition }] = track;
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      await user.keyboard(' ');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));

      await act(async () => presets[1].next());
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(endAudition).toHaveBeenCalledTimes(1);
      expect(await rowKey('Top three', 'Play its clip')).toHaveAttribute('aria-pressed', 'false');

      await user.keyboard('{ArrowUp}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$auditioning.value).toBeNull();
      // Space plays the clip of the selected one
      await user.keyboard(' ');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
    });

    it('Play goes off with the Stop of the track (the clip right of the keys): the arrows open alone', async () => {
      const { user, presets, track } = await ready();
      const [, { auditionClip, stop }] = track;
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      await user.keyboard(' ');
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      expect(auditionClip).toHaveBeenCalledTimes(1);

      act(() => stop());
      expect(presets[0].$auditioning.value).toBeNull();
      expect(presets[0].$browserPlay.value).toBe(false);
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(auditionClip).toHaveBeenCalledTimes(1);
    });

    it('Play goes off with the Stop of the track off the loop Space played: the arrows open alone', async () => {
      const { user, presets, track } = await ready('t1', looping());
      const [{ $armed }, { play, stop, auditionClip }] = track;
      await user.keyboard(' ');
      expect(play).toHaveBeenCalledTimes(1);

      act(() => stop());
      expect($armed.value).toBe(false);
      expect(presets[0].$browserPlay.value).toBe(false);
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
      expect(presets[0].$auditioning.value).toBeNull();
      expect(auditionClip).not.toHaveBeenCalled();
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('takes one step a press: the auto-repeat of a key held is dropped', async () => {
      await ready();
      fireEvent.keyDown(document.body, { key: 'ArrowDown', repeat: true });
      fireEvent.keyDown(document.body, { key: ' ', repeat: true });
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it('takes Space from the page and from a focused key, never from a field', async () => {
      await ready();
      const space = (target: Element) => {
        const event = createEvent.keyDown(target, { key: ' ' });
        fireEvent(target, event);
        return event.defaultPrevented;
      };
      // (the Space of the track skips it)
      expect(space(document.body)).toBe(true);
      expect(space(within(screen.getByTestId('preset-window')).getByRole('button', { name: 'Close' }))).toBe(
        true
      );
      expect(space(screen.getByPlaceholderText('Search all presets'))).toBe(false);
    });

    it('Escape closes the window, from the search too; not one another key took (a menu, MIDI Learn)', async () => {
      const { presets } = await ready();
      const taken = createEvent.keyDown(document.body, { key: 'Escape' });
      taken.preventDefault();
      fireEvent(document.body, taken);
      expect(presets[0].$browserOpen.value).toBe(true);

      const escape = createEvent.keyDown(screen.getByPlaceholderText('Search all presets'), {
        key: 'Escape',
      });
      fireEvent(screen.getByPlaceholderText('Search all presets'), escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(presets[0].$browserOpen.value).toBe(false);
    });

    it('leaves its keys to an input method composing in the search: Escape drops the candidates, the arrows choose one', async () => {
      const { presets } = await ready();
      const search = screen.getByPlaceholderText('Search all presets');
      const composing = (key: string) => {
        const event = createEvent.keyDown(search, { key, isComposing: true });
        fireEvent(search, event);
        return event.defaultPrevented;
      };
      expect(composing('ArrowDown')).toBe(false);
      expect(composing('Escape')).toBe(false);
      expect(presets[0].$browserOpen.value).toBe(true);
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it('does nothing while Edit info is open, nor with the window closed', async () => {
      setEditToken('t1', 'token-of-t1-0123456789');
      const { user, presets } = await ready();
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit info' });
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      fireEvent.keyDown(document.body, { key: ' ' });
      // Escape closes the dialog alone
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(presets[0].$browserOpen.value).toBe(true);

      act(() => presets[1].setBrowserOpen(false));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit info' })).toBeNull());
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      fireEvent.keyDown(document.body, { key: ' ' });
      expect(getPresetMock).not.toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
    });
  });
});
