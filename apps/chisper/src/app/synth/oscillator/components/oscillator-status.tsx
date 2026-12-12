import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { audioStatusMessage, SourceAlert } from '../../../common/components';
import { useSynthCore } from '../../common/modules';
import type { TableState } from '../../common/wavetable/wavetable-engine';
import { useOscillatorContext } from '../hooks';

// (the alert of a source wraps and is a touch narrower)
const Alert = styled(SourceAlert)`
  flex-wrap: nowrap;
  padding: 0 8px;
`;

// why the table of an oscillator doesn't play (the one before it does); none: it plays, or it is on its way
export const tableStateMessage = (state: TableState | null) => {
  switch (state) {
    case 'refused':
      return 'Not enough memory for the table: the previous one plays';
    case 'failed':
      return 'The table failed to build: the previous one plays';
    default:
      return undefined;
  }
};

// over the wave of an oscillator: the reason it doesn't play, Retry for a module that failed to load (the limiter
// too, if it failed: LimiterStatus shows it); else why its table doesn't, Retry sends it again
export const OscillatorStatus = () => {
  const [{ wavetables }, { retryAudio }] = useSynthCore();
  const [{ $tableState }, { retryTable }] = useOscillatorContext();
  const status = useBehaviorSubject(wavetables.$status);
  const tableState = useObservable($tableState, null);
  const message = audioStatusMessage(status);
  const tableMessage = tableStateMessage(tableState);
  if (!message && !tableMessage) return null;
  // (the module first: without it no table plays)
  const retry = message ? status === 'failed' && retryAudio : retryTable;
  return (
    <Alert onRetry={retry}>{message ? <>Oscillators can&apos;t play: {message}</> : tableMessage}</Alert>
  );
};
