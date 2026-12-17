import { GA_ID, SLEEK_PRODUCT_ID, initTags } from './tags';

type TagsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: unknown;
  $sleek?: unknown[];
  SLEEK_PRODUCT_ID?: number;
};
const win = window as TagsWindow;

const added = () => [...document.head.querySelectorAll('script')].map((script) => script.src);

beforeEach(() => {
  document.head.innerHTML = '';
  delete win.dataLayer;
  delete win.gtag;
  delete win.$sleek;
  delete win.SLEEK_PRODUCT_ID;
});

describe('tags', () => {
  it.each(['chisper.qvantor.org', 'waveform.playtronica.com'])(
    'adds Google Analytics and Sleekplan on %s, configured before they load',
    (host) => {
      initTags(host);
      expect(added()).toEqual([
        `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`,
        'https://client.sleekplan.com/sdk/e.js',
      ]);
      expect(Object.prototype.toString.call(win.dataLayer?.[1])).toBe('[object Arguments]');
      expect([...(win.dataLayer?.[1] as IArguments)]).toEqual(['config', GA_ID]);
      expect(win.SLEEK_PRODUCT_ID).toBe(SLEEK_PRODUCT_ID);
    }
  );

  it.each(['deploy-preview-61--waveformaudio.netlify.app', 'localhost', '127.0.0.1'])(
    'adds nothing on %s',
    (host) => {
      initTags(host);
      expect(added()).toEqual([]);
      expect(win.dataLayer).toBeUndefined();
    }
  );
});
