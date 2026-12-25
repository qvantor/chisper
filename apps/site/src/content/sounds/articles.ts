import type { ArticleEntry } from '../../manual/article-entry.ts';

// The articles of Sound design, how to make a sound and which ones a project needs, in the order of its nav (the
// first is the hub of the section): as those of Learn (src/content/learn/articles.ts), the id of a page (its texts are
// <lang>/<id>.mdx beside this file, its cover covers/<id>.webp: scripts/site/article-covers.mjs), its slug in each
// language, the presets its texts open (scripts/site/check-presets.mjs checks them against the site) and the names of
// the synth its texts keep in English (tests/manual.test.mjs). A new article is its three texts, its cover and its
// entry here: nothing outside this folder
export const SOUND_ARTICLES = [
  {
    id: 'sound-effects-for-games',
    slugs: {
      en: 'sound-effects-for-games',
      es: 'sonidos-para-videojuegos',
      de: 'game-sounds',
    },
    presets: [
      { slug: 'click-crisp', presetId: '0ba8dddf-a326-4841-98ae-8df104647c07', name: 'Click Crisp' },
      { slug: 'cartoon-jump', presetId: '5105c38e-17e0-4fa3-8bba-7c294d165bae', name: 'Cartoon Jump' },
      { slug: 'coin-collect', presetId: 'd59ac5c1-886d-4c6a-9187-7a3654e96dc8', name: 'Coin Collect' },
      {
        slug: 'synthesized-explosion',
        presetId: '73dfeeb0-6dd0-4e52-b321-c6a7a09ce9a9',
        name: 'Synthesized Explosion',
      },
      { slug: 'level-up-synth', presetId: '29619b3e-de3b-43bc-a09d-717672ff413c', name: 'Level Up Synth' },
      {
        slug: 'space-station-ambience',
        presetId: '28f9da68-a984-4810-9efd-4b79cd6c76d2',
        name: 'Space Station Ambience',
      },
    ],
    names: [
      'Click Crisp',
      'Coin Collect',
      'Space Station Ambience',
      'Clip',
      'Clip + tail',
      'Seamless loop',
      'Decay',
      'Sustain',
      'ENV 1',
      'Pitch Track',
      'CLIP',
      'Save',
    ],
  },
  {
    id: 'how-to-make-a-laser-sound',
    slugs: {
      en: 'how-to-make-a-laser-sound',
      es: 'como-hacer-un-sonido-laser',
      de: 'laser-sound-erstellen',
    },
    presets: [
      { slug: 'laser-zing-shot', presetId: '0fbaef46-f13e-4be2-ac04-d928b302a5a5', name: 'Laser Zing Shot' },
      { slug: 'blaster-shot', presetId: '3e16880a-c65e-41e2-8c14-51759ff01c1e', name: 'Blaster Shot' },
      {
        slug: 'rapid-fire-laser',
        presetId: '6a5b0d79-5e93-4877-ae11-c91708346b1b',
        name: 'Rapid Fire Laser',
      },
      {
        slug: 'weapon-charge-up',
        presetId: 'ce33003e-2fbc-4471-81d4-70bec4a19b4d',
        name: 'Weapon Charge Up',
      },
      {
        slug: 'laser-beam-continuous',
        presetId: '40ac4153-ded3-4cda-931e-aa8661d331ad',
        name: 'Laser Beam Continuous',
      },
    ],
    names: ['ENV 1', 'ENV 2', 'Semi', 'Decay', 'Sustain', 'Noise', 'Biquad BP', 'Init', 'Blaster Shot'],
  },
  {
    id: 'how-to-make-8-bit-sound-effects',
    slugs: {
      en: 'how-to-make-8-bit-sound-effects',
      es: 'como-hacer-sonidos-de-8-bits',
      de: '8-bit-sounds-erstellen',
    },
    presets: [
      {
        slug: '8-bit-coin-pickup',
        presetId: 'e9bcc908-3223-4b9a-8cae-dfa1ee307cb7',
        name: '8-Bit Coin Pickup',
      },
      { slug: '8-bit-jump', presetId: '12f6020d-c97d-4a9a-8bea-5be2a07dd6e5', name: '8-Bit Jump' },
      { slug: '8-bit-power-up', presetId: 'e71f92f8-3145-4ed4-bc2a-edc6d3b09611', name: '8-Bit Power Up' },
      {
        slug: '8-bit-laser-shot',
        presetId: '238471b4-8efc-4aa7-bb9d-5e2cc11150d4',
        name: '8-Bit Laser Shot',
      },
      { slug: '8-bit-hit', presetId: '2bc0c6aa-fb96-4f1e-93ec-91dacc62e8dd', name: '8-Bit Hit' },
      { slug: '8-bit-explosion', presetId: 'e9a49e9e-2347-48a1-acc5-6a15eea087e7', name: '8-Bit Explosion' },
      {
        slug: '8-bit-menu-select',
        presetId: '5b40b75d-0821-435b-97b1-6f6cdf3a5d58',
        name: '8-Bit Menu Select',
      },
      { slug: '8-bit-game-over', presetId: 'bd2e5ade-e938-43b1-b5ff-4133cf06b0d5', name: '8-Bit Game Over' },
    ],
    names: [
      'Wave',
      'Basic Shapes',
      'Init',
      'Noise',
      'Chip 4k',
      'Chip Metallic',
      'ENV 1',
      'ENV 2',
      'LFO 1',
      'Semi',
      'Attack',
      'Hold',
      'Retrig',
      'Rate',
      'Gain',
    ],
  },
  {
    id: 'how-to-make-a-lightsaber-sound',
    slugs: {
      en: 'how-to-make-a-lightsaber-sound',
      es: 'como-hacer-sonido-de-sable-de-luz',
      de: 'lichtschwert-sound-erstellen',
    },
    presets: [
      { slug: 'energy-sword', presetId: '07f982b1-8bce-4556-8a17-477d0c564e67', name: 'Energy Sword' },
      {
        slug: 'energy-sword-swing-fast',
        presetId: '15983963-652a-401d-a861-8aa0464f969b',
        name: 'Energy Sword Swing Fast',
      },
      {
        slug: 'energy-sword-swing-heavy',
        presetId: 'ce88b870-5a3c-4717-9850-820960c740dd',
        name: 'Energy Sword Swing Heavy',
      },
      {
        slug: 'energy-sword-clash',
        presetId: '3a22f121-9407-41e2-bcb0-a6a363051723',
        name: 'Energy Sword Clash',
      },
      {
        slug: 'energy-swords-locked-loop',
        presetId: '7aa3d196-ebeb-4fcc-ad19-93f2edbb3ab9',
        name: 'Energy Swords Locked Loop',
      },
      {
        slug: 'energy-sword-cutting-through-metal',
        presetId: '133d557b-5c32-49b1-9af9-55595b6fef04',
        name: 'Energy Sword Cutting Through Metal',
      },
      {
        slug: 'energy-sword-thrown',
        presetId: '5cc54db7-fa8b-48ad-900d-bb3282db903d',
        name: 'Energy Sword Thrown',
      },
      {
        slug: 'unstable-energy-sword',
        presetId: 'f3a660a4-128f-4d58-9d99-6861b9ee4105',
        name: 'Unstable Energy Sword',
      },
    ],
    names: [
      'Init',
      'Energy Sword',
      'Osc 2',
      'Sub',
      'Oct',
      'Fine',
      'Low 24',
      'Ladder 24',
      'ENV 1',
      'ENV 3',
      'LFO 4',
      'Attack',
      'Release',
      'Rate',
      'Noise',
      'Crackly White',
      'Hard clip',
      'Unison',
      'Cutoff',
      'Laser Bite',
      'Seamless loop',
    ],
  },
  {
    id: 'how-to-make-a-whoosh-sound',
    slugs: {
      en: 'how-to-make-a-whoosh-sound',
      es: 'como-hacer-un-sonido-whoosh',
      de: 'whoosh-sound-erstellen',
    },
    presets: [
      {
        slug: 'swish',
        presetId: '327f145a-e164-40da-89aa-131543130e5b',
        name: 'Swish',
      },
      {
        slug: 'whoosh-fast',
        presetId: 'b59cf13d-aeab-4e60-90bc-d9e5b10e03c2',
        name: 'Whoosh Fast',
      },
      {
        slug: 'whoosh-fly-by',
        presetId: 'fee72df8-9e1b-4c03-90c0-e6bd11d493bd',
        name: 'Whoosh Fly-by',
      },
      {
        slug: 'whoosh-deep',
        presetId: '9c765654-c10f-48b7-abb4-2800858e48a3',
        name: 'Whoosh Deep',
      },
      {
        slug: 'whoosh-swirl',
        presetId: '3eb8a128-1596-4311-90af-e30aef76b54b',
        name: 'Whoosh Swirl',
      },
      {
        slug: 'whoosh-flutter',
        presetId: 'd24fb302-640a-4aa8-8273-43884f4e0b82',
        name: 'Whoosh Flutter',
      },
      {
        slug: 'whoosh-sci-fi',
        presetId: '3d4f8ec8-af14-41ad-94c9-06676e26ac45',
        name: 'Whoosh Sci-Fi',
      },
      {
        slug: 'whoosh-magic',
        presetId: 'a0e94156-c84e-4f9a-ac67-03f93a128a98',
        name: 'Whoosh Magic',
      },
      {
        slug: 'reverse-riser',
        presetId: 'fe75a6d2-e94d-49e6-a3db-6557338df548',
        name: 'Reverse Riser',
      },
      {
        slug: 'swoosh-up',
        presetId: '70ca6d1d-34d5-4e12-af75-9421b3aae899',
        name: 'Swoosh Up',
      },
      {
        slug: 'noise-riser-pulse',
        presetId: 'c55ac0ed-9191-40bd-b365-6f00859d56c3',
        name: 'Noise Riser Pulse',
      },
      {
        slug: 'supersaw-riser',
        presetId: '51427d9b-8ed3-44d6-a41e-933997ec5793',
        name: 'Supersaw Riser',
      },
      {
        slug: 'filter-sweep',
        presetId: '8876222e-379c-4097-832d-53dca2bfdf0d',
        name: 'Filter Sweep',
      },
      {
        slug: 'downlifter',
        presetId: 'bd3fdebd-0e86-4305-ad9c-a37677eb7bc4',
        name: 'Downlifter',
      },
    ],
    names: [
      'Init',
      'Whoosh Fast',
      'Swish',
      'Noise',
      'Biquad BP',
      'Band Pass',
      'Cutoff',
      'Q',
      'Pan',
      'Gain',
      'ENV 1',
      'ENV 2',
      'ENV 3',
      'Attack',
      'Decay',
      'Sustain',
      'BPM',
      'Clip + tail',
    ],
  },
] as const satisfies readonly ArticleEntry[];
