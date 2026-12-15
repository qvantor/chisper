import type { SitePack, SitePackPreset } from './api';

// packs as the API gives them, for the specs

export const PRESET_ID = '0b5c7c8e-4a52-4d7e-9b0e-1f2a3b4c5d6e';
const CLIP_ID = 'a0000000-0000-4000-8000-00000000000a';

export const sound = (rest: Partial<SitePackPreset> = {}): SitePackPreset => ({
  id: PRESET_ID,
  name: 'Coin',
  title: null,
  role: null,
  section: 'Coins',
  loop: false,
  clip: { id: CLIP_ID, clip: { bpm: 120, length: 3840 } },
  duration: 0.5,
  macros: [],
  preview: { key: `${PRESET_ID}-0123456789abcdef.mp3`, duration: 0.5, peaks: [0.5, 1, 0.25] },
  ...rest,
});

export const pack = (rest: Partial<SitePack> = {}): SitePack => ({
  slug: 'retro',
  name: 'Retro: Coins and Jumps',
  kind: 'sfx',
  genre: 'fx',
  subgenre: 'game',
  description: 'Retro sounds. Coins and jumps.',
  descriptions: { es: 'Sonidos retro.', de: 'Retro-Sounds.' },
  titles: { en: 'Free Retro Game Sounds', es: 'Sonidos retro gratis', de: 'Kostenlose Retro-Sounds' },
  cover: { image: 'retro.webp' },
  createdAt: '2026-12-14T19:12:00.000Z',
  bpm: null,
  presets: [sound()],
  ...rest,
});
