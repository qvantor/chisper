import { GA_ID, SLEEK_PRODUCT_ID, initTags, loadTags } from './tags';

type TagsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: unknown;
  $sleek?: unknown[];
  SLEEK_PRODUCT_ID?: number;
};
const win = window as TagsWindow;

const LIVE = { perf: false, production: true, host: 'chisper.qvantor.org' };
const added = () => [...document.head.querySelectorAll('script')].map((script) => script.src);
// the commands of gtag as the arguments of their calls
const commands = (from = 0) => (win.dataLayer ?? []).slice(from).map((args) => [...(args as IArguments)]);

beforeEach(() => {
  document.head.innerHTML = '';
  delete win.dataLayer;
  delete win.gtag;
  delete win.$sleek;
  delete win.SLEEK_PRODUCT_ID;
});

describe('tags', () => {
  it('adds the scripts of Google Analytics and Sleekplan, async, configured before they load', () => {
    loadTags();
    expect(added()).toEqual([
      `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`,
      'https://client.sleekplan.com/sdk/e.js',
    ]);
    expect([...document.head.querySelectorAll('script')].every((script) => script.async)).toBe(true);
    // the arguments of a call, as gtag.js reads them (an array is no command to it)
    expect(Object.prototype.toString.call(win.dataLayer?.[0])).toBe('[object Arguments]');
    expect(commands()).toEqual([
      ['js', expect.any(Date)],
      ['config', GA_ID],
    ]);
    expect(win.$sleek).toEqual([]);
    expect(win.SLEEK_PRODUCT_ID).toBe(SLEEK_PRODUCT_ID);
  });

  it('keeps a dataLayer there is already', () => {
    const before = [{ event: 'early' }];
    win.dataLayer = before;
    loadTags();
    expect(win.dataLayer).toBe(before);
    expect(win.dataLayer[0]).toEqual({ event: 'early' });
    expect(commands(1)).toEqual([
      ['js', expect.any(Date)],
      ['config', GA_ID],
    ]);
  });

  it('are on the live synth', () => {
    initTags(LIVE);
    expect(added()).toHaveLength(2);
  });

  it.each<[string, Partial<typeof LIVE>]>([
    ['in the perf build', { perf: true }],
    ['out of production (dev, specs)', { production: false }],
    ['on a preview of Netlify', { host: 'deploy-preview-61--waveformaudio.netlify.app' }],
    ['on localhost', { host: 'localhost' }],
  ])('are not %s', (_, env) => {
    initTags({ ...LIVE, ...env });
    expect(added()).toEqual([]);
    expect(win.dataLayer).toBeUndefined();
  });

  it('are not in the specs by default', () => {
    initTags();
    expect(added()).toEqual([]);
  });
});
