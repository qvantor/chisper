import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { recordAnalytics } from '../../../test-utils/analytics';
import { createOscillator, createSynthCore, stopModels } from '../../../test-utils/models';
import { queryWrapper } from '../../../test-utils/query-client';
import { id3Frames, id3TextFrame, riffChunks } from '../../../test-utils/wav-chunks';
import { saveFile } from '../../common/services';
import type { Wavetable } from '../services';
import { parseWav } from '../services/wav';
import { coverPng } from '../services/wav-cover';
import { wavetableOf } from '../services/wavetable';
import { OscillatorContext } from '../oscillator/hooks';
import { TrackContext } from '../track/modules/track';
import { EditorWindow } from './editor-window';

jest.mock('../../common/services', () => ({
  ...jest.requireActual('../../common/services'),
  saveFile: jest.fn(),
}));

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve)));

// the bytes of a file saved
const bytesOf = (blob: Blob) =>
  new Promise<ArrayBuffer>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });

const table: Wavetable = {
  frames: [
    [0, 1, 0, -1],
    [0, 0.5, 0, -0.5],
  ],
  morph: false,
};

// (`rollOpen`: over the roll, its open state the editor reads)
const setup = async (rollOpen = false) => {
  const osc = createOscillator(
    createSynthCore(),
    'osc1',
    { active: true, initialWavePath: ['Basic', 'Basic/Saw.wav'] },
    () => Promise.resolve(table)
  );
  const { client, wrapper: Wrapper } = queryWrapper();
  client.setQueryData(['wavetables'], [{ name: 'Basic', children: [{ Key: 'Basic/Saw.wav', Size: 10 }] }]);
  const onClose = jest.fn();
  const track = [{ $rollOpen: new BehaviorSubject(rollOpen) }, {}] as unknown as React.ContextType<
    typeof TrackContext
  >;
  render(
    <Wrapper>
      <TrackContext.Provider value={track}>
        <OscillatorContext.Provider value={osc}>
          <EditorWindow oscName='Osc 1' onClose={onClose} />
        </OscillatorContext.Provider>
      </TrackContext.Provider>
    </Wrapper>
  );
  await flush();
  const editor = screen.getByRole('region', { name: 'Wavetable editor' });
  return { osc, model: osc[0], onClose, editor };
};

const undoKey = (init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', metaKey: true, ...init });

afterEach(() => {
  stopModels();
  jest.mocked(saveFile).mockClear();
});

describe('the window of the wavetable editor', () => {
  it('names the oscillator and its table, closes with its key', async () => {
    const { editor, onClose } = await setup();
    expect(within(editor).getByText('Osc 1 · Saw')).toBeInTheDocument();
    expect(within(editor).queryByText('edited')).toBeNull();
    // its tabs in its bar: Draw, the strip of the frames under it, then Audio file, its drop screen
    const tabs = within(editor).getByRole('radiogroup', { name: 'Editor' });
    expect(within(tabs).getByRole('radio', { name: 'Draw' })).toHaveAttribute('aria-checked', 'true');
    expect(within(editor).getByLabelText('Wave of the frame')).toBeInTheDocument();
    fireEvent.click(within(tabs).getByRole('radio', { name: 'Audio file' }));
    expect(within(editor).queryByLabelText('Wave of the frame')).toBeNull();
    expect(within(editor).getByLabelText('Audio or wavetable file')).toBeInTheDocument();
    fireEvent.click(within(editor).getByRole('button', { name: 'Close the wavetable editor' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('makes a new table of one sine, marked edited, which ⌘Z takes back, and ⇧⌘Z brings again', async () => {
    const { features } = recordAnalytics();
    const { editor, model } = await setup();
    fireEvent.click(within(editor).getByRole('button', { name: 'New table' }));
    expect(model.$waveTable.value).toHaveLength(1);
    const sine = model.$waveTable.value[0].value;
    expect(sine).toHaveLength(2048);
    expect(sine[512]).toBeCloseTo(0.95, 3);
    expect(within(editor).getByText('edited')).toBeInTheDocument();

    undoKey();
    expect(model.$waveTable.value.map(({ value }) => Array.from(value))).toEqual(table.frames);
    expect(within(editor).queryByText('edited')).toBeNull();
    undoKey({ shiftKey: true });
    expect(model.$waveTable.value[0].value).toBe(sine);
    expect(features()).toEqual(['wavetable_editor:new', 'wavetable_editor:undo']);
  });

  it('takes ⌘Z before the keys of the page (the roll), leaves a Z alone to the notes and a text field its own', async () => {
    const { model } = await setup();
    const body = jest.fn();
    document.body.addEventListener('keydown', body);
    fireEvent.click(screen.getByRole('button', { name: 'New table' }));

    expect(undoKey()).toBe(false);
    expect(body).not.toHaveBeenCalled();
    expect(model.$waveTable.value).toHaveLength(2);

    expect(fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ' })).toBe(true);
    expect(body).toHaveBeenCalledTimes(1);

    const input = document.createElement('input');
    document.body.appendChild(input);
    expect(fireEvent.keyDown(input, { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(model.$waveTable.value).toHaveLength(2);
    input.remove();
    document.body.removeEventListener('keydown', body);
  });

  it('over an open roll takes the keys of the roll, leaves those of the browser and the notes', async () => {
    const { model } = await setup(true);
    fireEvent.click(screen.getByRole('button', { name: 'New table' }));
    const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init);
    // (fireEvent tells whether the default stays)
    expect(key({ key: 'r', code: 'KeyR', metaKey: true })).toBe(true);
    expect(key({ key: '=', code: 'Equal', ctrlKey: true })).toBe(true);
    expect(key({ key: 'z', code: 'KeyZ' })).toBe(true);
    expect(key({ key: 'f', code: 'KeyF' })).toBe(true);
    expect(key({ key: 'v', code: 'KeyV', metaKey: true })).toBe(false);
    expect(key({ key: 'Q', code: 'KeyQ', shiftKey: true })).toBe(false);
    expect(key({ key: 'Delete', code: 'Delete' })).toBe(false);
    expect(model.$waveTable.value).toHaveLength(1);
    // ⌘Z in a layout of other letters (Cyrillic: Я on the place of Z)
    expect(key({ key: 'я', code: 'KeyZ', metaKey: true })).toBe(false);
    expect(model.$waveTable.value).toHaveLength(2);
  });

  it('lists its keys under the ? key of its header and by ?, before the list of the roll; Escape closes it', async () => {
    const { editor } = await setup(true);
    const body = jest.fn();
    document.body.addEventListener('keydown', body);
    const list = () => screen.queryByTestId('editor-shortcuts');
    const shown = () => list() !== null && !list()?.closest('.ant-popover-hidden');
    const question = () => fireEvent.keyDown(document.body, { key: '?', code: 'Slash', shiftKey: true });

    fireEvent.click(within(editor).getByRole('button', { name: 'Shortcuts' }));
    expect(shown()).toBe(true);
    expect(within(list() as HTMLElement).getByText('Undo, redo')).toBeInTheDocument();
    expect(within(list() as HTMLElement).getByText('Set them (Line: a straight slope)')).toBeInTheDocument();
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(false);
    expect(shown()).toBe(false);

    // (not a note of the computer keyboard, nor the list of the roll under it)
    expect(question()).toBe(false);
    expect(shown()).toBe(true);
    expect(question()).toBe(false);
    expect(shown()).toBe(false);
    expect(body).not.toHaveBeenCalled();
    expect(screen.queryByTestId('roll-shortcuts')).toBeNull();

    // a text field keeps its ?
    const input = document.createElement('input');
    document.body.appendChild(input);
    expect(fireEvent.keyDown(input, { key: '?', code: 'Slash', shiftKey: true })).toBe(true);
    expect(shown()).toBe(false);
    input.remove();
    document.body.removeEventListener('keydown', body);
  });

  it('downloads the table as a .wav the synth reads back, tagged with its name and the icon of Chisper', async () => {
    const { features } = recordAnalytics();
    const { editor } = await setup();
    fireEvent.click(within(editor).getByRole('button', { name: 'Export WAV' }));
    const [blob, name] = jest.mocked(saveFile).mock.calls[0];
    // an untouched table of the library: its name as it is
    expect(name).toBe('Saw.wav');
    const bytes = await bytesOf(blob);
    const read = wavetableOf(parseWav(bytes));
    expect(read.frames).toHaveLength(2);
    expect(read.frames[0][512]).toBeCloseTo(1, 3);
    const id3 = riffChunks(new Uint8Array(bytes)).find(({ id }) => id === 'id3 ');
    const frames = id3Frames(id3?.body as Uint8Array);
    expect(id3TextFrame(frames.get('TIT2'))).toBe('Saw');
    expect(id3TextFrame(frames.get('TPE1'))).toBe('Chisper');
    expect((frames.get('APIC') as Uint8Array).subarray(13)).toEqual(coverPng());
    expect(features()).toEqual(['export:wavetable']);
  });

  it('names a changed table edited, in its file and its tags', async () => {
    const { editor } = await setup();
    fireEvent.click(within(editor).getByRole('button', { name: 'New table' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Export WAV' }));
    const [blob, name] = jest.mocked(saveFile).mock.calls[0];
    expect(name).toBe('Saw edited.wav');
    const id3 = riffChunks(new Uint8Array(await bytesOf(blob))).find(({ id }) => id === 'id3 ');
    expect(id3TextFrame(id3Frames(id3?.body as Uint8Array).get('TIT2'))).toBe('Saw edited');
  });
});
