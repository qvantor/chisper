import { LEARN_ARTICLES } from '../content/learn/articles';
import { SOUND_ARTICLES } from '../content/sounds/articles';
import { LANGS } from '../i18n/locales';
import {
  HUBS,
  MANUAL_PAGES,
  PAGE_GROUPS,
  PRIVACY_PATHS,
  SECTIONS,
  SECTION_BASE,
  SECTION_PAGES,
  SLUGS,
  alternatesOf,
  isSitePage,
  langOf,
  neighbours,
  packPath,
  packPaths,
  packsPaths,
  pagePath,
  pagePaths,
  sectionOf,
} from './pages';

const PAGES = SECTIONS.flatMap((section) => SECTION_PAGES[section]);

describe('the pages of the manual, of Learn and of Sound design', () => {
  it('have a path of their own in every language, under the folder of their section', () => {
    expect(pagePath('getting-started', 'en')).toBe('/manual/getting-started/');
    expect(pagePath('modulation', 'es')).toBe('/es/manual/modulacion-envolventes-lfo/');
    expect(pagePath('midi', 'de')).toBe('/de/anleitung/midi-keyboard/');
    expect(pagePath('wavetable-synthesis', 'en')).toBe('/learn/what-is-wavetable-synthesis/');
    expect(pagePath('wavetable-synthesis', 'es')).toBe('/es/aprende/que-es-la-sintesis-wavetable/');
    expect(pagePath('wavetable-synthesis', 'de')).toBe('/de/lernen/was-ist-wavetable-synthese/');
    expect(pagePath('sound-effects-for-games', 'en')).toBe('/sound-design/sound-effects-for-games/');
    expect(pagePath('how-to-make-a-laser-sound', 'es')).toBe(
      '/es/diseno-de-sonido/como-hacer-un-sonido-laser/'
    );
    expect(pagePath('how-to-make-8-bit-sound-effects', 'de')).toBe('/de/sounddesign/8-bit-sounds-erstellen/');
    const paths = PAGES.flatMap((page) => LANGS.map((lang) => pagePath(page, lang)));
    expect(new Set(paths).size).toBe(paths.length);
    for (const page of PAGES)
      for (const lang of LANGS) {
        expect(pagePath(page, lang).startsWith(SECTION_BASE[sectionOf(page)][lang])).toBe(true);
        expect(SLUGS[page][lang]).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      }
  });

  it('belong to one section each, with the hub of a section in it', () => {
    expect(PAGES).toHaveLength(new Set(PAGES).size);
    for (const section of SECTIONS) {
      expect(SECTION_PAGES[section].every((page) => sectionOf(page) === section)).toBe(true);
      expect(SECTION_PAGES[section]).toContain(HUBS[section]);
      expect(isSitePage(section, HUBS[section])).toBe(true);
    }
    expect(isSitePage('manual', 'wavetable-synthesis')).toBe(false);
    expect(isSitePage('learn', 'midi')).toBe(false);
    expect(isSitePage('learn', 'nothing')).toBe(false);
    expect(isSitePage('learn', 'how-to-make-a-laser-sound')).toBe(false);
    expect(isSitePage('sounds', 'wavetable-synthesis')).toBe(false);
    // the articles of Learn and of Sound design are those of their lists beside their texts, the first the hub
    expect(SECTION_PAGES.learn).toEqual(LEARN_ARTICLES.map((article) => article.id));
    expect(HUBS.learn).toBe(LEARN_ARTICLES[0].id);
    expect(SECTION_PAGES.sounds).toEqual(SOUND_ARTICLES.map((article) => article.id));
    expect(HUBS.sounds).toBe('sound-effects-for-games');
    // the folders of the sections are apart in every language
    for (const lang of LANGS)
      expect(new Set(SECTIONS.map((section) => SECTION_BASE[section][lang])).size).toBe(SECTIONS.length);
  });

  it('go in the order of the nav of their section, each between the one before and after it', () => {
    expect(neighbours('getting-started')).toEqual({ prev: undefined, next: 'modulation' });
    expect(neighbours('wavetables')).toEqual({ prev: 'modulation', next: 'effects' });
    expect(neighbours('effects')).toEqual({ prev: 'wavetables', next: 'midi' });
    expect(neighbours('midi')).toEqual({ prev: 'effects', next: undefined });
    // the pages of Learn and of Sound design go in the order of their articles.ts, none of another section beside them
    for (const pages of [SECTION_PAGES.learn, SECTION_PAGES.sounds])
      pages.forEach((page, index) =>
        expect(neighbours(page)).toEqual({ prev: pages[index - 1], next: pages[index + 1] })
      );
  });

  it('are grouped with their translations, as the landing and the Privacy Policy are', () => {
    expect(PAGE_GROUPS).toHaveLength(
      1 + MANUAL_PAGES.length + SECTION_PAGES.learn.length + SECTION_PAGES.sounds.length + 1
    );
    expect(PAGE_GROUPS[PAGE_GROUPS.length - 1]).toBe(PRIVACY_PATHS);
    expect(alternatesOf('https://chisper.qvantor.org/de/datenschutz/')).toEqual({
      en: 'https://chisper.qvantor.org/privacy/',
      es: 'https://chisper.qvantor.org/es/privacidad/',
      de: 'https://chisper.qvantor.org/de/datenschutz/',
    });
    expect(PAGE_GROUPS[0]).toEqual({
      en: '/wavetable-synth/',
      es: '/es/sintetizador-wavetable/',
      de: '/de/wavetable-synthesizer/',
    });
    expect(alternatesOf('https://chisper.qvantor.org/es/manual/teclado-midi/')).toEqual({
      en: 'https://chisper.qvantor.org/manual/midi-keyboard-setup/',
      es: 'https://chisper.qvantor.org/es/manual/teclado-midi/',
      de: 'https://chisper.qvantor.org/de/anleitung/midi-keyboard/',
    });
    expect(alternatesOf('https://chisper.qvantor.org/de/lernen/was-ist-wavetable-synthese/')).toEqual({
      en: 'https://chisper.qvantor.org/learn/what-is-wavetable-synthesis/',
      es: 'https://chisper.qvantor.org/es/aprende/que-es-la-sintesis-wavetable/',
      de: 'https://chisper.qvantor.org/de/lernen/was-ist-wavetable-synthese/',
    });
    expect(alternatesOf('https://chisper.qvantor.org/es/diseno-de-sonido/sonidos-para-videojuegos/')).toEqual(
      {
        en: 'https://chisper.qvantor.org/sound-design/sound-effects-for-games/',
        es: 'https://chisper.qvantor.org/es/diseno-de-sonido/sonidos-para-videojuegos/',
        de: 'https://chisper.qvantor.org/de/sounddesign/game-sounds/',
      }
    );
    expect(alternatesOf('https://chisper.qvantor.org/de/wavetable-synthesizer/')?.en).toBe(
      'https://chisper.qvantor.org/wavetable-synth/'
    );
    // the synth and anything else is no group
    expect(alternatesOf('https://chisper.qvantor.org/')).toBeUndefined();
    expect(pagePaths('wavetables')).toEqual({
      en: '/manual/wavetables/',
      es: '/es/manual/wavetables/',
      de: '/de/anleitung/wavetables/',
    });
  });

  it('know the language of a path by its prefix', () => {
    expect(langOf('/manual/wavetables/')).toBe('en');
    expect(langOf('/es/manual/wavetables/')).toBe('es');
    expect(langOf('/de/anleitung/wavetables/')).toBe('de');
    expect(langOf('/learn/what-is-wavetable-synthesis/')).toBe('en');
    expect(langOf('/es/aprende/que-es-la-sintesis-wavetable/')).toBe('es');
    expect(langOf('/de/lernen/was-ist-wavetable-synthese/')).toBe('de');
    expect(langOf('/design/')).toBe('en');
  });
});

describe('the pages of the packs', () => {
  it('are under the folder of the packs of each language, a pack at its slug', () => {
    expect(packsPaths()).toEqual({ en: '/packs/', es: '/es/packs/', de: '/de/packs/' });
    expect(packPath('retro', 'de')).toBe('/de/packs/retro/');
    expect(packPaths('retro')).toEqual({
      en: '/packs/retro/',
      es: '/es/packs/retro/',
      de: '/de/packs/retro/',
    });
    expect(langOf('/es/packs/retro/')).toBe('es');
    expect(langOf('/packs/')).toBe('en');
  });

  it('are grouped with their translations by their paths (the packs are those of the build)', () => {
    expect(alternatesOf('https://chisper.qvantor.org/es/packs/')).toEqual({
      en: 'https://chisper.qvantor.org/packs/',
      es: 'https://chisper.qvantor.org/es/packs/',
      de: 'https://chisper.qvantor.org/de/packs/',
    });
    expect(alternatesOf('https://chisper.qvantor.org/de/packs/8-bit-retro-game-sounds/')).toEqual({
      en: 'https://chisper.qvantor.org/packs/8-bit-retro-game-sounds/',
      es: 'https://chisper.qvantor.org/es/packs/8-bit-retro-game-sounds/',
      de: 'https://chisper.qvantor.org/de/packs/8-bit-retro-game-sounds/',
    });
    // deeper, another site, no slug: none
    expect(alternatesOf('https://chisper.qvantor.org/packs/retro/more/')).toBeUndefined();
    expect(alternatesOf('https://chisper.qvantor.org/packs/Retro/')).toBeUndefined();
    expect(alternatesOf('https://example.com/packs/')).toBeUndefined();
  });
});
