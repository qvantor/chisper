import { act, fireEvent, screen, within } from '@testing-library/react';
import { switchKeyTip } from '@chisper/ui-kit/test-utils';
import { stopModels } from '../../../../test-utils/models';
import { renderDrawEditor, sineFrame } from '../../../../test-utils/table-editor';

afterEach(() => stopModels());

const toolbar = () => screen.getByTestId('editor-toolbar');
const key = (name: string) => within(toolbar()).getByRole('button', { name });

describe('the toolbar of the Draw tab', () => {
  it('has the plates of the strip of the roll: the tools, Symmetry, Insert, the frames, the undo', async () => {
    await renderDrawEditor();
    const plates = Array.from(toolbar().children).map((plate) => plate.getAttribute('aria-label'));
    expect(plates).toEqual(['Tools', 'Symmetry', 'Insert', 'Frames', 'History']);
    const names = (plate: string) =>
      within(within(toolbar()).getByRole('group', { name: plate }))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'));
    expect(names('Tools')).toEqual(['Pencil', 'Line', 'Curve', 'Steps', 'Smooth']);
    expect(names('Symmetry')).toEqual(['Symmetry off', '½ wave', 'Mirror']);
    expect(names('Frames')).toEqual(['Process', 'Fill…', 'Morph']);
    expect(names('History')).toEqual(['Undo', 'Redo']);
  });

  it('lights the tool chosen; Symmetry off under Curve, saying why', async () => {
    const { session } = await renderDrawEditor();
    expect(key('Pencil')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(key('Curve'));
    expect(session()[0].$tool.value).toBe('curve');
    expect(key('Curve')).toHaveAttribute('aria-pressed', 'true');
    expect(key('Pencil')).toHaveAttribute('aria-pressed', 'false');
    expect(key('Mirror')).toBeDisabled();
    jest.useFakeTimers();
    try {
      expect(switchKeyTip('Mirror')).toMatch(/Curve draws without it$/);
    } finally {
      jest.useRealTimers();
    }
    fireEvent.click(key('Steps'));
    expect(key('Mirror')).toBeEnabled();
  });

  it('lights Morph while on; Undo and Redo dim with nothing to undo or redo', async () => {
    const { model } = await renderDrawEditor([sineFrame(), sineFrame(0.5)]);
    expect(key('Undo')).toBeDisabled();
    expect(key('Redo')).toBeDisabled();
    fireEvent.click(key('Morph'));
    expect(model.$morph.value).toBe(true);
    expect(key('Morph')).toHaveAttribute('aria-pressed', 'true');
    expect(key('Undo')).toBeEnabled();
    fireEvent.click(key('Undo'));
    expect(model.$morph.value).toBe(false);
    expect(key('Morph')).toHaveAttribute('aria-pressed', 'false');
    expect(key('Undo')).toBeDisabled();
    expect(key('Redo')).toBeEnabled();
  });

  it('opens Process and Fill under their keys, open while they are', async () => {
    await renderDrawEditor();
    expect(key('Process')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(key('Process'));
    expect(key('Process')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('radio', { name: 'Tilt' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(key('Process')).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(key('Fill…'));
    expect(key('Fill…')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('radio', { name: 'Spectral' })).toBeInTheDocument();
  });

  it('inserts a shape into the frame shown', async () => {
    const { table } = await renderDrawEditor([sineFrame(0.25)]);
    act(() => fireEvent.click(key('Insert a Square into the frame')));
    const [frame] = table();
    // a square: one level over the first half, its opposite over the second
    expect(frame[100]).toBeCloseTo(frame[900], 6);
    expect(frame[1100]).toBeCloseTo(-frame[100], 6);
    expect(frame[100]).toBeGreaterThan(0.5);
  });
});
