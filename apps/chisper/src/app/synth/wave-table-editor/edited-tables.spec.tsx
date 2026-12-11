import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createOscillator, stopModels } from '../../../test-utils/models';
import { applySnapshot } from '../../app';
import { saveFile } from '../../common/services';
import {
  DrawnTablesNote,
  EditedTable,
  EditedTablesContext,
  useLeaveWarning,
  useTableReplaceGuard,
} from './edited-tables';

jest.mock('../../common/services', () => ({
  ...jest.requireActual('../../common/services'),
  saveFile: jest.fn(),
}));

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve)));

const setup = async () => {
  const osc1 = createOscillator(
    undefined,
    'osc1',
    { active: true, initialWavePath: ['Basic', 'Basic/Saw.wav'] },
    () => Promise.resolve({ frames: [[0, 1, 0, -1]], morph: false })
  );
  const osc2 = createOscillator(
    undefined,
    'osc2',
    { active: true, initialWavePath: ['Basic', 'Basic/Sine.wav'] },
    () => Promise.resolve({ frames: [[0, 1, 0, -1]], morph: false })
  );
  await flush();
  const tables: EditedTable[] = [
    { name: 'Osc 1', oscillator: osc1 },
    { name: 'Osc 2', oscillator: osc2 },
  ];
  const run = jest.fn();
  const Harness = () => {
    const { guard, dialog } = useTableReplaceGuard();
    return (
      <>
        <button onClick={() => guard(run)}>Open another preset</button>
        <DrawnTablesNote />
        {dialog}
      </>
    );
  };
  render(
    <EditedTablesContext.Provider value={tables}>
      <Harness />
    </EditedTablesContext.Provider>
  );
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open another preset' }));
  const draw = (osc = osc1) =>
    act(() => {
      osc[1].recordTable();
      osc[1].editFrame(0, Float32Array.from([0, 0.5, 0, -0.5]));
    });
  return { osc1, osc2, run, open, draw };
};

afterEach(() => {
  stopModels();
  jest.mocked(saveFile).mockClear();
});

describe('a drawn table replaced', () => {
  it('asks nothing while no table is drawn', async () => {
    const { run, open } = await setup();
    open();
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks first: Cancel does nothing, Replace replaces', async () => {
    const { run, open, draw } = await setup();
    draw();
    open();
    const dialog = screen.getByRole('dialog', { name: 'Replace the drawn table of Osc 1?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(run).not.toHaveBeenCalled();
    open();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('lets a preset revert only the tables as they were when it asked: one drawn since stays', async () => {
    const { osc1, osc2, open, draw } = await setup();
    const preset = () => act(() => applySnapshot({ osc1: { p: ['Basic', 'Basic/Saw.wav'] } }));
    // nothing drawn: no question, then a drawing while the preset loads
    open();
    draw();
    preset();
    expect(osc1[0].$edited.value).toBe(true);
    // asked: Replace lets it go, a drawing of Osc 2 meanwhile stays
    open();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Replace' }));
    draw(osc2);
    preset();
    act(() => applySnapshot({ osc2: { p: ['Basic', 'Basic/Sine.wav'] } }));
    expect(osc1[0].$edited.value).toBe(false);
    expect(osc2[0].$edited.value).toBe(true);
  });

  it('Export .wav saves the drawn table, then replaces', async () => {
    const { run, open, draw } = await setup();
    draw();
    open();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Export .wav' }));
    expect(jest.mocked(saveFile).mock.calls.map(([, name]) => name)).toEqual(['Saw edited.wav']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('Export saves two drawn tables one a click (a browser saves one file a click), then replaces', async () => {
    const { run, open, draw, osc2 } = await setup();
    const saved = () => jest.mocked(saveFile).mock.calls.map(([, name]) => name);
    draw();
    draw(osc2);
    open();
    const dialog = screen.getByRole('dialog', { name: 'Replace the drawn table of Osc 1 and Osc 2?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export Osc 1' }));
    expect(saved()).toEqual(['Saw edited.wav']);
    expect(run).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Osc 1 saved.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export Osc 2' }));
    expect(saved()).toEqual(['Saw edited.wav', 'Sine edited.wav']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('Cancel after the first of two exports replaces nothing', async () => {
    const { osc1, osc2, run, open, draw } = await setup();
    draw();
    draw(osc2);
    open();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export Osc 1' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(run).not.toHaveBeenCalled();
    expect(osc1[0].$edited.value).toBe(true);
    expect(osc2[0].$edited.value).toBe(true);
  });

  it('tells in Save what the preset keeps of a drawn table', async () => {
    const { draw } = await setup();
    expect(screen.queryByText(/plays a drawn table/)).toBeNull();
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Open another preset' }));
    expect(
      screen.getByText('Osc 1 plays a drawn table: the preset keeps Saw. Export .wav keeps the drawing')
    ).toBeInTheDocument();
  });

  it('warns before the page closes while a table is drawn', async () => {
    const { osc1, osc2, draw } = await setup();
    const Leave = () => {
      useLeaveWarning(
        React.useMemo(
          () => [
            { name: 'Osc 1', oscillator: osc1 },
            { name: 'Osc 2', oscillator: osc2 },
          ],
          []
        )
      );
      return null;
    };
    render(<Leave />);
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    draw();
    expect(leave()).toBe(true);
    act(() => osc1[1].undoTable());
    expect(leave()).toBe(false);
  });
});
