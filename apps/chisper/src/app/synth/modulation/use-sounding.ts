import React from 'react';
import { BehaviorSubject, distinctUntilChanged, map } from 'rxjs';
import { useObservable } from '@chisper/rxjs-react';
import { SynthContext } from '../common/modules/synth';

const NO_VOICES = new BehaviorSubject(0);

// a voice sounds (without the synth: none does)
export const useSounding = () => {
  const $voices = React.useContext(SynthContext)?.[0].$voicesCount ?? NO_VOICES;
  const $sounding = React.useMemo(
    () =>
      $voices.pipe(
        map((count) => count > 0),
        distinctUntilChanged()
      ),
    [$voices]
  );
  return useObservable($sounding, $voices.value > 0);
};
