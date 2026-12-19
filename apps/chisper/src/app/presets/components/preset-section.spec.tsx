import React from 'react';
import { act, createEvent, fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import toast from 'react-hot-toast';
import type { Preset } from '@chisper/preset-schema';
import { fakePreset, listItem } from '../../../test-utils/presets-fixtures';
import { renderWithPresets } from '../../../test-utils/presets-wrapper';
import { getPreset, getTopPresets, listPresets, PRIVATE_PRESET_SHARED, sharePreset } from '../services';
import { PresetBrowser } from './preset-browser';
import { PresetSection } from './preset-section';

jest.mock('../services', () => ({
  ...jest.requireActual('../services'),
  getPreset: jest.fn(),
  getPresetCounts: jest.fn(() => new Promise(() => undefined)),
  getTopPresets: jest.fn(() => new Promise(() => undefined)),
  isNameAvailable: jest.fn(() => new Promise(() => undefined)),
  listPresets: jest.fn(() => new Promise(() => undefined)),
  sharePreset: jest.fn(),
}));

const getPresetMock = jest.mocked(getPreset);
const getTopPresetsMock = jest.mocked(getTopPresets);
const listPresetsMock = jest.mocked(listPresets);

const list = [listItem('a', 'A'), listItem('b', 'B'), listItem('c', 'C')];

beforeEach(() => {
  getPresetMock.mockImplementation(fakePreset);
  // the preset opened on start is random: the first one
  jest.spyOn(Math, 'random').mockReturnValue(0);
});

describe('PresetSection', () => {
  // (with the browser of the presets, as the layout of a desktop renders it)
  const setupSection = (actions?: React.ReactNode, browser = false) => {
    const user = userEvent.setup();
    const result = renderWithPresets(
      <>
        <PresetSection actions={actions} />
        {browser && <PresetBrowser bottom={0} />}
      </>
    );
    const prev = screen.getByRole('button', { name: 'Previous preset' });
    const next = screen.getByRole('button', { name: 'Next preset' });
    // the name follows ◀
    const name = prev.nextElementSibling as HTMLElement;
    return { ...result, user, prev, next, name };
  };

  it('shows Init without a preset and the current preset name with a dirty mark', () => {
    const { name, presets } = setupSection();
    expect(name).toHaveTextContent(/^Init$/);

    act(() => presets[1].setSaved({ id: 'a', name: 'Bright pad' }));
    expect(name).toHaveTextContent(/^Bright pad$/);

    act(() => presets[0].$dirty.next(true));
    expect(name).toHaveTextContent(/^Bright pad \*$/);
  });

  it('opens a popular preset on start and steps through the popular presets', async () => {
    getTopPresetsMock.mockResolvedValueOnce(list);
    const { user, prev, next, name, presets } = setupSection();
    expect(prev).toBeEnabled();
    expect(next).toBeEnabled();
    await waitFor(() => expect(name).toHaveTextContent(/^Preset a$/));

    await user.click(prev);
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('c'));
    await user.click(next);
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('a'));
    await user.click(next);
    await waitFor(() => expect(name).toHaveTextContent(/^Preset b$/));
    expect(getTopPresetsMock).toHaveBeenCalledTimes(1);
  });

  it('Init between the name and ▶ leaves the preset and its changes', async () => {
    const { user, name, next, presets } = setupSection();
    const init = screen.getByRole('button', { name: 'Init preset' });
    expect(name.nextElementSibling).toBe(init);
    expect(init.nextElementSibling).toBe(next);

    act(() => presets[1].setSaved({ id: 'a', name: 'Bright pad' }));
    act(() => presets[0].$dirty.next(true));
    expect(name).toHaveTextContent(/^Bright pad \*$/);
    expect(window.location.search).toBe('?preset=a');

    await user.click(init);
    expect(name).toHaveTextContent(/^Init$/);
    expect(presets[0].$current.value).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('shows the chosen preset at once over the bar of its loading, the current one back if it fails', async () => {
    getTopPresetsMock.mockResolvedValueOnce(list);
    const { user, next, name } = setupSection();
    await waitFor(() => expect(name).toHaveTextContent(/^Preset a$/));
    expect(screen.queryByRole('progressbar')).toBeNull();

    let resolve!: (preset: Preset) => void;
    getPresetMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    await user.click(next);
    expect(name).toHaveTextContent(/^B$/);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('10');
    const b = await fakePreset('b');
    await act(async () => resolve(b));
    expect(name).toHaveTextContent(/^Preset b$/);
    // (the switch of this wrapper is immediate: the sound is loaded at once)
    expect(screen.queryByRole('progressbar')).toBeNull();

    let reject!: (error: Error) => void;
    getPresetMock.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
    await user.click(next);
    expect(name).toHaveTextContent(/^C$/);
    await act(async () => reject(new Error('Not found')));
    expect(name).toHaveTextContent(/^Preset b$/);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Not found');
  });

  it('shows Loading… for the preset of a link until it comes, no dirty mark while it loads', async () => {
    window.history.replaceState(null, '', '/?preset=x');
    let resolve!: (preset: Preset) => void;
    getPresetMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { name, presets } = setupSection();
    expect(name).toHaveTextContent(/^Loading…$/);
    act(() => presets[0].$dirty.next(true));
    expect(name).toHaveTextContent(/^Loading…$/);

    const x = await fakePreset('x');
    await act(async () => resolve(x));
    expect(name).toHaveTextContent(/^Preset x$/);
    window.history.replaceState(null, '', '/');
  });

  it('opens the preset browser by the name and closes it, the name lit while it is open', async () => {
    const { user, name, presets } = setupSection();
    expect(name).toHaveAttribute('aria-expanded', 'false');
    await user.click(name);
    expect(presets[0].$browserOpen.value).toBe(true);
    expect(name).toHaveAttribute('aria-expanded', 'true');
    await user.click(name);
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(name).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens the save dialog by Save and by Cmd/Ctrl+S', async () => {
    const { user } = setupSection();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('dialog', { name: 'Save preset' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Save preset' })).not.toBeInTheDocument()
    );

    const event = new KeyboardEvent('keydown', {
      code: 'KeyS',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.dispatchEvent(event);
    });
    expect(await screen.findByRole('dialog', { name: 'Save preset' })).toBeInTheDocument();
    // the browser's own "save page" is suppressed
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves the keys of the browser to the save dialog opened over it by Cmd/Ctrl+S', async () => {
    getTopPresetsMock.mockResolvedValueOnce(list);
    listPresetsMock.mockResolvedValueOnce({ items: list, nextCursor: null });
    const { user, name, presets } = setupSection(undefined, true);
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('a'));
    await user.click(name);
    await screen.findByRole('region', { name: 'Presets' });
    await screen.findByText('B', { selector: '[data-preset] *' });
    getPresetMock.mockClear();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', metaKey: true, bubbles: true }));
    });
    const field = await screen.findByPlaceholderText('Preset name');

    // the arrows of its name open no other preset under it, Space presses a key of it
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    const space = createEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: ' ' });
    fireEvent(screen.getByRole('button', { name: 'Cancel' }), space);
    expect(space.defaultPrevented).toBe(false);
    expect(getPresetMock).not.toHaveBeenCalled();

    // closed: the keys are the browser's again
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    await waitFor(() => expect(getPresetMock).toHaveBeenCalledWith('b'));
  });

  it('does not open the save dialog for a plain S', async () => {
    setupSection();
    fireEvent.keyDown(document, { code: 'KeyS' });
    await act(() => Promise.resolve());
    expect(screen.queryByRole('dialog', { name: 'Save preset' })).not.toBeInTheDocument();
  });

  it('shares only a saved preset', async () => {
    const { user, presets } = setupSection();
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(toast.error).toHaveBeenCalledWith('Save the preset first to share it');
    expect(sharePreset).not.toHaveBeenCalled();

    act(() => presets[1].setSaved({ id: 'a', name: 'Bright pad' }));
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(sharePreset).toHaveBeenCalledWith('a', undefined);
  });

  it('tells the link of a private preset opens only for its owner', async () => {
    getPresetMock.mockImplementation(async (id) => ({ ...(await fakePreset(id)), private: true }));
    const { user, presets } = setupSection();
    await act(() => presets[1].loadById('p'));
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(sharePreset).toHaveBeenCalledWith('p', PRIVATE_PRESET_SHARED);
  });

  it('renders extra actions after Save and Share', () => {
    setupSection(<button type='button'>Extra</button>);
    const extra = screen.getByRole('button', { name: 'Extra' });
    expect(screen.getByRole('button', { name: 'Share' }).nextElementSibling).toBe(extra);
  });
});
