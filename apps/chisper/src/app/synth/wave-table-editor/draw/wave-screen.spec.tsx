import { act, fireEvent, screen } from '@testing-library/react';
import { drawn, switchKeyTip } from '@chisper/ui-kit/test-utils';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { stopModels } from '../../../../test-utils/models';
import {
  laidOut,
  layOut,
  move,
  press,
  release,
  renderDrawEditor,
  sineFrame,
} from '../../../../test-utils/table-editor';
import { ringOf, seedPoints } from '../table/curve';
import { harmonicsOf, createHarmonics } from '../table/frame';
import { BARS_HEIGHT } from './harmonics';
import { levelsText, pointerText } from './status-line';
import { BRUSH_SHOWN_MS, drawWave, pointsOf, ZONE_EDGE } from './wave-screen';

// the wave laid out 1024 × 220: a sample i at x i / 2, a value v at y 110 - 100 v. Its grid of 32 × 32 by default: a
// crossing every 64 samples (32 px), every 1/16 of a value
const W = 1024;
const H = 220;
const xOf = (sample: number) => sample / 2;
const yOf = (value: number) => H / 2 - (H / 2 - 10) * value;

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
// the pointer over an element, no button pressed
const hover = (element: Element, clientX: number, clientY: number) =>
  act(() => {
    element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY }));
  });
const canvasOf = (wave: Element) => wave.querySelector('canvas');
// what of the canvas is the grid: its columns (lines of its height) and rows (lines of its width)
const gridLines = (wave: Element) => {
  const lines = drawn(canvasOf(wave)).filter(
    ({ op, rects, alpha }) => op === 'fill' && rects.length === 1 && alpha < 1
  );
  return {
    columns: lines.filter(({ rects: [[, , w, h]] }) => w === 1 && h === H).map(({ rects: [[x]] }) => x),
    rows: lines.filter(({ rects: [[, , w, h]] }) => w === W && h === 1).map(({ rects: [[, y]] }) => y),
  };
};
// the edges of the zone of Smooth drawn
const zoneEdges = (wave: Element) =>
  drawn(canvasOf(wave))
    .filter(({ op, style }) => op === 'fill' && style === ZONE_EDGE)
    .map(({ rects: [[x]] }) => x)
    .sort((a, b) => a - b);

const setup = async (onRender?: jest.Mock) => {
  const view = await renderDrawEditor([sineFrame(0), sineFrame(0.5)], false, onRender);
  const wave = screen.getByLabelText('Wave of the frame');
  layOut(wave, W, H);
  const frame = () => view.table()[0];
  const tool = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  return { ...view, wave, frame, tool };
};

afterEach(() => stopModels());

describe('drawing the wave', () => {
  it('Pencil fills every sample along its way, the table sent at most every 100 ms, one step of the undo', async () => {
    const { wave, frame, setTable, actions, session } = await setup();
    press(wave, 0, yOf(0.5));
    for (let k = 1; k <= 20; k++) move((k * W) / 20, yOf(0.5));
    release();
    expect(Array.from(frame()).every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
    // (the window of the load still open: the stroke goes once it ends)
    expect(setTable.mock.calls.length).toBeLessThanOrEqual(1);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(setTable).toHaveBeenCalledTimes(1);
    expect(Array.from(setTable.mock.calls[0][1][0])).toEqual(Array.from(frame()));
    expect(session()[0].$current.value).toBe(0);
    act(() => actions.undoTable());
    expect(Array.from(frame()).every((v) => v === 0)).toBe(true);
  });

  it('draws on a frame of another size as on one of 2048 samples, which it becomes', async () => {
    const view = await renderDrawEditor([sineFrame(0, 1, 512), sineFrame(0.5, 1, 512)]);
    const wave = screen.getByLabelText('Wave of the frame');
    layOut(wave, W, H);
    press(wave, 0, yOf(0.5));
    for (let k = 1; k <= 20; k++) move((k * W) / 20, yOf(0.5));
    release();
    expect(view.table()[0]).toHaveLength(2048);
    expect(Array.from(view.table()[0]).every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Line' }));
    act(() => view.session()[1].clickFrame(1));
    press(wave, xOf(1024), yOf(-0.5));
    move(xOf(1536), yOf(0.5));
    release();
    const f = view.table()[1];
    expect(f).toHaveLength(2048);
    expect(f[1024]).toBeCloseTo(-0.5, 5);
    expect(f[1280]).toBeCloseTo(0, 5);
    expect(f[1536]).toBeCloseTo(0.5, 5);
    // the rest the frame brought to 2048 samples: its sine
    expect(f[512]).toBeCloseTo(0.5, 3);
  });

  it('undoes nothing while a stroke goes on', async () => {
    const { wave, frame, model, session } = await setup();
    press(wave, 0, yOf(0.5));
    move(W / 2, yOf(0.5));
    const work = frame();
    act(() => session()[1].undo());
    expect(frame()).toBe(work);
    expect(model.$history.value.future).toHaveLength(0);
    move(W, yOf(0.5));
    release();
    act(() => session()[1].undo());
    expect(Array.from(frame()).every((v) => v === 0)).toBe(true);
  });

  it('draws one stroke at a time: a second finger on the bars draws nothing, the first one goes on', async () => {
    const { wave, frame, table, model } = await setup();
    const [, second] = table();
    const bars = screen.getByLabelText('Harmonics of the frame');
    layOut(bars, W, BARS_HEIGHT);
    press(wave, 0, yOf(0.5));
    move(W / 2, yOf(0.5));
    const work = frame();
    // another finger across the bars of the same frame, let go before the first
    press(bars, 10, 10, { pointerId: 2 });
    move(W / 2, 10, { pointerId: 2 });
    expect(frame()).toBe(work);
    release({ pointerId: 2 });
    move(W, yOf(0.5));
    release();
    expect(frame()).toBe(work);
    expect(Array.from(work).every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
    expect(table()[1]).toBe(second);
    expect(model.$history.value.past).toHaveLength(1);
  });

  it('draws on the frame pressed, the Wave knob moved to another before the first change', async () => {
    const { wave, table, actions, tool } = await setup();
    const [, second] = table();
    tool('Line');
    press(wave, 0, yOf(0.5));
    act(() => actions.setPosition(1));
    move(W / 2, yOf(0.5));
    release();
    const [first, after] = table();
    expect(after).toBe(second);
    expect(first).not.toBe(after);
    expect(first[512]).toBeCloseTo(0.5, 5);
    expect(first[1536]).toBeCloseTo(0, 6);
  });

  it('draws nothing on a table that came between the press and the first change', async () => {
    const { wave, table, model, session, tool } = await setup();
    tool('Line');
    press(wave, 0, yOf(0.5));
    move(W / 2, yOf(0.5));
    release();
    press(wave, 0, yOf(-0.5));
    act(() => session()[1].undo());
    const undone = table();
    move(W / 2, yOf(-0.5));
    release();
    table().forEach((frame, i) => expect(frame).toBe(undone[i]));
    expect(model.$history.value.past).toHaveLength(0);
    expect(model.$history.value.future).toHaveLength(1);
  });

  it('renders nothing of React while a stroke moves', async () => {
    const onRender = jest.fn();
    const { wave } = await setup(onRender);
    press(wave, 0, yOf(0.2));
    onRender.mockClear();
    for (let k = 1; k <= 20; k++) move((k * W) / 40, yOf(0.2 + k / 100));
    expect(onRender).not.toHaveBeenCalled();
    release();
  });

  it('½ wave draws the other half upside down: odd harmonics only; Mirror the other way round', async () => {
    const { features } = recordAnalytics();
    const { wave, frame, tool } = await setup();
    tool('½ wave');
    press(wave, xOf(100), yOf(0.3));
    move(xOf(700), yOf(-0.6));
    release();
    const f = frame();
    for (let n = 0; n < 1024; n++) expect(f[n + 1024]).toBeCloseTo(-f[n], 6);
    const h = createHarmonics();
    harmonicsOf(f, h);
    expect(h.amp[2]).toBeLessThan(1e-6);
    expect(h.amp[1]).toBeGreaterThan(0.01);

    tool('Mirror');
    press(wave, xOf(1200), yOf(0.4));
    move(xOf(1900), yOf(0.1));
    release();
    const g = frame();
    for (let n = 1; n < 1024; n++) expect(g[2048 - n]).toBeCloseTo(-g[n], 6);
    expect(features()).toEqual(['wavetable_editor:symmetry']);
  });

  it('Line draws a straight segment between its ends, the rest kept', async () => {
    const { wave, frame, tool } = await setup();
    tool('Line');
    press(wave, xOf(256), yOf(0.5));
    move(xOf(500), yOf(0.9));
    move(xOf(768), yOf(-0.5));
    release();
    const f = frame();
    expect(f[256]).toBeCloseTo(0.5, 5);
    expect(f[512]).toBeCloseTo(0, 5);
    expect(f[768]).toBeCloseTo(-0.5, 5);
    expect(f[100]).toBe(0);
    expect(f[900]).toBe(0);
  });

  it('Steps sets each column of Grid X to a row of Grid Y; Smooth softens a jump', async () => {
    const { wave, frame, tool } = await setup();
    tool('Steps');
    press(wave, xOf(10), yOf(0.62));
    release();
    const f = frame();
    // the row of 0.62: 10/16
    expect(f[0]).toBeCloseTo(0.625, 6);
    expect(f[63]).toBeCloseTo(0.625, 6);
    expect(f[64]).toBe(0);

    tool('Smooth');
    press(wave, xOf(64), yOf(0));
    release();
    const g = frame();
    expect(g[63] - g[64]).toBeLessThan(0.3);
    expect(g[63] - g[64]).toBeGreaterThan(0);
  });

  it('Pencil puts its points on the crossings of the grid, straight from one to the next; ⌥ off the grid', async () => {
    const { wave, frame } = await setup();
    // (sample 100, 0.3: the crossing at sample 128, 5/16)
    press(wave, xOf(100), yOf(0.3));
    release();
    const f = frame();
    expect(f[128]).toBeCloseTo(0.3125, 6);
    expect(f[96]).toBeCloseTo(0.15625, 6);
    expect(f[100]).toBeCloseTo((0.3125 * 36) / 64, 6);
    expect(f[160]).toBeCloseTo(0.15625, 6);
    expect(f[64]).toBe(0);
    expect(f[192]).toBe(0);

    press(wave, xOf(1000), yOf(-0.3), { altKey: true });
    release();
    const g = frame();
    expect(g[1000]).toBeCloseTo(-0.3, 6);
    expect(g[999]).toBe(0);
    expect(g[1001]).toBe(0);
  });

  it('draws at the resolution of Grid X and Grid Y: 4 columns and 2 rows, the values -1, 0 and 1', async () => {
    const { wave, frame, session } = await setup();
    act(() => {
      session()[1].setGridX(2);
      session()[1].setGridY(1);
    });
    press(wave, xOf(600), yOf(0.6));
    release();
    const f = frame();
    expect(f[512]).toBe(1);
    expect(f[256]).toBeCloseTo(0.5, 6);
    expect(f[768]).toBeCloseTo(0.5, 6);
    expect(f[0]).toBe(0);
    expect(f[1024]).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Steps' }));
    press(wave, xOf(1600), yOf(-0.4));
    release();
    // (-0.4 to the row of 0; the frame of a sine of level 0 is -0 where the sine is under 0)
    const g = frame();
    expect(Math.abs(g[1536])).toBe(0);
    expect(Math.abs(g[2047])).toBe(0);
    press(wave, xOf(1600), yOf(-0.6));
    release();
    expect(
      Array.from(frame())
        .slice(1536)
        .every((v) => v === -1)
    ).toBe(true);
    expect(Math.abs(frame()[1535])).toBe(0);
  });

  it('Curve adds a point where it is clicked, on the nearest crossing of the grid; a double click takes it away', async () => {
    const { wave, frame, tool } = await setup();
    tool('Curve');
    // (the crossing at sample 640, 12/16)
    press(wave, xOf(630), yOf(0.77));
    release();
    expect(frame()[640]).toBeCloseTo(0.75, 2);
    fireEvent.doubleClick(wave, { clientX: xOf(640), clientY: yOf(0.75) });
    expect(Math.abs(frame()[640])).toBeLessThan(0.05);
  });

  it('Curve takes a point pressed beside it as it is drawn, near the top too (none added there)', async () => {
    const { wave, frame, tool } = await setup();
    tool('Curve');
    press(wave, xOf(600), yOf(0.9), { altKey: true });
    release();
    expect(frame()[600]).toBeCloseTo(0.9, 2);
    // 3 px under the dot (drawn 10 px under the top of the screen at 1, so 9 px under where 0.9 would be without it)
    press(wave, xOf(600), yOf(0.9) + 3, { altKey: true });
    move(xOf(600), yOf(0.5));
    release();
    expect(frame()[600]).toBeCloseTo(0.5, 2);
  });

  // the drawing tab over a frame of a sine, Curve chosen; its samples before
  const sineCurve = async () => {
    const view = await renderDrawEditor([sineFrame()]);
    const wave = screen.getByLabelText('Wave of the frame');
    layOut(wave, W, H);
    fireEvent.click(screen.getByRole('button', { name: 'Curve' }));
    const frame = () => view.table()[0];
    return { ...view, wave, frame, before: Float32Array.from(frame()), points: pointsOf(frame()) };
  };
  // the samples of a frame that differ from those before
  const changed = (frame: ArrayLike<number>, before: ArrayLike<number>) =>
    Array.from(frame).flatMap((v, n) => (v === before[n] ? [] : [n]));

  it('Curve starts from points on the wave, and a point added changes the wave only between its neighbours', async () => {
    const { wave, frame, before, points } = await sineCurve();
    expect(points.map(({ x }) => x * 2048)).toEqual([
      0, 256, 384, 512, 640, 768, 1024, 1280, 1408, 1536, 1664, 1792, 2048,
    ]);
    // (the crossing of the grid at sample 1088, 8/16)
    press(wave, xOf(1090), yOf(0.51));
    release();
    expect(frame()[1088]).toBeCloseTo(0.5, 5);
    const at = changed(frame(), before);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(1024);
    expect(Math.max(...at)).toBeLessThan(1280);
  });

  it('Curve bends a segment by its ring off the grid, the rest of the wave as it was', async () => {
    const { wave, frame, before, points } = await sineCurve();
    // the ring of the segment from sample 1024 (0) to 1280 (−0.71), to −0.33: between two rows of the grid
    const ring = ringOf(points[6], points[7]);
    press(wave, ring.x * W, yOf(ring.y));
    move(ring.x * W, yOf(-0.33));
    release();
    expect(frame()[1152]).toBeCloseTo(-0.33, 4);
    const at = changed(frame(), before);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(1024);
    expect(Math.max(...at)).toBeLessThan(1280);
  });

  it('Curve takes away the points the right button passes over (never an end), in one step of the undo', async () => {
    const { wave, frame, before, model, actions } = await sineCurve();
    // the context menu stays shut on Curve, not on another tool
    expect(fireEvent.contextMenu(wave)).toBe(false);
    // along the top, from over the point at 384 past the one at 640; then over the end at 0
    press(wave, xOf(384), yOf(0.92), { button: 2, buttons: 2 });
    move(xOf(512), yOf(0.95), { buttons: 2 });
    move(xOf(650), yOf(0.92), { buttons: 2 });
    move(xOf(0), yOf(0), { buttons: 2 });
    release({ button: 2 });
    expect(pointsOf(frame()).map(({ x }) => x * 2048)).toEqual([
      0, 256, 768, 1024, 1280, 1408, 1536, 1664, 1792, 2048,
    ]);
    // the segment they leave between its neighbours (of one height: a line), the rest of the wave as it was
    expect(frame()[512]).toBeCloseTo(Math.SQRT1_2, 5);
    const at = changed(frame(), before);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(256);
    expect(Math.max(...at)).toBeLessThan(768);
    expect(model.$history.value.past).toHaveLength(1);
    act(() => actions.undoTable());
    expect(Array.from(frame())).toEqual(Array.from(before));
    fireEvent.click(screen.getByRole('button', { name: 'Pencil' }));
    expect(fireEvent.contextMenu(wave)).toBe(true);
  });

  it('gives Curve the points of a frame changed in place (a stroke on the harmonics) as it is now', () => {
    const frame = sineFrame();
    expect(pointsOf(frame)).toEqual(seedPoints(frame));
    frame.set(sineFrame(0.5, 3));
    expect(pointsOf(frame)).toEqual(seedPoints(frame));
  });

  it('draws the wave as one line of one width through every sample, its flats too', () => {
    const canvas = document.createElement('canvas');
    const square = Float32Array.from({ length: 2048 }, (_, i) => (i < 1024 ? 0.5 : -0.5));
    drawWave(canvas.getContext('2d') as CanvasRenderingContext2D, square, { width: W, height: H });
    const [line, ...rest] = drawn(canvas);
    expect(rest).toHaveLength(0);
    expect(line).toMatchObject({ op: 'stroke', lineWidth: 1.5, lineCap: 'round' });
    expect(line.points).toHaveLength(2049);
    expect(line.points[0]).toEqual([0, yOf(0.5)]);
    expect(line.points[2048]).toEqual([W, yOf(0.5)]);
    expect(line.points.slice(0, 1024).every(([, y]) => y === yOf(0.5))).toBe(true);
    expect(line.points.slice(1024, 2048).every(([, y]) => y === yOf(-0.5))).toBe(true);
  });

  it('draws the grid under every tool, its lines no closer than 6 px, and the crossing Pencil would take', () =>
    laidOut(
      W,
      async () => {
        const { wave, session } = await setup();
        await nextFrame();
        // 32 columns 32 px apart; 16 rows each side 6.25 px apart, ±1 among them
        const grid = gridLines(wave);
        expect(grid.columns).toHaveLength(31);
        expect(grid.columns[0]).toBe(32);
        expect(grid.rows).toHaveLength(32);
        expect(grid.rows).toContain(10);
        expect(grid.rows).toContain(H - 10);

        act(() => session()[1].setGridY(7));
        await nextFrame();
        // 128 rows: 1.5625 px apart, every 4th drawn
        expect(gridLines(wave).rows).toHaveLength(32);

        act(() => session()[1].setGridY(5));
        hover(wave, xOf(100), yOf(0.3));
        await nextFrame();
        const dots = drawn(canvasOf(wave)).filter(({ arcs }) => arcs.length === 1);
        expect(dots.map(({ arcs: [{ x, y }] }) => [x, y])).toEqual([[64, yOf(0.3125)]]);

        fireEvent.click(screen.getByRole('button', { name: 'Smooth' }));
        await nextFrame();
        expect(gridLines(wave).columns).toHaveLength(31);
      },
      H
    ));

  it('shows the zone Smooth softens around the pointer, around the cycle at an edge', () =>
    laidOut(
      W,
      async () => {
        const { wave, session, tool } = await setup();
        tool('Smooth');
        await nextFrame();
        expect(zoneEdges(wave)).toEqual([]);
        // Brush 10 %: 102 samples either side, 51 px
        hover(wave, xOf(1024), yOf(0));
        await nextFrame();
        expect(zoneEdges(wave)).toEqual([461, 563]);
        hover(wave, xOf(20), yOf(0));
        await nextFrame();
        expect(zoneEdges(wave)).toEqual([-41, 61, 983, 1085]);
        act(() => session()[0].$pointer.next(null));
        await nextFrame();
        expect(zoneEdges(wave)).toEqual([]);
      },
      H
    ));

  it('shows the zone of Smooth a while as Brush turns', () =>
    laidOut(
      W,
      async () => {
        const { wave, session, tool } = await setup();
        tool('Smooth');
        await nextFrame();
        jest.useFakeTimers();
        try {
          // Brush 20 %: 205 samples either side, 102.5 px around the middle (where the pointer was last: none yet)
          act(() => session()[1].setBrush(20));
          act(() => jest.advanceTimersByTime(20));
          expect(zoneEdges(wave)).toEqual([410, 615]);
          act(() => jest.advanceTimersByTime(BRUSH_SHOWN_MS));
          expect(zoneEdges(wave)).toEqual([]);
          // (no zone under another tool)
          act(() => session()[1].setTool('pencil'));
          act(() => session()[1].setBrush(30));
          act(() => jest.advanceTimersByTime(20));
          expect(zoneEdges(wave)).toEqual([]);
        } finally {
          jest.useRealTimers();
        }
      },
      H
    ));

  it('takes Brush under Smooth alone, and tells how a tool draws on its key, not over the wave', async () => {
    const { wave, tool } = await setup();
    const brushOff = () => screen.getByText('Brush').closest('.disabled') !== null;
    for (const name of ['Pencil', 'Line', 'Curve', 'Steps']) {
      tool(name);
      expect(brushOff()).toBe(true);
    }
    tool('Smooth');
    expect(brushOff()).toBe(false);
    // its tooltip, after a while as the keys of the roll
    jest.useFakeTimers();
    try {
      expect(switchKeyTip('Pencil')).toBe(
        'PencilDraw through the points of the grid, straight from one to the next · ⌥ off the grid'
      );
    } finally {
      jest.useRealTimers();
    }
    expect(wave.textContent).toBe('');
  });

  it('tells the levels of the frame and where the pointer is', () => {
    expect(levelsText(sineFrame(0.5))).toEqual({
      samples: '2048 samples',
      peak: 'Peak −6.0 dB',
      clips: false,
      dc: 'DC 0.000',
    });
    expect(levelsText(sineFrame(1.2)).clips).toBe(true);
    expect(pointerText([0.5, 0.2])).toBe('x 50%   y +0.20');
  });
});
