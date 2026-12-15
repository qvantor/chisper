import { APP_DESCRIPTION } from './json-ld';
import { packJsonLd, packsJsonLd } from './packs-json-ld';

type Node = Record<string, unknown> & { '@type': string };

const PAGE = {
  lang: 'de' as const,
  path: '/de/packs/retro/',
  name: 'Retro: Coins and Jumps',
  description: 'Retro-Sounds.',
  screenshot: '/_astro/synth.webp',
  crumbs: [
    { name: 'Chisper', path: '/de/wavetable-synthesizer/' },
    { name: 'Packs', path: '/de/packs/' },
    { name: 'Retro: Coins and Jumps', path: '/de/packs/retro/' },
  ],
};

const nodes = (structured: { '@graph': object[] }) => structured['@graph'] as Node[];
const nodeOf = (graph: Node[], type: string) => graph.find((node) => node['@type'] === type);

describe('packJsonLd', () => {
  const graph = nodes(
    packJsonLd({ ...PAGE, image: 'https://packs.chisper.qvantor.org/retro.webp' }, [
      {
        name: 'Coin',
        contentUrl: 'https://previews.chisper.qvantor.org/a-0123456789abcdef.mp3',
        duration: 0.5,
      },
      {
        name: 'Jump',
        contentUrl: 'https://previews.chisper.qvantor.org/b-0123456789abcdef.mp3',
        duration: 1.2,
      },
    ])
  );

  it('describes the synth as every page of the site does', () => {
    expect(nodeOf(graph, 'WebApplication')).toMatchObject({ description: APP_DESCRIPTION });
  });

  it('makes the page a collection of its language, its cover its picture', () => {
    expect(nodeOf(graph, 'CollectionPage')).toEqual({
      '@type': 'CollectionPage',
      '@id': 'https://chisper.qvantor.org/de/packs/retro/#page',
      url: 'https://chisper.qvantor.org/de/packs/retro/',
      name: 'Retro: Coins and Jumps',
      description: 'Retro-Sounds.',
      inLanguage: 'de',
      about: { '@id': 'https://chisper.qvantor.org/#app' },
      breadcrumb: { '@id': 'https://chisper.qvantor.org/de/packs/retro/#breadcrumbs' },
      mainEntity: { '@id': 'https://chisper.qvantor.org/de/packs/retro/#list' },
      image: 'https://packs.chisper.qvantor.org/retro.webp',
      primaryImageOfPage: 'https://packs.chisper.qvantor.org/retro.webp',
    });
  });

  it('lists its sounds as audio of their mp3', () => {
    const list = nodeOf(graph, 'ItemList') as unknown as { numberOfItems: number; itemListElement: object[] };
    expect(list.numberOfItems).toBe(2);
    expect(list.itemListElement[1]).toEqual({
      '@type': 'ListItem',
      position: 2,
      item: {
        '@type': 'AudioObject',
        '@id': 'https://chisper.qvantor.org/de/packs/retro/#sound-2',
        name: 'Jump',
        contentUrl: 'https://previews.chisper.qvantor.org/b-0123456789abcdef.mp3',
        encodingFormat: 'audio/mpeg',
        duration: 'PT1.2S',
        isAccessibleForFree: true,
      },
    });
  });

  it('tells where it is in the site', () => {
    const crumbs = nodeOf(graph, 'BreadcrumbList') as unknown as { itemListElement: { item: string }[] };
    expect(crumbs.itemListElement.map(({ item }) => item)).toEqual([
      'https://chisper.qvantor.org/de/wavetable-synthesizer/',
      'https://chisper.qvantor.org/de/packs/',
      'https://chisper.qvantor.org/de/packs/retro/',
    ]);
  });

  it('has no picture of a drawn cover', () => {
    const page = nodeOf(nodes(packJsonLd({ ...PAGE, image: null }, [])), 'CollectionPage');
    expect(page).not.toHaveProperty('image');
  });
});

describe('packsJsonLd', () => {
  it('lists the packs, each at its page', () => {
    const graph = nodes(
      packsJsonLd({ ...PAGE, path: '/de/packs/', name: 'Packs' }, [
        { name: 'Retro', path: '/de/packs/retro/' },
      ])
    );
    expect(nodeOf(graph, 'ItemList')).toEqual({
      '@type': 'ItemList',
      '@id': 'https://chisper.qvantor.org/de/packs/#list',
      numberOfItems: 1,
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'Retro',
          url: 'https://chisper.qvantor.org/de/packs/retro/',
        },
      ],
    });
  });
});
