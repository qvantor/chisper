import { registrar } from 'standardized-audio-context-mock';
import toast from 'react-hot-toast';
import { CLIP_BAR, CLIP_PPQ, Clip, ClipAuto, ClipNote, presetHash } from '@chisper/preset-schema';
import { applySnapshot, getSnapshot } from '../../../app';
import { createSynth, createTrack, stopModels } from '../../../../test-utils/models';
import { LFO_LEAD } from '../../common/lfo/lfo-curve';
import { MOD_TARGETS } from '../../common/modulation/modulation-targets';
import type { MacroMove } from '../../common/modules/modulation';
import { stringToNote } from '../../services';
import { lineLevel, PIECE_GRID, STEP_LEAD, stepTicks } from '../track-auto';
import { TOUCH_PAUSE, TRACK_LEAD } from './track';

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
  // the clock of the track ticks every `step` seconds
  const play = async (seconds: number, step = 0.01) => {
    for (let t = 0; t < seconds - 1e-9; t += step) {
      await registrar.getDeLorean(audioCtx as never)?.travel(step);
      clock.tick();
    }
  };
  // the moves of the track (its pieces: they go until a frame) and the others since `from`
  const pieces = (from = 0) =>
    batches.slice(from).flatMap((batch) => batch.filter((m) => m.until !== undefined));
  const others = (from = 0) =>
    batches.slice(from).flatMap((batch) => batch.filter((m) => m.until === undefined));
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

describe('Automate in clip', () => {
  it('routes a free macro to the knob, uni (the knob stays where it is), named by it; the roll opens on its line', async () => {
    const { actions, model, modulationModel, modulationActions } = await setup({});
    // MACRO 1 has a route, MACRO 2 a level: MACRO 3 is the first free one
    modulationActions.addRoute('macro1', 'filter.cutoff');
    modulationActions.setMacro('macro2', 0.4);
    const hash = presetHash(getSnapshot());
    const history = model.$history.value;
    expect(actions.automateKnob('osc1.pan', 'Osc 1 Pan')).toBe(true);
    // (a centered knob: a macro on it is uni all the same)
    expect(modulationModel.$routes.value).toContainEqual({
      source: 'macro3',
      target: 'osc1.pan',
      amount: 0.5,
    });
    expect(modulationModel.$macros.value[2]).toBe(0);
    expect(modulationModel.$macroNames.value).toEqual(['', '', 'Osc 1 Pan', '']);
    expect(model.$rollOpen.value).toBe(true);
    expect(model.$shownLine.value).toBe('macro3');
    // the route and the name are of the preset: it changed; the clip did not
    expect(presetHash(getSnapshot())).not.toBe(hash);
    expect(getSnapshot()['mac']).toMatchObject({ n3: 'Osc 1 Pan' });
    expect(model.$history.value).toBe(history);
    // the line drawn is of the clip: its undo leaves the route and the name
    actions.setLine('macro3', [[0, 500]]);
    actions.undo();
    expect(model.$clip.value.auto).toBeUndefined();
    expect(modulationModel.$routes.value.some((route) => route.source === 'macro3')).toBe(true);
    expect(modulationModel.$macroNames.value[2]).toBe('Osc 1 Pan');
  });

  it('a name too long cut at a word, within 20 characters', async () => {
    const { actions, modulationModel } = await setup({});
    actions.automateKnob('filter.cutoff', 'Compressor Threshold low');
    expect(modulationModel.$macroNames.value[0]).toBe('Compressor Threshold');
  });

  it('a macro whose routes are gone is free again: the name left from them (hidden, not of the preset) counts not', async () => {
    const { actions, modulationModel, modulationActions } = await setup({});
    actions.automateKnob('osc1.wave', 'Osc 1 Wave');
    modulationActions.removeRoute('macro1', 'osc1.wave');
    expect(modulationModel.$macroNames.value[0]).toBe('Osc 1 Wave');
    expect(getSnapshot()['mac'] ?? {}).toEqual({});
    expect(actions.automateKnob('filter.cutoff', 'Filter Cutoff')).toBe(true);
    expect(modulationModel.$routes.value).toEqual([
      { source: 'macro1', target: 'filter.cutoff', amount: 0.5 },
    ]);
    expect(modulationModel.$macroNames.value).toEqual(['Filter Cutoff', '', '', '']);
  });

  it('the one macro on the knob: its line opens, nothing else changes', async () => {
    const { actions, model, modulationModel, modulationActions } = await setup({});
    modulationActions.addRoute('macro2', 'osc1.wave', 0.3);
    const routes = modulationModel.$routes.value;
    actions.setRollOpen(true);
    actions.takeShownLine();
    expect(actions.automateKnob('osc1.wave', 'Osc 1 Wave')).toBe(true);
    expect(modulationModel.$routes.value).toBe(routes);
    expect(modulationModel.$macroNames.value).toEqual(['', '', '', '']);
    expect(model.$shownLine.value).toBe('macro2');
    // the roll took it
    actions.takeShownLine();
    expect(model.$shownLine.value).toBeNull();
    // closed, a line it was to show goes
    actions.showLine('macro1');
    actions.setRollOpen(false);
    expect(model.$shownLine.value).toBeNull();
  });

  it('refused without a free macro, on a knob of 4 sources, with 64 routes: nothing changes', async () => {
    const { actions, model, modulationModel, modulationActions } = await setup({
      macro4: { points: [[0, 0]], off: true },
    });
    modulationActions.addRoute('macro1', 'filter.cutoff');
    modulationActions.setMacro('macro2', 0.4);
    modulationActions.setMacro('macro3', 0.1);
    const routes = modulationModel.$routes.value;
    const names = modulationModel.$macroNames.value;
    expect(actions.automateKnob('osc1.wave', 'Osc 1 Wave')).toBe(false);
    expect(modulationModel.$routes.value).toBe(routes);
    expect(modulationModel.$macroNames.value).toBe(names);
    expect(model.$rollOpen.value).toBe(false);
    expect(model.$shownLine.value).toBeNull();
    // MACRO 4 free again (its line gone): a knob of 4 sources takes none
    actions.setLine('macro4', null);
    for (const source of ['env2', 'env3', 'lfo1', 'lfo2'] as const)
      modulationActions.addRoute(source, 'osc1.wave');
    expect(actions.automateKnob('osc1.wave', 'Osc 1 Wave')).toBe(false);
    expect(model.$rollOpen.value).toBe(false);
    // 64 routes: no knob takes one more
    const knobs = Object.keys(MOD_TARGETS).filter((id) => !id.startsWith('lfo') && id !== 'osc1.wave');
    for (const target of knobs)
      for (const source of ['env2', 'env3', 'lfo1', 'lfo2'] as const)
        modulationActions.addRoute(source, target);
    expect(modulationModel.$routes.value).toHaveLength(64);
    expect(actions.automateKnob('osc2.wave', 'Osc 2 Wave')).toBe(false);
    expect(model.$rollOpen.value).toBe(false);
  });
});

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

  it('plays from a bar of the ruler before the end of the last piece sent: from the bar, none of those between', async () => {
    // a ramp over four bars, a note on every beat
    const length = 4 * CLIP_BAR;
    const points: [number, number][] = [
      [0, 0],
      [length, 1000],
    ];
    const notes = Array.from({ length: 16 }, (_, beat) => note(beat, 0.5));
    const { actions, pieces, batches, play, audioCtx, transport, inputController } = await setup(
      { macro1: { points } },
      notes,
      length
    );
    const [transportModel] = transport;
    const [{ $onPress }] = inputController;
    const ons: number[] = [];
    $onPress.subscribe(({ source, at }) => source === 'track' && ons.push(at ?? 0));
    actions.play();
    await play(5);
    // a tick whose last piece ends past the time the next tick sends the notes up to
    const late = () => transportModel.scheduled.lines > audioCtx.currentTime + 0.01 + TRACK_LEAD;
    for (let i = 0; i < 50 && !late(); i += 1) await play(0.01);
    expect(late()).toBe(true);
    const from = batches.length;
    const sent = ons.length;
    const at = audioCtx.currentTime + TRACK_LEAD;
    actions.playFrom(0);
    // (at the end of that piece it was past beat 0, its note left out; the next tick on the segment before it sent
    // the notes and the pieces of beats 0..10 at once)
    expect(transportModel.$segments.value.at(-1)).toEqual({ time: at, beat: 0, bpm: 120 });
    await play(0.6);
    expect(ons.slice(sent)).toEqual([expect.closeTo(at, 9), expect.closeTo(at + 0.5, 9)]);
    pieces(from).forEach((piece) => expect(piece.at).toBeLessThan(audioCtx.currentTime + TRACK_LEAD));
    for (let t = at; t < at + 0.6; t += 0.013)
      expect(levelAt(pieces(from), 0, t)).toBeCloseTo(lineLevel(points, (t - at) / TICK), 9);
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
    expect(scheduled.until).toBeCloseTo(0.1 + TRACK_LEAD, 9);
    expect(scheduled.lines).toBeGreaterThan(0.1 + TRACK_LEAD);
  });

  it('lets a new tempo start after the notes sent at Stop: the pieces sent are no more', async () => {
    const { actions, play, transport, audioCtx } = await setup();
    const [{ scheduled, $segments }, transportActions] = transport;
    actions.play();
    await play(0.1);
    expect(scheduled.lines).toBeGreaterThan(scheduled.until);
    actions.stop();
    expect(scheduled.lines).toBe(scheduled.until);
    transportActions.setBpm(90);
    expect($segments.value.at(-1)?.time).toBe(Math.max(audioCtx.currentTime + LFO_LEAD, scheduled.until));
  });

  it('holds a new tempo for the lines that play on as another one starts again or is let go', async () => {
    const auto: ClipAuto = {
      ...RAMP,
      macro3: {
        points: [
          [0, 1000],
          [CLIP_BAR, 0],
        ],
      },
    };
    const { actions, play, transport } = await setup(auto);
    const [{ scheduled }] = transport;
    actions.play();
    await play(0.1);
    const held = scheduled.lines;
    expect(held).toBeGreaterThan(scheduled.until);
    // (MACRO 1 starts again at the next tick: the pieces sent of it are no more, those of MACRO 3 hold)
    actions.setLine('macro1', [
      [0, 500],
      [CLIP_PPQ, 0],
    ]);
    expect(scheduled.lines).toBe(held);
    actions.switchLine('macro3', false);
    expect(scheduled.lines).toBe(scheduled.until);
    await play(0.02);
    expect(scheduled.lines).toBeGreaterThan(scheduled.until);
  });

  it('keeps a note between those sent and the end of the last piece at the tempo before: the new one starts there', async () => {
    // (the piece of the ramp of ticks 570..600 ends past the notes sent up to beat 0.6: D4 at 588 is between them)
    const { actions, play, transport, inputController } = await setup(RAMP, [
      note(0, 0.25),
      [588, 60, 62, 100],
    ]);
    const [transportModel, transportActions] = transport;
    const [{ $onPress, $onRelease }] = inputController;
    const ons: (number | undefined)[] = [];
    const offs: (number | undefined)[] = [];
    $onPress.subscribe(({ source, at }) => source === 'track' && ons.push(at));
    $onRelease.subscribe(({ source, at }) => source === 'track' && offs.push(at));
    actions.play();
    await play(0.3);
    expect(ons).toHaveLength(1);
    transportActions.setBpm(60);
    expect(transportModel.$segments.value.at(-1)).toEqual({
      time: expect.closeTo(TRACK_LEAD + 600 * TICK, 9),
      beat: expect.closeTo(600 / CLIP_PPQ, 9),
      bpm: 60,
    });
    await play(0.1);
    // at 120 BPM (timed on the new tempo it came 6 ms early, with the notes sent before)
    expect(ons[1]).toBeCloseTo(TRACK_LEAD + 588 * TICK, 9);
    // its off on the new tempo, a beat a second
    expect(offs.at(-1)).toBeCloseTo(TRACK_LEAD + 600 * TICK + 48 / CLIP_PPQ, 9);
  });

  it('plays a step a new tempo takes before the pieces sent: its macro at the level after it', async () => {
    const tick = CLIP_PPQ / 2;
    const { actions, model, pieces, play, audioCtx, transport } = await setup({
      macro1: {
        points: [
          [0, 0, 'hold'],
          [tick, 1000],
        ],
      },
    });
    const [transportModel, transportActions] = transport;
    actions.play();
    await play(0.24);
    await play(0.005, 0.005);
    // sent up to where the step of 300 BPM has started, that of 120 not yet
    expect(model.player.next).toBeGreaterThan(tick - stepTicks(300));
    expect(model.player.next).toBeLessThanOrEqual(tick - stepTicks(120));
    transportActions.setBpm(300);
    expect(transportModel.$tempo.value).toBe(300);
    await play(0.1);
    expect(levelAt(pieces(), 0, audioCtx.currentTime)).toBe(1);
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
    actions.setLine('macro2', [[CLIP_PPQ, 300]]);
    expect(model.$clip.value.auto).toEqual({ macro2: { points: [[CLIP_PPQ, 300]] } });
    actions.setLine('macro2', [[5 * CLIP_BAR + 10, 300]]);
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
    actions.moveLineGesture('macro1', [[0, 100]]);
    actions.moveLineGesture('macro1', [[0, 200]]);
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
    actions.setLine('macro2', many);
    expect(model.$clip.value.auto?.macro2?.points).toBeUndefined();
    expect(toast).toHaveBeenCalledWith('The clip is full: 2048 points of lines', { id: 'clip-points-full' });
  });
});

describe('recording a line', () => {
  // a still clock of the page: the output plays the time of the context less its latency (the mock has no output
  // stamp), the same at every call
  beforeEach(() => jest.spyOn(performance, 'now').mockReturnValue(1000));
  afterEach(() => jest.restoreAllMocks());

  const rec = async (auto: ClipAuto = RAMP, notes: ClipNote[] = [note(0, 1)], length = CLIP_BAR) => {
    const context = await setup(auto, notes, length);
    const {
      audioCtx,
      model,
      transport: [transportModel],
    } = context;
    // the tick of the loop the output plays now
    const heard = () =>
      Math.round(transportModel.beatAt(audioCtx.currentTime - audioCtx.baseLatency) * CLIP_PPQ) %
      model.$clip.value.length;
    const line = (id: 'macro1' | 'macro2' = 'macro1') => model.$clip.value.auto?.[id]?.points;
    return { ...context, heard, line };
  };
  // the value of the ramp at `tick`
  const ramp = (tick: number) => Math.round(lineLevel(RAMP.macro1?.points ?? [], tick) * 1000);

  it('writes the moves of a hand where the output plays while it holds the knob, the line around as it was; the preset stays', async () => {
    const { actions, model, play, heard, line, pieces, batches, modulationModel, modulationActions } =
      await rec();
    actions.record();
    // (a clip of notes and lines: Overdub)
    expect(model.$recordMode.value).toBe('overdub');
    await play(0.2);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.2);
    const from = heard();
    // the knob shows the level written, the line plays no more: no hand took it over
    expect(modulationModel.$written.value).toEqual([0.2, null, null, null]);
    expect(modulationModel.liveMacro(0)).toBe(0.2);
    expect(model.$takenOver.value[0]).toBe(false);
    const sent = batches.length;
    await play(0.1);
    const mid = heard();
    modulationActions.setMacro('macro1', 0.6);
    // held, it writes on without a move (longer than the pause of a CC)
    await play(0.6);
    expect(pieces(sent).every(({ levels }) => levels[0] === null)).toBe(true);
    const to = heard();
    modulationActions.touchMacro('macro1', false);
    expect(modulationModel.$written.value[0]).toBeNull();
    expect(line()).toEqual([
      [0, 0],
      [from, ramp(from)],
      [from, 200],
      [mid, 600],
      [to, 600],
      [to, ramp(to)],
      ...(to < CLIP_PPQ ? [[CLIP_PPQ, 1000]] : []),
    ]);
    // the level of the preset and the snapshot as they were
    expect(modulationModel.$macros.value[0]).toBe(0);
    expect(getSnapshot()['mac'] ?? {}).toEqual({});
    // the line plays its macro again from the next tick, a step to its level
    const after = batches.length;
    await play(0.05);
    const [step] = pieces(after).filter(({ levels }) => levels[0] !== null);
    expect((step.until ?? 0) - (step.at ?? 0)).toBeCloseTo(STEP_LEAD, 9);
  });

  it('writes a CC up to TOUCH_PAUSE after its last move; an empty line keeps the value to the end of the loop', async () => {
    const { actions, play, heard, line, modulationModel, modulationActions } = await rec({});
    actions.record();
    await play(0.2);
    modulationActions.setMacro('macro2', 0.5, undefined, 'midi');
    const from = heard();
    await play(TOUCH_PAUSE - 0.1);
    expect(modulationModel.$written.value[1]).toBe(0.5);
    await play(0.15);
    expect(modulationModel.$written.value[1]).toBeNull();
    const points = line('macro2') ?? [];
    expect(points).toHaveLength(2);
    const [[start, v0], [end, v1]] = points;
    expect([start, v0, v1]).toEqual([from, 500, 500]);
    // (at the first tick past the pause)
    const pause = TOUCH_PAUSE / TICK;
    expect(end).toBeGreaterThanOrEqual(from + pause - 1);
    expect(end).toBeLessThanOrEqual(from + pause + 0.02 / TICK);
    expect(lineLevel(points, CLIP_BAR - 1)).toBe(0.5);
    expect(modulationModel.$macros.value[1]).toBe(0);
  });

  it('goes on in the next pass when a hand holds the knob through the seam: Overdub goes round', async () => {
    const { actions, model, play, heard, line, modulationActions } = await rec(
      RAMP,
      [note(0, 0.5)],
      CLIP_PPQ
    );
    actions.record();
    await play(0.2);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.4);
    const from = heard();
    // the seam at 0.55 s
    await play(0.45);
    modulationActions.setMacro('macro1', 0.7);
    const mid = heard();
    await play(0.03);
    const to = heard();
    modulationActions.touchMacro('macro1', false);
    expect(model.$clip.value.length).toBe(CLIP_PPQ);
    expect(to).toBeLessThan(from);
    // from the start of the loop to where it was let go, then the ramp of before up to where it took the macro, then
    // the part of the pass before up to the seam
    expect(line()).toEqual([
      [0, 400],
      [mid, 700],
      [to, 700],
      [to, Math.round((ramp(from) * to) / from)],
      [from, ramp(from)],
      [from, 400],
      [CLIP_PPQ, 400],
    ]);
  });

  it('tells the part a touch writes as it goes up to where the output plays, through the seam; none once let go', async () => {
    const { actions, model, play, heard, line, modulationActions } = await rec(
      RAMP,
      [note(0, 0.5)],
      CLIP_PPQ
    );
    actions.record();
    expect(model.recordingLine(0)).toEqual([]);
    await play(0.2);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.4);
    const from = heard();
    await play(0.1);
    // its last value held up to where the output plays
    expect(model.recordingLine(0)).toEqual([{ from, to: heard(), points: [[from, 400]] }]);
    // held through the seam (at 0.55 s) without a move: to the end of the loop, then from its start
    await play(0.3);
    const at = heard();
    expect(at).toBeLessThan(from);
    expect(model.recordingLine(0)).toEqual([
      { from, to: CLIP_PPQ, points: [[from, 400]] },
      { from: 0, to: at, points: [[0, 400]] },
    ]);
    // as the line has it once let go
    modulationActions.touchMacro('macro1', false);
    expect(model.recordingLine(0)).toEqual([]);
    const points = line() ?? [];
    expect(lineLevel(points, (from + CLIP_PPQ) / 2)).toBe(0.4);
    expect(lineLevel(points, at / 2)).toBe(0.4);
  });

  it('a take is one step of the undo: its notes, its lines and the loop', async () => {
    const {
      actions,
      model,
      play,
      modulationActions,
      inputController: [, { onPress, onRelease }],
    } = await rec();
    const before = model.$clip.value;
    actions.record();
    await play(0.2);
    onPress(stringToNote('C4'), 100, { source: 'keys' });
    modulationActions.setMacro('macro2', 0.5, undefined, 'midi');
    await play(0.1);
    onRelease(stringToNote('C4'), { source: 'keys' });
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.9);
    await play(0.1);
    modulationActions.touchMacro('macro1', false);
    await play(TOUCH_PAUSE);
    expect(model.$clip.value.notes).toHaveLength(2);
    expect(model.$clip.value.auto?.macro2).toBeDefined();
    expect(model.$clip.value.auto?.macro1).not.toEqual(RAMP.macro1);
    expect(model.$history.value.past).toHaveLength(1);
    actions.undo();
    expect(model.$clip.value).toEqual(before);
  });

  it('a line written while a drag edits the clip goes in once it ends, given up too', async () => {
    const { actions, model, play, heard, line, modulationActions } = await rec();
    actions.record();
    await play(0.2);
    actions.startGesture();
    actions.moveGesture([note(0.5, 1)]);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.5);
    const from = heard();
    await play(0.1);
    const to = heard();
    modulationActions.touchMacro('macro1', false);
    expect(line()).toEqual(RAMP.macro1?.points);
    // (the lane draws it meanwhile)
    expect(model.recordingLine(0)).toEqual([
      {
        k: 0,
        from,
        to,
        points: [
          [from, 500],
          [to, 500],
        ],
      },
    ]);
    expect(model.recordingLine(1)).toEqual([]);
    actions.cancelGesture();
    expect(model.recordingLine(0)).toEqual([]);
    expect(model.$clip.value.notes).toEqual([note(0, 1)]);
    expect(line()).toContainEqual([from, 500]);
    // its notes and its line: one step
    actions.undo();
    expect(line()).toEqual(RAMP.macro1?.points);
  });

  it('keeps a line switched off off as it writes into it', async () => {
    const { actions, model, play, line, pieces, batches, modulationActions } = await rec({
      macro1: { points: RAMP.macro1?.points ?? [], off: true },
    });
    actions.record();
    await play(0.2);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.2);
    await play(0.1);
    modulationActions.touchMacro('macro1', false);
    expect(line()?.some(([, value]) => value === 200)).toBe(true);
    expect(model.$clip.value.auto?.macro1?.off).toBe(true);
    const from = batches.length;
    await play(0.1);
    expect(pieces(from)).toEqual([]);
  });

  it('writes the macro a hand took over, whose line plays again after', async () => {
    const { actions, model, play, pieces, batches, modulationActions } = await rec();
    actions.play();
    await play(0.1);
    modulationActions.setMacro('macro1', 0.8);
    expect(model.$takenOver.value[0]).toBe(true);
    actions.record();
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.3);
    await play(0.1);
    modulationActions.touchMacro('macro1', false);
    expect(model.$takenOver.value[0]).toBe(false);
    const from = batches.length;
    await play(0.05);
    expect(pieces(from).some(({ levels }) => levels[0] !== null)).toBe(true);
  });

  it('ends at Stop where the output plays, the macro back to the level of the preset; writes nothing stopped', async () => {
    const { actions, model, play, heard, line, others, batches, modulationModel, modulationActions } =
      await rec({});
    actions.record();
    await play(0.2);
    modulationActions.touchMacro('macro2', true);
    modulationActions.setMacro('macro2', 0.2);
    const from = heard();
    await play(0.1);
    modulationActions.setMacro('macro2', 0.6);
    const to = heard();
    await play(0.1);
    const sent = batches.length;
    const end = heard();
    actions.stop();
    expect(line('macro2')).toEqual([
      [from, 200],
      [to, 600],
      [end, 600],
    ]);
    expect(modulationModel.$written.value[1]).toBeNull();
    expect(others(sent).at(-1)?.levels).toEqual([null, 0, null, null]);
    // stopped (REC off): a hand moves the level of the preset
    modulationActions.setMacro('macro2', 0.9);
    expect(modulationModel.$macros.value[1]).toBe(0.9);
    expect(model.$clip.value.auto?.macro2?.points).toHaveLength(3);
  });

  it('ends where its last move was as the transport is located', async () => {
    const { actions, play, heard, line, modulationActions } = await rec({});
    actions.record();
    await play(0.2);
    modulationActions.touchMacro('macro2', true);
    modulationActions.setMacro('macro2', 0.2);
    const from = heard();
    await play(0.1);
    modulationActions.setMacro('macro2', 0.6);
    const to = heard();
    await play(0.1);
    actions.playFrom(2);
    expect(line('macro2')).toEqual([
      [from, 200],
      [to, 600],
    ]);
  });

  it('writes nothing past the points of a clip, says so', async () => {
    const many = Array.from({ length: 2046 }, (_, i): [number, number] => [i + 1000, 0]);
    const { actions, play, line, modulationModel, modulationActions } = await rec({
      ...RAMP,
      macro2: { points: many },
    });
    actions.record();
    await play(0.2);
    modulationActions.touchMacro('macro1', true);
    modulationActions.setMacro('macro1', 0.2);
    await play(0.1);
    modulationActions.setMacro('macro1', 0.6);
    await play(0.1);
    modulationActions.touchMacro('macro1', false);
    expect(line()).toEqual(RAMP.macro1?.points);
    expect(toast).toHaveBeenCalledWith('The clip is full: 2048 points of lines', { id: 'clip-points-full' });
    expect(modulationModel.$written.value[0]).toBeNull();
  });
});
