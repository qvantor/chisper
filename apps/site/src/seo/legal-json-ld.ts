import { SYNTH_URL, absolute, type Lang } from '../i18n/locales';
import { AUTHOR } from './json-ld';

interface LegalPage {
  lang: Lang;
  // the path of the page
  path: string;
  name: string;
  description: string;
  updated: Date;
}

// the structured data of the Privacy Policy: the page of its language, of the synth (`#app`, described on its other
// pages), the policy of its maker
export const privacyJsonLd = ({ lang, path, name, description, updated }: LegalPage) => {
  const url = absolute(path);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${url}#page`,
        url,
        name,
        description,
        inLanguage: lang,
        dateModified: updated.toISOString().slice(0, 10),
        publisher: AUTHOR,
        about: { '@id': `${SYNTH_URL}#app` },
      },
    ],
  };
};
