// The Privacy Policy as built (`nx run site:verify` builds it first): a page in every language at a path of its own,
// linked from the footer of every page and from the synth, naming those who handle the data and the address to write to
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { LANGS, MANUAL, PACKS, PAGES, PRIVACY, ROOT, SITE, attr, hrefs, pageAt } from './pages.mjs';

const CONTACT = 'privacy@qvantor.org';
// those who handle data for Chisper, each named in every language
const PROCESSORS = [
  'Netlify',
  'Aiven',
  'Cloudflare',
  'Mailtrap',
  'Google',
  'Google Analytics',
  'PostHog',
  'Sleekplan',
];

describe('the Privacy Policy', () => {
  for (const lang of LANGS)
    describe(lang, () => {
      const path = PRIVACY[lang];
      const document = pageAt(path);
      const url = `${SITE}${path}`;

      it('has its language, a title and a description of its search, its canonical and its translations', () => {
        assert.equal(document.documentElement.lang, lang);
        assert.ok(document.title.length >= 20 && document.title.length <= 70, document.title);
        const description = attr(document, 'meta[name="description"]', 'content');
        assert.ok(description.length >= 80 && description.length <= 160, description);
        assert.equal(attr(document, 'link[rel="canonical"]', 'href'), url);
        assert.deepEqual(
          [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => [
            link.getAttribute('hreflang'),
            link.getAttribute('href'),
          ]),
          [
            ...LANGS.map((other) => [other, `${SITE}${PRIVACY[other]}`]),
            ['x-default', `${SITE}${PRIVACY.en}`],
          ]
        );
        assert.deepEqual(
          hrefs(document.querySelectorAll('footer a[hreflang]')),
          LANGS.map((other) => PRIVACY[other])
        );
      });

      it('has one H1, the date of its last change and its sections under H2s', () => {
        assert.equal(document.querySelectorAll('h1').length, 1);
        assert.match(attr(document, 'main time', 'datetime'), /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(document.querySelectorAll('.prose h2').length >= 4);
        assert.ok(!document.body.textContent.includes('**'));
      });

      it('names those who handle the data, and the address to write to', () => {
        const text = document.querySelector('.prose').textContent;
        for (const name of PROCESSORS) assert.ok(text.includes(name), `${name} (${lang})`);
        assert.deepEqual(hrefs(document.querySelectorAll('.prose a[href^="mailto:"]')), [
          `mailto:${CONTACT}`,
        ]);
        // the key of the synth that deletes an account, as the synth names it
        assert.ok(text.includes('Delete account'));
      });

      it('has structured data: the page of its language, about the synth', () => {
        const scripts = document.querySelectorAll('script[type="application/ld+json"]');
        assert.equal(scripts.length, 1);
        const [page] = JSON.parse(scripts[0].textContent)['@graph'];
        assert.equal(page['@type'], 'WebPage');
        assert.equal(page.url, url);
        assert.equal(page.inLanguage, lang);
        assert.equal(page.name, document.querySelector('h1').textContent.trim());
        assert.equal(page.dateModified, attr(document, 'main time', 'datetime'));
        assert.deepEqual(page.about, { '@id': `${SITE}/#app` });
      });

      it('is in the footer of every page of its language, marked on its own', () => {
        assert.equal(attr(document, `footer a[href="${path}"]`, 'aria-current'), 'page');
        for (const other of [PAGES[lang].path, MANUAL['getting-started'][lang], PACKS[lang]]) {
          const link = pageAt(other).querySelector(`footer a[href="${path}"]`);
          assert.ok(link, `${other}`);
          assert.equal(link.getAttribute('aria-current'), null);
        }
      });
    });

  it('is the page the synth links (its sign-in dialog, its account window)', () => {
    const source = readFileSync(join(ROOT, 'apps/chisper/src/app/common/components/header.tsx'), 'utf8');
    assert.equal(source.match(/PRIVACY_PATH = '([^']+)'/)?.[1], PRIVACY.en);
  });

  it('gives one address to write to, the one of the site', () => {
    const source = readFileSync(join(ROOT, 'apps/site/src/i18n/locales.ts'), 'utf8');
    assert.equal(source.match(/PRIVACY_EMAIL = '([^']+)'/)?.[1], CONTACT);
  });
});
