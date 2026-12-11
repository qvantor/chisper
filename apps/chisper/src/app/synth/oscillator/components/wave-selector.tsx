import React from 'react';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { FileSelect, SelectProgress } from '../../../common/components';
import { useTableReplaceGuard } from '../../wave-table-editor/edited-tables';
import { labelOf, useWavetables, useOscillatorContext } from '../hooks';

const TableProgress = () => {
  const [{ $tableProgress }] = useOscillatorContext();
  return <SelectProgress progress={useBehaviorSubject($tableProgress)} />;
};

// the table of the oscillator, by pack and category; ◀ ▶ through all of them
export const WaveSelector = () => {
  const { options: wavetables, status } = useWavetables();
  const oscillator = useOscillatorContext();
  const [{ $waveTablePath }, { setWaveTablePath }] = oscillator;
  const waveTablePath = useBehaviorSubject($waveTablePath);
  // another table over a drawn one asks first
  const { guard, dialog } = useTableReplaceGuard(oscillator);
  // the label of the last option found down the path, until then Loading...
  const label = React.useMemo(
    () => labelOf(waveTablePath, wavetables) ?? 'Loading...',
    [waveTablePath, wavetables]
  );

  return (
    <>
      <FileSelect
        options={wavetables}
        value={waveTablePath}
        setValue={(path) => guard(() => setWaveTablePath(path))}
        progress={<TableProgress />}
        label={label}
        title='Wavetable'
        status={status}
      />
      {dialog}
    </>
  );
};
