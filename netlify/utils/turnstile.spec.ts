import { reportError } from './report';
import { verifyTurnstile } from './turnstile';

jest.mock('./report', () => ({ ...jest.requireActual('./report'), reportError: jest.fn() }));
const reportErrorMock = reportError as jest.Mock;

describe('verifyTurnstile', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env.TURNSTILE_SECRET = 'secret';
    fetchMock = jest.spyOn(global, 'fetch');
    reportErrorMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.TURNSTILE_SECRET;
  });

  const reply = (ok: boolean, body: unknown) =>
    fetchMock.mockResolvedValue({ ok, json: async () => body } as Response);

  it('posts the token, the secret and the ip to Cloudflare', async () => {
    reply(true, { success: true });
    await verifyTurnstile('token', '1.2.3.4');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body)).toEqual({
      secret: 'secret',
      response: 'token',
      remoteip: '1.2.3.4',
    });
  });

  it('returns the verification result', async () => {
    reply(true, { success: true });
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(true);
    reply(true, { success: false });
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(false);
  });

  it('fails when Cloudflare responds with an error, told to Error Tracking', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) } as Response);
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(false);
    expect(reportErrorMock.mock.calls.map(([, report]) => report)).toEqual([
      { fn: 'turnstile', fingerprint: 'server:turnstile:http_503' },
    ]);
  });

  it('tells Error Tracking a refusal by our fault (the secret, a request it can’t read), not the visitor’s', async () => {
    for (const code of ['invalid-input-secret', 'missing-input-secret', 'bad-request', 'internal-error']) {
      reply(true, { success: false, 'error-codes': ['timeout-or-duplicate', code] });
      expect(await verifyTurnstile('token', '1.2.3.4')).toBe(false);
    }
    expect(reportErrorMock.mock.calls.map(([, report]) => report.fingerprint)).toEqual([
      'server:turnstile:invalid-input-secret',
      'server:turnstile:missing-input-secret',
      'server:turnstile:bad-request',
      'server:turnstile:internal-error',
    ]);
    reportErrorMock.mockClear();
    reply(true, { success: false, 'error-codes': ['timeout-or-duplicate', 'invalid-input-response'] });
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(false);
    reply(true, { success: true });
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(true);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('takes a token of a host of ours alone where it is given them: another one refused and told, as `fn`', async () => {
    const hosts = { hostnames: ['chisper.qvantor.org'], fn: 'auth' };
    reply(true, { success: true, hostname: 'chisper.qvantor.org' });
    expect(await verifyTurnstile('token', '1.2.3.4', hosts)).toBe(true);
    for (const hostname of ['localhost', undefined]) {
      reply(true, { success: true, hostname });
      expect(await verifyTurnstile('token', '1.2.3.4', hosts)).toBe(false);
    }
    expect(reportErrorMock.mock.calls.map(([, report]) => report)).toEqual([
      { fn: 'auth', fingerprint: 'server:turnstile:hostname_mismatch' },
      { fn: 'auth', fingerprint: 'server:turnstile:hostname_mismatch' },
    ]);
    // without them, any host (Save)
    reply(true, { success: true, hostname: 'localhost' });
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(true);
  });

  it('takes any host with a key of Turnstile’s tests (their tokens are of no host of ours)', async () => {
    process.env.TURNSTILE_SECRET = '1x0000000000000000000000000000000AA';
    reply(true, { success: true, hostname: 'example.com' });
    expect(await verifyTurnstile('token', '1.2.3.4', { hostnames: ['chisper.qvantor.org'] })).toBe(true);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('tells its refusals by our fault as `fn`', async () => {
    reply(true, { success: false, 'error-codes': ['invalid-input-secret'] });
    expect(await verifyTurnstile('token', '1.2.3.4', { fn: 'auth' })).toBe(false);
    expect(reportErrorMock.mock.calls.map(([, report]) => report)).toEqual([
      { fn: 'auth', fingerprint: 'server:turnstile:invalid-input-secret' },
    ]);
  });

  it('throws without the secret', async () => {
    delete process.env.TURNSTILE_SECRET;
    await expect(verifyTurnstile('token', '1.2.3.4')).rejects.toThrow('TURNSTILE_SECRET');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
