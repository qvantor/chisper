import { liveSite } from './analytics';

// The tags of others on the page: Google Analytics 4 (the counts of visits from before PostHog, with its cookies) and
// the feedback button of Sleekplan. Their scripts are added by this file, not by the markup: the CSP runs no inline
// script (netlify.toml has their domains); the Privacy Policy tells them. The site adds them to every page of its own
// (apps/site/src/scripts/tags.ts: the same ids, tests/dist.test.mjs holds them equal). On the live synth alone
// (liveSite of the analytics: not in the perf build, the specs, a preview of Netlify or on localhost)

export const GA_ID = 'G-3DJ38LXW8M';
export const SLEEK_PRODUCT_ID = 265366748;

type TagsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  $sleek?: unknown[];
  SLEEK_PRODUCT_ID?: number;
};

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

export const initTags = (
  env = {
    perf: __PERF__,
    production: process.env['NODE_ENV'] === 'production',
    host: window.location.hostname,
  }
) => {
  if (liveSite(env)) loadTags();
};
