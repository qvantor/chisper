import { EMPTY_PRESET_INFO, Preset, presetDataSchema, PresetListItem } from '@chisper/preset-schema';

// a saved preset with the default sound
export const fakePreset = async (id: string): Promise<Preset> => ({
  id,
  name: `Preset ${id}`,
  data: presetDataSchema.parse({}),
  createdAt: '2026-01-01T00:00:00Z',
  clip: null,
  info: EMPTY_PRESET_INFO,
  factory: false,
  features: [],
  pack: null,
});

// a row of a list of presets: no info, nothing it does, of a user, of no pack
export const listItem = (id: string, name: string, item: Partial<PresetListItem> = {}): PresetListItem => ({
  id,
  name,
  uniqueUsers: 0,
  ...EMPTY_PRESET_INFO,
  features: [],
  factory: false,
  pack: null,
  ...item,
});
