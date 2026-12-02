import { registrar } from 'standardized-audio-context-mock';
import toast from 'react-hot-toast';
import { CLIP_BAR, CLIP_PPQ, Clip, ClipAuto, ClipNote } from '@chisper/preset-schema';
import { applySnapshot, getSnapshot } from '../../../app';
import { createSynth, createTrack, stopModels } from '../../../../test-utils/models';
import type { MacroMove } from '../../common/modules/modulation';
import { lineLevel, PIECE_GRID, STEP_LEAD } from '../track-auto';
import { TRACK_LEAD } from './track';

// The lines of the macros as the track plays them: the pieces it tells the engine (the moves of the modulation model,
// one message a tick), the macros it holds (the level of the preset waits) and their levels as they sound

const flush = () => new Promise((resolve) => setTimeout(resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// seconds of a tick at 120 BPM
const TICK = 0.5 / CLIP_PPQ;
const note = (start: number, beats: number, pitch = 60): ClipNote => [
  start * CLIP_PPQ,
  beats * CLIP_PPQ,
  pitch,
  100,
];
const RAMP: ClipAuto = {
  macro1: {
    points: [
      [0, 0],
      [CLIP_PPQ, 1000],
    ],
  },
};

// a ramp of two beats
const LONG_RAMP: ClipAuto = {
  macro1: {
    points: [
      [0, 0],
      [2 * CLIP_PPQ, 1000],
    ],
  },
};

const setup = async (auto: ClipAuto = RAMP, notes: ClipNote[] = [note(0, 1)], length = CLIP_BAR) => {
  const modules = createSynth();
  await flush();
  const { track, clock } = createTrack(modules);
  const [model, actions] = track;
  const [{ audioCtx }] = modules.synthCore;
  const [modulationModel, modulationActions] = modules.modulation;
  const batches: (readonly MacroMove[])[] = [];
  modulationModel.$macroMoves.subscribe((batch) => batches.push(batch));
  actions.restore({ clip: { bpm: 120, length, notes, auto }, id: null, hash: null });
  const play = async (seconds: number) => {
    for (let t = 0; t < seconds - 1e-9; t += 0.01) {
      await registrar.getDeLorean(audioCtx as never)?.travel(0.01);
      clock.tick();
    }
  };
  // the moves of the track (its pieces) and the others since `from`
  const pieces = (from = 0) =>
    batches.slice(from).flatMap((batch) => batch.filter((m) => m.source === 'track'));
  const others = (from = 0) =>
    batches.slice(from).flatMap((batch) => batch.filter((m) => m.source !== 'track'));
  return {
    ...modules,
    model,
    actions,
    audioCtx,
    batches,
    pieces,
    others,
    play,
    modulationModel,
    modulationActions,
  };
};

// the level of macro `k` at `t` along the pieces, each from where the one before left it
const levelAt = (moves: readonly MacroMove[], k: number, t: number, from = 0) => {
  let level = from;
  for (const { levels, at = 0, until = at } of moves) {
    const target = levels[k];
    if (target === null || target === undefined || t <= at) continue;
    level = t >= until ? target : level + ((target - level) * (t - at)) / (until - at);
  }
  return level;
};

afterEach(() => {
  stopModels();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('the lines of the track', () => {
  it('plays a line from beat 0: a step to its level before the first note, then its pieces ahead of their times', async () => {
    const { actions, pieces, batches, play } = await setup();
    actions.play();
    await play(0.02);
    const [step, first] = pieces();
    expect(step).toEqual({
      levels: [0, null, null, null],
      at: TRACK_LEAD - STEP_LEAD,
      until: TRACK_LEAD,
      source: 'track',
    });
    expect(first.at).toBeCloseTo(TRACK_LEAD, 12);
    expect(first.until).toBeCloseTo(TRACK_LEAD + PIECE_GRID * TICK, 12);
    // one message a tick, the pieces up to TRACK_LEAD ahead
    const before = batches.length;
    await play(0.3);
    expect(batches.length - before).toBeLessThanOrEqual(30);
    pieces().forEach(({ at = 0 }) => expect(at).toBeLessThan(0.32 + TRACK_LEAD));
    await play(0.4);
    // the polyline of the line, its level at the end of the ramp held (no piece of a flat part)
    for (let t = TRACK_LEAD; t < TRACK_LEAD + 0.6; t += 0.013)
      expect(levelAt(pieces(), 0, t)).toBeCloseTo(
        lineLevel(RAMP.macro1?.points ?? [], (t - TRACK_LEAD) / TICK),
        9
      );
    expect(pieces().filter(({ at = 0 }) => at > TRACK_LEAD + 0.5 && at < 2 - 0.01)).toEqual([]);
  });

  it('changes neither the level of the preset nor the snapshot nor the clip: Play leaves the preset unchanged', async () => {
    const { actions, model, play, modulationModel, modulationActions } = await setup();
    modulationActions.setMacro('macro1', 0.25);
    const snapshot = getSnapshot();
    await wait(150);
    const dirty = model.$dirty.value;
    // (what MIDI Learn reads of a macro, the level of the preset: its Pickup waits for no level of the line)
    const changes: number[][] = [];
    const subscription = modulationModel.$macros.subscribe((levels) => changes.push(levels));
    actions.play();
    await play(0.4);
    subscription.unsubscribe();
    expect(changes).toEqual([[0.25, 0, 0, 0]]);
    expect(modulationModel.$macros.value).toEqual([0.25, 0, 0, 0]);
    expect(getSnapshot()).toEqual(snapshot);
    await wait(150);
    expect(model.$dirty.value).toBe(dirty);
  });

  it('sounds at the level of the line where the output plays, at the level of the preset once stopped', async () => {
    const { actions, play, modulationModel, modulationActions } = await setup();
    modulationActions.setMacro('macro1', 0.25);
    expect(modulationModel.liveMacro(0)).toBe(0.25);
    actions.play();
    await play(0.3);
    const live = modulationModel.liveMacro(0);
    expect(live).toBeGreaterThan(0.3);
    expect(live).toBeLessThan(0.6);
    actions.stop();
    expect(modulationModel.liveMacro(0)).toBe(0.25);
  });

  it('gives the macro back to the level of the preset at Stop, gliding from the next block', async () => {
    const { actions, others, batches, play, modulationActions } = await setup();
    modulationActions.setMacro('macro1', 0.25);
    actions.play();
    await play(0.1);
    const from = batches.length;
    actions.stop();
    expect(others(from)).toEqual([{ levels: [0.25, null, null, null] }]);
    await play(0.1);
    expect(batches.length).toBe(from + 1);
  });

  it('keeps the level of a preset applied while it plays for the macro a line holds, sent at Stop', async () => {
    const { actions, others, batches, play, modulationModel } = await setup();
    actions.play();
    await play(0.1);
    const from = batches.length;
    applySnapshot({ mac: { m1: 0.6, m2: 0.4 } });
    expect(modulationModel.$macros.value).toEqual([0.6, 0.4, 0, 0]);
    expect(others(from)).toEqual([{ levels: [null, 0.4, 0, 0] }]);
    actions.stop();
    expect(others(from).at(-1)).toEqual({ levels: [0.6, null, null, null] });
  });

  it('lets a hand take a macro from its line until Stop, the other lines playing on; resumeLine gives it back', async () => {
    const auto: ClipAuto = {
      ...RAMP,
      macro3: {
        points: [
          [0, 1000],
          [CLIP_BAR, 0],
        ],
      },
    };
    const { actions, model, pieces, batches, play, modulationModel, modulationActions } = await setup(auto);
    actions.play();
    await play(0.1);
    modulationActions.setMacro('macro1', 0.8);
    expect(model.$takenOver.value).toEqual([true, false, false, false]);
    // (the level of the preset: the hand moved it)
    expect(modulationModel.liveMacro(0)).toBe(0.8);
    let from = batches.length;
    await play(0.2);
    expect(pieces(from).every(({ levels }) => levels[0] === null)).toBe(true);
    expect(pieces(from).some(({ levels }) => levels[2] !== null)).toBe(true);
    // (a move of the track is no hand)
    modulationActions.setMacro('macro3', 0.5, undefined, 'track');
    expect(model.$takenOver.value).toEqual([true, false, false, false]);
    actions.resumeLine('macro1');
    expect(model.$takenOver.value).toEqual([false, false, false, false]);
    from = batches.length;
    await play(0.02);
    const [step] = pieces(from).filter(({ levels }) => levels[0] !== null);
    expect((step.until ?? 0) - (step.at ?? 0)).toBeCloseTo(STEP_LEAD, 9);
    modulationActions.setMacro('macro1', 0.1, undefined, 'midi');
    expect(model.$takenOver.value).toEqual([true, false, false, false]);
    actions.stop();
    expect(model.$takenOver.value).toEqual([false, false, false, false]);
  });

  it('plays from a bar of the ruler with a step to the level of the line there', async () => {
    const auto: ClipAuto = {
      macro2: {
        points: [
          [0, 0, 'hold'],
          [2 * CLIP_PPQ, 700],
        ],
      },
    };
    const { actions, pieces, batches, play, audioCtx } = await setup(auto);
    actions.play();
    await play(0.1);
    const from = batches.length;
    actions.playFrom(3);
    await play(0.03);
    const [step] = pieces(from);
    expect(step.levels).toEqual([null, 0.7, null, null]);
    expect(step.until).toBeGreaterThan(audioCtx.currentTime);
  });

  it('starts a line again where the notes were sent up to as it is changed, lets one taken away go', async () => {
    const { actions, model, pieces, others, batches, play } = await setup(LONG_RAMP);
    actions.play();
    await play(0.1);
    let from = batches.length;
    actions.setLength(CLIP_PPQ);
    expect(model.$clip.value.auto?.macro1?.points).toEqual([
      [0, 0],
      [CLIP_PPQ, 500],
    ]);
    await play(0.02);
    const [step] = pieces(from);
    expect((step.until ?? 0) - (step.at ?? 0)).toBeCloseTo(STEP_LEAD, 9);
    from = batches.length;
    actions.restore({
      clip: { ...model.$clip.value, auto: { macro1: { points: [[0, 300]], off: true } } },
      id: null,
      hash: null,
    });
    expect(others(from)).toEqual([{ levels: [0, null, null, null] }]);
    await play(0.1);
    expect(pieces(from)).toEqual([]);
  });

  it('starts the lines again on a node of the engine made again', async () => {
    const { actions, pieces, batches, play, synthCore } = await setup();
    actions.play();
    await play(0.1);
    const [{ engine }] = synthCore;
    engine.$status.next('failed');
    engine.$status.next('loading');
    const from = batches.length;
    engine.$status.next('ready');
    await play(0.01);
    const [step] = pieces(from);
    expect((step.until ?? 0) - (step.at ?? 0)).toBeCloseTo(STEP_LEAD, 9);
  });

  it('starts no tempo before the end of the last piece sent', async () => {
    const { actions, play, transport } = await setup();
    actions.play();
    await play(0.1);
    const [{ scheduled }] = transport;
    // (the pieces of 1/32 of a beat end past the notes sent)
    expect(scheduled.until).toBeGreaterThan(0.1 + TRACK_LEAD);
  });

  it('lets the macros go for the clip of a preset heard, plays the lines of that clip, none once it is over', async () => {
    const { actions, model, pieces, others, batches, play, modulationModel } = await setup();
    actions.play();
    await play(0.1);
    let from = batches.length;
    const heard: Clip = {
      bpm: 120,
      length: CLIP_BAR,
      notes: [note(0, 1)],
      auto: { macro4: { points: [[0, 900]] } },
    };
    expect(actions.auditionClip({ id: 'c1', clip: heard })).toBe(true);
    expect(others(from)).toEqual([{ levels: [0, null, null, null] }]);
    actions.playAudition();
    await play(0.05);
    expect(pieces(from).map(({ levels }) => levels)).toEqual([[null, null, null, 0.9]]);
    from = batches.length;
    actions.endAudition();
    expect(model.$clip.value.auto).toEqual(RAMP);
    expect(others(from)).toEqual([{ levels: [null, null, null, 0] }]);
    await play(0.1);
    expect(pieces(from)).toEqual([]);
    expect(modulationModel.automation.current?.holds(0)).toBe(false);
  });

  it('holds no macro of a line switched off, sends none of it', async () => {
    const { actions, pieces, play, modulationModel } = await setup({
      macro1: { points: RAMP.macro1?.points ?? [], off: true },
    });
    actions.play();
    await play(0.2);
    expect(pieces()).toEqual([]);
    expect(modulationModel.automation.current?.holds(0)).toBe(false);
  });
});

describe('a clip of lines', () => {
  const lines: Clip = { bpm: 120, length: CLIP_BAR, notes: [], auto: RAMP };

  it('has content: dirty before it is saved, kept by the tab, not free for the clip of a preset', async () => {
    const { actions, model } = await setup(RAMP, []);
    await wait(250);
    expect(model.$dirty.value).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('trackState') ?? 'null')?.clip.auto).toEqual(RAMP);
    actions.openPresetClip({ id: 'c1', clip: { bpm: 100, length: CLIP_BAR, notes: [note(0, 1)] } });
    expect(model.$clip.value.auto).toEqual(RAMP);
    expect(lines.notes).toEqual([]);
  });

  it('keeps its lines when the notes are taken away, the loop of its lines', async () => {
    const auto: ClipAuto = { macro4: { points: [[6 * CLIP_BAR, 1000]] } };
    const { actions, model } = await setup(auto, [note(0, 1)], 6 * CLIP_BAR);
    actions.setNotes([note(0, 1), note(7 * 4, 1)]);
    expect(model.$clip.value.length).toBe(8 * CLIP_BAR);
    actions.setNotes([]);
    expect(model.$clip.value.auto).toEqual(auto);
    expect(model.$clip.value.length).toBe(6 * CLIP_BAR);
  });

  it('cuts its lines with a shorter loop, Undo gives them back', async () => {
    const { actions, model } = await setup(LONG_RAMP);
    actions.setLength(CLIP_PPQ);
    expect(model.$clip.value.auto?.macro1?.points).toEqual([
      [0, 0],
      [CLIP_PPQ, 500],
    ]);
    actions.undo();
    expect(model.$clip.value.auto).toEqual(LONG_RAMP);
  });

  it('loses its lines with New, Undo gives them back with the notes', async () => {
    const { actions, model } = await setup();
    actions.newClip();
    expect(model.$clip.value).toEqual({ bpm: 120, length: 4 * CLIP_BAR, notes: [] });
    actions.undo();
    expect(model.$clip.value.auto).toEqual(RAMP);
    expect(model.$clip.value.notes).toEqual([note(0, 1)]);
  });
});

describe('the edits of a line', () => {
  it('draws a line in one step of the undo, its loop as the notes have it (a point past it: to the end of its bar)', async () => {
    const { actions, model } = await setup({}, [note(0, 1)], 4 * CLIP_BAR);
    actions.setLine('macro2', { points: [[CLIP_PPQ, 300]] });
    expect(model.$clip.value.auto).toEqual({ macro2: { points: [[CLIP_PPQ, 300]] } });
    actions.setLine('macro2', { points: [[5 * CLIP_BAR + 10, 300]] });
    expect(model.$clip.value.length).toBe(6 * CLIP_BAR);
    actions.setLine('macro2', null);
    expect(model.$clip.value.auto).toBeUndefined();
    expect(model.$clip.value.length).toBe(4 * CLIP_BAR);
    actions.undo();
    actions.undo();
    expect(model.$clip.value.auto?.macro2?.points).toEqual([[CLIP_PPQ, 300]]);
  });

  it('keeps the moves of a drag of a line in one step of the undo, gives them up on cancel', async () => {
    const { actions, model } = await setup();
    actions.startGesture();
    actions.moveLineGesture('macro1', { points: [[0, 100]] });
    actions.moveLineGesture('macro1', { points: [[0, 200]] });
    actions.endGesture();
    expect(model.$clip.value.auto?.macro1?.points).toEqual([[0, 200]]);
    actions.undo();
    expect(model.$clip.value.auto).toEqual(RAMP);
    actions.startGesture();
    actions.moveLineGesture('macro1', null);
    expect(model.$clip.value.auto).toBeUndefined();
    actions.cancelGesture();
    expect(model.$clip.value.auto).toEqual(RAMP);
  });

  it('switches a line off and on in the clip (a step of the undo each)', async () => {
    const { actions, model } = await setup();
    actions.switchLine('macro1', false);
    expect(model.$clip.value.auto?.macro1?.off).toBe(true);
    actions.switchLine('macro1', false);
    actions.switchLine('macro1', true);
    expect(model.$clip.value.auto).toEqual(RAMP);
    actions.undo();
    expect(model.$clip.value.auto?.macro1?.off).toBe(true);
  });

  it('refuses a line past the points of a clip, says so', async () => {
    const { actions, model } = await setup();
    const many = Array.from({ length: 2047 }, (_, i): [number, number] => [i, 0]);
    actions.setLine('macro2', { points: many });
    expect(model.$clip.value.auto?.macro2?.points).toBeUndefined();
    expect(toast).toHaveBeenCalledWith('The clip is full: 2048 points of lines', { id: 'clip-points-full' });
  });
});
