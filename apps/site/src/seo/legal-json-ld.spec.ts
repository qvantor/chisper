import { privacyJsonLd } from './legal-json-ld';

describe('privacyJsonLd', () => {
  it('makes the Privacy Policy a page of its language about the synth, by its maker', () => {
    expect(
      privacyJsonLd({
        lang: 'de',
        path: '/de/datenschutz/',
        name: 'Datenschutzerklärung',
        description: 'Was Chisper speichert',
        updated: new Date('2026-12-16'),
      })
    ).toEqual({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': 'https://chisper.qvantor.org/de/datenschutz/#page',
          url: 'https://chisper.qvantor.org/de/datenschutz/',
          name: 'Datenschutzerklärung',
          description: 'Was Chisper speichert',
          inLanguage: 'de',
          dateModified: '2026-12-16',
          publisher: { '@type': 'Person', name: 'Qvantor', url: 'https://github.com/qvantor' },
          about: { '@id': 'https://chisper.qvantor.org/#app' },
        },
      ],
    });
  });
});
