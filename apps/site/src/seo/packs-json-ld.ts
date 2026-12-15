import { isoDuration } from '../data/clips';
import { SYNTH_URL, absolute, type Lang } from '../i18n/locales';
import { appNode } from './json-ld';
import type { Crumb } from './manual-json-ld';

// The structured data of the pages of the packs: the synth (as every page has it), the page as a collection of its
// language, what it lists (the packs of the list; the sounds of a pack, each an AudioObject of its mp3) and where it is
// in the site.

interface Page {
  lang: Lang;
  // the path of the page
  path: string;
  name: string;
  description: string;
  // the path of the screenshot of the synth
  screenshot: string;
  crumbs: Crumb[];
}

const breadcrumbs = (url: string, crumbs: Crumb[]) => ({
  '@type': 'BreadcrumbList',
  '@id': `${url}#breadcrumbs`,
  itemListElement: crumbs.map((crumb, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: crumb.name,
    item: absolute(crumb.path),
  })),
});

const collection = (
  { lang, path, name, description, screenshot, crumbs }: Page,
  extra: object,
  list: object
) => {
  const url = absolute(path);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      appNode(screenshot),
      {
        '@type': 'CollectionPage',
        '@id': `${url}#page`,
        url,
        name,
        description,
        inLanguage: lang,
        about: { '@id': `${SYNTH_URL}#app` },
        breadcrumb: { '@id': `${url}#breadcrumbs` },
        mainEntity: { '@id': `${url}#list` },
        ...extra,
      },
      { '@type': 'ItemList', '@id': `${url}#list`, ...list },
      breadcrumbs(url, crumbs),
    ],
  };
};

// the list of the packs: each a page of its own
export const packsJsonLd = (page: Page, packs: { name: string; path: string }[]) =>
  collection(
    page,
    {},
    {
      numberOfItems: packs.length,
      itemListElement: packs.map(({ name, path }, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name,
        url: absolute(path),
      })),
    }
  );

export interface Sound {
  name: string;
  // the URL of its mp3, its seconds
  contentUrl: string;
  duration: number;
}

// a pack: its cover (an absolute URL; none: drawn) and its sounds that have a preview
export const packJsonLd = (page: Page & { image: string | null }, sounds: Sound[]) => {
  const url = absolute(page.path);
  return collection(page, page.image ? { image: page.image, primaryImageOfPage: page.image } : {}, {
    numberOfItems: sounds.length,
    itemListElement: sounds.map(({ name, contentUrl, duration }, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      item: {
        '@type': 'AudioObject',
        '@id': `${url}#sound-${index + 1}`,
        name,
        contentUrl,
        encodingFormat: 'audio/mpeg',
        duration: isoDuration(duration),
        isAccessibleForFree: true,
      },
    })),
  });
};
