import { normalizePreset } from '@chisper/preset-schema';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { UNISON_SHAPE } from '../../common/wavetable/voice-options';
import { loadNoiseSample, loadWavetable, NoiseSample } from '../../services';
import { presetSound } from './preset-sound';

jest.mock('../../services', () => ({
  ...jest.requireActual('../../services'),
  loadWavetable: jest.fn(),
  loadNoiseSample: jest.fn(),
}));

const loadWavetableMock = jest.mocked(loadWavetable);
const loadNoiseSampleMock = jest.mocked(loadNoiseSample);

const SAMPLE: NoiseSample = { channels: [new Float32Array(4)], sampleRate: 44100 };

// a preset as saved: OSC 1 and OSC 2 on their tables (or off), its noise on its sample (or off)
const dataOf = ({ osc1 = true, osc2 = true, noise = true } = {}) =>
  normalizePreset({
    osc1: { a: osc1, p: ['Basic', 'Basic/Basic Shapes.wav'] },
    osc2: { a: osc2, p: ['Digital', 'Digital/Grit.wav'], w: 0.5 },
    noise: { a: noise, p: ['Noises', 'Noises/Vinyl.wav'] },
  });

beforeEach(() => {
  loadWavetableMock.mockReset();
  loadNoiseSampleMock.mockReset();
  loadWavetableMock.mockImplementation(async (id) => ({
    frames: [[id.length, 0]],
    morph: id === 'Digital/Grit.wav',
  }));
  loadNoiseSampleMock.mockResolvedValue(SAMPLE);
});

describe('presetSound', () => {
  it('its data as a preset applies it, the tables of its oscillators and its noise loaded, the tempo and the master given', async () => {
    const data = dataOf();
    const signal = new AbortController().signal;
    const sound = await presetSound(data, 124, 0.8, 'clipper', signal);
    expect(sound.snapshot).toEqual(normalizePreset(data));
    expect(sound.snapshot['osc2']).toMatchObject({ w: 0.5 });
    expect(sound.oscillators).toEqual([
      { frames: [['Basic/Basic Shapes.wav'.length, 0]], morph: false, unisonShape: UNISON_SHAPE },
      { frames: [['Digital/Grit.wav'.length, 0]], morph: true, unisonShape: UNISON_SHAPE },
    ]);
    expect(sound.noise).toBe(SAMPLE);
    expect(sound).toMatchObject({ bpm: 124, masterGain: 0.8, masterStage: 'clipper' });
    // (each load can be given up)
    expect(loadWavetableMock.mock.calls).toEqual([
      ['Basic/Basic Shapes.wav', signal],
      ['Digital/Grit.wav', signal],
    ]);
    expect(loadNoiseSampleMock).toHaveBeenCalledWith('Noises/Vinyl.wav', signal);
  });

  it('an oscillator and a noise that are off: nothing loaded, no table, no sample', async () => {
    const sound = await presetSound(dataOf({ osc2: false, noise: false }), 120, 1, 'limiter');
    expect(sound.oscillators[1]).toEqual({ frames: [], morph: false, unisonShape: UNISON_SHAPE });
    expect(sound.noise).toBeNull();
    expect(loadWavetableMock).toHaveBeenCalledTimes(1);
    expect(loadNoiseSampleMock).not.toHaveBeenCalled();
  });

  it('a load that fails rejects, reported as the load of its kind; one given up is not reported', async () => {
    const { fingerprints } = recordAnalytics();
    loadNoiseSampleMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(presetSound(dataOf(), 120, 1, 'limiter')).rejects.toThrow('Failed to fetch');
    expect(fingerprints()).toEqual(['load:noise:TypeError']);

    loadWavetableMock.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    await expect(presetSound(dataOf(), 120, 1, 'limiter')).rejects.toThrow('Aborted');
    expect(fingerprints()).toEqual(['load:noise:TypeError']);
  });
});
