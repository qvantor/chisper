import { act, screen } from '@testing-library/react';
import { createOscillator, createSynthCore, initModel, stopModels } from '../../../../../test-utils/models';
import { renderDrawEditor } from '../../../../../test-utils/table-editor';
import type { OscillatorModule } from '../../../common/modules';
import { audiofile } from './audiofile';

// sample values equal their index, so the picked waves are easy to check
const ramp = (length: number) => Float32Array.from({ length }, (_, i) => i);

const setup = (audioBuffer = ramp(1024)) => {
  const oscillator = createOscillator();
  const [model, actions] = initModel(audiofile({ oscillator }), 'audiofile', { audioBuffer });
  return { oscillator, model, actions };
};

afterEach(() => stopModels());

describe('audiofile', () => {
  it('spreads the wave pickers over the whole buffer', () => {
    const { model, actions } = setup();
    expect(model.$wavePickers.value).toHaveLength(32);

    actions.setWavesPickersCount(4);

    expect(model.$wavePickers.value).toEqual([0, 256, 512, 768]);
  });

  it('shifts the pickers by the phase in percents of a step', () => {
    const { model, actions } = setup();
    actions.setWavesPickersCount(4);
    actions.setPhase(50);
    expect(model.$wavePickers.value).toEqual([128, 384, 640, 896]);
  });

  it('writes a wave of 2^waveSize samples from every picker to the oscillator', () => {
    const { oscillator, actions } = setup();
    actions.setWavesPickersCount(4);
    actions.setWaveSize(2);

    const table = oscillator[0].$waveTable.value.map(($wave) => $wave.value);
    expect(table).toEqual([
      [0, 1, 2, 3],
      [256, 257, 258, 259],
      [512, 513, 514, 515],
      [768, 769, 770, 771],
    ]);
  });

  it('skips pickers whose wave does not fit into the buffer', () => {
    const { oscillator, actions } = setup();
    actions.setWavesPickersCount(4);
    actions.setWaveSize(9); // 512 samples

    expect(oscillator[0].$waveTable.value.map(($wave) => $wave.value[0])).toEqual([0, 256, 512]);
  });

  it('setWavesPickers places pickers manually', () => {
    const { oscillator, actions } = setup();
    actions.setWaveSize(1);
    actions.setWavesPickers([10, 20]);
    expect(oscillator[0].$waveTable.value.map(($wave) => $wave.value)).toEqual([
      [10, 11],
      [20, 21],
    ]);
  });

  it('makes a table that plays expanded (a morph), the position within its frames', () => {
    const { oscillator, actions } = setup();
    actions.setWavesPickersCount(8);
    actions.setWaveSize(2);
    oscillator[1].setPosition(7);

    actions.setWavesPickersCount(2);
    expect(oscillator[0].$morph.value).toBe(true);
    expect(oscillator[0].$frames.value).toBe(256);
    expect(oscillator[0].$position.value).toBe(7);
    // a table of one frame plays one
    actions.setWavesPickersCount(1);
    expect(oscillator[0].$position.value).toBe(0);
  });
});

const flush = () => new Promise((resolve) => setTimeout(resolve));
// an audio file of `length` samples
const sound = (length: number) => Float32Array.from({ length }, (_, i) => Math.sin(i * 0.05));

// an oscillator whose path loaded a table of two frames
const loadedSetup = async () => {
  const osc = createOscillator(createSynthCore(), 'osc1', { active: true, initialWavePath: ['a.wav'] }, () =>
    Promise.resolve({
      frames: [
        [0, 1, 0, -1],
        [0, 0.5, 0, -0.5],
      ],
      morph: false,
    })
  );
  await flush();
  const frames = () => osc[0].$waveTable.value.map(({ value }) => value);
  return { osc, frames };
};

// the cuts of an audio file into the table of the oscillator (its knobs at their defaults: 32 waves of 512)
const cutter = (oscillator: OscillatorModule, length: number) =>
  initModel(audiofile({ oscillator }), 'audiofile', { audioBuffer: sound(length) });

describe('the table of an audio file', () => {
  it('is one step of the undo however its knobs move, and a cut over a table an undo brought back another', async () => {
    const { osc, frames } = await loadedSetup();
    const [model, actions] = osc;
    // a drawing: a step
    actions.recordTable();
    const drawn = Float32Array.from([0, 0.3, 0, -0.3]);
    actions.editTable([drawn]);
    // the file cut: a step, its knobs moved: the same one
    const [, cut] = cutter(osc, 48000);
    expect(frames()).toHaveLength(32);
    expect(model.$morph.value).toBe(true);
    cut.setPhase(10);
    expect(model.$history.value.past).toHaveLength(2);

    // ⌘Z: the drawing; a knob moved then cuts a table over it, a step of its own (the drawing kept to undo)
    actions.undoTable();
    expect(frames()).toEqual([drawn]);
    cut.setPhase(20);
    const again = frames();
    expect(again).toHaveLength(32);
    actions.undoTable();
    expect(frames()[0]).toBe(drawn);
    // the redo is the new cut, not the one undone before it
    actions.redoTable();
    expect(frames()).toEqual(again);
    expect(frames().every((frame, i) => frame === again[i])).toBe(true);
    actions.undoTable();
    actions.undoTable();
    expect(frames()).toEqual([
      [0, 1, 0, -1],
      [0, 0.5, 0, -0.5],
    ]);
  });

  it('cuts a step again over its own table after an undo and a redo of it, the redo after it gone', async () => {
    const { osc, frames } = await loadedSetup();
    const [model, actions] = osc;
    const [, cut] = cutter(osc, 48000);
    const first = frames();
    actions.undoTable();
    actions.redoTable();
    expect(frames()).toEqual(first);
    // an edit after the cut undone: a redo waits
    actions.recordTable();
    actions.editTable([Float32Array.from([0, 0.1, 0, -0.1])]);
    actions.undoTable();
    expect(model.$history.value.future).toHaveLength(1);
    cut.setPhase(30);
    expect(model.$history.value.future).toHaveLength(0);
    actions.undoTable();
    expect(frames().every((frame, i) => frame === first[i])).toBe(true);
  });

  it('cuts nothing of a file shorter than a wave: the table stays', async () => {
    const { osc, frames } = await loadedSetup();
    // 1000 samples: 16 waves of 512 fit, none of 2048
    const [, cut] = cutter(osc, 1000);
    const table = frames();
    expect(table).toHaveLength(16);
    cut.setWaveSize(11);
    expect(frames().every((frame, i) => frame === table[i])).toBe(true);
    expect(frames()).toHaveLength(16);
    // a table keeps one frame at least
    osc[1].setWaveTable([]);
    expect(frames()).toHaveLength(16);
  });

  it('leaves the drawing tab its frames when a file is shorter than a wave', async () => {
    const { osc } = await renderDrawEditor();
    const [, cut] = cutter(osc, 1000);
    expect(screen.getAllByRole('button', { name: /^Frame \d+:/ }).length).toBeGreaterThan(0);
    act(() => cut.setWaveSize(11));
    act(() => osc[1].setWaveTable([]));
    expect(screen.getAllByRole('button', { name: /^Frame \d+:/ }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Wave of the frame')).toBeInTheDocument();
  });
});
