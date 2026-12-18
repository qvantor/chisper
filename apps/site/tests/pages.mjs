// The pages the site builds, as a crawler finds them: the landing and the manual, each in every language at a path
// of its own (written here, not imported from src: a changed path breaks links from outside, the tests say so)
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

export const ROOT = join(import.meta.dirname, '../../..');
export const DIST = join(ROOT, 'dist/apps/site');
export const SITE = 'https://chisper.qvantor.org';

export const PAGES = {
  en: { path: '/wavetable-synth/', ogLocale: 'en_US' },
  es: { path: '/es/sintetizador-wavetable/', ogLocale: 'es_ES' },
  de: { path: '/de/wavetable-synthesizer/', ogLocale: 'de_DE' },
};
export const LANGS = Object.keys(PAGES);

// the pages of the manual in the order of its nav, their path in each language
export const MANUAL = {
  'getting-started': {
    en: '/manual/getting-started/',
    es: '/es/manual/primeros-pasos/',
    de: '/de/anleitung/erste-schritte/',
  },
  modulation: {
    en: '/manual/modulation-envelopes-lfo/',
    es: '/es/manual/modulacion-envolventes-lfo/',
    de: '/de/anleitung/modulation-huellkurven-lfo/',
  },
  wavetables: { en: '/manual/wavetables/', es: '/es/manual/wavetables/', de: '/de/anleitung/wavetables/' },
  effects: {
    en: '/manual/effects-reverb-delay-chorus/',
    es: '/es/manual/efectos-reverb-delay-chorus/',
    de: '/de/anleitung/effekte-reverb-delay-chorus/',
  },
  midi: {
    en: '/manual/midi-keyboard-setup/',
    es: '/es/manual/teclado-midi/',
    de: '/de/anleitung/midi-keyboard/',
  },
};
export const MANUAL_PAGES = Object.keys(MANUAL);

// the articles of Learn (what a synth does) and of Sound design (how to make a sound), the same way: those of their
// lists, beside their texts (apps/site/src/content/<section>/articles.ts, the order of the nav); the paths of the
// first of each are written here, so a changed path of it breaks the tests (manual.test.mjs)
const articlesOf = async (folder, list, base) => {
  const articles = (await import(`../src/content/${folder}/articles.ts`))[list];
  const pages = Object.fromEntries(
    articles.map(({ id, slugs }) => [
      id,
      Object.fromEntries(Object.keys(base).map((lang) => [lang, `${base[lang]}${slugs[lang]}/`])),
    ])
  );
  return { pages, names: Object.fromEntries(articles.map(({ id, names }) => [id, names])) };
};
const learn = await articlesOf('learn', 'LEARN_ARTICLES', {
  en: '/learn/',
  es: '/es/aprende/',
  de: '/de/lernen/',
});
const sounds = await articlesOf('sounds', 'SOUND_ARTICLES', {
  en: '/sound-design/',
  es: '/es/diseno-de-sonido/',
  de: '/de/sounddesign/',
});
export const LEARN = learn.pages;
assert.deepEqual(Object.values(LEARN)[0], {
  en: '/learn/what-is-wavetable-synthesis/',
  es: '/es/aprende/que-es-la-sintesis-wavetable/',
  de: '/de/lernen/was-ist-wavetable-synthese/',
});
export const SOUNDS = sounds.pages;
assert.deepEqual(Object.values(SOUNDS)[0], {
  en: '/sound-design/sound-effects-for-games/',
  es: '/es/diseno-de-sonido/sonidos-para-videojuegos/',
  de: '/de/sounddesign/game-sounds/',
});
// the names of the synth the texts of each article keep in English (its entry of articles.ts)
export const ARTICLE_NAMES = { ...learn.names, ...sounds.names };

// the list of the packs in each language; a pack is at its slug under it (the packs are those of the API as the site
// built: tests/packs.test.mjs reads them from the list as built)
export const PACKS = { en: '/packs/', es: '/es/packs/', de: '/de/packs/' };

// the Privacy Policy in each language (the synth links the English one: its sign-in dialog, its account window)
export const PRIVACY = { en: '/privacy/', es: '/es/privacidad/', de: '/de/datenschutz/' };

// the sections: their pages, and the hub each opens at its folder
export const SECTIONS = { manual: MANUAL, learn: LEARN, sounds: SOUNDS };
export const HUBS = {
  manual: 'getting-started',
  learn: 'wavetable-synthesis',
  sounds: 'sound-effects-for-games',
};

// the document of a built page (read once: the tests only look at it)
const documents = new Map();
export const pageAt = (path) => {
  if (!documents.has(path)) {
    const file = join(DIST, path, 'index.html');
    assert.ok(existsSync(file), `${file} built`);
    documents.set(path, new JSDOM(readFileSync(file, 'utf8')).window.document);
  }
  return documents.get(path);
};

export const attr = (document, selector, name) => document.querySelector(selector)?.getAttribute(name);
export const hrefs = (elements) => [...elements].map((element) => element.getAttribute('href'));
