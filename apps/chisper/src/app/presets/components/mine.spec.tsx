import type { ReactElement } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { OwnPresetItem } from '@chisper/preset-schema';
import { recordAnalytics } from '../../../test-utils/analytics';
import { fakeAccount, fakeTrack } from '../../../test-utils/models';
import {
  answerPresets,
  card,
  listKey,
  ownItem,
  renderBrowser,
  rowOf,
} from '../../../test-utils/preset-browser';
import { SIGNED_IN_TOAST } from '../../account/hooks/use-signed-in';
import type { AccountModule } from '../../account/modules/account';
import { listItem } from '../../../test-utils/presets-fixtures';
import { renderWithPresets } from '../../../test-utils/presets-wrapper';
import {
  claimBrowser,
  deletePresets,
  getMine,
  getPresetsByIds,
  isNameAvailable,
  setPresetsVisibility,
  updatePresetInfo,
} from '../services';
import { PresetBrowser } from './preset-browser';
import { claimedText, linkMissingText, PresetToasts } from './preset-toasts';

jest.mock('../services', () => ({
  ...jest.requireActual('../services'),
  claimBrowser: jest.fn(),
  deletePresets: jest.fn(),
  getMine: jest.fn(),
  getPreset: jest.fn(),
  getPresetCounts: jest.fn(),
  getPresetsByIds: jest.fn(),
  getTopPresets: jest.fn(),
  isNameAvailable: jest.fn(),
  listPresets: jest.fn(),
  queryPreset: jest.fn(),
  reportPreset: jest.fn(),
  setFavorite: jest.fn(),
  setPresetsVisibility: jest.fn(),
  sharePreset: jest.fn(),
  updatePresetInfo: jest.fn(),
}));

const user = { email: 'a@b.c', name: null, method: 'email' as const };

const DAY_MS = 24 * 60 * 60 * 1000;

const own: OwnPresetItem[] = [
  ownItem('m1', 'Night lock', { private: true, category: 'pad', subcategory: 'warm' }),
  ownItem('m2', 'Sun pad', { uniqueUsers: 12, pack: { slug: 'house', name: 'House Loops' } }),
  ownItem('m3', 'Quiet bass', { category: 'bass' }),
];

// the browser of an account signed in (or a guest where accounts are), on Mine
const openMine = async (signedIn = true) => {
  const account = fakeAccount(signedIn ? user : null);
  const result = renderBrowser(<PresetBrowser bottom={0} />, { account });
  await act(async () => undefined);
  await result.user.click(listKey('Mine'));
  return { ...result, account };
};

const visibilityChip = async (name: string) =>
  within(await rowOf(name)).getByRole('button', { name: /make it/ });

beforeEach(() => {
  jest.useFakeTimers();
  answerPresets();
  jest.mocked(getMine).mockResolvedValue({ presets: own, favorites: [] });
  jest.mocked(isNameAvailable).mockResolvedValue({ available: true });
});
afterEach(() => jest.useRealTimers());

describe('Mine of a guest', () => {
  it('invites to sign in, tells when each preset is deleted', async () => {
    localStorage.setItem('presetEditTokens', JSON.stringify({ g1: 'token-of-g1', g2: 'token-of-g2' }));
    jest
      .mocked(getPresetsByIds)
      .mockResolvedValue([
        listItem('g1', 'Fading pad', { expires: new Date(Date.now() + 87.5 * DAY_MS).toISOString() }),
        listItem('g2', 'Loved lead', { expires: null }),
      ]);
    const { user: events, account, presets } = await openMine(false);
    const invite = screen.getByTestId('mine-invite');
    expect(within(invite).getByText('Keep your presets in your profile')).toBeInTheDocument();
    await events.click(within(invite).getByRole('button', { name: 'Sign in' }));
    expect(account[1].openSignIn).toHaveBeenCalled();

    expect(screen.getByText('Saved from this browser')).toBeInTheDocument();
    const heads = screen
      .getAllByRole('columnheader')
      .map((head) => head.textContent || head.getAttribute('aria-label'));
    expect(heads).toEqual(['#', 'Clip', 'Name', 'Type', 'Listeners', 'Deleted']);
    expect(within(await rowOf('Fading pad')).getByText('in 88 days')).toBeInTheDocument();
    expect(within(await rowOf('Loved lead')).getByText('Kept: has listeners')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('2 presets saved from this browser');

    await events.click(await rowOf('Fading pad'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('g1'));
    expect(card().getByText('Deleted in 88 days')).toBeInTheDocument();
    expect(card().getByRole('button', { name: 'Sign in to keep it' })).toBeInTheDocument();
    localStorage.clear();
  });

  it('loads Mine of the account while a sign-in takes what this browser kept, never tells it failed', async () => {
    localStorage.setItem('presetEditTokens', JSON.stringify({ m1: 'token-of-m1' }));
    jest.mocked(getPresetsByIds).mockResolvedValue([listItem('m1', 'Night lock')]);
    let answer: (claimed: { presets: number; clips: number; favorites: number }) => void = () => undefined;
    jest.mocked(claimBrowser).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { account } = await openMine(false);
    expect(await rowOf('Night lock')).toBeInTheDocument();

    await act(async () => account[0].$user.next(user));
    expect(claimBrowser).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(getMine).not.toHaveBeenCalled();

    await act(async () => answer({ presets: 1, clips: 0, favorites: 0 }));
    expect(await rowOf('Sun pad')).toBeInTheDocument();
    expect(getMine).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    localStorage.clear();
  });

  it('tells over Mine what a first sign-in took until its ×, and no more after a sign-out', async () => {
    localStorage.setItem('presetEditTokens', JSON.stringify({ m1: 'token-of-m1' }));
    localStorage.setItem('presetFavorites', JSON.stringify(['f1', 'f2']));
    jest.mocked(getPresetsByIds).mockResolvedValue([listItem('m1', 'Night lock')]);
    jest.mocked(claimBrowser).mockResolvedValue({ presets: 2, clips: 0, favorites: 5 });
    const { user: events, account } = await openMine(false);
    await rowOf('Night lock');
    expect(screen.queryByTestId('claim-note')).not.toBeInTheDocument();

    await act(async () => account[0].$user.next(user));
    const note = await screen.findByTestId('claim-note');
    expect(note).toHaveTextContent(
      'Added at your first sign-in: 2 presets saved in this browser and 5 favorites.'
    );
    await events.click(within(note).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('claim-note')).not.toBeInTheDocument();

    localStorage.setItem('presetEditTokens', JSON.stringify({ m1: 'token-of-m1' }));
    await act(async () => account[0].$user.next(null));
    await act(async () => account[0].$user.next(user));
    expect(await screen.findByTestId('claim-note')).toBeInTheDocument();
    await act(async () => account[0].$user.next(null));
    expect(screen.queryByTestId('claim-note')).not.toBeInTheDocument();
    localStorage.clear();
  });

  it('edits the info of a preset a sign-in took by the session, the presets of the account not loaded yet', async () => {
    localStorage.setItem('presetEditTokens', JSON.stringify({ m1: 'token-of-m1-0123456789' }));
    jest.mocked(getPresetsByIds).mockResolvedValue([listItem('m1', 'Night lock')]);
    jest.mocked(claimBrowser).mockResolvedValue({ presets: 1, clips: 0, favorites: 0 });
    jest.mocked(getMine).mockReturnValue(new Promise(() => undefined));
    const info = { category: 'pad' as const, subcategory: null, description: null, tags: [] };
    jest.mocked(updatePresetInfo).mockResolvedValue({ id: 'm1', name: 'Night lock', info, private: false });
    const { user: events, account, presets } = await openMine(false);
    await events.click(await rowOf('Night lock'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('m1'));

    // (its token taken by the account: none here any more)
    await act(async () => account[0].$user.next(user));
    expect(claimBrowser).toHaveBeenCalled();
    expect(presets[0].$own.value).toBeNull();
    await events.click(card().getByRole('button', { name: 'Edit info' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
    await events.click(
      within(dialog.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Pad' })
    );
    await events.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updatePresetInfo).toHaveBeenCalledWith('m1', { info }));
    localStorage.clear();
  });
});

describe('Mine of an account', () => {
  it('lists the presets of the account: who sees each, its listeners, when it was saved', async () => {
    await openMine();
    const heads = screen
      .getAllByRole('columnheader')
      .map((head) => head.textContent || head.getAttribute('aria-label'));
    expect(heads).toEqual(['Select', '#', 'Clip', 'Name', 'Type', 'Who sees it', 'Listeners', 'Saved']);
    const locked = within(await rowOf('Night lock'));
    expect(locked.getByRole('button', { name: 'Private, make it public' })).toBeInTheDocument();
    expect(locked.getByText('—')).toBeInTheDocument();
    // (day and month; the year of another year)
    expect(locked.getByText(/^1 Dec/)).toBeInTheDocument();
    expect(within(await rowOf('Sun pad')).getByText('12')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('3 presets · 1 private · 2 public');
    // no list of ids: the account's own rows
    expect(getPresetsByIds).not.toHaveBeenCalled();
  });

  it('filters them by who sees them, sorts them by name or listeners', async () => {
    const { user: events } = await openMine();
    const filter = within(screen.getByRole('group', { name: 'Who sees it' }));
    await events.click(filter.getByRole('button', { name: /Private 1/ }));
    await rowOf('Night lock');
    expect(screen.queryByText('Sun pad', { selector: '[data-preset] *' })).not.toBeInTheDocument();
    await events.click(filter.getByRole('button', { name: /Public 2/ }));
    await rowOf('Sun pad');
    expect(screen.queryByText('Night lock', { selector: '[data-preset] *' })).not.toBeInTheDocument();
    await events.click(filter.getByRole('button', { name: /All 3/ }));

    await events.click(screen.getByRole('button', { name: 'Listeners' }));
    const names = () => screen.getAllByRole('row').flatMap((row) => row.getAttribute('data-preset') ?? []);
    expect(names()).toEqual(['m2', 'm1', 'm3']);
    await events.click(screen.getByRole('button', { name: 'Name' }));
    expect(names()).toEqual(['m1', 'm3', 'm2']);
  });

  it('makes a preset without listeners private at once, asks first of one with listeners or in a pack', async () => {
    const { features } = recordAnalytics();
    jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: ['m3'], taken: [], duplicate: [] });
    const { user: events } = await openMine();
    await events.click(await visibilityChip('Quiet bass'));
    expect(setPresetsVisibility).toHaveBeenCalledWith(['m3'], true);
    await waitFor(async () =>
      expect(await visibilityChip('Quiet bass')).toHaveAccessibleName('Private, make it public')
    );
    expect(features()).toContain('preset:make_private');

    jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: ['m2'], taken: [], duplicate: [] });
    await events.click(await visibilityChip('Sun pad'));
    const dialog = within(screen.getByRole('dialog', { name: 'Make private' }));
    expect(dialog.getByText('Make “Sun pad” private?')).toBeInTheDocument();
    expect(dialog.getByText('12 people listened to it.')).toBeInTheDocument();
    expect(dialog.getByText('Leaves the pack “House Loops”.')).toBeInTheDocument();
    expect(setPresetsVisibility).toHaveBeenCalledTimes(1);
    await events.click(dialog.getByRole('button', { name: 'Make private' }));
    expect(setPresetsVisibility).toHaveBeenLastCalledWith(['m2'], true);
  });

  it('asks a new name for a preset a public preset has the name of, makes it public with it', async () => {
    jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: [], taken: ['m1'], duplicate: [] });
    jest.mocked(updatePresetInfo).mockResolvedValue({
      id: 'm1',
      name: 'Night lock 2',
      info: { category: 'pad', subcategory: 'warm', description: null, tags: [] },
      private: false,
      clips: [{ id: 'c1', private: false }],
    });
    jest.mocked(isNameAvailable).mockImplementation(async (name) => ({ available: name !== 'night lock' }));
    const { user: events, track } = await openMine();
    await events.click(await visibilityChip('Night lock'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Make public' }));
    expect(dialog.getByText('A new name to make it public')).toBeInTheDocument();
    await waitFor(() => expect(dialog.getByRole('status')).toHaveTextContent('Taken by a public preset'));
    expect(dialog.getByRole('button', { name: 'Make public' })).toBeDisabled();
    const field = dialog.getByLabelText('Preset name');
    await events.clear(field);
    await waitFor(() => expect(dialog.getByRole('status')).toHaveTextContent('A name is needed'));
    await events.type(field, 'Night lock 2');
    await waitFor(() => expect(dialog.getByRole('status')).toHaveTextContent('Free for a public preset'));
    await events.click(dialog.getByRole('button', { name: 'Make public' }));
    expect(updatePresetInfo).toHaveBeenCalledWith('m1', { name: 'Night lock 2', private: false });
    expect(await rowOf('Night lock 2')).toBeInTheDocument();
    expect(track[1].clipsFollowed).toHaveBeenCalledWith([{ id: 'c1', private: false }]);
    expect(await visibilityChip('Night lock 2')).toHaveAccessibleName('Public, make it private');
  });

  it('chooses several presets and changes or deletes them at once, × lets them go', async () => {
    jest.mocked(deletePresets).mockResolvedValue({ deleted: ['m1', 'm3'] });
    const { user: events } = await openMine();
    expect(screen.queryByRole('toolbar', { name: 'Selected presets' })).not.toBeInTheDocument();
    await events.click(screen.getByRole('checkbox', { name: 'Select “Night lock”' }));
    await events.click(screen.getByRole('checkbox', { name: 'Select “Quiet bass”' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected presets' }));
    expect(bar.getByRole('status')).toHaveTextContent('2 presets selected');
    await events.click(bar.getByRole('button', { name: 'Delete' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Delete' }));
    expect(dialog.getByText('Delete 2 presets?')).toBeInTheDocument();
    await events.click(dialog.getByRole('button', { name: 'Delete' }));
    expect(deletePresets).toHaveBeenCalledWith(['m1', 'm3']);
    await waitFor(() =>
      expect(screen.queryByText('Night lock', { selector: '[data-preset] *' })).not.toBeInTheDocument()
    );
    expect(screen.queryByRole('toolbar', { name: 'Selected presets' })).not.toBeInTheDocument();

    // (no box in the head: the bar's × lets them go)
    expect(screen.queryByRole('checkbox', { name: 'Select all' })).not.toBeInTheDocument();
    const sun = screen.getByRole('checkbox', { name: 'Select “Sun pad”' });
    await events.click(sun);
    const toolbar = within(screen.getByRole('toolbar', { name: 'Selected presets' }));
    expect(toolbar.getByRole('status')).toHaveTextContent('1 preset selected');
    await events.click(toolbar.getByRole('button', { name: 'Clear the selection' }));
    expect(screen.queryByRole('toolbar', { name: 'Selected presets' })).not.toBeInTheDocument();
    expect(sun).toHaveAttribute('aria-checked', 'false');
  });

  it('changes or deletes only the rows chosen that the filter shows', async () => {
    jest.mocked(deletePresets).mockResolvedValue({ deleted: ['m3'] });
    const { user: events } = await openMine();
    const filter = within(screen.getByRole('group', { name: 'Who sees it' }));
    await events.click(filter.getByRole('button', { name: /Private 1/ }));
    await events.click(screen.getByRole('checkbox', { name: 'Select “Night lock”' }));
    await events.click(filter.getByRole('button', { name: /Public 2/ }));
    await events.click(screen.getByRole('checkbox', { name: 'Select “Quiet bass”' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected presets' }));
    expect(bar.getByRole('status')).toHaveTextContent('1 preset selected');
    await events.click(bar.getByRole('button', { name: 'Delete' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Delete' }));
    await events.click(dialog.getByRole('button', { name: 'Delete' }));
    expect(deletePresets).toHaveBeenCalledWith(['m3']);
  });

  it('shows who sees an own preset on its card, its trash in place of a report', async () => {
    const { user: events, presets } = await openMine();
    await events.click(await rowOf('Night lock'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('m1'));
    expect(card().getByRole('radio', { name: 'Private' })).toHaveAttribute('aria-checked', 'true');
    expect(card().getByText('no listeners while private')).toBeInTheDocument();
    expect(card().getByText('Opens only for you while it is private.')).toBeInTheDocument();
    expect(card().getByText(/\?preset=m1$/)).toBeInTheDocument();
    // (its badge who sees it, not Community; and the half of the switch)
    expect(card().getAllByText('PRIVATE')).toHaveLength(2);
    expect(card().queryByText('Community')).not.toBeInTheDocument();
    expect(card().getByRole('button', { name: 'Delete preset' })).toHaveTextContent('DELETE');
    expect(card().queryByRole('button', { name: 'Report preset' })).not.toBeInTheDocument();
    expect(card().getByRole('button', { name: 'Edit info' })).toBeEnabled();
  });

  it('edits the name and who sees an own preset in Edit info, warns what Private costs', async () => {
    const { features } = recordAnalytics();
    jest.mocked(updatePresetInfo).mockResolvedValue({
      id: 'm2',
      name: 'Sun pad night',
      info: { category: null, subcategory: null, description: null, tags: [] },
      private: true,
      clips: [{ id: 'c4', private: true }],
    });
    const { user: events, presets, track } = await openMine();
    track[0].$id.next('c4');
    await events.click(await rowOf('Sun pad'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('m2'));
    await events.click(card().getByRole('button', { name: 'Edit info' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit info' }));
    expect(dialog.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    // (what its name has to differ from, always told; in red where it can't be saved)
    expect(dialog.getByText('Its name has to differ from every public preset.')).toBeInTheDocument();
    expect(dialog.getByRole('status')).toHaveTextContent(
      'In the browser for everyone: 12 people listened to it, it is in the pack “House Loops”.'
    );
    const field = dialog.getByLabelText('Preset name');
    await events.clear(field);
    expect(dialog.getByRole('alert')).toHaveTextContent('A name is needed.');
    await events.type(field, 'Sun pad night');
    await events.click(dialog.getByRole('radio', { name: 'Private' }));
    expect(dialog.getByText('Its name only has to differ from your other presets.')).toBeInTheDocument();
    expect(dialog.queryByRole('status')).not.toBeInTheDocument();
    expect(dialog.getByRole('note')).toHaveTextContent(
      '12 people listened to it. Private, it leaves the browser, the Favorites and Recent of others and the pack “House Loops”, as a deleted preset does.'
    );
    await waitFor(() => expect(isNameAvailable).toHaveBeenCalledWith('sun pad night', true, 'm2'));
    await events.click(dialog.getByRole('button', { name: 'Save' }));
    expect(updatePresetInfo).toHaveBeenCalledWith('m2', {
      info: { category: null, subcategory: null, description: null, tags: [] },
      name: 'Sun pad night',
      private: true,
    });
    expect(await visibilityChip('Sun pad night')).toHaveAccessibleName('Private, make it public');
    expect(features()).toContain('preset:make_private');
    // (its clip in the track followed it)
    expect(track[0].$clipPrivate.value).toBe(true);
  });

  it('checks a name kept as Edit info makes a private preset public: a public preset may have it', async () => {
    jest.mocked(isNameAvailable).mockResolvedValue({ available: false });
    const { user: events, presets } = await openMine();
    await events.click(await rowOf('Night lock'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('m1'));
    await events.click(card().getByRole('button', { name: 'Edit info' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit info' }));
    // (private, its own name: nothing to check)
    expect(isNameAvailable).not.toHaveBeenCalled();
    await events.click(dialog.getByRole('radio', { name: 'Public' }));
    await waitFor(() => expect(isNameAvailable).toHaveBeenCalledWith('night lock', false, 'm1'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Taken by a public preset.');
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await events.click(dialog.getByRole('radio', { name: 'Private' }));
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('never deletes a preset of the synth or of a pack: its Delete off on the card, in Edit info and the bar', async () => {
    const { user: events, presets } = await openMine();
    await events.click(await rowOf('Sun pad'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('m2'));
    expect(card().getByRole('button', { name: 'Delete preset' })).toBeDisabled();
    await events.click(card().getByRole('button', { name: 'Edit info' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit info' }));
    expect(dialog.getByRole('button', { name: 'Delete' })).toBeDisabled();
    await events.click(dialog.getByRole('button', { name: 'Cancel' }));

    await events.click(screen.getByRole('checkbox', { name: 'Select “Sun pad”' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected presets' }));
    expect(bar.getByRole('button', { name: 'Delete' })).toBeDisabled();
    // with one that may go: that one alone
    jest.mocked(deletePresets).mockResolvedValue({ deleted: ['m3'] });
    await events.click(screen.getByRole('checkbox', { name: 'Select “Quiet bass”' }));
    await events.click(bar.getByRole('button', { name: 'Delete' }));
    const ask = within(screen.getByRole('dialog', { name: 'Delete' }));
    expect(ask.getByText('Delete “Quiet bass”?')).toBeInTheDocument();
    await events.click(ask.getByRole('button', { name: 'Delete' }));
    expect(deletePresets).toHaveBeenCalledWith(['m3']);
  });

  it('tells of presets made public that stay private: a public preset has the same sound', async () => {
    jest.mocked(setPresetsVisibility).mockResolvedValue({ changed: [], taken: [], duplicate: ['m1'] });
    const { user: events } = await openMine();
    await events.click(await visibilityChip('Night lock'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('1 preset stays private: a public preset has the same sound')
    );
    expect(await visibilityChip('Night lock')).toHaveAccessibleName('Private, make it public');
    expect(screen.queryByRole('dialog', { name: 'Make public' })).not.toBeInTheDocument();
  });

  it('leaves Space to a box focused: it checks its row, plays nothing', async () => {
    const track = fakeTrack();
    track[0].$clip.next({ ...track[0].$clip.value, notes: [[0, 480, 60, 100]] });
    const { user: events } = renderBrowser(<PresetBrowser bottom={0} />, {
      account: fakeAccount(user),
      track,
    });
    await act(async () => undefined);
    await events.click(listKey('Mine'));
    const box = screen.getByRole('checkbox', { name: 'Select “Quiet bass”' });
    act(() => box.focus());
    await events.keyboard(' ');
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(track[1].play).not.toHaveBeenCalled();
    // (elsewhere it plays the loop of the track)
    act(() => box.blur());
    await events.keyboard(' ');
    expect(track[1].play).toHaveBeenCalled();
  });

  // (the server answers a list by ids with the private presets of the session too)
  it('never shows another account the answer of Recent it was given, however soon it signs in', async () => {
    localStorage.setItem('presetRecent', JSON.stringify(['r1']));
    jest
      .mocked(getPresetsByIds)
      .mockResolvedValueOnce([listItem('r1', 'Secret of A')])
      .mockResolvedValue([]);
    const { user: events, account } = await openMine();
    await events.click(listKey('Recent'));
    expect(await rowOf('Secret of A')).toBeInTheDocument();

    await act(async () => account[0].$user.next(null));
    await act(async () => account[0].$user.next({ ...user, email: 'b@c.d' }));
    await waitFor(() => expect(getPresetsByIds).toHaveBeenCalledTimes(3));
    await act(async () => undefined);
    expect(screen.queryByText('Secret of A')).not.toBeInTheDocument();
    localStorage.clear();
  });
});

describe('PresetToasts', () => {
  const renderToasts = (signedIn: boolean) => {
    const account = fakeAccount(signedIn ? user : null);
    const result = renderWithPresets(<PresetToasts />, { account });
    return { ...result, account };
  };
  const shownToast = () => jest.mocked(toast.error).mock.calls.at(-1);
  const toldClaim = () => jest.mocked(toast.success).mock.calls.at(-1);

  it('tells a guest of a preset of a link not there, asks it to sign in: it may be its own', async () => {
    const { presets, account } = renderToasts(false);
    act(() => presets[0].$linkMissing.next('preset'));
    const [content, options] = shownToast() ?? [];
    expect(options).toEqual({ id: 'link-missing', duration: Infinity });
    const { getByRole, getByText } = renderWithPresets(content as ReactElement, { account });
    expect(getByText(/it was deleted, or its author made it private/)).toBeInTheDocument();
    getByRole('button', { name: 'Sign in' }).click();
    expect(account[1].openSignIn).toHaveBeenCalled();
  });

  it('asks no sign-in where there are no accounts (a deploy preview)', async () => {
    const account = fakeAccount();
    (account[0] as { available: boolean }).available = false;
    const { presets } = renderWithPresets(<PresetToasts />, { account: account as AccountModule });
    act(() => presets[0].$linkMissing.next('preset'));
    expect(shownToast()).toEqual([linkMissingText('preset'), { id: 'link-missing' }]);
    expect(account[1].openSignIn).not.toHaveBeenCalled();
  });

  it('tells an account the same without keys, gone by itself', async () => {
    const { presets } = renderToasts(true);
    await act(async () => undefined);
    act(() => presets[0].$linkMissing.next('preset'));
    expect(shownToast()).toEqual([linkMissingText('preset'), { id: 'link-missing' }]);
  });

  it('tells the clip of a link not there the same', async () => {
    const track = fakeTrack();
    renderWithPresets(<PresetToasts />, { account: fakeAccount(user), track });
    await act(async () => undefined);
    act(() => track[0].$linkMissing.next('c1'));
    expect(shownToast()).toEqual([
      'The clip from the link isn’t here: it was deleted, or its author made it private.',
      { id: 'link-missing' },
    ]);
  });

  it('tells the clip of a link not there once, not again at a sign-in', async () => {
    const track = fakeTrack();
    const account = fakeAccount();
    renderWithPresets(<PresetToasts />, { account, track });
    await act(async () => undefined);
    act(() => track[0].$linkMissing.next('c1'));
    const told = jest.mocked(toast.error).mock.calls.length;
    await act(async () => account[0].$user.next(user));
    expect(jest.mocked(toast.error).mock.calls).toHaveLength(told);
  });

  it('tells what a first sign-in took into the account', () => {
    expect(claimedText({ presets: 3, clips: 0, favorites: 12 })).toBe(
      '3 presets saved in this browser and 12 favorites are now in your profile, on every device.'
    );
    expect(claimedText({ presets: 1, clips: 2, favorites: 0 })).toBe(
      '1 preset and 2 clips saved in this browser are now in your profile, on every device.'
    );
    expect(claimedText({ presets: 0, clips: 0, favorites: 1 })).toBe(
      '1 favorite is now in your profile, on every device.'
    );
  });

  it('opens Mine from the toast of a first sign-in, in place of the one of the sign-in', () => {
    const { presets } = renderToasts(true);
    act(() => presets[0].$claimed.next({ presets: 3, clips: 0, favorites: 12 }));
    const [content, options] = toldClaim() ?? [];
    expect(options).toEqual({ id: SIGNED_IN_TOAST, duration: Infinity });
    const { getByRole, getByText } = renderWithPresets(content as ReactElement);
    expect(getByText(/^Signed in as a@b\.c/)).toBeInTheDocument();
    act(() => getByRole('button', { name: 'Open Mine' }).click());
    // (the browser took the ask: on Mine)
    expect(presets[0].$browserOpen.value).toBe(true);
    expect(presets[0].$mineAsked.value).toBe(false);
  });
});
