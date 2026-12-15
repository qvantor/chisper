/** @jest-environment node */
import { descriptionOf, fetchPacks, titleOf, type SitePack, type SitePackPreset } from './api';
import { pack, sound } from './fixtures';

// a fetch of the answers of a site by their paths (an Error: a network failure)
const site = (answers: Record<string, unknown>) => {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    asked.push(url);
    const answer = answers[new URL(url).pathname];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { asked, fetcher };
};

const options = (fetcher: typeof fetch) => ({ fetcher, api: 'https://example.test', retryMs: 0 });

describe('fetchPacks', () => {
  it('reads every pack of the list, whole, in its order', async () => {
    const other = pack({ slug: 'hums', name: 'Hums' });
    const { asked, fetcher } = site({
      '/api/packs': [{ slug: 'hums' }, { slug: 'retro' }],
      '/api/packs/hums': other,
      '/api/packs/retro': pack(),
    });
    expect(await fetchPacks(options(fetcher))).toEqual([other, pack()]);
    expect(asked).toEqual([
      'https://example.test/api/packs',
      'https://example.test/api/packs/hums',
      'https://example.test/api/packs/retro',
    ]);
  });

  it('tries again where the site fails for a moment', async () => {
    let failures = 1;
    const { fetcher } = site({ '/api/packs/retro': pack() });
    const flaky = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/packs') && failures-- > 0) throw new Error('reset');
      if (url.endsWith('/api/packs')) return new Response(JSON.stringify([{ slug: 'retro' }]));
      return fetcher(url, init);
    }) as typeof fetch;
    expect(await fetchPacks(options(flaky))).toHaveLength(1);
  });

  it('fails the build on an answer it can’t read', async () => {
    const broken = site({
      '/api/packs': [{ slug: 'retro' }],
      '/api/packs/retro': { ...pack(), presets: [] },
    });
    await expect(fetchPacks(options(broken.fetcher))).rejects.toThrow('/api/packs/retro: presets');
    const down = site({ '/api/packs': new Error('ECONNREFUSED') });
    await expect(fetchPacks(options(down.fetcher))).rejects.toThrow('The packs of the site');
    expect(down.asked).toHaveLength(3);
    const missing = site({ '/api/packs': [{ slug: 'gone' }] });
    await expect(fetchPacks(options(missing.fetcher))).rejects.toThrow('The packs of the site');
  });

  it('takes a pack without its descriptions in the other languages: the English one for them', async () => {
    const before: Partial<SitePack> = pack();
    delete before.descriptions;
    const { fetcher } = site({ '/api/packs': [{ slug: 'retro' }], '/api/packs/retro': before });
    const [read] = await fetchPacks(options(fetcher));
    expect(descriptionOf(read, 'es')).toBe('Retro sounds. Coins and jumps.');
    expect(descriptionOf(pack(), 'es')).toBe('Sonidos retro.');
    expect(descriptionOf(pack(), 'de')).toBe('Retro-Sounds.');
    expect(descriptionOf(pack(), 'en')).toBe('Retro sounds. Coins and jumps.');
  });

  it('takes a pack without the titles of its pages: its name for them', async () => {
    const before: Partial<SitePack> = pack();
    delete before.titles;
    const { fetcher } = site({ '/api/packs': [{ slug: 'retro' }], '/api/packs/retro': before });
    const [read] = await fetchPacks(options(fetcher));
    expect((['en', 'es', 'de'] as const).map((lang) => titleOf(read, lang))).toEqual([
      'Retro: Coins and Jumps',
      'Retro: Coins and Jumps',
      'Retro: Coins and Jumps',
    ]);
    expect(titleOf(pack(), 'en')).toBe('Free Retro Game Sounds');
    expect(titleOf(pack(), 'es')).toBe('Sonidos retro gratis');
    expect(titleOf(pack(), 'de')).toBe('Kostenlose Retro-Sounds');
  });

  it('reads the macros of a sound, none where the answer has none', async () => {
    const named = pack({
      presets: [
        sound({
          macros: [
            { id: 'macro1', name: 'Cutoff' },
            { id: 'macro3', name: null },
          ],
        }),
      ],
    });
    const before = pack();
    delete (before.presets[0] as Partial<SitePackPreset>).macros;
    const { fetcher } = site({
      '/api/packs': [{ slug: 'retro' }, { slug: 'hums' }],
      '/api/packs/retro': named,
      '/api/packs/hums': before,
    });
    const [read, old] = await fetchPacks(options(fetcher));
    expect(read.presets[0].macros).toEqual([
      { id: 'macro1', name: 'Cutoff' },
      { id: 'macro3', name: null },
    ]);
    expect(old.presets[0].macros).toEqual([]);
  });
});
