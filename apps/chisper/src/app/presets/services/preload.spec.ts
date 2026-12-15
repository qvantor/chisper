import { DEFAULT_WAVETABLE_PATH, normalizePreset } from '@chisper/preset-schema';
import { loadNoiseSample, loadWavetable } from '../../synth/services';
import { preloadSound } from './preload';

jest.mock('../../synth/services', () => ({
  ...jest.requireActual('../../synth/services'),
  loadWavetable: jest.fn(async () => ({ frames: [], morph: false })),
  loadNoiseSample: jest.fn(async () => {
    throw new Error('offline');
  }),
}));

const PAD = ['Pads', 'Pads/Warm.wav'];
const RAIN = ['Nature', 'Nature/Rain.wav'];

describe('preloadSound', () => {
  it('loads the tables of the oscillators that play and the noise sample, a failure nothing', async () => {
    const data = normalizePreset({ osc2: { a: true, p: PAD }, noise: { a: true, p: RAIN } });
    const results = await preloadSound(data);
    expect(jest.mocked(loadWavetable).mock.calls).toEqual([[DEFAULT_WAVETABLE_PATH[1]], ['Pads/Warm.wav']]);
    expect(jest.mocked(loadNoiseSample).mock.calls).toEqual([['Nature/Rain.wav']]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
  });

  it('loads nothing of an oscillator or a noise that is off', async () => {
    await preloadSound(normalizePreset({ osc2: { a: false, p: PAD }, noise: { a: false, p: RAIN } }));
    expect(jest.mocked(loadWavetable).mock.calls).toEqual([[DEFAULT_WAVETABLE_PATH[1]]]);
    expect(loadNoiseSample).not.toHaveBeenCalled();
  });
});
