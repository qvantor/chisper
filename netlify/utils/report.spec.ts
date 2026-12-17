import type { Context } from '@netlify/functions';
import { causeOf, redact, reportError, REPEATS, resetReports, scheduled, scrub, WINDOW_MS } from './report';

const KEY = 'phc_key';
const ID = '3f1e2d3c-4b5a-4968-8776-655443322110';

type Global = { Netlify?: { context: Context | null } };

const contextOf = (deploy: string) =>
  ({
    deploy: { context: deploy, id: 'deploy-1', published: true },
    waitUntil: jest.fn(),
  }) as unknown as Context;

let fetchMock: jest.SpyInstance;
let context: Context;

beforeEach(() => {
  resetReports();
  process.env.NX_PUBLIC_ANALYTICS_KEY = KEY;
  context = contextOf('production');
  (globalThis as Global).Netlify = { context };
  fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
});

afterEach(() => {
  delete (globalThis as Global).Netlify;
  delete process.env.NX_PUBLIC_ANALYTICS_KEY;
  jest.restoreAllMocks();
});

// the events of the requests sent so far
const sent = () =>
  fetchMock.mock.calls.map(([url, init]: [string, RequestInit]) => {
    const { api_key, batch } = JSON.parse(String(init.body));
    return { url, api_key, event: batch[0] };
  });

describe('reportError', () => {
  it('sends an $exception of no person and no geo to Error Tracking of the EU, handed to waitUntil', async () => {
    const error = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    const sending = reportError(error, { fn: 'presets', fingerprint: 'server:presets:Error', route: 'x' });
    expect(context.waitUntil).toHaveBeenCalledWith(sending);
    await sending;
    const [{ url, api_key, event }] = sent();
    expect(url).toBe('https://eu.i.posthog.com/batch/');
    expect(api_key).toBe(KEY);
    expect(event).toMatchObject({ event: '$exception', distinct_id: 'server' });
    expect(new Date(event.timestamp).getTime()).toBeGreaterThan(0);
    expect(event.properties).toMatchObject({
      $exception_level: 'error',
      $exception_fingerprint: 'server:presets:Error',
      $process_person_profile: false,
      $geoip_disable: true,
      source: 'server',
      fn: 'presets',
      deploy: 'deploy-1',
      code: 'ECONNREFUSED',
      route: 'x',
    });
    const [exception] = event.properties.$exception_list;
    expect(exception).toMatchObject({
      type: 'Error',
      value: 'connection refused',
      mechanism: { handled: true, synthetic: false },
    });
    expect(exception.stacktrace.type).toBe('raw');
    expect(exception.stacktrace.frames.length).toBeGreaterThan(0);
  });

  it('sends a warning as one', async () => {
    await reportError(new Error('80 of 100'), { fn: 'auth', fingerprint: 'q', level: 'warning' });
    expect(sent()[0].event.properties.$exception_level).toBe('warning');
  });

  it('sends nothing of a user: no address, code, id nor IP in the message or a property', async () => {
    const text = `someone@example.com got 123456 for ${ID} from 1.2.3.4`;
    await reportError(new Error(text), { fn: 'auth', fingerprint: 'a', detail: text });
    const body = String(fetchMock.mock.calls[0][1].body);
    for (const part of ['someone@example.com', '123456', ID, '1.2.3.4']) expect(body).not.toContain(part);
    const { properties } = sent()[0].event;
    expect(properties.$exception_list[0].value).toBe('<email> got <code> for <id> from <ip>');
    expect(properties.detail).toBe('<email> got <code> for <id> from <ip>');
  });

  it('sends a value thrown that is no Error as a synthetic one, without frames', async () => {
    await reportError('broken', { fn: 'x', fingerprint: 'b' });
    const [exception] = sent()[0].event.properties.$exception_list;
    expect(exception).toMatchObject({ type: 'Error', value: 'broken', mechanism: { synthetic: true } });
    expect(exception.stacktrace.frames).toEqual([]);
  });

  it('takes the frames of the stack, the outermost first, those of Node and of node_modules not of the app', async () => {
    const error = new Error('x');
    error.stack = [
      'Error: x',
      '    at inner (/var/task/netlify/functions/presets.mjs:10:5)',
      '    at async Object.handler (file:///var/task/node_modules/better-auth/index.mjs:3:7)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      '    at /var/task/netlify/functions/presets.mjs:20:1',
    ].join('\n');
    await reportError(error, { fn: 'x', fingerprint: 'c' });
    expect(sent()[0].event.properties.$exception_list[0].stacktrace.frames).toEqual([
      expect.objectContaining({
        function: '?',
        filename: '/var/task/netlify/functions/presets.mjs',
        lineno: 20,
        in_app: true,
      }),
      expect.objectContaining({ function: 'process.processTicksAndRejections', in_app: false }),
      expect.objectContaining({
        function: 'Object.handler',
        filename: '/var/task/node_modules/better-auth/index.mjs',
        in_app: false,
      }),
      {
        platform: 'node:javascript',
        function: 'inner',
        filename: '/var/task/netlify/functions/presets.mjs',
        lineno: 10,
        colno: 5,
        in_app: true,
      },
    ]);
  });

  it.each([
    ['without the key', () => delete process.env.NX_PUBLIC_ANALYTICS_KEY],
    ['outside a request (the specs: no Netlify global)', () => delete (globalThis as Global).Netlify],
    [
      'in a deploy preview',
      () => ((globalThis as Global).Netlify = { context: contextOf('deploy-preview') }),
    ],
    ['in netlify dev', () => ((globalThis as Global).Netlify = { context: contextOf('dev') })],
  ])('sends nothing %s', async (_, off) => {
    off();
    await reportError(new Error('x'), { fn: 'x', fingerprint: 'd' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('takes the context it is given over the global one (a scheduled function)', async () => {
    delete (globalThis as Global).Netlify;
    const given = contextOf('production');
    await reportError(new Error('x'), { fn: 'x', fingerprint: 'e' }, given);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(given.waitUntil).toHaveBeenCalled();
  });

  it(`sends a fingerprint ${REPEATS} times in ${WINDOW_MS / 60000} minutes at most, the others apart`, async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    for (let i = 0; i < REPEATS + 3; i++) await reportError(new Error('x'), { fn: 'x', fingerprint: 'f' });
    expect(fetchMock).toHaveBeenCalledTimes(REPEATS);
    await reportError(new Error('x'), { fn: 'x', fingerprint: 'g' });
    expect(fetchMock).toHaveBeenCalledTimes(REPEATS + 1);
    now.mockReturnValue(1_000_000 + WINDOW_MS);
    await reportError(new Error('x'), { fn: 'x', fingerprint: 'f' });
    expect(fetchMock).toHaveBeenCalledTimes(REPEATS + 2);
  });

  it('swallows a failure of its request, and of its waitUntil', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    (context.waitUntil as jest.Mock).mockImplementation(() => {
      throw new Error('answered');
    });
    await expect(reportError(new Error('x'), { fn: 'x', fingerprint: 'h' })).resolves.toBeUndefined();
  });
});

describe('scrub and redact', () => {
  it('redact takes out an address and a code (a log), scrub ids and IPs too, and cuts it', () => {
    expect(redact(`a@b.co 123456 ${ID}`)).toBe(`<email> <code> ${ID}`);
    expect(scrub(`a@b.co 123456 ${ID} 10.0.0.1`)).toBe('<email> <code> <id> <ip>');
    expect(scrub('x'.repeat(2000))).toHaveLength(1000);
  });
});

describe('causeOf', () => {
  it('is the type of an error and its code of a closed list', () => {
    expect(causeOf(new TypeError('x'))).toBe('TypeError');
    expect(causeOf(Object.assign(new Error('x'), { code: '57P01' }))).toBe('Error:57P01');
    expect(causeOf(Object.assign(new Error('x'), { code: 'a code with spaces' }))).toBe('Error');
    expect(causeOf('thrown')).toBe('Error');
  });
});

describe('scheduled', () => {
  it('runs its work and reports nothing', async () => {
    const run = jest.fn().mockResolvedValue(undefined);
    await scheduled('cleanup', run)();
    expect(run).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a failure with the context of the function, awaited, and throws it on', async () => {
    delete (globalThis as Global).Netlify;
    const failure = Object.assign(new Error('the DB is down'), { code: 'ECONNREFUSED' });
    const given = contextOf('production');
    await expect(
      scheduled('cleanup', () => Promise.reject(failure))(new Request('http://x'), given)
    ).rejects.toBe(failure);
    expect(sent()[0].event.properties).toMatchObject({
      fn: 'cleanup',
      $exception_fingerprint: 'server:cleanup:Error:ECONNREFUSED',
    });
  });
});
