import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AutoPoint, CLIP_BAR, CLIP_PPQ, clipAutoSchema, ClipNote } from '@chisper/preset-schema';
import { withElementSize } from '@chisper/ui-kit/test-utils';
import { createSynth, createTrack, stopModels } from '../../../../test-utils/models';
import { InputControllerContext } from '../../common/modules/input-controller';
import { ModulationContext } from '../../common/modules/modulation';
import { TransportContext } from '../../common/modules/transport';
import { TrackContext } from '../modules/track';
import { lineY } from '../lane-view';
import { lineLevel } from '../track-auto';
import { LANE_DEFAULT, LANE_MIN } from './lane-tabs';
import { RollWindow } from './roll-window';

jest.mock('../services/clips-api', () => ({
  fetchClip: jest.fn(() => Promise.reject(new Error('none'))),
  saveClip: jest.fn(),
  updateClip: jest.fn(),
}));

// every element 1000 × 420 px (jsdom has no layout), the boxes at 0: the view opens 3.5 bars across, the lane is as
// high as the grid
const WIDTH = 1000;
const HEIGHT = 420;
const SCALE = WIDTH / (3.5 * CLIP_BAR);
const SIXTEENTH = CLIP_PPQ / 4;
const xOf = (tick: number) => tick * SCALE;
const yAt = (level: number) => lineY(HEIGHT, level);

const RAMP: AutoPoint[] = [
  [0, 0],
  [CLIP_PPQ, 1000],
];

const pointer = (type: string, target: Element, init: MouseEventInit = {}) =>
  act(() => {
    const buttons = type === 'pointerdown' || type === 'pointermove' ? 1 : 0;
    target.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, button: 0, buttons, ...init }), { pointerId: 1 })
    );
  });
const dragOn = (target: Element, from: [number, number], to: [number, number], init: MouseEventInit = {}) => {
  pointer('pointerdown', target, { clientX: from[0], clientY: from[1], ...init });
  pointer('pointermove', target, { clientX: to[0], clientY: to[1], ...init });
  pointer('pointerup', target, { clientX: to[0], clientY: to[1], ...init });
};

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve)));

let restoreSize: () => unknown = () => undefined;

const setup = async ({
  points,
  notes = [],
  draw = false,
}: { points?: AutoPoint[]; notes?: ClipNote[]; draw?: boolean } = {}) => {
  restoreSize = withElementSize(WIDTH, HEIGHT);
  const modules = createSynth();
  await flush();
  const { track } = createTrack(modules);
  const [model, actions] = track;
  if (notes.length) actions.setNotes(notes);
  if (points) actions.setLine('macro1', points);
  render(
    <InputControllerContext.Provider value={modules.inputController}>
      <TransportContext.Provider value={modules.transport}>
        <ModulationContext.Provider value={modules.modulation}>
          <TrackContext.Provider value={track}>
            <RollWindow bottom={101} presetId={() => null} />
          </TrackContext.Provider>
        </ModulationContext.Provider>
      </TransportContext.Provider>
    </InputControllerContext.Provider>
  );
  const roll = screen.getByTestId('piano-roll');
  if (!draw) fireEvent.click(screen.getByRole('button', { name: 'Select notes' }));
  if (points) fireEvent.click(screen.getByTestId('lane-tab-macro1'));
  const lane = () => screen.getByTestId('roll-line');
  const line = () => model.$clip.value.auto?.macro1;
  return { modules, model, actions, roll, lane, line };
};

// a macro added by the + of the tabs
const addTab = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add a line of a macro' }));
  fireEvent.click(await screen.findByText(name));
};

// an item of the menu open (antd keeps those closed in the page, hidden)
const OPEN_MENU = '.ant-dropdown:not(.ant-dropdown-hidden)';
const menuItem = async (name: string) => {
  await waitFor(() => expect(document.querySelector(OPEN_MENU)).not.toBeNull());
  const open = [...document.querySelectorAll<HTMLElement>(OPEN_MENU)];
  fireEvent.click(within(open[open.length - 1]).getByText(name));
};

afterEach(() => {
  restoreSize();
  stopModels();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  jest.clearAllMocks();
});

describe('the lane of the lines of the macros', () => {
  it('has VEL first, a macro added by + (its name, its routes), no change of the clip by a tab of no points', async () => {
    const { model } = await setup();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['VEL']);
    fireEvent.click(screen.getByRole('button', { name: 'Add a line of a macro' }));
    expect(await screen.findByText('MACRO 3')).toBeTruthy();
    expect(screen.getAllByText('no routes').length).toBeGreaterThanOrEqual(4);
    fireEvent.click(screen.getByText('MACRO 2'));
    expect(screen.getByTestId('lane-tab-macro2').getAttribute('aria-selected')).toBe('true');
    // the knob of the macro in the corner (the mark of its level as it sounds while its line plays), how to draw the
    // empty line
    expect(within(screen.getByTestId('lane-knob')).getByTestId('knob-scale')).toBeTruthy();
    expect(within(screen.getByTestId('lane-knob')).queryByTestId('live-mark')).toBeNull();
    expect(screen.getByTestId('line-empty').textContent).toMatch(/Double-click/);
    expect(model.$clip.value.auto).toBeUndefined();
    expect(model.$dirty.value).toBe(false);
    fireEvent.click(screen.getByTestId('lane-tab-vel'));
    expect(screen.getByTestId('roll-velocity')).toBeTruthy();
  });

  it('hides + once all four macros have a tab, opens the tab of a line of the clip', async () => {
    const { actions } = await setup();
    act(() => actions.setLine('macro3', RAMP));
    expect(screen.getByTestId('lane-tab-macro3')).toBeTruthy();
    for (const name of ['MACRO 1', 'MACRO 2', 'MACRO 4']) await addTab(name);
    expect(screen.queryByRole('button', { name: 'Add a line of a macro' })).toBeNull();
  });

  it('draws a line through the grid with the pencil, one step of the undo', async () => {
    const { actions, lane, line } = await setup({ draw: true });
    await addTab('MACRO 1');
    dragOn(lane(), [xOf(10), yAt(0.25)], [xOf(3 * SIXTEENTH + 10), yAt(0.75)]);
    // the starts of the cells on one line (thinned), the last cell held to its end
    expect(line()?.points).toEqual([
      [0, 250],
      [3 * SIXTEENTH, 750],
      [4 * SIXTEENTH, 750],
    ]);
    act(() => actions.undo());
    expect(line()).toBeUndefined();
  });

  it('draws steps on the grid with Shift', async () => {
    const { lane, line } = await setup({ draw: true });
    await addTab('MACRO 1');
    dragOn(lane(), [xOf(10), yAt(0.25)], [xOf(3 * SIXTEENTH + 10), yAt(0.75)], { shiftKey: true });
    expect(line()?.points).toEqual([
      [0, 250, 'hold'],
      [SIXTEENTH, 417, 'hold'],
      [2 * SIXTEENTH, 583, 'hold'],
      [3 * SIXTEENTH, 750, 'hold'],
    ]);
  });

  it('draws a straight line with ⌘ or Ctrl, takes points away with the right button keeping the line around', async () => {
    const { lane, line } = await setup({ points: RAMP, draw: true });
    const straight = [
      [0, 0],
      [CLIP_PPQ, 1000],
      [2 * CLIP_PPQ, 1000],
      [2 * CLIP_PPQ, 0],
      [3 * CLIP_PPQ, 1000],
    ];
    dragOn(lane(), [xOf(2 * CLIP_PPQ), yAt(0)], [xOf(3 * CLIP_PPQ), yAt(1)], { metaKey: true });
    expect(line()?.points).toEqual(straight);
    dragOn(lane(), [xOf(2 * CLIP_PPQ), yAt(0)], [xOf(3 * CLIP_PPQ), yAt(1)], { ctrlKey: true });
    expect(line()?.points).toEqual(straight);
    dragOn(lane(), [xOf(CLIP_PPQ - 100), yAt(0.5)], [xOf(CLIP_PPQ + 100), yAt(0.5)], { button: 2 });
    expect(line()?.points.some(([tick]) => tick === CLIP_PPQ)).toBe(false);
  });

  // a line up to a peak and down, then up again
  const PEAK: AutoPoint[] = [
    [0, 0],
    [CLIP_PPQ, 1000],
    [2 * CLIP_PPQ, 0],
    [3 * CLIP_PPQ, 500],
  ];

  it('takes away the point the right button is pressed on: its neighbours joined, as Delete point', async () => {
    const { lane, line } = await setup({ points: PEAK, draw: true });
    dragOn(lane(), [xOf(CLIP_PPQ), yAt(1)], [xOf(CLIP_PPQ), yAt(1)], { button: 2 });
    expect(line()?.points).toEqual([PEAK[0], PEAK[2], PEAK[3]]);
  });

  it('takes away the points the right button passes from a point pressed on, the line around kept', async () => {
    const { lane, line } = await setup({ points: PEAK, draw: true });
    dragOn(lane(), [xOf(CLIP_PPQ), yAt(1)], [xOf(2 * CLIP_PPQ + 100), yAt(1)], { button: 2 });
    const points = line()?.points ?? [];
    expect(points.some(([tick]) => tick === 2 * CLIP_PPQ)).toBe(false);
    expect(points.every(([, value]) => value < 1000)).toBe(true);
    expect(points[0]).toEqual(PEAK[0]);
    expect(points[points.length - 1]).toEqual(PEAK[3]);
  });

  it('puts the points of a straight line and of the right button on whole ticks, pressed between two', async () => {
    const { lane, line, model } = await setup({ points: RAMP, draw: true });
    // 101 px: tick 1357.44
    const between = 101;
    dragOn(lane(), [between, yAt(0)], [xOf(3 * CLIP_PPQ), yAt(1)], { metaKey: true });
    // from the sixteenth of the press, as its end
    expect(line()?.points).toContainEqual([6 * SIXTEENTH, 0]);
    dragOn(lane(), [between, yAt(0)], [xOf(3 * CLIP_PPQ), yAt(0.5)], { metaKey: true, altKey: true });
    expect(line()?.points).toContainEqual([1357, 0]);
    dragOn(lane(), [between + 0.5, yAt(0.5)], [xOf(2 * CLIP_PPQ) + 0.5, yAt(0.5)], { button: 2 });
    expect(line()?.points.every(([tick]) => Number.isInteger(tick))).toBe(true);
    expect(clipAutoSchema.safeParse(model.$clip.value.auto).success).toBe(true);
  });

  it('adds a point on a double click (its tick on the grid), takes it away on another one', async () => {
    const { lane, line } = await setup();
    await addTab('MACRO 1');
    fireEvent.doubleClick(lane(), { clientX: xOf(2 * SIXTEENTH + 20), clientY: yAt(0.5) });
    expect(line()?.points).toEqual([[2 * SIXTEENTH, 500]]);
    fireEvent.doubleClick(lane(), { clientX: xOf(2 * SIXTEENTH), clientY: yAt(0.5) });
    expect(line()).toBeUndefined();
  });

  it('drags a point on the grid, gives the drag up on Escape', async () => {
    const { roll, lane, line } = await setup({ points: RAMP });
    dragOn(lane(), [xOf(CLIP_PPQ), yAt(1)], [xOf(1.5 * CLIP_PPQ + 10), yAt(0.5)]);
    expect(line()?.points).toEqual([
      [0, 0],
      [1.5 * CLIP_PPQ, 500],
    ]);
    pointer('pointerdown', lane(), { clientX: xOf(1.5 * CLIP_PPQ), clientY: yAt(0.5) });
    pointer('pointermove', lane(), { clientX: xOf(2 * CLIP_PPQ), clientY: yAt(0.2) });
    expect(line()?.points[1]).toEqual([2 * CLIP_PPQ, 200]);
    fireEvent.keyDown(roll, { key: 'Escape' });
    expect(line()?.points[1]).toEqual([1.5 * CLIP_PPQ, 500]);
    pointer('pointerup', lane(), { clientX: xOf(2 * CLIP_PPQ), clientY: yAt(0.2) });
  });

  it('curves a segment by its handle, sets its shape from its menu', async () => {
    const { lane, line } = await setup({ points: RAMP });
    dragOn(lane(), [xOf(CLIP_PPQ / 2), yAt(0.5)], [xOf(CLIP_PPQ / 2), yAt(0.8)]);
    expect(line()?.points[0]).toEqual([0, 0, 2.77]);
    // a right click on the curve
    const y = yAt(lineLevel(line()?.points ?? [], CLIP_PPQ / 4));
    pointer('pointerdown', lane(), { button: 2, clientX: xOf(CLIP_PPQ / 4), clientY: y });
    fireEvent.contextMenu(lane(), { clientX: xOf(CLIP_PPQ / 4), clientY: y });
    await menuItem('Hold');
    expect(line()?.points[0]).toEqual([0, 0, 'hold']);
  });

  it('selects points by a rectangle; Delete takes them away, not the selected notes', async () => {
    const note: ClipNote = [0, CLIP_PPQ, 60, 100];
    const { roll, lane, line, model, actions } = await setup({ points: RAMP, notes: [note] });
    // the notes selected (VEL: the keys act on the notes), then the line again
    fireEvent.click(screen.getByTestId('lane-tab-vel'));
    fireEvent.keyDown(roll, { key: 'a', metaKey: true });
    fireEvent.click(screen.getByTestId('lane-tab-macro1'));
    dragOn(lane(), [xOf(0.7 * CLIP_PPQ), 0], [xOf(1.5 * CLIP_PPQ), yAt(0.6)]);
    fireEvent.keyDown(roll, { key: 'Delete' });
    expect(line()?.points).toEqual([[0, 0]]);
    expect(model.$clip.value.notes).toEqual([note]);
    act(() => actions.undo());
    expect(line()?.points).toEqual(RAMP);
  });

  it('moves, copies and pastes the selected points by the keys; the edits of the notes alone do nothing there', async () => {
    const note: ClipNote = [10, CLIP_PPQ, 60, 100];
    const { roll, lane, line, model } = await setup({ points: RAMP, notes: [note] });
    pointer('pointerdown', lane(), { clientX: xOf(3 * CLIP_PPQ), clientY: yAt(0.1) });
    pointer('pointerup', lane(), { clientX: xOf(3 * CLIP_PPQ), clientY: yAt(0.1) });
    fireEvent.keyDown(roll, { key: 'a', metaKey: true });
    fireEvent.keyDown(roll, { key: 'ArrowUp' });
    fireEvent.keyDown(roll, { key: 'ArrowRight' });
    expect(line()?.points).toEqual([
      [SIXTEENTH, 10],
      [CLIP_PPQ + SIXTEENTH, 1000],
    ]);
    fireEvent.keyDown(roll, { key: 'c', metaKey: true });
    pointer('pointermove', lane(), { clientX: xOf(2 * CLIP_PPQ), clientY: yAt(0.5), buttons: 0 });
    fireEvent.keyDown(roll, { key: 'v', metaKey: true });
    expect(line()?.points.slice(-2)).toEqual([
      [2 * CLIP_PPQ, 10],
      [3 * CLIP_PPQ, 1000],
    ]);
    fireEvent.keyDown(roll, { key: 'q', shiftKey: true });
    fireEvent.keyDown(roll, { key: 'l', metaKey: true });
    expect(model.$clip.value.notes).toEqual([note]);
  });

  it('copies a line into another macro, clears it, removes its tab with it (undone: back)', async () => {
    const { actions, line, model } = await setup({ points: RAMP });
    // (the tab of MACRO 2 open before the copy: its menu has Paste line once a line is copied)
    await addTab('MACRO 2');
    fireEvent.contextMenu(screen.getByTestId('lane-tab-macro1'));
    await menuItem('Copy line');
    fireEvent.contextMenu(screen.getByTestId('lane-tab-macro2'));
    await menuItem('Paste line');
    expect(model.$clip.value.auto?.macro2?.points).toEqual(RAMP);
    fireEvent.contextMenu(screen.getByTestId('lane-tab-macro2'));
    await menuItem('Clear');
    expect(model.$clip.value.auto?.macro2).toBeUndefined();
    expect(screen.getByTestId('lane-tab-macro2')).toBeTruthy();
    fireEvent.contextMenu(screen.getByTestId('lane-tab-macro1'));
    await menuItem('Remove');
    expect(line()).toBeUndefined();
    expect(screen.queryByTestId('lane-tab-macro1')).toBeNull();
    act(() => actions.undo());
    expect(line()?.points).toEqual(RAMP);
    expect(screen.getByTestId('lane-tab-macro1')).toBeTruthy();
  });

  it('switches a line off and on by its tab', async () => {
    const { line } = await setup({ points: RAMP });
    fireEvent.click(screen.getByRole('button', { name: 'Turn the line of MACRO 1 off' }));
    expect(line()?.off).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Turn the line of MACRO 1 on' }));
    expect(line()?.off).toBeUndefined();
  });

  it('sets the height of the lane by the separator: kept, its default on a double click, its least', async () => {
    const note: ClipNote = [0, CLIP_PPQ, 60, 100];
    const { roll, model } = await setup({ notes: [note] });
    const separator = screen.getByRole('separator', { name: 'Height of the lane' });
    expect(separator.getAttribute('aria-valuenow')).toBe(String(LANE_DEFAULT));
    dragOn(separator, [0, 100], [0, 60]);
    expect(separator.getAttribute('aria-valuenow')).toBe(String(LANE_DEFAULT + 40));
    expect(localStorage.getItem('rollLaneHeight')).toBe(String(LANE_DEFAULT + 40));
    expect(roll.style.gridTemplateRows).toContain(`${LANE_DEFAULT + 40}px)`);
    fireEvent.doubleClick(separator);
    expect(separator.getAttribute('aria-valuenow')).toBe(String(LANE_DEFAULT));
    expect(localStorage.getItem('rollLaneHeight')).toBeNull();
    dragOn(separator, [0, 100], [0, 400]);
    expect(separator.getAttribute('aria-valuenow')).toBe(String(LANE_MIN));
    // its arrows move no note (one selected)
    fireEvent.keyDown(roll, { key: 'a', metaKey: true });
    fireEvent.keyDown(separator, { key: 'ArrowUp' });
    expect(separator.getAttribute('aria-valuenow')).toBe(String(LANE_MIN + 8));
    expect(model.$clip.value.notes).toEqual([note]);
  });

  it('keeps the height of the lane across the rolls', async () => {
    localStorage.setItem('rollLaneHeight', '150');
    await setup();
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('150');
  });
});

describe('recording a line', () => {
  it('opens the tab of a macro REC writes and marks it while it writes; the mode of REC by the clip, chosen by a key', async () => {
    const { modules, model, actions } = await setup({ notes: [[0, CLIP_PPQ, 60, 100]] });
    const [, { setMacro, touchMacro }] = modules.modulation;
    // (a clip of notes: Overdub)
    expect(screen.getByRole('button', { name: 'Overdub' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Extend' })).toHaveAttribute('aria-pressed', 'false');
    act(() => actions.record());
    act(() => {
      touchMacro('macro2', true);
      setMacro('macro2', 0.5);
    });
    const tab = screen.getByTestId('lane-tab-macro2');
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(within(tab).getByRole('img', { name: 'Recording' })).toBeInTheDocument();
    act(() => touchMacro('macro2', false));
    expect(within(tab).queryByRole('img', { name: 'Recording' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
    expect(model.$recordMode.value).toBe('extend');
    expect(screen.getByRole('button', { name: 'Extend' })).toHaveAttribute('aria-pressed', 'true');
    act(() => actions.stop());
  });
});
