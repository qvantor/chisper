import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { CLIP_BAR, EMPTY_PRESET_INFO, normalizePreset, Preset } from '@chisper/preset-schema';
import { Handle, HandleProps } from '@chisper/ui-kit';
import { drawn, sizedElements } from '@chisper/ui-kit/test-utils';
import { recordAnalytics } from '../../../test-utils/analytics';
import { fakeTrack } from '../../../test-utils/models';
import { fakePreset } from '../../../test-utils/presets-fixtures';
import {
  answerPresets,
  card,
  CLIP,
  listing,
  listKey,
  renderBrowser,
  rowOf,
  openedPreset,
  top,
  withMacros,
} from '../../../test-utils/preset-browser';
import {
  CAPTCHA_INTERACTIVE_TIMEOUT_MS,
  CAPTCHA_TIMEOUT_MS,
  getPreset,
  queryPreset,
  reportPreset,
  setEditToken,
  sharePreset,
} from '../services';
import type { SoundSwitchModule } from '../../synth/common/modules/sound-switch';
import { patchListedSave } from './info-dialog';
import { PhonePresetBrowser, PresetBrowser } from './preset-browser';

// the knobs of the macros are inspected by their props
jest.mock('@chisper/ui-kit', () => ({
  ...jest.requireActual('@chisper/ui-kit'),
  Handle: jest.fn(() => null),
}));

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

const setup = ({ track = fakeTrack() } = {}) => renderBrowser(<PresetBrowser bottom={0} />, { track });

// the browser open on the preset opened on start (the first popular one), then on `id`
const ready = async (id?: string, track = fakeTrack()) => {
  const result = setup({ track });
  await waitFor(() => expect(result.presets[0].$current.value?.id).toBe('t1'));
  if (id) {
    await result.user.click(await rowOf(top.find((item) => item.id === id)?.name ?? id));
    await waitFor(() => expect(result.presets[0].$current.value?.id).toBe(id));
  }
  return result;
};

// a switch that waits: a preset (Init too) opens in it until `flush`
const waitingSwitch = () => {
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
  const flush = () =>
    act(() => {
      pending.splice(0).forEach((apply) => apply());
      $switching.next(false);
    });
  return { pending, soundSwitch, flush };
};

beforeEach(() => {
  jest.useFakeTimers();
  answerPresets();
  getPresetMock.mockImplementation(openedPreset);
});
afterEach(() => {
  jest.useRealTimers();
  jest.mocked(Handle).mockClear();
});

// the props a knob of a macro rendered with last (by the name of its tooltip), the knobs of the macros without routes
const knob = (name: string) =>
  jest
    .mocked(Handle)
    .mock.calls.map(([props]) => props as HandleProps)
    .filter((props) => props.name === name)
    .at(-1) as HandleProps;
const macros = () => within(card().getByRole('region', { name: 'Macros' }));
const unused = () => macros().queryAllByTestId('macro-unused');

describe('the card of the selected preset', () => {
  it('tells the preset: its number in the list, whose it is, its listeners, name, type, character, description', async () => {
    await ready('t2');
    expect(card().getByText('#002')).toBeInTheDocument();
    expect(card().getByText('Factory')).toBeInTheDocument();
    expect(card().getByRole('heading', { name: 'Top two' })).toBeInTheDocument();
    expect(card().getByText('Pad › Warm')).toBeInTheDocument();
    expect(
      within(card().getByLabelText('Character'))
        .getAllByText(/./)
        .map((tag) => tag.textContent)
    ).toEqual(['Warm', 'Dark']);
    expect(card().getByText('A warm pad for chords')).toBeInTheDocument();
  });

  it('tells a preset of a user, its listeners, no description', async () => {
    await ready();
    expect(card().getByText('#001')).toBeInTheDocument();
    expect(card().getByText('Community')).toBeInTheDocument();
    expect(card().getByText('12 listeners')).toBeInTheDocument();
    expect(card().getByText('No description')).toBeInTheDocument();
    expect(card().queryByLabelText('Character')).not.toBeInTheDocument();
    expect(card().queryByLabelText('Features')).not.toBeInTheDocument();
  });

  it('tells what it does, a note under each but AI generated', async () => {
    await ready('t2');
    const features = within(card().getByLabelText('Features'));
    expect(features.getByText('FEATURES')).toBeInTheDocument();
    expect(features.getAllByText(/./, { selector: 'b' }).map((label) => label.textContent)).toEqual([
      'With clip',
      'Tempo-sync',
      'Mono',
      'Glide',
      'AI generated',
    ]);
    expect(features.getByText('Opens with a clip in the track')).toBeInTheDocument();
    expect(features.getByText('Its LFOs, envelopes or effects move with the tempo')).toBeInTheDocument();
    expect(features.getByText('One note at a time')).toBeInTheDocument();
    expect(features.getByText('Slides from note to note')).toBeInTheDocument();
    expect(features.getByText('AI generated').nextElementSibling).toBeNull();
  });

  it('follows the selection: the arrows and a click on a row', async () => {
    const { user } = await ready();
    expect(card().getByRole('heading', { name: 'Top one' })).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(await card().findByRole('heading', { name: 'Top two' })).toBeInTheDocument();
    await user.click(await rowOf('Top three'));
    expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();
  });

  it('of the current preset saved over: its name and what it does as saved, its row too', async () => {
    const { presets, queryClient } = await ready();
    const saved = {
      id: 't1',
      name: 'Top one, mono',
      info: EMPTY_PRESET_INFO,
      dataFeatures: ['mono' as const],
    };
    // (its row as it was loaded: the name of the current one)
    act(() => presets[1].setSaved(saved));
    expect(card().getByRole('heading', { name: 'Top one, mono' })).toBeInTheDocument();
    expect(card().queryByLabelText('Features')).not.toBeInTheDocument();

    // (the Save dialog changes its rows)
    act(() => patchListedSave(queryClient, saved, EMPTY_PRESET_INFO));
    expect(within(await card().findByLabelText('Features')).getByText('Mono')).toBeInTheDocument();
    expect(await rowOf('Top one, mono')).toBeInTheDocument();
  });

  it('tells Init without a preset', async () => {
    listing([]);
    setup();
    expect(await card().findByText('Init: no preset is open')).toBeInTheDocument();
  });

  it('tells Init as it opens: Space plays the loop of the track, not the clip of the preset before', async () => {
    const { pending, soundSwitch, flush } = waitingSwitch();
    const track = fakeTrack();
    track[0].$clip.next({ ...track[0].$clip.value, notes: [[0, 480, 60, 100]] });
    const { user, presets } = renderBrowser(<PresetBrowser bottom={0} />, { track, soundSwitch });
    await waitFor(() => expect(pending).toHaveLength(1));
    flush();
    await user.click(await rowOf('Top two'));
    await waitFor(() => expect(pending).toHaveLength(1));
    flush();
    expect(await card().findByRole('heading', { name: 'Top two' })).toBeInTheDocument();

    act(() => presets[1].reset());
    // (in the fade: the preset before still current)
    expect(presets[0].$current.value?.id).toBe('t2');
    expect(await card().findByText('Init: no preset is open')).toBeInTheDocument();
    expect(await rowOf('Top two')).not.toHaveAttribute('aria-current', 'true');
    await user.keyboard(' ');
    expect(track[1].play).toHaveBeenCalledTimes(1);
    expect(presets[0].$auditioning.value).toBeNull();
    flush();
    expect(presets[0].$current.value).toBeNull();
  });

  describe('its clip', () => {
    it('draws the notes of its clip, its length and tempo', async () => {
      await ready('t2');
      const clip = within(card().getByLabelText('Clip'));
      // (known once the preset is: its row has no clip)
      expect(await clip.findByText('2 bars · 100 BPM')).toBeInTheDocument();
      expect(drawn(clip.getByTestId('preset-clip')).length).toBeGreaterThan(0);
      // (the bar it plays not said: its playhead, the files of its clip in that room)
      expect(clip.queryByText(/^Bar /)).not.toBeInTheDocument();
    });

    it('its files beside PLAY CLIP: .mid saves the notes of its clip as saved, told as of the card', async () => {
      const createObjectURL = jest.fn<string, [Blob]>(() => 'blob:x');
      Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
      const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      await ready('t2');
      const { named, features } = recordAnalytics();
      const files = within(within(card().getByLabelText('Clip')).getByRole('group', { name: 'Download' }));
      expect(files.getAllByRole('button').map((key) => key.textContent)).toEqual(['.mid', '.wav']);
      const midi = files.getByRole('button', { name: 'Export MIDI' });
      await waitFor(() => expect(midi).toBeEnabled());
      fireEvent.click(midi);
      expect(createObjectURL.mock.calls[0][0].type).toBe('audio/midi');
      expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe('clip.mid');
      expect(named('midi_export')).toEqual([{ notes: '1-9', bars: 2, bpm: 100, from: 'card' }]);
      expect(features()).toEqual(['export:midi']);
      // (the engine of the spec doesn't play: the export of the .wav is held by its own spec)
      expect(files.getByRole('button', { name: 'Export WAV' })).toBeDisabled();
      click.mockRestore();
    });

    it('its files are off while its clip is not known yet (its preset requested)', async () => {
      const { user } = await ready('t2');
      getPresetMock.mockReturnValueOnce(new Promise(() => undefined));
      await user.click(await rowOf('Top three'));
      expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();
      const files = within(card().getByRole('group', { name: 'Download' }));
      expect(files.getByRole('button', { name: 'Export MIDI' })).toBeDisabled();
      expect(files.getByRole('button', { name: 'Export WAV' })).toBeDisabled();
    });

    it('PLAY CLIP plays it, its playhead over the notes; STOP ends it, the preset stays', async () => {
      const track = fakeTrack();
      const { presets } = await ready('t2', track);
      const [{ positionAt }, { auditionClip, endAudition }] = track;
      const clip = within(card().getByLabelText('Clip'));
      await act(async () => clip.getByRole('button', { name: 'PLAY CLIP' }).click());
      expect(auditionClip).toHaveBeenCalledWith(CLIP);
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      expect(clip.getByRole('button', { name: 'STOP' })).toHaveAttribute('aria-pressed', 'true');

      jest.mocked(positionAt).mockReturnValue(CLIP_BAR + 10);
      const notes = () => clip.getByTestId('preset-clip').parentElement as HTMLElement;
      await waitFor(() => expect(notes().querySelectorAll('canvas')).toHaveLength(2));

      await act(async () => clip.getByRole('button', { name: 'STOP' }).click());
      expect(endAudition).toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
      await waitFor(() => expect(notes().querySelectorAll('canvas')).toHaveLength(1));
      expect(presets[0].$current.value?.id).toBe('t2');
    });

    it('is off while REC records, saying why', async () => {
      const track = fakeTrack();
      const { user } = await ready('t2', track);
      act(() => track[0].$auditionBlocked.next('rec'));
      const play = card().getByRole('button', { name: 'PLAY CLIP' });
      expect(play).toBeDisabled();
      await user.hover(play.parentElement as HTMLElement);
      expect(await screen.findByText('Not while REC records')).toBeInTheDocument();
    });

    it('of the current preset of no row nor opening (saved since) is asked for alone, as a query', async () => {
      jest.mocked(queryPreset).mockImplementation(async (id) => ({
        ...(await fakePreset(id)),
        name: 'Saved one',
        clip: CLIP,
      }));
      const { presets } = await ready();
      getPresetMock.mockClear();
      act(() => presets[1].setSaved({ id: 's1', name: 'Saved one', clipId: 'c1' }));
      const clip = within(card().getByLabelText('Clip'));
      expect(await clip.findByText('2 bars · 100 BPM')).toBeInTheDocument();
      expect(card().getByRole('heading', { name: 'Saved one' })).toBeInTheDocument();
      expect(queryPreset).toHaveBeenCalledWith('s1');
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it('of the current preset saved over with another clip is asked for again, not the clip of before shown', async () => {
      const clips: Record<string, Preset['clip']> = {
        c1: CLIP,
        c2: { id: 'c2', clip: { bpm: 120, length: 3840, notes: [[0, 480, 60, 100]] } } as Preset['clip'],
      };
      let clipId = 'c1';
      jest.mocked(queryPreset).mockImplementation(async (id) => ({
        ...(await fakePreset(id)),
        name: 'Saved one',
        clip: clips[clipId],
      }));
      const { presets } = await ready();
      act(() => presets[1].setSaved({ id: 's1', name: 'Saved one', clipId }));
      const clip = within(card().getByLabelText('Clip'));
      expect(await clip.findByText('2 bars · 100 BPM')).toBeInTheDocument();

      // (within the minute the answer of before is fresh)
      clipId = 'c2';
      act(() => presets[1].setSaved({ id: 's1', name: 'Saved one', clipId }));
      expect(await clip.findByText('1 bar · 120 BPM')).toBeInTheDocument();
      expect(queryPreset).toHaveBeenCalledTimes(2);
    });

    it('of the current preset saved over with a clip is the one the save wrote, played as it is (the CDN has the one of before)', async () => {
      const written = {
        id: 'c2',
        clip: { bpm: 120, length: CLIP_BAR, notes: [[0, 480, 60, 100]] },
      } as NonNullable<Preset['clip']>;
      const track = fakeTrack();
      const { presets } = await ready(undefined, track);
      // (the answer the CDN keeps)
      const before = async (id: string) => ({ ...(await openedPreset(id)), clip: CLIP });
      jest.mocked(queryPreset).mockImplementation(before);
      getPresetMock.mockImplementation(before);
      getPresetMock.mockClear();
      jest.mocked(queryPreset).mockClear();
      act(() =>
        presets[1].setSaved({
          id: 't1',
          name: 'Top one',
          clipId: 'c2',
          info: EMPTY_PRESET_INFO,
          written: { data: normalizePreset({}), clip: written },
        })
      );
      const clip = within(card().getByLabelText('Clip'));
      expect(clip.getByText('1 bar · 120 BPM')).toBeInTheDocument();
      await act(async () => clip.getByRole('button', { name: 'PLAY CLIP' }).click());
      await waitFor(() => expect(track[1].auditionClip).toHaveBeenCalledWith(written));
      expect(queryPreset).not.toHaveBeenCalled();
      expect(getPresetMock).not.toHaveBeenCalled();
    });

    it('of the current preset saved over with a clip, its row loaded without one, plays with PLAY CLIP', async () => {
      const track = fakeTrack();
      const { presets } = await ready(undefined, track);
      // the server has the clip now; the row of the list is as it was loaded
      const withSavedClip = async (id: string) => ({ ...(await openedPreset(id)), clip: CLIP });
      jest.mocked(queryPreset).mockImplementation(withSavedClip);
      getPresetMock.mockImplementation(withSavedClip);
      act(() => presets[1].setSaved({ id: 't1', name: 'Top one', clipId: 'c1' }));
      const clip = within(await card().findByLabelText('Clip'));
      await act(async () => clip.getByRole('button', { name: 'PLAY CLIP' }).click());
      expect(presets[0].$auditioning.value).toBe('t1');
      await waitFor(() => expect(track[1].auditionClip).toHaveBeenCalledWith(CLIP));
    });

    it('of the current preset saved over without its clip, its row loaded with one: none', async () => {
      const { presets } = await ready('t3');
      expect(card().getByLabelText('Clip')).toBeInTheDocument();
      act(() => presets[1].setSaved({ id: 't3', name: 'Top three', clipId: null }));
      expect(card().getByRole('note')).toHaveTextContent('NO CLIP');
      expect(card().queryByLabelText('Clip')).not.toBeInTheDocument();
    });

    it('of a preset opening that no row of the list has (◀ ▶ of the header) plays with PLAY CLIP', async () => {
      const { pending, soundSwitch, flush } = waitingSwitch();
      const track = fakeTrack();
      const { user, presets } = renderBrowser(<PresetBrowser bottom={0} />, { track, soundSwitch });
      await waitFor(() => expect(pending).toHaveLength(1));
      flush();
      expect(presets[0].$current.value?.id).toBe('t1');
      // a list without it
      await user.click(listKey('Favorites'));

      await act(async () => presets[1].next());
      await waitFor(() => expect(presets[0].$opening.value?.id).toBe('t2'));
      expect(presets[0].$current.value?.id).toBe('t1');
      const clip = within(card().getByLabelText('Clip'));
      await act(async () => clip.getByRole('button', { name: 'PLAY CLIP' }).click());
      expect(presets[0].$auditioning.value).toBe('t2');
      await waitFor(() => expect(pending.length).toBeGreaterThan(1));
      flush();
      expect(track[1].auditionClip).toHaveBeenCalledWith(CLIP);
      expect(presets[0].$current.value?.id).toBe('t2');
    });

    it('a click on its notes takes it into the track and opens the piano roll in place of the window', async () => {
      const { features } = recordAnalytics();
      const track = fakeTrack();
      const { user, presets } = await ready('t2', track);
      const clip = within(card().getByLabelText('Clip'));
      await user.click(await clip.findByRole('button', { name: 'Open the clip in the piano roll' }));
      expect(track[1].takeClip).toHaveBeenCalledWith(CLIP);
      expect(track[0].$rollOpen.value).toBe(true);
      expect(presets[0].$browserOpen.value).toBe(false);
      expect(screen.queryByRole('region', { name: 'Presets' })).not.toBeInTheDocument();
      expect(features()).toContain('preset:take_clip');
    });

    it('heard, a click on its notes leaves it playing as the clip of the track: Play of the browser off', async () => {
      const track = fakeTrack();
      const { presets } = await ready('t2', track);
      const clip = within(card().getByLabelText('Clip'));
      await act(async () => clip.getByRole('button', { name: 'PLAY CLIP' }).click());
      await waitFor(() => expect(presets[0].$auditioning.value).toBe('t2'));
      expect(presets[0].$browserPlay.value).toBe(true);

      await act(async () => clip.getByRole('button', { name: 'Open the clip in the piano roll' }).click());
      expect(track[1].takeClip).toHaveBeenCalledWith(CLIP);
      expect(track[0].$playing.value).toBe(true);
      expect(track[1].endAudition).not.toHaveBeenCalled();
      expect(track[1].keepAudition).not.toHaveBeenCalled();
      expect(presets[0].$auditioning.value).toBeNull();
      expect(presets[0].$browserPlay.value).toBe(false);
      expect(track[0].$rollOpen.value).toBe(true);
    });

    it('is no key while REC records, nor while its clip is not known yet (its preset requested)', async () => {
      const track = fakeTrack();
      const { user } = await ready('t2', track);
      const clip = within(card().getByLabelText('Clip'));
      expect(
        await clip.findByRole('button', { name: 'Open the clip in the piano roll' })
      ).toBeInTheDocument();
      act(() => track[0].$auditionBlocked.next('rec'));
      expect(clip.queryByRole('button', { name: 'Open the clip in the piano roll' })).not.toBeInTheDocument();
      act(() => track[0].$auditionBlocked.next(null));

      getPresetMock.mockReturnValueOnce(new Promise(() => undefined));
      await user.click(await rowOf('Top three'));
      expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();
      expect(
        within(card().getByLabelText('Clip')).queryByRole('button', {
          name: 'Open the clip in the piano roll',
        })
      ).not.toBeInTheDocument();
      expect(track[1].takeClip).not.toHaveBeenCalled();
    });

    it('tells a preset without a clip: Space plays the loop of the track', async () => {
      await ready();
      expect(card().getByRole('note')).toHaveTextContent(
        'NO CLIPSpace plays the loop of the track under this preset'
      );
      expect(card().queryByLabelText('Clip')).not.toBeInTheDocument();
      expect(card().queryByRole('group', { name: 'Download' })).not.toBeInTheDocument();
    });
  });

  describe('its macros', () => {
    // t2 (its clip a line of MACRO 1) with macros, opened
    const readyWithMacros = async (track = fakeTrack()) => {
      getPresetMock.mockImplementation((id) => (id === 't2' ? withMacros(id) : openedPreset(id)));
      const result = await ready('t2', track);
      // (its macros rendered once it is current)
      expect(await macros().findByText('Bright')).toBeInTheDocument();
      return result;
    };

    it('the knobs of those with routes at the levels of the preset, their names; the others dimmed', async () => {
      const { user } = await readyWithMacros();
      expect(knob('MACRO 1').value).toBe(0.25);
      expect(knob('Bright').value).toBe(0.5);
      expect(macros().getByText('MACRO 1')).toBeInTheDocument();
      expect(macros().getByText('Bright')).toBeInTheDocument();
      expect(unused()).toHaveLength(2);
      // (under the clip, in its frame)
      expect(card().getByLabelText('Clip').parentElement).toContainElement(
        card().getByRole('region', { name: 'Macros' })
      );

      // a preset without macros: all four dimmed, nothing said of it
      await user.click(await rowOf('Top one'));
      await waitFor(() => expect(unused()).toHaveLength(4));
      expect(macros().queryByText(/None/)).not.toBeInTheDocument();
      // (a frame of its own under NO CLIP)
      expect(card().getByRole('note').nextElementSibling).toBe(
        card().getByRole('region', { name: 'Macros' })
      );
    });

    it('a turn moves the macro of the synth (a use); RESET gives the levels of the preset back', async () => {
      const analytics = recordAnalytics();
      const { modulation } = await readyWithMacros();
      const [{ $macros }, { setMacro }] = modulation;
      // (a macro without routes moved in the synth: none of the card)
      act(() => setMacro('macro2', 0.5));
      expect(macros().queryByRole('button', { name: 'RESET' })).not.toBeInTheDocument();

      act(() => knob('MACRO 1').onChange?.(0.75));
      expect($macros.value).toEqual([0.75, 0.5, 0.5, 0]);
      expect(analytics.features()).toContain('macro:macro1');
      const reset = macros().getByRole('button', { name: 'RESET' });
      expect(reset).toHaveAttribute('title', 'Back to the levels of the preset');

      fireEvent.click(reset);
      expect($macros.value).toEqual([0.25, 0.5, 0.5, 0]);
      expect(knob('MACRO 1').value).toBe(0.25);
      expect(macros().queryByRole('button', { name: 'RESET' })).not.toBeInTheDocument();
      expect(analytics.features()).toContain('macro:reset');
    });

    it('RESET gives a macro a turn took from its line in the clip back to the line', async () => {
      const track = fakeTrack();
      const { modulation } = await readyWithMacros(track);
      const [{ $macros }] = modulation;
      // (the track takes it from its line)
      act(() => {
        knob('MACRO 1').onChange?.(0.75);
        track[0].$takenOver.next([true, false, false, false]);
      });
      fireEvent.click(macros().getByRole('button', { name: 'RESET' }));
      expect($macros.value[0]).toBe(0.25);
      expect(track[1].resumeLine).toHaveBeenCalledWith('macro1');
    });

    it('while a preset opens all dimmed (the synth has the one before), no RESET', async () => {
      const { pending, soundSwitch, flush } = waitingSwitch();
      getPresetMock.mockImplementation((id) => (id === 't2' ? withMacros(id) : openedPreset(id)));
      const { user, presets, modulation } = renderBrowser(<PresetBrowser bottom={0} />, { soundSwitch });
      await waitFor(() => expect(pending).toHaveLength(1));
      flush();
      await user.click(await rowOf('Top two'));
      await waitFor(() => expect(pending).toHaveLength(1));
      flush();
      act(() => knob('MACRO 1').onChange?.(0.75));
      expect(macros().getByRole('button', { name: 'RESET' })).toBeInTheDocument();

      await user.click(await rowOf('Top three'));
      await waitFor(() => expect(presets[0].$opening.value?.id).toBe('t3'));
      expect(unused()).toHaveLength(4);
      expect(macros().queryByRole('button', { name: 'RESET' })).not.toBeInTheDocument();
      await waitFor(() => expect(pending).toHaveLength(1));
      flush();
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(unused()).toHaveLength(4);
      expect(modulation[0].$macros.value).toEqual([0, 0, 0, 0]);
    });
  });

  describe('its keys', () => {
    it('FAVORITE adds it to Favorites and takes it off', async () => {
      const { user, presets } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Add to Favorites' }));
      expect(presets[0].$favorites.value).toEqual(['t2']);
      expect(card().getByRole('button', { name: 'Remove from Favorites' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      // the star of its row too
      expect(
        within(await rowOf('Top two')).getByRole('button', { name: 'Remove from Favorites' })
      ).toBeInTheDocument();
      await user.click(card().getByRole('button', { name: 'Remove from Favorites' }));
      expect(presets[0].$favorites.value).toEqual([]);
    });

    it('COPY LINK copies the link of the preset', async () => {
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Copy link' }));
      expect(sharePreset).toHaveBeenCalledWith('t2', undefined);
    });

    it('EDIT INFO is off for a preset of another browser, saying why', async () => {
      const { user } = await ready('t2');
      const edit = card().getByRole('button', { name: 'Edit info' });
      expect(edit).toBeDisabled();
      await user.hover(edit.parentElement as HTMLElement);
      expect(await screen.findByText('Only presets saved from this browser')).toBeInTheDocument();
    });

    it('EDIT INFO opens the info of a preset of this browser', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit info' }));
      expect(dialog.getByLabelText('Description')).toHaveValue('A warm pad for chords');
    });

    it('keeps an Edit info open, the list and the search as the layout switches (an iPad turned)', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const { user, rerender } = await ready('t2');
      await user.click(listKey('Favorites'));
      await user.type(screen.getByPlaceholderText('Search Favorites'), 'pad');
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      const description = () =>
        within(screen.getByRole('dialog', { name: 'Edit info' })).getByLabelText('Description');
      await waitFor(() => expect(description()).toHaveValue('A warm pad for chords'));
      await user.clear(description());
      await user.type(description(), 'Typed');

      rerender(
        <PhonePresetBrowser portrait>
          <div />
        </PhonePresetBrowser>
      );
      expect(screen.getByTestId('phone-browser')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Search Favorites')).toHaveValue('pad');
      expect(description()).toHaveValue('Typed');
    });

    it('reports the preset once confirmed', async () => {
      jest.mocked(reportPreset).mockResolvedValue(undefined);
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      expect(await screen.findByText('Report this preset?')).toBeInTheDocument();
      expect(reportPreset).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Report' }));
      // not before its captcha gave a token; no second report meanwhile
      expect(reportPreset).not.toHaveBeenCalled();
      expect(card().getByRole('button', { name: 'Report preset' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
      expect(reportPreset).toHaveBeenCalledWith('t2', 'captcha-token');
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Thanks, the preset has been reported'));
      expect(screen.queryByRole('button', { name: 'Pass captcha' })).not.toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Report preset' })).toBeEnabled();
    });

    it.each([
      ['Fail captcha', 'The captcha failed, try again'],
      ['Unsupported captcha', 'Captcha is not supported by this browser'],
    ])('sends no report when its captcha gives no token: %s', async (key, message) => {
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      await user.click(await screen.findByRole('button', { name: 'Report' }));
      await user.click(screen.getByRole('button', { name: key }));
      expect(toast.error).toHaveBeenCalledWith(message);
      expect(reportPreset).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Pass captcha' })).not.toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Report preset' })).toBeEnabled();
    });

    it('gives up a report whose captcha never answers', async () => {
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      await user.click(await screen.findByRole('button', { name: 'Report' }));
      act(() => {
        jest.advanceTimersByTime(CAPTCHA_TIMEOUT_MS);
      });
      expect(toast.error).toHaveBeenCalledWith('The captcha did not answer');
      expect(reportPreset).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Pass captcha' })).not.toBeInTheDocument();
    });

    it('waits longer for a captcha the visitor is asked to solve, the next report as long as the first', async () => {
      jest.mocked(reportPreset).mockResolvedValue(undefined);
      const { user } = await ready('t2');
      const confirm = async () => {
        await user.click(card().getByRole('button', { name: 'Report preset' }));
        await user.click(await screen.findByRole('button', { name: 'Report' }));
      };
      await confirm();
      act(() => {
        jest.advanceTimersByTime(CAPTCHA_TIMEOUT_MS - 1000);
      });
      await user.click(screen.getByRole('button', { name: 'Ask to interact' }));
      act(() => {
        jest.advanceTimersByTime(CAPTCHA_INTERACTIVE_TIMEOUT_MS - 1000);
      });
      expect(toast.error).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
      expect(reportPreset).toHaveBeenCalledWith('t2', 'captcha-token');

      // one never solved is given up; the report after it has the short time again
      await confirm();
      await user.click(screen.getByRole('button', { name: 'Ask to interact' }));
      act(() => {
        jest.advanceTimersByTime(CAPTCHA_INTERACTIVE_TIMEOUT_MS);
      });
      expect(toast.error).toHaveBeenCalledWith('The captcha did not answer');
      jest.mocked(toast.error).mockClear();
      await confirm();
      act(() => {
        jest.advanceTimersByTime(CAPTCHA_TIMEOUT_MS);
      });
      expect(toast.error).toHaveBeenCalledWith('The captcha did not answer');
      expect(reportPreset).toHaveBeenCalledTimes(1);
    });

    it('drops the captcha of a report as another preset is selected', async () => {
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      await user.click(await screen.findByRole('button', { name: 'Report' }));
      expect(screen.getByRole('button', { name: 'Pass captcha' })).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Pass captcha' })).not.toBeInTheDocument();
      expect(reportPreset).not.toHaveBeenCalled();
    });

    it('closes its Report confirm as another preset is selected: never a report of one not confirmed', async () => {
      const { user } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      expect(await screen.findByText('Report this preset?')).toBeInTheDocument();
      await user.keyboard('{ArrowDown}');
      expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();
      await waitFor(() => expect(document.querySelector('.ant-popover:not(.ant-popover-hidden)')).toBeNull());
      expect(reportPreset).not.toHaveBeenCalled();
    });

    it('Escape with its Report confirm open closes the confirm alone, the window after it', async () => {
      const { user, presets } = await ready('t2');
      await user.click(card().getByRole('button', { name: 'Report preset' }));
      expect(await screen.findByText('Report this preset?')).toBeInTheDocument();
      // (the focus on its flag, out of the confirm)
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(presets[0].$browserOpen.value).toBe(true);
      await waitFor(() => expect(document.querySelector('.ant-popover:not(.ant-popover-hidden)')).toBeNull());

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(presets[0].$browserOpen.value).toBe(false);
    });
  });

  describe('in a narrow window', () => {
    // (every element observed that wide: the window too)
    let size: ReturnType<typeof sizedElements>;
    beforeEach(() => {
      size = sizedElements(800, 600);
    });
    afterEach(() => size.restore());

    const cardKey = () => screen.getByRole('button', { name: 'CARD' });
    const noCard = () => expect(screen.queryByRole('region', { name: 'Preset card' })).toBeNull();

    it('is in place of the list from CARD over it: its keys, the way back, the steps through the list', async () => {
      setEditToken('t2', 'token-of-t2-0123456789');
      const { user, presets } = await ready('t2');
      noCard();
      await user.click(cardKey());
      expect(card().getByRole('heading', { name: 'Top two' })).toBeInTheDocument();
      expect(screen.queryByTestId('preset-list')).toBeNull();
      // what the rows have not: EDIT INFO of an own preset, its link, a report
      expect(card().getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
      expect(card().getByRole('button', { name: 'Report preset' })).toBeInTheDocument();
      await user.click(card().getByRole('button', { name: 'Edit info' }));
      expect(await screen.findByRole('dialog', { name: 'Edit info' })).toBeInTheDocument();
      await user.click(
        within(screen.getByRole('dialog', { name: 'Edit info' })).getByRole('button', { name: 'Cancel' })
      );

      expect(card().getByText('2 of 3')).toBeInTheDocument();
      await user.click(card().getByRole('button', { name: 'Next preset in the list' }));
      await waitFor(() => expect(presets[0].$current.value?.id).toBe('t3'));
      expect(await card().findByRole('heading', { name: 'Top three' })).toBeInTheDocument();

      await user.click(card().getByRole('button', { name: 'Back to the list' }));
      noCard();
      expect(await rowOf('Top three')).toHaveAttribute('aria-current', 'true');
    });

    it('is beside the list again as the window widens, the list as it narrows again', async () => {
      const { user } = await ready('t2');
      await user.click(cardKey());
      act(() => size.resize(1300, 600));
      expect(screen.getByTestId('preset-list')).toBeInTheDocument();
      expect(card().getByRole('heading', { name: 'Top two' })).toBeInTheDocument();
      expect(card().queryByRole('button', { name: 'Back to the list' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'CARD' })).toBeNull();

      act(() => size.resize(800, 600));
      noCard();
      expect(screen.getByTestId('preset-list')).toBeInTheDocument();
    });

    it('has CARD off without a preset (Init)', async () => {
      listing([]);
      setup();
      await waitFor(() => expect(cardKey()).toBeDisabled());
      noCard();
    });
  });
});
