// The tags of others on every page of the site, as the synth has them (apps/chisper/src/app/common/services/tags.ts:
// the same ids, tests/dist.test.mjs holds them equal): Google Analytics 4 and the feedback button of Sleekplan. A
// script of the page, not in the markup: the CSP runs no inline script (netlify.toml has their domains); the Privacy
// Policy tells them. Not on a preview of Netlify nor on localhost (`nx dev site`)

export const GA_ID = 'G-3DJ38LXW8M';
export const SLEEK_PRODUCT_ID = 265366748;

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

type TagsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  $sleek?: unknown[];
  SLEEK_PRODUCT_ID?: number;
};

export const liveSite = (host: string) => !host.endsWith('.netlify.app') && !LOCAL_HOSTS.includes(host);

const addScript = (src: string) => {
  const script = document.createElement('script');
  script.src = src;
  script.async = true;
  document.head.appendChild(script);
};

export const loadTags = (win: TagsWindow = window) => {
  const dataLayer = (win.dataLayer ??= []);
  // gtag.js takes a command as the arguments of a call, not an array
  win.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    dataLayer.push(arguments);
  };
  win.gtag('js', new Date());
  win.gtag('config', GA_ID);
  addScript(`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`);
  win.$sleek = [];
  win.SLEEK_PRODUCT_ID = SLEEK_PRODUCT_ID;
  addScript('https://client.sleekplan.com/sdk/e.js');
};

export const initTags = (host = window.location.hostname) => {
  if (liveSite(host)) loadTags();
};
