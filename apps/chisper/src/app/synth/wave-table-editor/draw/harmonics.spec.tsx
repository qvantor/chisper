import { act, fireEvent, screen } from '@testing-library/react';
import { drawn } from '@chisper/ui-kit/test-utils';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { stopModels } from '../../../../test-utils/models';
import {
  layOut,
  move,
  press,
  release,
  renderDrawEditor,
  sineFrame,
} from '../../../../test-utils/table-editor';
import { createHarmonics, harmonicsOf, NORMALIZE_PEAK, peakOf } from '../table/frame';
import { aboveText, ampOfLevel, BARS_HEIGHT, barLevel, readoutText } from './harmonics';

const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
// the bars laid out 1000 px wide: of 64 harmonics a bar each 15.625 px, k from (k - 1) · 15.625
const W = 1000;
const barX = (k: number, range = 64) => (k - 0.5) * (W / range);
// the y of a level in dB
const dbY = (db: number) => (-db / 60) * BARS_HEIGHT;

const spectrum = (frame: ArrayLike<number>) => {
  const h = createHarmonics();
  harmonicsOf(frame, h);
  return h;
};
// the level of harmonic k against the first one (a frame normalized as a stroke ends keeps them)
const relativeDb = (frame: ArrayLike<number>) => {
  const { amp } = spectrum(frame);
  return (k: number) => 20 * Math.log10(amp[k] / amp[1]);
};
const FITTED_TEXT = 'The wave went over 0 dB: normalized to −0.1 dB';
// a frame of the harmonics given (k: level)
const withHarmonics = (levels: Record<number, number>, size = 2048) => {
  const frame = new Float32Array(size);
  Object.entries(levels).forEach(([k, level]) => {
    for (let i = 0; i < size; i++) frame[i] += level * Math.sin((2 * Math.PI * Number(k) * i) / size);
  });
  return frame;
};

const setup = async (frames = [withHarmonics({ 1: 1, 100: 0.1 })]) => {
  const view = await renderDrawEditor(frames);
  const bars = screen.getByLabelText('Harmonics of the frame');
  layOut(bars, W, BARS_HEIGHT);
  const frame = () => view.table()[0];
  const key = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  return { ...view, bars, frame, key };
};

afterEach(() => stopModels());

describe('the harmonics of the frame', () => {
  it('draws the bars of the frame, again as the frame is drawn', async () => {
    const { bars, actions } = await setup();
    await nextFrame();
    const canvas = bars.querySelector('canvas');
    const before = drawn(canvas).length;
    expect(before).toBeGreaterThan(0);
    actions.editFrame(0, withHarmonics({ 1: 1, 2: 0.5, 3: 0.25 }));
    await nextFrame();
    expect(drawn(canvas).length).toBeGreaterThan(before);
  });

  it('sets a harmonic dragged, its others, their phases and the DC kept; one step of the undo', async () => {
    const { features } = recordAnalytics();
    const { bars, frame, actions } = await setup([withHarmonics({ 1: 0.5 })]);
    press(bars, barX(3), dbY(-20));
    release();
    // (a wave within 0 dB: as dragged)
    const h = spectrum(frame());
    expect(20 * Math.log10(h.amp[3])).toBeCloseTo(-20, 0);
    expect(h.amp[1]).toBeCloseTo(0.5, 4);
    expect(h.amp[0]).toBeCloseTo(0, 6);
    expect(peakOf(frame())).toBeLessThan(1);
    expect(screen.queryByText(FITTED_TEXT)).toBeNull();
    act(() => actions.undoTable());
    expect(spectrum(frame()).amp[3]).toBeLessThan(1e-6);
    expect(features()).toEqual(['wavetable_editor:harmonics']);
  });

  it('brings a wave a drag took over 0 dB back to −0.1 dB as it is let go, the harmonics as dragged; one step of the undo', async () => {
    const { bars, frame, actions } = await setup();
    const before = Array.from(frame());
    press(bars, barX(3), dbY(-6));
    // (as it goes: the bar under the pointer)
    expect(20 * Math.log10(spectrum(frame()).amp[3])).toBeCloseTo(-6, 0);
    expect(peakOf(frame())).toBeGreaterThan(1.1);
    release();
    const db = relativeDb(frame());
    expect(db(3)).toBeCloseTo(-6, 0);
    expect(db(100)).toBeCloseTo(-20, 3);
    expect(spectrum(frame()).amp[0]).toBeCloseTo(0, 6);
    expect(peakOf(frame())).toBeCloseTo(NORMALIZE_PEAK, 5);
    expect(screen.getByText(FITTED_TEXT)).toBeInTheDocument();
    act(() => actions.undoTable());
    expect(Array.from(frame())).toEqual(before);
  });

  it('Line sets a straight slope across the bars; dragged to the bottom a bar is 0', async () => {
    const { bars, frame, key } = await setup();
    key('Line');
    press(bars, barX(2), dbY(-12));
    move(barX(5), dbY(-30));
    move(barX(10), dbY(-48));
    release();
    // (normalized as it is let go: against the first harmonic, at 0 dB as the stroke drew)
    const db = relativeDb(frame());
    expect(db(2)).toBeCloseTo(-12, 0);
    expect(db(10)).toBeCloseTo(-48, 0);
    expect(db(6) - db(4)).toBeCloseTo(db(8) - db(6), 1);
    expect(db(100)).toBeCloseTo(-20, 3);

    key('Pencil');
    press(bars, barX(1), BARS_HEIGHT);
    release();
    expect(spectrum(frame()).amp[1]).toBeLessThan(1e-6);
  });

  it('on All sets every harmonic of the pixel dragged', async () => {
    const { features } = recordAnalytics();
    const { bars, frame } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    press(bars, W - 1, dbY(-20));
    release();
    const db = relativeDb(frame());
    expect(db(1023)).toBeCloseTo(-20, 0);
    expect(db(1022)).toBeCloseTo(-20, 0);
    expect(db(100)).toBeCloseTo(-20, 3);
    expect(features()).toEqual(['wavetable_editor:harmonics_all', 'wavetable_editor:harmonics']);
  });

  it('on All sets the harmonics under the pointer from the first drag of a table of shorter frames', async () => {
    const { bars, frame } = await setup([sineFrame(1, 1, 512)]);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    // the axis of the copy of 2048 samples the stroke makes: its last pixel the top harmonics, not those of 512
    press(bars, W - 1, dbY(-20));
    release();
    const h = spectrum(frame());
    expect(frame()).toHaveLength(2048);
    expect(relativeDb(frame())(1023)).toBeCloseTo(-20, 0);
    expect(h.amp[255] / h.amp[1]).toBeLessThan(1e-6);
  });

  it('draws the bars of a frame of another size where a press sets their harmonics', async () => {
    const { bars, frame } = await setup([sineFrame(1, 1, 512)]);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await nextFrame();
    // the columns of the bar of harmonic 1 (0 dB: the whole height)
    const columns = drawn(bars.querySelector('canvas'))
      .flatMap(({ rects }) => rects)
      .filter(([, , , h]) => h > BARS_HEIGHT - 0.5)
      .map(([x]) => x);
    expect(columns.length).toBeGreaterThan(0);
    press(bars, Math.max(...columns) + 0.5, dbY(-20));
    release();
    const h = spectrum(frame());
    expect(20 * Math.log10(h.amp[1])).toBeCloseTo(-20, 0);
    expect(h.amp[2]).toBeLessThan(1e-6);
  });

  it('reads a frame longer than 2048 as the copy a stroke makes: its harmonics up to 1023, the share above the range told', async () => {
    const { bars, frame } = await setup([withHarmonics({ 1: 1, 100: 0.1, 1024: 0.5 }, 4096)]);
    await nextFrame();
    expect(screen.getByRole('button', { name: 'Clear above 64' })).toBeInTheDocument();
    press(bars, barX(1), dbY(-20));
    release();
    const h = spectrum(frame());
    expect(frame()).toHaveLength(2048);
    expect(20 * Math.log10(h.amp[1])).toBeCloseTo(-20, 0);
    expect(h.amp[100]).toBeCloseTo(0.1, 4);
    // harmonic 1024 of the long frame is no nyquist bin of the copy
    expect(Math.abs(h.amp[1024])).toBeLessThan(1e-6);
  });

  it('clears the harmonics over the range while they hold over −60 dB of the frame; the quick spectra make their frames', async () => {
    const { features } = recordAnalytics();
    const { frame, key, model, actions } = await setup();
    await nextFrame();
    key('Clear above 64');
    expect(spectrum(frame()).amp[100]).toBeLessThan(1e-6);
    expect(spectrum(frame()).amp[1]).toBeCloseTo(1, 4);
    expect(model.$history.value.past).toHaveLength(1);
    expect(screen.getByText('Harmonics above 64 set to 0')).toBeInTheDocument();
    await nextFrame();
    expect(screen.queryByRole('button', { name: 'Clear above 64' })).toBeNull();
    // (−80 dB above the range: nothing to tell)
    act(() => actions.editFrame(0, withHarmonics({ 1: 1, 100: 1e-4 })));
    await nextFrame();
    expect(screen.queryByRole('button', { name: 'Clear above 64' })).toBeNull();
    act(() => actions.editFrame(0, withHarmonics({ 1: 1, 100: 1e-2 })));
    await nextFrame();
    expect(screen.getByRole('button', { name: 'Clear above 64' })).toBeInTheDocument();

    key('Sine');
    let h = spectrum(frame());
    expect(h.amp[1]).toBeCloseTo(0.95, 3);
    expect(h.amp[2]).toBeLessThan(1e-6);
    key('1/n');
    h = spectrum(frame());
    expect(h.amp[1] / h.amp[4]).toBeCloseTo(4, 3);
    expect(features()).toEqual(['wavetable_editor:clear_above', 'wavetable_editor:spectrum']);
  });

  it('brings a frame Clear above took over 0 dB back to −0.1 dB, in its step', async () => {
    const { frame, key, model } = await setup();
    // a naive square: its harmonics up to 64 ring over its top
    key('Insert a Square into the frame');
    await nextFrame();
    key('Clear above 64');
    expect(peakOf(frame())).toBeCloseTo(NORMALIZE_PEAK, 5);
    expect(spectrum(frame()).amp[65]).toBeLessThan(1e-6);
    expect(model.$history.value.past).toHaveLength(2);
    expect(
      screen.getByText('Harmonics above 64 set to 0 · over 0 dB: normalized to −0.1 dB')
    ).toBeInTheDocument();
  });

  it('sets a phase dragged in Phases: the top +180°', async () => {
    const { bars, frame } = await setup([sineFrame()]);
    fireEvent.click(screen.getByRole('button', { name: 'Phases' }));
    press(bars, barX(1), BARS_HEIGHT / 4);
    release();
    expect(Math.abs(spectrum(frame()).phase[1])).toBeCloseTo(Math.PI / 2, 2);
    expect(spectrum(frame()).amp[1]).toBeCloseTo(1, 4);
  });

  it('tells a harmonic, its level and phase, and what lies above the range', () => {
    expect(readoutText(5, 10 ** (-12.3 / 20), Math.PI / 4)).toBe('H5   −12.3 dB   45°');
    expect(aboveText(64, -28.2)).toBe('Above 64: −28 dB');
    expect(barLevel(10 ** (-30 / 20), 'db')).toBeCloseTo(0.5, 6);
    expect(ampOfLevel(0.02, 'db')).toBe(0);
    expect(ampOfLevel(0.5, 'lin')).toBe(0.5);
  });
});
