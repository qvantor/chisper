import { quadrature, renderCompressor } from '../../../../test-utils/compressor-render';
import { dB } from '../../../../test-utils/measures';
import { COMPRESSOR_PRESETS } from './compressor-presets';

const RATE = 48000;

// dB of a preset against the dry sound: a note of two partials at the level of a patch (a peak of -9 dB), held
const loudnessDb = (id: string) => {
  const preset = COMPRESSOR_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(id);
  const [low] = quadrature(RATE, 220, [[-12, 1.5]], { mono: true });
  const [high] = quadrature(RATE, 3300, [[-24, 1.5]], { mono: true });
  const input = low.map((value, i) => value + high[i]);
  const out = renderCompressor({ ...preset.params, mix: preset.mix }, RATE, [input, input]);
  let [wet, dry] = [0, 0];
  for (let i = RATE; i < input.length; i++) {
    wet += out.left[i] ** 2;
    dry += input[i] ** 2;
  }
  return dB(Math.sqrt(wet / dry));
};

describe('compressor presets', () => {
  it('the default preset, a fresh compressor, is one band', () => {
    const preset = COMPRESSOR_PRESETS.find(({ id }) => id === 'default');
    expect(preset?.params.multi).toBe(0);
  });

  it('a held note keeps about its level in the one band presets, the bands pressed down and up are louder', () => {
    // the peaks of the note are a little over the threshold of a fresh one: a couple of dB off
    expect(loudnessDb('default')).toBeLessThan(0);
    expect(loudnessDb('default')).toBeGreaterThan(-4);
    ['glue', 'tight', 'parallel', 'multiband-glue'].forEach((id) => {
      expect(Math.abs(loudnessDb(id))).toBeLessThan(4);
    });
    expect(loudnessDb('ott')).toBeGreaterThan(1);
    expect(loudnessDb('ott')).toBeLessThan(12);
    // half of it under the dry sound: in between
    expect(loudnessDb('ott-half')).toBeGreaterThan(0);
    expect(loudnessDb('ott-half')).toBeLessThan(loudnessDb('ott'));
  });
});
