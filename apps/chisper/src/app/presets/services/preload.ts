import { PresetData } from '@chisper/preset-schema';
import { loadNoiseSample, loadWavetable, wavetableId } from '../../synth/services';

// the tables and the noise sample of a sound loaded ahead (a preset that plays next: PLAY ALL of a pack), into the
// loads the oscillators and the noise share for the session (it opens without waiting for them). A failed one is
// nothing: the preset loads it again as it opens
export const preloadSound = (data: PresetData) => {
  const loads = [
    ...[data.osc1, data.osc2].filter(({ a }) => a).map(({ p }) => loadWavetable(wavetableId(p))),
    ...(data.noise.a ? [loadNoiseSample(wavetableId(data.noise.p))] : []),
  ];
  return Promise.allSettled(loads);
};
