import { screen, waitFor, within } from '@testing-library/react';
import {
  answerPresets,
  card,
  CLIP,
  openedPreset,
  renderBrowser,
  rowOf,
} from '../../../test-utils/preset-browser';
import { getPreset } from '../../presets/services';
import { MobileLayout } from './mobile-layout';

jest.mock('../../presets/services', () => ({
  ...jest.requireActual('../../presets/services'),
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
// the preset section of the header, the settings, the master and the screens of the modes read the other models: not
// what these specs are about
jest.mock('../../presets', () => ({
  ...jest.requireActual('../../presets'),
  PresetSection: ({ className }: { className?: string }) => <div className={className} />,
}));
jest.mock('../settings', () => ({ MidiInput: () => null, SettingsButton: () => null }));
jest.mock('../synth/components', () => ({ MasterHandle: () => null }));
jest.mock('./synth-view', () => ({ SynthView: () => <div data-testid='synth-view' /> }));
jest.mock('./keys-view', () => ({ KeysView: () => <div data-testid='keys-view' /> }));

// the layout of a phone in the mode Keys (the default; landscape: no media query matches), the presets open in place
// of its screen, which stays under them hidden
const setup = async () => {
  const onScreenChange = jest.fn();
  const result = renderBrowser(<MobileLayout screen='osc' onScreenChange={onScreenChange} />);
  await waitFor(() => expect(result.presets[0].$current.value?.id).toBe('t1'));
  await rowOf('Top one');
  expect(screen.getByTestId('keys-view')).not.toBeVisible();
  const header = within(screen.getByRole('link', { name: 'CHISPER' }).parentElement as HTMLElement);
  return { ...result, onScreenChange, header };
};

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  answerPresets();
  jest.mocked(getPreset).mockImplementation(openedPreset);
});
afterEach(() => jest.useRealTimers());

describe('MobileLayout', () => {
  it('the mode lit already closes the presets: its screen back', async () => {
    const { user, presets, header } = await setup();
    const keys = header.getByRole('button', { name: 'Keys' });
    expect(keys).toHaveAttribute('aria-pressed', 'true');
    await user.click(keys);
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(screen.getByTestId('keys-view')).toBeVisible();
  });

  it('another mode closes the presets and shows its screen', async () => {
    const { user, presets, header } = await setup();
    await user.click(header.getByRole('button', { name: 'Synth' }));
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(screen.getByTestId('synth-view')).toBeVisible();
  });

  it('a screen chosen closes the presets and shows it', async () => {
    const { user, presets, header, onScreenChange } = await setup();
    await user.click(header.getByRole('button', { name: 'FX' }));
    expect(onScreenChange).toHaveBeenCalledWith('fx');
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(screen.getByTestId('keys-view')).toBeVisible();
  });

  it('a tap on the clip of the card takes it into the track and opens the screen of the clip of Synth', async () => {
    const { user, presets, track, onScreenChange } = await setup();
    await user.click(await rowOf('Top two'));
    await waitFor(() => expect(presets[0].$current.value?.id).toBe('t2'));
    await user.click(await card().findByRole('button', { name: 'Open the clip in the piano roll' }));
    expect(track[1].takeClip).toHaveBeenCalledWith(CLIP);
    expect(presets[0].$browserOpen.value).toBe(false);
    expect(onScreenChange).toHaveBeenCalledWith('clip');
    expect(screen.getByTestId('synth-view')).toBeVisible();
    // (a phone has no roll over the synth: its screen)
    expect(track[0].$rollOpen.value).toBe(false);
  });
});
