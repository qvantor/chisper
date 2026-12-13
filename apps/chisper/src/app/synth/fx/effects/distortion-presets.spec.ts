import { chainState, makeChain, renderChain } from '../../../../test-utils/chain-render';
import { DISTORTION_LATENCY, REFERENCE_PEAK } from './distortion-params';
import { DISTORTION_PRESETS } from './distortion-presets';

const SAMPLE_RATE = 48000;

// dB of a preset against the dry sound for the reference sine (a note at the fx input), mixed as the chain mixes
// the distortion in its slot: linearly, with the dry signal late by the latency
const loudnessDb = (id: string) => {
  const preset = DISTORTION_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(id);
  const frames = 16384;
  const input = Float32Array.from(
    { length: frames },
    (_, frame) => REFERENCE_PEAK * Math.sin((2 * Math.PI * 220 * frame) / SAMPLE_RATE)
  );
  const state = chainState(['distortion'], preset.mix, { distortion: { params: preset.params } });
  const { left } = renderChain(makeChain(state, SAMPLE_RATE), [input, input]);
  let dry = 0;
  let mixed = 0;
  // the second half, settled
  for (let i = frames / 2; i < frames; i++) {
    dry += input[i - DISTORTION_LATENCY] ** 2;
    mixed += left[i] ** 2;
  }
  return 10 * Math.log10(mixed / dry);
};

describe('distortion presets', () => {
  it('Warm, mixed under the clean sound, is about as loud as it', () => {
    expect(Math.abs(loudnessDb('warm'))).toBeLessThan(0.5);
  });

  it('Parallel grit is a little hotter than the clean sound, so its edge is heard under it', () => {
    const loudness = loudnessDb('parallel-grit');
    expect(loudness).toBeGreaterThan(0.3);
    expect(loudness).toBeLessThan(2);
  });

  it('Tube is about as loud as the clean sound', () => {
    expect(Math.abs(loudnessDb('tube'))).toBeLessThan(0.5);
  });
});
