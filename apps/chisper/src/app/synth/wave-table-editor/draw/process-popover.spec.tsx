import { fireEvent, screen, within } from '@testing-library/react';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { stopModels } from '../../../../test-utils/models';
import {
  click,
  move,
  press,
  release,
  renderDrawEditor,
  sineFrame,
} from '../../../../test-utils/table-editor';
import { createHarmonics, harmonicsOf, peakOf } from '../table/frame';
import { lowPassKeeps } from '../table/frame-ops';

const thumb = (n: number) => screen.getByRole('button', { name: new RegExp(`^Frame ${n}:`) });
const openProcess = () => fireEvent.click(screen.getByRole('button', { name: /Process/ }));
const keeps = (frame: ArrayLike<number>) => {
  const h = createHarmonics();
  harmonicsOf(frame, h);
  let last = 0;
  for (let k = 1; k <= 1023; k++) if (h.amp[k] > 1e-6) last = k;
  return last;
};
// a saw of every harmonic
const saw = () => {
  const frame = new Float32Array(2048);
  for (let k = 1; k <= 1023; k++)
    for (let i = 0; i < 2048; i++) frame[i] += (0.5 / k) * Math.sin((2 * Math.PI * k * i) / 2048);
  return frame;
};

afterEach(() => stopModels());

describe('Process', () => {
  it('runs a process on the frame shown, one step of the undo, its message the frame', async () => {
    const { features } = recordAnalytics();
    const { table, model, actions } = await renderDrawEditor([sineFrame(0.5), sineFrame(0.25)]);
    openProcess();
    // Apply to in the header: Selection off while one frame is selected
    expect(screen.getByRole('radio', { name: 'This frame' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Selection · 1' })).toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Normalize/ }));
    expect(peakOf(table()[0])).toBeCloseTo(10 ** (-0.1 / 20), 4);
    expect(table()[1]).toBe(model.$loaded.value.frames[1]);
    expect(model.$history.value.past).toHaveLength(1);
    expect(screen.getByText('Normalize: frame 1')).toBeInTheDocument();
    actions.undoTable();
    expect(peakOf(table()[0])).toBeCloseTo(0.5, 4);
    expect(features()).toEqual(['wavetable_editor:process']);
  });

  it('switches Apply to as frames are selected, and normalizes several together', async () => {
    const { table } = await renderDrawEditor([sineFrame(0.5), sineFrame(0.25), sineFrame(0.1)]);
    click(thumb(1));
    click(thumb(2), { shiftKey: true });
    openProcess();
    expect(screen.getByRole('radio', { name: 'Selection · 2' })).toHaveAttribute('aria-checked', 'true');
    // the tabs say what it works on: no label, no line of the frames
    const popover = screen
      .getByRole('radiogroup', { name: 'Apply to' })
      .closest('.ant-popover') as HTMLElement;
    expect(within(popover).queryByText('Apply to')).toBeNull();
    expect(within(popover).queryByText('2 frames (1–2)')).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /Normalize together/ }));
    expect(peakOf(table()[0])).toBeCloseTo(10 ** (-0.1 / 20), 4);
    expect(peakOf(table()[1])).toBeCloseTo(10 ** (-0.1 / 20) / 2, 4);
    expect(peakOf(table()[2])).toBeCloseTo(0.1, 4);
  });

  it('ramps an amount over the frames from the first to the last in a line', async () => {
    const { table } = await renderDrawEditor([saw(), saw(), saw()]);
    openProcess();
    fireEvent.click(screen.getByRole('radio', { name: 'All frames' }));
    const popover = screen.getByRole('menu', { name: 'Once' }).closest('.ant-popover') as HTMLElement;
    fireEvent.click(within(popover).getByRole('radio', { name: 'Low pass' }));
    expect(screen.getByText('Frame 1: H1023, frame 3: H2, those between in a line')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 3 frames' }));
    expect(table().map(keeps)).toEqual([lowPassKeeps(0), lowPassKeeps(45), lowPassKeeps(90)]);
    expect(screen.getByText('Low pass H1023 → H2: all 3 frames')).toBeInTheDocument();
  });

  it('spreads the phases of all frames alike, other phases at every run', async () => {
    const { table } = await renderDrawEditor([saw(), sineFrame(0.5)]);
    const phases = (frame: ArrayLike<number>) => {
      const h = createHarmonics();
      harmonicsOf(frame, h);
      return h.phase[1];
    };
    openProcess();
    fireEvent.click(screen.getByRole('radio', { name: 'All frames' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Random phases/ }));
    const [first, second] = table().map(phases);
    // one phase a harmonic in every frame: a morph between them cancels none
    expect(second).toBeCloseTo(first, 4);
    openProcess();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Random phases/ }));
    expect(Math.abs(phases(table()[0]) - first)).toBeGreaterThan(0.01);
    expect(phases(table()[1])).toBeCloseTo(phases(table()[0]), 4);
  });

  it('has Smooth with an amount, not once', async () => {
    await renderDrawEditor([saw(), saw()]);
    openProcess();
    fireEvent.click(screen.getByRole('radio', { name: 'All frames' }));
    expect(screen.queryByRole('menuitem', { name: /^Smooth/ })).toBeNull();
    const amounts = screen.getByRole('radiogroup', { name: 'Process with an amount' });
    expect(
      within(amounts)
        .getAllByRole('radio')
        .map((key) => key.textContent)
    ).toEqual(['Fold', 'Drive', 'Smooth', 'Low pass', 'Tilt']);
    fireEvent.click(within(amounts).getByRole('radio', { name: 'Smooth' }));
    expect(screen.getByText('Frame 1: Off, frame 2: H24')).toBeInTheDocument();
  });

  it('turns Tilt in steps of 0.5 dB/oct', async () => {
    const { session } = await renderDrawEditor([saw()]);
    openProcess();
    fireEvent.click(screen.getByRole('radio', { name: 'Tilt' }));
    // a drag of 5 px up: of 200 px over the travel of −12..+12, a step
    press(screen.getByText('Amount'), 0, 100);
    move(0, 95);
    release();
    expect(session()[0].$amounts.value.tilt[0]).toBe(0.5);
  });

  it('inserts a shape into the frame shown', async () => {
    const { features } = recordAnalytics();
    const { table } = await renderDrawEditor([sineFrame(0.5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Insert a Square into the frame' }));
    expect(table()[0][100]).toBeCloseTo(0.95, 6);
    expect(table()[0][1500]).toBeCloseTo(-0.95, 6);
    expect(features()).toEqual(['wavetable_editor:insert']);
  });
});
