// The pages of the packs as built (`nx run site:verify` builds them first, of the packs of the API of production):
// their list and a page of each in every language, what a crawler gets from them, their players and their structured
// data. The packs are the API's: the tests find them in the list as built.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DIST, LANGS, PACKS, ROOT, SITE, attr, hrefs, pageAt } from './pages.mjs';

const PREVIEWS = 'https://previews.chisper.qvantor.org/';
const PREVIEWS_PROXY = '/files/previews/';

const graphOf = (document) => {
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  assert.equal(scripts.length, 1);
  return JSON.parse(scripts[0].textContent)['@graph'];
};

// the slugs of the packs of the list of a language, in its order
const slugsOf = (lang) =>
  hrefs(pageAt(PACKS[lang]).querySelectorAll('main a.card')).map((href) => {
    const slug = href.slice(PACKS[lang].length, -1);
    assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, href);
    return slug;
  });

const SLUGS = slugsOf('en');

const versions = (path) => [
  ...LANGS.map((lang) => [lang, `${SITE}${path(lang)}`]),
  ['x-default', `${SITE}${path('en')}`],
];

const alternates = (document) =>
  [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => [
    link.getAttribute('hreflang'),
    link.getAttribute('href'),
  ]);

// a link of a page leads to a page or a file of the build, or into the synth
const leadsSomewhere = (href) => {
  if (href === '/' || href.startsWith('/?')) return true;
  const file = join(DIST, decodeURIComponent(new URL(href, SITE).pathname));
  return existsSync(file) && (!statSync(file).isDirectory() || existsSync(join(file, 'index.html')));
};

describe('the list of the packs', () => {
  it('has the same packs in every language', () => {
    assert.ok(SLUGS.length > 0);
    assert.equal(new Set(SLUGS).size, SLUGS.length);
    for (const lang of LANGS) assert.deepEqual(slugsOf(lang), SLUGS, lang);
  });

  for (const lang of LANGS)
    describe(lang, () => {
      const document = pageAt(PACKS[lang]);

      it('has its language, a title and a description of its own, its canonical and versions', () => {
        assert.equal(document.documentElement.lang, lang);
        assert.match(document.title, /Chisper$/);
        const description = attr(document, 'meta[name="description"]', 'content');
        assert.ok(description.length > 80 && description.length <= 160, description);
        assert.equal(attr(document, 'link[rel="canonical"]', 'href'), `${SITE}${PACKS[lang]}`);
        assert.deepEqual(
          alternates(document),
          versions((other) => PACKS[other])
        );
        assert.equal(document.querySelectorAll('h1').length, 1);
      });

      it('groups the packs by genre, each card leads to its page in the language', () => {
        assert.ok(document.querySelectorAll('main section.genre h2').length >= 1);
        for (const card of document.querySelectorAll('main a.card')) {
          assert.ok(card.querySelector('.name').textContent.trim().length > 0);
          assert.ok(card.querySelector('.subgenre').textContent.trim().length > 0);
          assert.ok(card.querySelector('.cover'));
          assert.ok(leadsSomewhere(card.getAttribute('href')), card.getAttribute('href'));
        }
      });

      it('has no dock: no sound plays there', () => {
        assert.equal(document.querySelector('[data-dock]'), null);
      });

      it('has structured data: the list of the packs at their pages', () => {
        const graph = graphOf(document);
        const list = graph.find((node) => node['@type'] === 'ItemList');
        assert.deepEqual(
          list.itemListElement.map(({ url }) => url),
          SLUGS.map((slug) => `${SITE}${PACKS[lang]}${slug}/`)
        );
        assert.ok(graph.some((node) => node['@type'] === 'CollectionPage' && node.inLanguage === lang));
      });
    });
});

describe('the page of every pack', () => {
  const titles = Object.fromEntries(LANGS.map((lang) => [lang, new Set()]));
  const descriptions = Object.fromEntries(LANGS.map((lang) => [lang, new Set()]));

  for (const slug of SLUGS)
    for (const lang of LANGS)
      describe(`${slug} (${lang})`, () => {
        const path = `${PACKS[lang]}${slug}/`;
        const document = pageAt(path);
        const players = [...document.querySelectorAll('main [data-player]')];
        const rows = [...document.querySelectorAll('main .rows > li')];

        it('has its language, a title and a description of its own, its canonical and versions', () => {
          assert.equal(document.documentElement.lang, lang);
          // one h1, the title of its page in its language (its name where the pack has none), the <title> after it
          assert.equal(document.querySelectorAll('h1').length, 1);
          const name = document.querySelector('h1').textContent.trim();
          assert.ok(name.length > 0);
          assert.ok(document.title.startsWith(name), document.title);
          assert.ok(document.querySelector('main .about .license')?.textContent.trim(), 'its license');
          assert.ok(!titles[lang].has(document.title), document.title);
          titles[lang].add(document.title);
          const description = attr(document, 'meta[name="description"]', 'content');
          assert.ok(description.length > 40 && description.length <= 160, description);
          assert.ok(!descriptions[lang].has(description), description);
          descriptions[lang].add(description);
          assert.equal(attr(document, 'link[rel="canonical"]', 'href'), `${SITE}${path}`);
          assert.deepEqual(
            alternates(document),
            versions((other) => `${PACKS[other]}${slug}/`)
          );
        });

        it('opens the pack in the synth, each of its sounds with it', () => {
          assert.deepEqual(hrefs(document.querySelectorAll('main a.open.key')), [`/?pack=${slug}`]);
          assert.ok(rows.length > 0);
          for (const row of rows)
            assert.match(
              row.querySelector('a.open').getAttribute('href'),
              new RegExp(`^/\\?preset=[0-9a-f-]{36}&pack=${slug}$`)
            );
        });

        it('plays a preview of a sound only when pressed, from its bucket or through the site', () => {
          for (const player of players) {
            assert.ok(Number(player.dataset.duration) > 0);
            const peaks = player.querySelector('[data-wave]').dataset.peaks.split(',').map(Number);
            assert.ok(peaks.length > 50 && peaks.every((peak) => peak >= 0 && peak <= 1));
            assert.ok(player.querySelector('canvas'));
            assert.ok(player.querySelector('button[data-play]').getAttribute('aria-label').length > 3);
            const audio = player.querySelector('audio');
            assert.equal(audio.getAttribute('preload'), 'none');
            const sources = [...audio.querySelectorAll('source')].map((source) => source.getAttribute('src'));
            assert.equal(sources.length, 2);
            const key = sources[0].slice(PREVIEWS.length);
            assert.ok(sources[0].startsWith(PREVIEWS), sources[0]);
            assert.match(key, /^[0-9a-f-]{36}-[0-9a-f]{16}\.mp3$/);
            assert.equal(sources[1], `${PREVIEWS_PROXY}${key}`);
          }
        });

        it('has a dock of the sound heard, hidden until one plays; each row tells it of its sound', () => {
          const docks = document.querySelectorAll('[data-dock]');
          assert.equal(docks.length, 1);
          const [dock] = docks;
          assert.ok(dock.hasAttribute('hidden'));
          assert.ok(dock.getAttribute('aria-label').length > 3);
          for (const selector of ['[data-step="-1"]', '[data-dock-play]', '[data-step="1"]', '[data-mute]'])
            assert.ok(
              dock.querySelector(`button${selector}`).getAttribute('aria-label').length > 3,
              selector
            );
          assert.ok(dock.querySelector('[data-dock-wave][role="slider"] canvas'));
          assert.ok(dock.querySelector('[data-dock-info]'));
          assert.ok(
            dock.querySelector('input[type="range"][data-volume]').getAttribute('aria-label').length > 3
          );
          assert.equal(dock.querySelector('a[data-dock-open]').getAttribute('href'), `/?pack=${slug}`);
          players.forEach((player) => {
            const info = player.querySelector('template[data-info]').content;
            const name = player.querySelector('.title').textContent.trim();
            assert.equal(info.querySelector('.info-title').textContent.trim(), name);
            const number = player.querySelector('.number').textContent.trim();
            const facts = [...info.querySelectorAll('.info-meta > span')].map((fact) =>
              fact.textContent.trim()
            );
            assert.ok(
              facts.some((fact) => fact.startsWith(`${number} `) && fact.endsWith(` ${rows.length}`)),
              `${name}: ${facts.join(' · ')}`
            );
          });
        });

        it('has structured data: the pack, an audio of each preview, its breadcrumbs', () => {
          const graph = graphOf(document);
          const page = graph.find((node) => node['@type'] === 'CollectionPage');
          assert.equal(page.inLanguage, lang);
          assert.equal(page.url, `${SITE}${path}`);
          const list = graph.find((node) => node['@type'] === 'ItemList');
          assert.equal(list.numberOfItems, players.length);
          assert.deepEqual(
            list.itemListElement.map(({ item }) => item.contentUrl),
            players.map((player) => player.querySelector('source').getAttribute('src'))
          );
          for (const { item } of list.itemListElement) {
            assert.equal(item['@type'], 'AudioObject');
            assert.equal(item.encodingFormat, 'audio/mpeg');
            assert.match(item.duration, /^PT[\d.]+S$/);
          }
          const crumbs = graph.find((node) => node['@type'] === 'BreadcrumbList');
          assert.equal(crumbs.itemListElement.length, 3);
          assert.deepEqual(
            crumbs.itemListElement.slice(1).map(({ item }) => item),
            [`${SITE}${PACKS[lang]}`, `${SITE}${path}`]
          );
        });

        it('leads to the other packs, each a small cover and its name', () => {
          const links = [...document.querySelectorAll('main nav.more li a')];
          assert.equal(links.length, SLUGS.length - 1);
          for (const link of links) {
            assert.ok(link.querySelector('.cover'), link.getAttribute('href'));
            assert.ok(link.querySelector('.other').textContent.trim().length > 0, link.getAttribute('href'));
          }
        });

        it('shows its cover, the picture of its links', () => {
          const image = document.querySelector('main .pack .cover img');
          if (!image) return;
          assert.equal(attr(document, 'meta[property="og:image"]', 'content'), image.getAttribute('src'));
          assert.ok(image.getAttribute('alt').length > 10);
          assert.ok(image.dataset.fallback.startsWith('/files/packs/'));
        });

        it('links only pages and files the build has, or the synth', () => {
          const links = hrefs(document.querySelectorAll('a[href^="/"], link[href^="/"]'));
          const sources = [...document.querySelectorAll('[src^="/"]')].map((element) =>
            element.getAttribute('src')
          );
          for (const href of [...links, ...sources].filter(
            (href) => href !== '/favicon.ico' && !href.startsWith(PREVIEWS_PROXY)
          ))
            assert.ok(leadsSomewhere(href), href);
        });
      });
});

describe('the files of the packs', () => {
  it('load from their buckets (the covers from that of the synth), through the site where those fail', () => {
    const synth = readFileSync(join(ROOT, 'apps/chisper/src/app/synth/services/buckets.ts'), 'utf8');
    const site = readFileSync(join(ROOT, 'apps/site/src/packs/view.ts'), 'utf8');
    const value = (source, name) => source.match(new RegExp(`${name} = '([^']+)'`))?.[1];
    for (const name of ['PACKS_ORIGIN', 'PACKS_PROXY'])
      assert.equal(value(site, name), value(synth, name), name);
    assert.equal(value(site, 'PREVIEWS_ORIGIN'), PREVIEWS.slice(0, -1));
    assert.equal(value(site, 'PREVIEWS_PROXY'), PREVIEWS_PROXY.slice(0, -1));
    const toml = readFileSync(join(ROOT, 'netlify.toml'), 'utf8');
    for (const [proxy, origin] of [
      ['PACKS_PROXY', 'PACKS_ORIGIN'],
      ['PREVIEWS_PROXY', 'PREVIEWS_ORIGIN'],
    ])
      assert.ok(
        toml.includes(`from = "${value(site, proxy)}/*"\n  to = "${value(site, origin)}/:splat"`),
        `${proxy} in netlify.toml`
      );
  });
});
