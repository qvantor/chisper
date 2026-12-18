// The articles of the site beside the landing, in three sections: the manual (how to use Chisper), Learn (what a
// synth does, for a reader who may not know Chisper yet) and Sound design (how to make a sound, which ones a project
// needs: for a reader who came for a sound). A page has an id, the same in every language (its text is
// src/content/<section>/<lang>/<id>.mdx), a path of its own in each language (written for the searches of that
// language, as the landing), and its place in the nav of its section (also the order of prev/next). The landing and
// the pages are the groups of versions the head and the sitemap link to each other. The articles of Learn and of Sound
// design are those of src/content/<section>/articles.ts (their ids, their order and their slugs), beside their texts.
import { LEARN_ARTICLES } from '../content/learn/articles.ts';
import { SOUND_ARTICLES } from '../content/sounds/articles.ts';
import { DEFAULT_LANG, LANGS, LOCALES, SITE, absolute, type Lang } from '../i18n/locales.ts';

export const MANUAL_PAGES = ['getting-started', 'modulation', 'wavetables', 'effects', 'midi'] as const;
export type ManualPage = (typeof MANUAL_PAGES)[number];
export type LearnPage = (typeof LEARN_ARTICLES)[number]['id'];
export const LEARN_PAGES: readonly LearnPage[] = LEARN_ARTICLES.map((article) => article.id);
export type SoundPage = (typeof SOUND_ARTICLES)[number]['id'];
export const SOUND_PAGES: readonly SoundPage[] = SOUND_ARTICLES.map((article) => article.id);
export type SitePage = ManualPage | LearnPage | SoundPage;

// Sound design is `sounds` in the code (its folder of texts, its messages)
export const SECTIONS = ['manual', 'learn', 'sounds'] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_PAGES: Record<Section, readonly SitePage[]> = {
  manual: MANUAL_PAGES,
  learn: LEARN_PAGES,
  sounds: SOUND_PAGES,
};

const SECTION_OF = Object.fromEntries(
  SECTIONS.flatMap((section) => SECTION_PAGES[section].map((page) => [page, section]))
) as Record<SitePage, Section>;

export const sectionOf = (page: SitePage) => SECTION_OF[page];

// a page of a section by its id (the id of a text file), if there is one
export const isSitePage = (section: Section, id: string): id is SitePage =>
  (SECTION_PAGES[section] as readonly string[]).includes(id);

// the folder of each section in each language
export const SECTION_BASE: Record<Section, Record<Lang, string>> = {
  manual: { en: '/manual/', es: '/es/manual/', de: '/de/anleitung/' },
  learn: { en: '/learn/', es: '/es/aprende/', de: '/de/lernen/' },
  sounds: { en: '/sound-design/', es: '/es/diseno-de-sonido/', de: '/de/sounddesign/' },
};

// the slug of each page in each language (a language missing is a type error): of the manual here, of the articles in
// src/content/<section>/articles.ts
const MANUAL_SLUGS: Record<ManualPage, Record<Lang, string>> = {
  'getting-started': { en: 'getting-started', es: 'primeros-pasos', de: 'erste-schritte' },
  modulation: {
    en: 'modulation-envelopes-lfo',
    es: 'modulacion-envolventes-lfo',
    de: 'modulation-huellkurven-lfo',
  },
  wavetables: { en: 'wavetables', es: 'wavetables', de: 'wavetables' },
  effects: {
    en: 'effects-reverb-delay-chorus',
    es: 'efectos-reverb-delay-chorus',
    de: 'effekte-reverb-delay-chorus',
  },
  midi: { en: 'midi-keyboard-setup', es: 'teclado-midi', de: 'midi-keyboard' },
};

export const SLUGS: Record<SitePage, Record<Lang, string>> = {
  ...MANUAL_SLUGS,
  ...(Object.fromEntries(
    [...LEARN_ARTICLES, ...SOUND_ARTICLES].map((article) => [article.id, article.slugs])
  ) as Record<LearnPage | SoundPage, Record<Lang, string>>),
};

// the hub of each section, the page its name links to (breadcrumbs, header, footer, the synth): the folder of a
// section has no page of its own, it opens its hub (netlify.toml); of Learn and Sound design their first article
export const HUBS: Record<Section, SitePage> = {
  manual: 'getting-started',
  learn: LEARN_ARTICLES[0].id,
  sounds: SOUND_ARTICLES[0].id,
};

export const pagePath = (page: SitePage, lang: Lang) =>
  `${SECTION_BASE[sectionOf(page)][lang]}${SLUGS[page][lang]}/`;

const byLang = (path: (lang: Lang) => string) =>
  Object.fromEntries(LANGS.map((lang) => [lang, path(lang)])) as Record<Lang, string>;

// the path of a page in every language
export const pagePaths = (page: SitePage) => byLang((lang) => pagePath(page, lang));
export const LANDING_PATHS = byLang((lang) => LOCALES[lang].path);

// the pages before and after one in the nav of its section
export const neighbours = (page: SitePage) => {
  const pages = SECTION_PAGES[sectionOf(page)];
  const index = pages.indexOf(page);
  return { prev: pages[index - 1], next: pages[index + 1] };
};

// the Privacy Policy (src/content/legal/<lang>/privacy.mdx, PrivacyPage.astro), a page of no section: the footer
// links it, the synth its English one (PRIVACY_PATH of its header.tsx: the sign-in dialog, the account window)
export const PRIVACY_PATHS: Record<Lang, string> = {
  en: '/privacy/',
  es: '/es/privacidad/',
  de: '/de/datenschutz/',
};

// the versions of every page of the site, each a path per language: the landing, the pages of the sections, the
// Privacy Policy
export const PAGE_GROUPS: Record<Lang, string>[] = [
  LANDING_PATHS,
  ...SECTIONS.flatMap((section) => SECTION_PAGES[section].map(pagePaths)),
  PRIVACY_PATHS,
];

// the pages of the packs (src/packs/): their list and a page each, under the folder of the packs of each language
// (the pack and das Pack of GLOSSARY.md), a pack at its slug in every language (its link into the synth too, ?pack=).
// The packs are those of the API as the site builds: their versions are found by their paths
export const PACKS_BASE: Record<Lang, string> = { en: '/packs/', es: '/es/packs/', de: '/de/packs/' };

export const packsPaths = () => byLang((lang) => PACKS_BASE[lang]);
export const packPath = (slug: string, lang: Lang) => `${PACKS_BASE[lang]}${slug}/`;
export const packPaths = (slug: string) => byLang((lang) => packPath(slug, lang));

// the versions of a path of the packs, if it is one
const packGroupOf = (pathname: string) => {
  for (const lang of LANGS) {
    if (!pathname.startsWith(PACKS_BASE[lang])) continue;
    const rest = pathname.slice(PACKS_BASE[lang].length);
    if (rest === '') return packsPaths();
    const slug = rest.match(/^([a-z0-9]+(?:-[a-z0-9]+)*)\/$/)?.[1];
    return slug ? packPaths(slug) : undefined;
  }
  return undefined;
};

// the group of an absolute URL of the site (its versions as absolute URLs), if it is a page of one
export const alternatesOf = (url: string): Record<Lang, string> | undefined => {
  const group =
    PAGE_GROUPS.find((paths) => LANGS.some((lang) => absolute(paths[lang]) === url)) ??
    (url.startsWith(`${SITE}/`) ? packGroupOf(new URL(url).pathname) : undefined);
  return group && byLang((lang) => absolute(group[lang]));
};

// the language of a path of the site: its prefix (/es/, /de/), else the default
export const langOf = (pathname: string): Lang =>
  LANGS.find((lang) => lang !== DEFAULT_LANG && pathname.startsWith(`/${lang}/`)) ?? DEFAULT_LANG;
