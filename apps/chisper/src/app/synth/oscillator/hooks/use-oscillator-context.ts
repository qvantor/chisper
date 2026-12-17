import React from 'react';
import { useNullableContext } from '@chisper/rxjs-react';
import { useOscillator1 } from '../../common/modules';

export const OscillatorContext = React.createContext<ReturnType<typeof useOscillator1> | null>(null);

export const useOscillatorContext = () => useNullableContext(OscillatorContext);

// the other oscillator of the synth (OSC 2 of OSC 1, OSC 1 of OSC 2): the one PD of the Warp reads (none: a lone
// oscillator, its chart draws PD as Off)
export const OtherOscillatorContext = React.createContext<{
  oscillator: ReturnType<typeof useOscillator1>;
  // whether it is the first one (PD of each other: the second reads the first, the first plays as Off)
  first: boolean;
} | null>(null);

export const useOtherOscillator = () => React.useContext(OtherOscillatorContext);
