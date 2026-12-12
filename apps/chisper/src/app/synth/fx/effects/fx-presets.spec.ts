import { FX_MIX_PARAMS, FX_PARAMS, FX_TYPES, FxType, normalizePreset } from '@chisper/preset-schema';
import { mapValues } from 'lodash';
import { FX_REGISTRY, findFxPreset } from '.';

// what every list of built-in presets holds to (what the presets of an effect sound like: <effect>-presets.spec)
const COUNTS: Record<FxType, number> = {
  distortion: 7,
  chorus: 9,
  delay: 15,
  compressor: 7,
  reverb: 12,
  eq: 5,
  fxfilter: 7,
};
const PRESETS = FX_TYPES.flatMap((type) => FX_REGISTRY[type].presets.map((preset) => ({ type, preset })));

describe.each(FX_TYPES)('%s presets', (type) => {
  const { presets } = FX_REGISTRY[type];

  it('have unique ids and names, one of them is the default', () => {
    expect(presets).toHaveLength(COUNTS[type]);
    expect(new Set(presets.map(({ id }) => id)).size).toBe(presets.length);
    expect(new Set(presets.map(({ name }) => name)).size).toBe(presets.length);
    expect(presets.some(({ id }) => id === 'default')).toBe(true);
  });

  it('the default preset is the schema defaults, the state of a freshly added effect', () => {
    const preset = presets.find(({ id }) => id === 'default');
    expect(preset?.mix).toBe(FX_MIX_PARAMS[type].default);
    const params: Record<string, { default: number }> = FX_PARAMS[type];
    expect(preset?.params).toEqual(mapValues(params, (param) => param.default));
  });

  it('findFxPreset finds nothing when the mix or a param differs', () => {
    const [preset] = presets;
    const [key] = Object.keys(preset.params);
    expect(findFxPreset(type, { ...preset, mix: preset.mix + 0.001 })).toBeUndefined();
    expect(
      findFxPreset(type, { ...preset, params: { ...preset.params, [key]: preset.params[key] + 0.001 } })
    ).toBeUndefined();
    expect(findFxPreset(type, { mix: preset.mix, params: { [key]: preset.params[key] } })).toBeUndefined();
  });
});

// a preset saved with the synth must load back unchanged, otherwise it would show up as Custom
it.each(PRESETS)(
  '$type $preset.id sets every param and passes the synth preset schema unchanged',
  ({ type, preset }) => {
    expect(Object.keys(preset.params).sort()).toEqual(Object.keys(FX_PARAMS[type]).sort());
    const effect = { a: true, on: true, mix: preset.mix, ...preset.params };
    expect(normalizePreset({ fx: { [type]: effect } }).fx[type]).toEqual(effect);
  }
);

it.each(PRESETS)('$type $preset.id is found back by its mix and params', ({ type, preset }) => {
  expect(findFxPreset(type, { mix: preset.mix, params: preset.params })).toBe(preset);
});
