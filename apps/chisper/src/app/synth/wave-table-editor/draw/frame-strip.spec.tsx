import { act, fireEvent, screen, within } from '@testing-library/react';
import { LONG_PRESS } from '@chisper/ui-kit';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { stopModels } from '../../../../test-utils/models';
import {
  cancel,
  click,
  laidOut,
  layOut,
  move,
  press,
  release,
  renderDrawEditor,
  sineFrame,
} from '../../../../test-utils/table-editor';
import { peakOf } from '../table/frame';
import { thumbX } from './schedule';
import { windowOf } from './strip-scrollbar';

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
const thumb = (n: number) => screen.getByRole('button', { name: new RegExp(`^Frame ${n}:`) });
const pressed = () =>
  screen
    .getAllByRole('button', { name: /^Frame \d+:/ })
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => Number(button.dataset['frame']) + 1);
const strip = () => screen.getByLabelText('Frames of the table', { selector: '[data-frame-strip]' });
// the x of the gap before frame `slot` (0-based) on the strip
const gapX = (slot: number) => 3 + slot * 60;
const undoKey = (shiftKey = false) => fireEvent.keyDown(document, { key: 'z', metaKey: true, shiftKey });

afterEach(() => stopModels());

describe('the strip of the frames', () => {
  it('selects a frame alone, a range with ⇧ and one more or less with ⌘, Apply to following', async () => {
    const { session } = await renderDrawEditor();
    click(thumb(2));
    expect(pressed()).toEqual([2]);
    expect(thumb(2)).toHaveAttribute('aria-current', 'true');
    click(thumb(3), { shiftKey: true });
    expect(pressed()).toEqual([2, 3]);
    expect(session()[0].$scope.value).toBe('sel');
    click(thumb(1), { metaKey: true });
    expect(pressed()).toEqual([1, 2, 3]);
    click(thumb(2), { ctrlKey: true });
    expect(pressed()).toEqual([1, 3]);
    // a frame of those selected clicked: shown alone
    click(thumb(3));
    expect(pressed()).toEqual([3]);
    expect(thumb(3)).toHaveAttribute('aria-current', 'true');
    expect(session()[0].$scope.value).toBe('frame');
    // one out of the selection: chosen as it is pressed
    press(thumb(1));
    expect(pressed()).toEqual([1]);
    release();
    expect(pressed()).toEqual([1]);
  });

  it('takes a ⇧ range from the frame shown when its anchor is past the end of a table of fewer frames', async () => {
    const { session, actions, table } = await renderDrawEditor();
    const selected = () => session()[0].$selection.value.selected;
    click(thumb(1));
    // frame 3 ⌘-clicked into the selection and out again: still the anchor
    click(thumb(3), { metaKey: true });
    click(thumb(3), { metaKey: true });
    expect(pressed()).toEqual([1]);
    const [a, b] = [sineFrame(0.1), sineFrame(0.2)];
    act(() => actions.setWaveTable([a, b]));
    // the frame shown ⇧-clicked: a range of it alone, none past the end
    click(thumb(1), { shiftKey: true });
    expect(selected()).toEqual([0]);
    click(thumb(2), { shiftKey: true });
    expect(selected()).toEqual([0, 1]);
    act(() => session()[1].reverseSelected());
    expect(table()).toEqual([b, a]);
  });

  it('deletes the frames selected with ⌫, selects all with ⌘A, shows the next with →', async () => {
    const { table } = await renderDrawEditor();
    const [a, , c] = table();
    strip().focus();
    fireEvent.keyDown(strip(), { key: 'a', metaKey: true });
    expect(pressed()).toEqual([1, 2, 3]);
    click(thumb(2));
    fireEvent.keyDown(strip(), { key: 'Backspace' });
    expect(table().map((frame) => frame === a || frame === c)).toEqual([true, true]);
    expect(screen.getByText('Frame 2 deleted')).toBeInTheDocument();
    fireEvent.keyDown(strip(), { key: 'ArrowRight' });
    expect(thumb(2)).toHaveAttribute('aria-current', 'true');
  });

  it('moves a frame dragged into a gap with one send at the release, ⌥ copies it, beside itself it stays', async () => {
    const { features } = recordAnalytics();
    const { table, setTable } = await renderDrawEditor();
    const [a, b, c] = table();
    press(thumb(1), 30);
    move(40);
    move(gapX(3));
    expect(thumb(1)).toHaveClass('moved');
    expect(screen.getByText('Move frame 1 to place 3 · ⌥ copies')).toBeInTheDocument();
    expect(setTable).not.toHaveBeenCalled();
    release();
    expect(table()).toEqual([b, c, a]);
    expect(setTable).toHaveBeenCalledTimes(1);
    expect(pressed()).toEqual([3]);

    press(thumb(1), 30);
    move(gapX(1) + 10, 0, { altKey: true });
    expect(screen.getByText('Copy frame 1 to place 2')).toBeInTheDocument();
    release({ altKey: true });
    expect(table()).toEqual([b, b, c, a]);

    setTable.mockClear();
    press(thumb(2), gapX(1) + 28);
    move(gapX(2) + 2);
    expect(screen.getByText('Drag frame 2 between two others · ⌥ copies')).toBeInTheDocument();
    release();
    expect(table()).toEqual([b, b, c, a]);
    expect(setTable).not.toHaveBeenCalled();
    expect(features()).toEqual(['wavetable_editor:frame_move', 'wavetable_editor:frame_copy']);
  });

  it('drops nothing and clicks nothing when the press is cancelled (a gesture of the system)', async () => {
    const { table, setTable } = await renderDrawEditor();
    const frames = table();
    press(thumb(1), 30);
    move(40);
    move(gapX(3));
    expect(thumb(1)).toHaveClass('moved');
    cancel();
    expect(table()).toEqual(frames);
    expect(setTable).not.toHaveBeenCalled();
    expect(thumb(1)).not.toHaveClass('moved');

    // a press on frames selected: its click would show the frame alone
    click(thumb(1));
    click(thumb(3), { shiftKey: true });
    press(thumb(2));
    cancel();
    expect(pressed()).toEqual([1, 2, 3]);
  });

  it('opens the menu of the frames: Copy, Delete, Reverse order of several, Select all', async () => {
    const { table } = await renderDrawEditor();
    const [a, b, c] = table();
    fireEvent.contextMenu(thumb(2));
    let menu = screen.getByRole('menu', { name: 'Frame 2' });
    expect(within(menu).getByRole('menuitem', { name: /Reverse order/ })).toBeDisabled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Select all/ }));
    expect(pressed()).toEqual([1, 2, 3]);
    fireEvent.contextMenu(thumb(3));
    menu = screen.getByRole('menu', { name: 'Frames 1–3' });
    expect(within(menu).getByRole('menuitem', { name: /Delete/ })).toBeDisabled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Reverse order/ }));
    expect(table()).toEqual([c, b, a]);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps the selection as it is under a Ctrl+click that opens the menu (a Mac)', async () => {
    await renderDrawEditor();
    click(thumb(1));
    click(thumb(3), { shiftKey: true });
    expect(pressed()).toEqual([1, 2, 3]);
    press(thumb(2), 0, 0, { ctrlKey: true });
    fireEvent.contextMenu(thumb(2));
    release({ ctrlKey: true });
    expect(pressed()).toEqual([1, 2, 3]);
    expect(screen.getByRole('menu', { name: 'Frames 1–3' })).toBeInTheDocument();
  });

  it('opens the menu of the frames on a finger held still (iOS sends no contextmenu), its release clicks nothing', async () => {
    const { session } = await renderDrawEditor();
    click(thumb(1));
    click(thumb(3), { shiftKey: true });
    jest.useFakeTimers();
    try {
      press(thumb(2), 0, 0, { pointerType: 'touch' });
      act(() => jest.advanceTimersByTime(LONG_PRESS - 1));
      expect(screen.queryByRole('menu')).toBeNull();
      act(() => jest.advanceTimersByTime(1));
      expect(screen.getByRole('menu', { name: 'Frames 1–3' })).toBeInTheDocument();
      release({ pointerType: 'touch' });
      expect(pressed()).toEqual([1, 2, 3]);
      act(() => session()[1].openMenu(null));

      // a finger that moves (a scroll of the strip) opens none, nor a mouse held still
      press(thumb(1), 0, 0, { pointerType: 'touch' });
      move(10, 0, { pointerType: 'touch' });
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      cancel({ pointerType: 'touch' });
      press(thumb(1));
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      release();
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('adds a copy of the frame shown after it with +', async () => {
    const { table } = await renderDrawEditor();
    click(thumb(2));
    fireEvent.click(screen.getByRole('button', { name: 'Add a frame: a copy of this one, after it' }));
    expect(table()).toHaveLength(4);
    expect(table()[2]).toBe(table()[1]);
    expect(pressed()).toEqual([3]);
    // (the frame copied, not the copy shown now)
    expect(screen.getByText('Frame 2 copied to place 3')).toBeInTheDocument();
  });

  it('takes no undo while frames are held on the strip: the drop goes to the table they were dragged on', async () => {
    const { table } = await renderDrawEditor();
    click(thumb(2));
    fireEvent.click(screen.getByRole('button', { name: 'Add a frame: a copy of this one, after it' }));
    const [a, b, , c] = table();
    press(thumb(4), gapX(3) + 28);
    move(gapX(3) + 10);
    move(gapX(1));
    undoKey();
    expect(table()).toEqual([a, b, b, c]);
    release();
    expect(table()).toEqual([a, c, b, b]);
    expect(table().every(Boolean)).toBe(true);
    // let go: the undo of the move
    undoKey();
    expect(table()).toEqual([a, b, b, c]);
  });

  it('takes no edit while frames are held, and drops none on a table that came meanwhile', async () => {
    const { table, actions } = await renderDrawEditor();
    const [a, b, c] = table();
    press(thumb(3), gapX(2) + 28);
    move(gapX(2) + 10);
    move(gapX(0));
    fireEvent.keyDown(strip(), { key: 'Backspace' });
    expect(table()).toEqual([a, b, c]);
    expect(screen.queryByText(/deleted/)).toBeNull();
    release();
    expect(table()).toEqual([c, a, b]);

    // a table set while frames are held (a preset): the drop takes none of its places
    press(thumb(1), 30);
    move(40);
    move(gapX(3));
    const other = [sineFrame(0.1), sineFrame(0.2)];
    act(() => actions.setWaveTable(other));
    release();
    expect(table()).toEqual(other);
  });

  it('drops no frames while a stroke goes on (another finger on the wave)', async () => {
    const { table, session } = await renderDrawEditor();
    const [, b, c] = table();
    let work: Float32Array | null = null;
    act(() => {
      const [, editor] = session();
      work = editor.beginStroke(editor.pressStroke());
    });
    expect(table()[0]).toBe(work);
    press(thumb(3), gapX(2) + 28);
    move(gapX(2) + 10);
    move(gapX(0));
    release();
    expect(table()).toHaveLength(3);
    table().forEach((frame, i) => expect(frame).toBe([work, b, c][i]));
    act(() => session()[1].endStroke(work));
    press(thumb(3), gapX(2) + 28);
    move(gapX(2) + 10);
    move(gapX(0));
    release();
    table().forEach((frame, i) => expect(frame).toBe([c, work, b][i]));
  });

  it('keeps Apply to on Selection as a block of frames is moved or copied', async () => {
    const { table, session } = await renderDrawEditor();
    const [a, b, c] = table();
    const scope = () => session()[0].$scope.value;
    click(thumb(1));
    click(thumb(2), { shiftKey: true });
    expect(scope()).toBe('sel');
    press(thumb(1), 30);
    move(40);
    move(gapX(3));
    release();
    expect(table()).toEqual([c, a, b]);
    expect(pressed()).toEqual([2, 3]);
    expect(scope()).toBe('sel');
    fireEvent.click(screen.getByRole('button', { name: 'Copy the 2 selected frames after them' }));
    expect(table()).toEqual([c, a, b, a, b]);
    expect(pressed()).toEqual([4, 5]);
    expect(scope()).toBe('sel');
    // All frames stays as they move
    act(() => session()[1].setScope('all'));
    act(() => session()[1].reverseSelected());
    expect(scope()).toBe('all');
  });

  it('turns Apply to with the selection an undo or a redo gives back, and the Wave knob moved elsewhere', async () => {
    const { session, actions } = await renderDrawEditor();
    const scope = () => session()[0].$scope.value;
    click(thumb(1));
    click(thumb(3), { shiftKey: true });
    act(() => session()[1].reverseSelected());
    click(thumb(2));
    expect(scope()).toBe('frame');
    // the frames selected as Reverse order took them, Selection with them
    undoKey();
    expect(pressed()).toEqual([1, 2, 3]);
    expect(scope()).toBe('sel');
    undoKey(true);
    expect(pressed()).toEqual([2]);
    expect(scope()).toBe('frame');

    click(thumb(1));
    click(thumb(2), { shiftKey: true });
    expect(scope()).toBe('sel');
    act(() => actions.setPosition(2));
    expect(pressed()).toEqual([3]);
    expect(scope()).toBe('frame');
  });

  it('scrolls to a frame the Wave knob shows past the edge, not to one pressed at the edge (its menu stays)', () =>
    laidOut(600, async () => {
      const { session } = await renderDrawEditor(Array.from({ length: 40 }, (_, i) => sineFrame(i / 40)));
      act(() => {
        strip().scrollLeft = 30;
        fireEvent.scroll(strip());
      });
      // frame 11 from 603 to 659 px, the view from 30 to 630: a scroll would close its menu
      fireEvent.contextMenu(thumb(11));
      expect(thumb(11)).toHaveAttribute('aria-current', 'true');
      expect(strip().scrollLeft).toBe(30);
      expect(screen.getByRole('menu', { name: 'Frame 11' })).toBeInTheDocument();
      // pressed alone at the other edge
      click(thumb(1));
      expect(strip().scrollLeft).toBe(30);
      // the Wave knob: in the middle of the view
      act(() => session()[1].select([30], 30, 30));
      expect(strip().scrollLeft).toBe(thumbX(30) + 28 - 300);
      act(() => session()[1].insertShape('saw'));
      act(() => session()[1].select([5], 5, 5));
      expect(strip().scrollLeft).toBe(thumbX(5) + 28 - 300);
      // ⌘Z back to the frame of the edit
      undoKey();
      expect(session()[0].$current.value).toBe(30);
      expect(strip().scrollLeft).toBe(thumbX(30) + 28 - 300);
    }));

  it('resizes the table: the first and the last frame where they were', async () => {
    const { features } = recordAnalytics();
    const { table } = await renderDrawEditor();
    const [a, , c] = table();
    fireEvent.contextMenu(thumb(1));
    fireEvent.click(screen.getByRole('menuitem', { name: /Resize table/ }));
    fireEvent.click(screen.getByRole('radio', { name: '8' }));
    expect(screen.getByRole('dialog', { name: 'Resize the table: 3 → 8 frames' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resize' }));
    expect(table()).toHaveLength(8);
    expect(table()[0]).toBe(a);
    expect(table()[7]).toBe(c);
    expect(features()).toEqual(['wavetable_editor:resize']);
  });

  it('fills between the frame shown and the next at the levels between them, all of them selected; Morph turns off Crossfade', async () => {
    const { table, model } = await renderDrawEditor([sineFrame(0.5), sineFrame(0.25), sineFrame(0.1)]);
    fireEvent.click(screen.getByRole('button', { name: /Fill…/ }));
    expect(screen.getByText('Between frames 1 and 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    expect(table()).toHaveLength(9);
    expect(pressed()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // the ends as they were, the new frames at the levels between them
    expect(table().map((frame) => Number(peakOf(frame).toFixed(4)))).toEqual([
      0.5,
      ...[1, 2, 3, 4, 5, 6].map((i) => Number((0.5 - (0.25 * i) / 7).toFixed(4))),
      0.25,
      0.1,
    ]);
    expect(screen.getByText('6 frames between 1 and 8, all selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Morph' }));
    expect(model.$morph.value).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Fill…/ }));
    expect(screen.getByRole('radio', { name: 'Crossfade' })).toBeDisabled();
  });

  it('says why Fill can not go on the last frame but with Copies, its title short', async () => {
    const { table } = await renderDrawEditor([sineFrame(0.5), sineFrame(0.25)]);
    click(thumb(2));
    fireEvent.click(screen.getByRole('button', { name: /Fill…/ }));
    expect(
      screen.getByText('Frame 2 is the last: choose a frame with one after it, or Copies')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fill' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Copies' }));
    expect(screen.getByText('Copies of frame 2 after it')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    expect(table()).toHaveLength(8);
  });

  it('leaves Crossfade of Fill however Morph comes on: an undo too', async () => {
    const { session, model } = await renderDrawEditor();
    act(() => session()[1].setMorph(true));
    act(() => session()[1].setMorph(false));
    act(() => session()[1].setFill({ mode: 'cross' }));
    expect(session()[0].$fill.value.mode).toBe('cross');
    undoKey();
    expect(model.$morph.value).toBe(true);
    expect(session()[0].$fill.value.mode).toBe('spectral');
    fireEvent.click(screen.getByRole('button', { name: /Fill…/ }));
    expect(screen.getByRole('radio', { name: 'Crossfade' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: 'Spectral' })).toHaveAttribute('aria-checked', 'true');
    // nor chosen under it
    act(() => session()[1].setFill({ mode: 'cross' }));
    expect(session()[0].$fill.value.mode).toBe('spectral');
  });

  it('keeps the frames of a Fill selected under Morph, and a selection through Morph switched', async () => {
    const { table, session } = await renderDrawEditor(
      [sineFrame(), sineFrame(0.5), sineFrame(0.25), sineFrame(0.1)],
      true
    );
    click(thumb(2));
    fireEvent.click(screen.getByRole('button', { name: /Fill…/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    expect(table()).toHaveLength(10);
    expect(pressed()).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(session()[0].$scope.value).toBe('sel');

    click(thumb(4));
    click(thumb(6), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Morph' }));
    expect(pressed()).toEqual([4, 5, 6]);
    expect(thumb(6)).toHaveAttribute('aria-current', 'true');
  });

  it('redraws the thumbnail of a frame changed alone', async () => {
    const { actions } = await renderDrawEditor();
    await nextFrame();
    const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext');
    actions.editFrame(1, sineFrame(0.1));
    await nextFrame();
    const canvases = getContext.mock.contexts as HTMLCanvasElement[];
    expect(canvases).toContain(thumb(2).querySelector('canvas'));
    expect(canvases).not.toContain(thumb(1).querySelector('canvas'));
    expect(canvases).not.toContain(thumb(3).querySelector('canvas'));
    getContext.mockRestore();
  });

  it('scrolls the strip by its bar: a press beside the window takes its middle there, a drag moves it, the wheel', async () => {
    await renderDrawEditor(Array.from({ length: 40 }, (_, i) => sineFrame(i / 40)));
    const bar = screen.getByRole('scrollbar', { name: 'Frames of the table' });
    layOut(bar, 1200, 10);
    // the strip (1200 px before it is laid out) of 41 places of 60 px from 3: the window 1200 / 2463 of the bar
    const content = 3 + 41 * 60;
    const w = (1200 / content) * 1200;
    press(bar, 900, 5);
    expect(strip().scrollLeft).toBeCloseTo(((900 - w / 2) / 1200) * content, 6);
    move(1000, 5);
    expect(strip().scrollLeft).toBeCloseTo(((1000 - w / 2) / 1200) * content, 6);
    release();
    fireEvent.scroll(strip());
    expect(Number(bar.getAttribute('aria-valuenow'))).toBe(
      Math.round((100 * strip().scrollLeft) / (content - 1200))
    );
    strip().scrollLeft = 0;
    fireEvent.wheel(bar, { deltaY: 120 });
    expect(strip().scrollLeft).toBe(120);
    fireEvent.wheel(strip(), { deltaY: 60 });
    expect(strip().scrollLeft).toBe(180);
  });

  it('shows the window of the view on its bar only while the frames do not fit', async () => {
    await renderDrawEditor();
    expect(screen.getByRole('scrollbar', { name: 'Frames of the table' })).toHaveAttribute(
      'aria-valuenow',
      '0'
    );
    expect(windowOf(0, 1000, 3, 500)).toBeNull();
    expect(windowOf(0, 1000, 256, 1000)).toEqual({ x: 0, w: (1000 / (3 + 257 * 60)) * 1000 });
  });
});
