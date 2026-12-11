import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { recordAnalytics } from '../../../../../test-utils/analytics';
import { createOscillator, stopModels } from '../../../../../test-utils/models';
import { PresetsContext } from '../../../../presets/modules/presets';
import { OscillatorContext } from '../../hooks';
import { Wave } from './index';

// (the block of the wave alone: its chart, its strips, its status and the editor are other specs')
jest.mock('./chart', () => ({ Chart: () => null }));
jest.mock('./pitch-info', () => ({ PitchInfo: () => null }));
jest.mock('../oscillator-status', () => ({ OscillatorStatus: () => null }));
jest.mock('../../../wave-table-editor/editor-window', () => ({
  EditorWindow: ({ onClose }: { onClose: () => void }) => (
    <div>
      The editor
      <button onClick={onClose}>Close</button>
    </div>
  ),
}));

const EDITED = 'Edited table: not saved with a preset';
const media = window.matchMedia;
afterEach(() => (window.matchMedia = media));

afterEach(() => stopModels());

describe('Wave', () => {
  it('the editor of the table opened is a use of it (closed, none)', () => {
    const { features } = recordAnalytics();
    render(
      <OscillatorContext.Provider value={createOscillator()}>
        <Wave target='osc1' onUnisonActiveChange={() => undefined} compact={false} />
      </OscillatorContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit the wavetable' }));
    expect(screen.getByText('The editor')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('The editor')).toBeNull();
    expect(features()).toEqual(['wavetable_editor:open']);
  });

  it('closes the editor as the browser of the presets opens (a window over the synth under it)', () => {
    const $browserOpen = new BehaviorSubject(false);
    const presets = [{ $browserOpen }, {}] as unknown as React.ContextType<typeof PresetsContext>;
    render(
      <PresetsContext.Provider value={presets}>
        <OscillatorContext.Provider value={createOscillator()}>
          <Wave target='osc1' onUnisonActiveChange={() => undefined} compact={false} />
        </OscillatorContext.Provider>
      </PresetsContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit the wavetable' }));
    expect(screen.getByText('The editor')).toBeTruthy();
    act(() => $browserOpen.next(true));
    expect(screen.queryByText('The editor')).toBeNull();
    // (the browser closed, the editor opens again)
    act(() => $browserOpen.next(false));
    fireEvent.click(screen.getByRole('button', { name: 'Edit the wavetable' }));
    expect(screen.getByText('The editor')).toBeTruthy();
  });

  it('has no editor on a phone', () => {
    window.matchMedia = ((query: string) => ({ ...media(query), matches: true })) as typeof window.matchMedia;
    render(
      <OscillatorContext.Provider value={createOscillator()}>
        <Wave target='osc1' onUnisonActiveChange={() => undefined} compact={false} />
      </OscillatorContext.Provider>
    );
    expect(screen.queryByRole('button', { name: 'Edit the wavetable' })).toBeNull();
  });

  it('marks an edited table beside the button of the editor while it is closed (open, its bar has the mark)', () => {
    const osc = createOscillator();
    render(
      <OscillatorContext.Provider value={osc}>
        <Wave target='osc1' onUnisonActiveChange={() => undefined} compact={false} />
      </OscillatorContext.Provider>
    );
    const button = screen.getByRole('button', { name: 'Edit the wavetable' });
    expect(screen.queryByLabelText(EDITED)).toBeNull();
    act(() => osc[1].editFrame(0, Float32Array.from([0, 0.5, 0, -0.5])));
    expect(button.parentElement).toContainElement(screen.getByLabelText(EDITED));
    fireEvent.click(button);
    expect(screen.queryByLabelText(EDITED)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(button.parentElement).toContainElement(screen.getByLabelText(EDITED));
  });

  it('marks an edited table on a phone too', () => {
    window.matchMedia = ((query: string) => ({ ...media(query), matches: true })) as typeof window.matchMedia;
    const osc = createOscillator();
    render(
      <OscillatorContext.Provider value={osc}>
        <Wave target='osc1' onUnisonActiveChange={() => undefined} compact={false} />
      </OscillatorContext.Provider>
    );
    act(() => osc[1].editFrame(0, Float32Array.from([0, 0.5, 0, -0.5])));
    expect(screen.getByLabelText(EDITED)).toBeInTheDocument();
  });
});
