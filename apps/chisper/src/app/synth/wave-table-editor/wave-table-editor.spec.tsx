import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { createOscillator } from '../../../test-utils/models';
import { ascii, chunk, data, fmt, riff } from '../../../test-utils/wav-file';
import { OscillatorContext } from '../oscillator/hooks';
import { EditorTabs } from './editor-window';
import { TableEditorProvider } from './modules/table-editor';
import WaveTableEditor from './index';

const bytes = riff(fmt(), chunk('clm ', ascii('<!>2048 00000000')), data(new Array(2048 * 2).fill(0.25)));
// (jsdom's File has no arrayBuffer)
const table = Object.assign(new File([bytes], 'Pad.wav'), { arrayBuffer: () => Promise.resolve(bytes) });

describe('the wavetable editor', () => {
  it('shows the waves of a WAV wavetable on the drawing tab once it is taken on the Audio file tab', async () => {
    const oscillator = createOscillator();
    const user = userEvent.setup();
    render(
      <OscillatorContext.Provider value={oscillator}>
        <TableEditorProvider initial={undefined} oscillator={oscillator}>
          <EditorTabs />
          <WaveTableEditor />
        </TableEditorProvider>
      </OscillatorContext.Provider>
    );
    expect(screen.getByRole('radio', { name: 'Draw' })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: 'Audio file' }));
    await user.upload(screen.getByLabelText('Audio or wavetable file'), table);

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Draw' })).toHaveAttribute('aria-checked', 'true')
    );
    expect(oscillator[0].$waveTable.value).toHaveLength(2);
    // one step of the undo, the table marked as no preset keeps it
    expect(oscillator[0].$history.value.past).toHaveLength(1);
    expect(oscillator[0].$edited.value).toBe(true);
    expect(screen.getAllByRole('button', { name: /^Frame \d+:/ })).toHaveLength(2);
  });
});
