import type { ArticleEntry } from '../../manual/article-entry.ts';

// The articles of Learn, what a synth does, in the order of its nav (the first is the hub of the section): the id of a
// page (its texts are <lang>/<id>.mdx beside this file), its slug in each language (written for the searches of that
// language), and the presets its texts open besides those of the clips of the landing and of the manual
// (src/manual/presets.ts; scripts/site/check-presets.mjs checks them against the site), the names of the synth its
// texts keep in English in every language (knobs, sections, presets, tables: tests/manual.test.mjs). A new article is
// its three texts and its entry here: nothing outside this folder. How to make a sound is Sound design's
// (src/content/sounds/articles.ts)
export const LEARN_ARTICLES = [
  {
    id: 'wavetable-synthesis',
    slugs: {
      en: 'what-is-wavetable-synthesis',
      es: 'que-es-la-sintesis-wavetable',
      de: 'was-ist-wavetable-synthese',
    },
    presets: [],
    names: ['Wave', 'Detune', 'Blend', 'Unison', 'ENV 2', 'LFO 1', 'Osc 1', 'Basic Shapes'],
  },
  {
    id: 'synth-for-chromebook',
    slugs: {
      en: 'synth-for-chromebook',
      es: 'sintetizador-online-para-chromebook',
      de: 'synthesizer-fuer-chromebook',
    },
    presets: [],
    names: [
      'Init',
      'Pumping House Chords',
      'Rhodes Keys',
      'Supersaw Lead',
      'Cutoff',
      'Filter',
      'Master',
      'Latency',
      'Normal',
      'Unison',
      'Poly',
      'Default',
      'Origin',
      'Factory',
      'New',
      'Export',
    ],
  },
] as const satisfies readonly ArticleEntry[];
