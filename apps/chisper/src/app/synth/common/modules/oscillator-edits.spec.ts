import { applySnapshot } from '../../../app';
import { createOscillator, createSynthCore, stopModels } from '../../../../test-utils/models';
import type { Wavetable } from '../../services';
import { HISTORY_FRAMES } from '../wavetable/table-history';

const flush = () => new Promise((resolve) => setTimeout(resolve));

const loaded: Wavetable = {
  frames: [
    [0, 1, 0, -1],
    [0, 0.5, 0, -0.5],
  ],
  morph: false,
};

// an oscillator whose path loads `table` (a.wav at once, b.wav the other table)
const setup = async (table: Wavetable = loaded) => {
  const synthCore = createSynthCore();
  const setTable = jest.spyOn(synthCore[0].wavetables, 'setTable');
  const other: Wavetable = { frames: [[0, -1, 0, 1]], morph: true };
  const osc = createOscillator(synthCore, 'osc1', { active: true, initialWavePath: ['a.wav'] }, (id) =>
    Promise.resolve(id === 'b.wav' ? other : table)
  );
  await flush();
  setTable.mockClear();
  const frames = () => osc[0].$waveTable.value.map(({ value }) => value);
  return { osc, model: osc[0], actions: osc[1], setTable, frames, other };
};

afterEach(() => {
  stopModels();
  jest.useRealTimers();
});

describe('the edits of a table', () => {
  it('is not edited as loaded, edited by a frame changed, and no more once the frame is back', async () => {
    const { model, actions } = await setup();
    expect(model.$edited.value).toBe(false);
    const original = model.$waveTable.value[1].value;
    actions.editFrame(1, Float32Array.from([0, 0.2, 0, -0.2]));
    expect(model.$edited.value).toBe(true);
    actions.editFrame(1, original);
    expect(model.$edited.value).toBe(false);
  });

  it('is edited by Morph, not by Morph switched back', async () => {
    const { model, actions } = await setup();
    actions.setMorph(true);
    expect(model.$morph.value).toBe(true);
    expect(model.$edited.value).toBe(true);
    actions.setMorph(false);
    expect(model.$edited.value).toBe(false);
  });

  it('is edited by the table of an audio file', async () => {
    const { model, actions } = await setup();
    actions.setWaveTable([[1, 0, -1, 0]], true);
    expect(model.$edited.value).toBe(true);
  });

  it('sends the edits of a stroke at most every 100 ms, the last one too', async () => {
    const { model, actions, setTable, frames } = await setup();
    jest.useFakeTimers();
    // a table sent (its send opens a window of 100 ms)
    actions.editTable(frames());
    expect(setTable).toHaveBeenCalledTimes(1);
    const work = Float32Array.from([0, 0.1, 0, -0.1]);
    for (let i = 0; i < 10; i++) {
      work[1] = i / 10;
      actions.editFrame(0, work);
    }
    expect(setTable).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(100);
    expect(setTable).toHaveBeenCalledTimes(2);
    expect(setTable).toHaveBeenLastCalledWith(model.id, [work, loaded.frames[1]], false);
  });

  it('sends a table edited at once, in one message', async () => {
    const { model, actions, setTable } = await setup();
    jest.useFakeTimers();
    const frames = [loaded.frames[1], loaded.frames[0], loaded.frames[1]];
    actions.editTable(frames);
    expect(setTable).toHaveBeenCalledTimes(1);
    expect(setTable).toHaveBeenLastCalledWith(model.id, frames, false);
  });

  it('puts the Wave knob on the frame it shows, and keeps it on its frame through Morph', async () => {
    const { model, actions } = await setup();
    actions.editTable([...loaded.frames, loaded.frames[0]], { current: 2 });
    expect(model.$position.value).toBe(2);
    actions.setMorph(true);
    // the last of three frames plays at the end of the 256
    expect(model.$position.value).toBe(255);
    actions.setMorph(false);
    expect(model.$position.value).toBe(2);
  });

  it('undoes and redoes an edit with the frames selected, and an undo back to the loaded table is not edited', async () => {
    const { model, actions, frames } = await setup();
    actions.recordTable({ selected: [0], anchor: 0 });
    actions.editTable([loaded.frames[0]], { morph: true });
    expect(model.$edited.value).toBe(true);
    const back = actions.undoTable({ selected: [0], anchor: 0 });
    expect(back?.selection).toEqual({ selected: [0], anchor: 0 });
    expect(frames()).toEqual(loaded.frames);
    expect(frames()[0]).toBe(loaded.frames[0]);
    expect(model.$morph.value).toBe(false);
    expect(model.$edited.value).toBe(false);
    actions.redoTable();
    expect(frames()).toEqual([loaded.frames[0]]);
    expect(model.$morph.value).toBe(true);
    expect(actions.redoTable()).toBeNull();
  });

  it('clears the undo when a table loads and when it is reverted', async () => {
    const { model, actions } = await setup();
    actions.recordTable();
    actions.editTable([loaded.frames[0]]);
    expect(model.$history.value.past).toHaveLength(1);
    actions.revertTable();
    expect(model.$history.value.past).toHaveLength(0);
    expect(model.$edited.value).toBe(false);
    actions.recordTable();
    actions.editTable([loaded.frames[0]]);
    actions.setWaveTablePath(['b.wav']);
    await flush();
    expect(model.$history.value.past).toHaveLength(0);
    expect(model.$edited.value).toBe(false);
  });

  it('plays the table of its path again once that path is chosen over an edited one', async () => {
    const { model, actions, frames } = await setup();
    actions.recordTable();
    actions.editTable([loaded.frames[1]], { morph: true });
    actions.setWaveTablePath(['a.wav']);
    await flush();
    expect(frames()).toEqual(loaded.frames);
    expect(frames()[0]).toBe(loaded.frames[0]);
    expect(model.$morph.value).toBe(false);
    expect(model.$edited.value).toBe(false);
    expect(model.$history.value.past).toHaveLength(0);
  });

  it('keeps a table drawn while the table of its path loaded, edited against that one', async () => {
    const synthCore = createSynthCore();
    const pending: ((table: Wavetable) => void)[] = [];
    const osc = createOscillator(
      synthCore,
      'osc1',
      { active: true, initialWavePath: ['a.wav'] },
      () => new Promise<Wavetable>((resolve) => pending.push(resolve))
    );
    const [model, actions] = osc;
    await flush();
    pending.shift()?.(loaded);
    await flush();
    actions.setWaveTablePath(['b.wav']);
    await flush();
    const drawn = Float32Array.from([0, 0.3, 0, -0.3]);
    actions.recordTable();
    actions.editTable([drawn]);
    const other: Wavetable = { frames: [[0, -1, 0, 1]], morph: false };
    pending.shift()?.(other);
    await flush();
    expect(model.$waveTable.value.map(({ value }) => value)).toEqual([drawn]);
    expect(model.$edited.value).toBe(true);
    expect(model.$history.value.past).toHaveLength(1);
    // reverted, it is the table loaded last
    actions.revertTable();
    expect(model.$waveTable.value.map(({ value }) => value)).toEqual(other.frames);
  });

  it('clears the undo of a table back as loaded when a preset of its path applies', async () => {
    const { model, actions } = await setup();
    actions.recordTable();
    actions.editTable([loaded.frames[1]]);
    actions.undoTable();
    expect(model.$edited.value).toBe(false);
    expect(model.$history.value.future).toHaveLength(1);
    applySnapshot({ osc1: { p: ['a.wav'] } });
    expect(model.$history.value.future).toHaveLength(0);
  });

  it('drops the oldest steps past the frames it may hold', async () => {
    const { model, actions } = await setup();
    const big = () => Array.from({ length: 256 }, () => new Float32Array(4));
    for (let i = 0; i < 20; i++) {
      actions.recordTable();
      actions.editTable(big());
    }
    const held = new Set(model.$history.value.past.flatMap((state) => [...state.frames]));
    expect(held.size).toBeLessThanOrEqual(HISTORY_FRAMES);
    expect(model.$history.value.past.length).toBeLessThan(20);
  });

  it('gives a preset its table as loaded: an edited one of the same path reverted, the undo cleared', async () => {
    const { model, actions, frames } = await setup();
    actions.recordTable();
    actions.editTable([loaded.frames[1]], { morph: true });
    applySnapshot({ osc1: { p: ['a.wav'] } });
    expect(frames()).toEqual(loaded.frames);
    expect(model.$morph.value).toBe(false);
    expect(model.$edited.value).toBe(false);
    expect(model.$history.value.past).toHaveLength(0);
  });

  it('keeps a table drawn after a screen let the table go (while the preset loaded), reverts the one it let go', async () => {
    const { model, actions, frames, other } = await setup();
    // nothing drawn when the screen asked: then a frame drawn
    actions.letGoTable();
    const drawn = Float32Array.from([0, 0.3, 0, -0.3]);
    actions.recordTable();
    actions.editFrame(0, drawn);
    applySnapshot({ osc1: { p: ['b.wav'] } });
    await flush();
    expect(frames()).toEqual([drawn, loaded.frames[1]]);
    expect(model.$edited.value).toBe(true);
    expect(model.$history.value.past).toHaveLength(1);
    expect(model.$loaded.value.frames).toBe(other.frames);
    // the drawn table let go (Replace): reverted, the table of the path loaded
    actions.letGoTable();
    applySnapshot({ osc1: { p: ['a.wav'] } });
    await flush();
    expect(frames()).toEqual(loaded.frames);
    expect(model.$edited.value).toBe(false);
    expect(model.$history.value.past).toHaveLength(0);
  });

  it('loads the table of a preset of another path over an edited one', async () => {
    const { model, actions, frames, other } = await setup();
    actions.editTable([loaded.frames[1]]);
    applySnapshot({ osc1: { p: ['b.wav'] } });
    await flush();
    expect(frames()).toEqual(other.frames);
    expect(model.$edited.value).toBe(false);
  });
});
