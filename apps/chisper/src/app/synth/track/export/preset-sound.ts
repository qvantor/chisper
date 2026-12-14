import { normalizePreset, PresetData } from '@chisper/preset-schema';
import { captureLoadError } from '../../../common/services/analytics';
import type { MasterStage } from '../../common/chain/chain-params';
import { UNISON_SHAPE } from '../../common/wavetable/voice-options';
import { loadNoiseSample, loadWavetable, wavetableId } from '../../services';
import type { RenderOscillator, RenderSound } from './render-models';

// a load of the sound: one that fails reported as the load of its kind (the page reports its own), then rejected
const reported = <T>(load: Promise<T>, what: 'wavetable' | 'noise', id: string) =>
  load.catch((error: unknown) => {
    captureLoadError(error, what, id);
    throw error;
  });

// (an oscillator that is off: no voice plays it, the render keeps its placeholder)
const OFF: RenderOscillator = { frames: [], morph: false, unisonShape: UNISON_SHAPE };

// The sound of a preset as it was saved, as a render plays it (render-models.ts), not the page's: its data as a preset
// is applied, the tables of its oscillators that are on and the sample of its noise loaded (the loads of the session:
// those of the preset open are there already), the unison shape the page plays (no knob of it), the tempo given (of
// its clip), the master gain of the page and its last stage. A load that fails rejects
export const presetSound = async (
  data: PresetData,
  bpm: number,
  masterGain: number,
  masterStage: MasterStage,
  signal?: AbortSignal
): Promise<RenderSound> => {
  const snapshot = normalizePreset(data);
  const table = async ({ a, p }: PresetData['osc1']): Promise<RenderOscillator> => {
    if (!a) return OFF;
    const id = wavetableId(p);
    const { frames, morph } = await reported(loadWavetable(id, signal), 'wavetable', id);
    return { frames, morph, unisonShape: UNISON_SHAPE };
  };
  const noiseId = wavetableId(snapshot.noise.p);
  const [osc1, osc2, noise] = await Promise.all([
    table(snapshot.osc1),
    table(snapshot.osc2),
    snapshot.noise.a ? reported(loadNoiseSample(noiseId, signal), 'noise', noiseId) : null,
  ]);
  return { snapshot, bpm, oscillators: [osc1, osc2], noise, masterGain, masterStage };
};
