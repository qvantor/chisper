import React from 'react';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { FileOption, isFolder } from '../../../common/components';
import { useOscillatorContext } from './use-oscillator-context';
import { useWavetables } from './use-wavetables';

// the label of the last option of the list found down a path (a key the list hasn't is passed over), null while none
export const labelOf = (path: readonly (string | number)[], options: FileOption[] | undefined) => {
  let level = options;
  let found: string | null = null;
  for (const key of path) {
    const option: FileOption | undefined = level?.find((other) => other.value === key);
    if (!option) continue;
    found = option.label;
    level = isFolder(option) ? option.children : undefined;
  }
  return found;
};

// the name of the file of a path, without its extension (as the list labels it)
export const fileNameOf = (path: readonly (string | number)[]) =>
  String(path[path.length - 1] ?? '')
    .split('/')
    .pop()
    ?.split('.')[0] ?? '';

// the name of the table of the oscillator: its label in the list, else the name of its file
export const useTableName = () => {
  const { options } = useWavetables();
  const [{ $waveTablePath }] = useOscillatorContext();
  const path = useBehaviorSubject($waveTablePath);
  return React.useMemo(() => {
    return labelOf(path, options) ?? fileNameOf(path);
  }, [path, options]);
};
