import { purgeCache } from '@netlify/functions';
import type { BetterAuthOptions } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { type Auth, createAuth } from '../utils/auth';
import { hashSessionTokens } from '../utils/auth-adapter';
import { MailError } from '../utils/auth-mail';
import { sha256 } from '../utils/http';
import { reportError } from '../utils/report';
import handler, { config } from '../functions/auth.mjs';
import { createFakeSql } from './fake-sql';
import { context, IP_HASH, IP_SALT, SESSION_SECRET as SECRET, sessionCookie, settled, SITE } from './helpers';

// The function with Better Auth itself (utils/auth.ts) on its memory adapter behind our hashing of the tokens; the
// DB of our limits and of the presets of a deleted account is the fake one
const mockSql = createFakeSql();
jest.mock('../utils/db', () => ({ db: () => mockSql.sql }));
jest.mock('@netlify/functions', () => ({ purgeCache: jest.fn() }));
// what goes to Error Tracking: its calls (the reporter itself has its spec, report.spec.ts)
jest.mock('../utils/report', () => ({ ...jest.requireActual('../utils/report'), reportError: jest.fn() }));
const mockInstance: { auth: Auth | null; google: boolean } = { auth: null, google: true };
jest.mock('../utils/auth-instance', () => ({
  getAuth: () => mockInstance.auth,
  hasGoogle: () => mockInstance.google,
}));

const purgeCacheMock = purgeCache as jest.Mock;
const reportErrorMock = reportError as jest.Mock;
// the reports so far: the function, the fingerprint (and the level of a warning)
const reported = () => reportErrorMock.mock.calls.map(([, report]) => report);
const fingerprints = () => reported().map(({ fingerprint }) => fingerprint);

const OTHER_SITE = 'https://waveform.playtronica.com';
// Turnstile's test secret: its answer is the fake siteverify below
const TURNSTILE_SECRET = '1x0000000000000000000000000000000AA';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const EMAIL = 'Someone@Example.com';
const ADDRESS = 'someone@example.com';
const DAY = 24 * 60 * 60 * 1000;
const EMAIL_KEY = sha256(`email:${ADDRESS}:${IP_SALT}`);
// the moment the fake DB gives the attempts it writes
const AT = '2026-12-17 10:00:00.123456+00';

type Rows = Record<string, unknown>[];
let memory: Record<'users' | 'sessions' | 'accounts' | 'verifications', Rows>;
const mails: { email: string; code: string }[] = [];
let mailFails = false;
// what a failed email throws (none: an Error that names the address and the code)
let mailFailure: Error | null = null;
let turnstile: { success: boolean; 'error-codes'?: string[] } = { success: true };
let googleProfile: Record<string, unknown>;
const fetched: string[] = [];
// what ran while a transaction of the DB was open, its locks held: 'captcha', 'email'
const heldOver: string[] = [];

const jwt = (payload: Record<string, unknown>) =>
  [{ alg: 'RS256', typ: 'JWT' }, payload]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.') + '.signature';

beforeEach(() => {
  process.env.BETTER_AUTH_URL = SITE;
  process.env.BETTER_AUTH_SECRET = SECRET;
  process.env.IP_HASH_SALT = IP_SALT;
  process.env.TURNSTILE_SECRET = TURNSTILE_SECRET;
  memory = { users: [], sessions: [], accounts: [], verifications: [] };
  mails.length = 0;
  mailFails = false;
  mailFailure = null;
  turnstile = { success: true };
  reportErrorMock.mockReset().mockResolvedValue(undefined);
  fetched.length = 0;
  heldOver.length = 0;
  googleProfile = {
    sub: 'google-1',
    email: ADDRESS,
    email_verified: true,
    name: 'Some One',
    picture: 'https://lh3.googleusercontent.com/picture',
  };
  mockInstance.google = true;
  mockInstance.auth = createAuth({
    baseURL: SITE,
    secret: SECRET,
    google: { clientId: 'google-id', clientSecret: 'google-secret' },
    database: (options: BetterAuthOptions) => hashSessionTokens(memoryAdapter(memory)(options)),
    sendCode: async (email, code) => {
      if (mockSql.inTransaction()) heldOver.push('email');
      if (mailFails) throw mailFailure ?? new Error(`the mail to ${email} with ${code} failed`);
      mails.push({ email, code });
    },
  });
  mockSql.reset();
  mockSql.respond(/WHERE kind = 'email'/, [{ day: 0, since: null }]);
  mockSql.respond(/AS count FROM auth_attempts/, [{ count: 0 }]);
  mockSql.respond(/AS hour, count/, [{ hour: 0, day: 0 }]);
  mockSql.respond(/AS total FROM auth_attempts/, [{ total: 0 }]);
  mockSql.respond(/^INSERT INTO auth_attempts/, [{ at: AT }]);
  purgeCacheMock.mockReset();
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    fetched.push(url);
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      if (mockSql.inTransaction()) heldOver.push('captcha');
      return Response.json(turnstile);
    }
    if (url === 'https://oauth2.googleapis.com/token')
      return Response.json({
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        id_token: jwt(googleProfile),
        expires_in: 3600,
        token_type: 'Bearer',
        scope: 'openid email profile',
      });
    throw new Error(`unexpected fetch of ${url}`);
  });
});

afterEach(() => jest.restoreAllMocks());

interface Options {
  origin?: string | null;
  cookie?: string;
  captcha?: string;
  body?: unknown;
  site?: string;
}

const call = async (
  method: string,
  path: string,
  { origin = SITE, cookie, captcha, body, site = SITE }: Options = {}
) => {
  const headers = new Headers();
  if (origin) headers.set('origin', origin);
  if (cookie) headers.set('cookie', cookie);
  if (captcha) headers.set('x-captcha-response', captcha);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const response = await handler(
    new Request(`${site}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    context
  );
  await settled();
  const text = await response.text();
  let json: Record<string, unknown> | undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return {
    status: response.status,
    headers: response.headers,
    cookies: response.headers.getSetCookie(),
    json,
    text,
  };
};

// the cookies of an answer as a Cookie header
const jar = (cookies: string[]) =>
  cookies
    .map((cookie) => cookie.split(';')[0])
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

const sessionCookieOf = (cookies: string[]) =>
  cookies.find((cookie) => cookie.startsWith('__Secure-chisper.session_token='));

const sendCode = (email = EMAIL, options: Options = {}) =>
  call('POST', '/api/auth/email-otp/send-verification-otp', {
    captcha: 'token',
    body: { email },
    ...options,
  });

const checkCode = (code: string, email = EMAIL, options: Options = {}) =>
  call('POST', '/api/auth/sign-in/email-otp', { captcha: 'token', body: { email, otp: code }, ...options });

const lastCode = () => mails[mails.length - 1].code;

// the attempts the fake DB keeps: those written less those taken back (by their kind, key and moment)
const kept = () => {
  const rows = mockSql.find(/^INSERT INTO auth_attempts/).map(({ values }) => [...values, AT].join(' '));
  for (const { values } of mockSql.find(/^DELETE FROM auth_attempts WHERE ctid/)) {
    const index = rows.indexOf(values.join(' '));
    if (index >= 0) rows.splice(index, 1);
  }
  return rows;
};

// signed in by a code: the Cookie header of its session
const signIn = async (email = EMAIL) => {
  await sendCode(email);
  const { cookies } = await checkCode(lastCode(), email);
  return jar(cookies);
};

const tokenOfCookie = (cookie: string) =>
  decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('=')).split('.')[0];

// our deletions of a session by the hash of its token (the fake DB) done in the memory of Better Auth too
const deletingSessions = () =>
  mockSql.respond(/^DELETE FROM sessions WHERE token/, (query) => {
    memory.sessions = memory.sessions.filter(({ token }) => token !== query.values[0]);
    return [];
  });

const sessionDeletions = () =>
  mockSql.find(/^DELETE FROM sessions/).map(({ text, values }) => [text, values]);

it('is routed to the API of Better Auth, /api/me and the pages of the sign-in with Google', () => {
  expect(config.path).toEqual(['/api/auth/*', '/api/me', '/auth/google', '/auth/done', '/auth/done.js']);
});

describe('routing', () => {
  it.each([
    ['GET', '/api/auth/get-session'],
    ['GET', '/api/auth/list-sessions'],
    ['POST', '/api/auth/revoke-sessions'],
    ['POST', '/api/auth/update-user'],
    ['POST', '/api/auth/change-email'],
    ['POST', '/api/auth/sign-in/social'],
    ['POST', '/api/auth/link-social'],
    ['GET', '/api/auth/list-accounts'],
    ['POST', '/api/auth/get-access-token'],
    ['POST', '/api/auth/email-otp/get-verification-otp'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/error'],
  ])('answers 404 to a route of Better Auth the synth has no use for: %s %s', async (method, path) => {
    const { status, json } = await call(method, path, { body: method === 'POST' ? {} : undefined });
    expect(status).toBe(404);
    expect(json).toEqual({ code: 'NOT_FOUND', message: 'Not found' });
  });

  it('answers 405 to another method', async () => {
    expect((await call('GET', '/api/auth/sign-out')).status).toBe(405);
    expect((await call('POST', '/api/me', { body: {} })).status).toBe(405);
  });

  it.each([null, 'https://evil.example', 'http://chisper.qvantor.org'])(
    'refuses a write from another origin (%s) with 403, before anything else',
    async (origin) => {
      const cookie = await signIn();
      mockSql.reset();
      const { status, json } = await call('POST', '/api/auth/delete-user', { origin, cookie, body: {} });
      expect(status).toBe(403);
      expect(json?.code).toBe('INVALID_ORIGIN');
      expect(mockSql.queries).toEqual([]);
      expect(memory.users).toHaveLength(1);
    }
  );

  it('takes writes from both sites', async () => {
    expect((await sendCode(EMAIL, { origin: OTHER_SITE, site: OTHER_SITE })).status).toBe(200);
  });

  it('answers 503 without accounts (a deploy preview), the window of Google ends on its page', async () => {
    mockInstance.auth = null;
    expect((await call('GET', '/api/me')).status).toBe(503);
    expect((await sendCode()).status).toBe(503);
    const google = await call('GET', '/auth/google');
    expect(google.status).toBe(302);
    expect(google.headers.get('location')).toBe('/auth/done?error=unavailable');
  });

  it('keeps every answer private: no-store, no CORS', async () => {
    for (const answer of [
      await sendCode(),
      await call('GET', '/api/me'),
      await call('GET', '/api/auth/nothing'),
    ]) {
      expect(answer.headers.get('cache-control')).toBe('private, no-store');
      expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    }
  });
});

describe('POST /api/auth/email-otp/send-verification-otp', () => {
  it('emails a code of 6 digits and answers only that it did', async () => {
    const { status, json, cookies } = await sendCode();
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    expect(cookies).toEqual([]);
    expect(mails).toEqual([{ email: ADDRESS, code: expect.stringMatching(/^\d{6}$/) }]);
  });

  it('answers an address of an account as a new one', async () => {
    await signIn();
    const { status, json } = await sendCode();
    expect({ status, json }).toEqual({ status: 200, json: { ok: true } });
    expect(mails).toHaveLength(2);
  });

  it('keeps neither the address nor the code in the DB: their HMACs by the secret', async () => {
    await sendCode();
    expect(memory.verifications).toHaveLength(1);
    const stored = JSON.stringify(memory.verifications);
    expect(stored).not.toContain(ADDRESS);
    expect(stored).not.toContain(lastCode());
    expect(stored).not.toContain(sha256(lastCode()));
  });

  it('counts the code against the address and the IP, as salted hashes', async () => {
    await sendCode();
    const inserts = mockSql.find(/^INSERT INTO auth_attempts/).map(({ values }) => values);
    expect(inserts).toEqual([
      ['email', EMAIL_KEY],
      ['send', IP_HASH],
    ]);
    expect(JSON.stringify(mockSql.queries)).not.toContain(ADDRESS);
  });

  it('counts and writes in one transaction under the locks of the address then of the IP, let go before the code goes', async () => {
    expect((await sendCode()).status).toBe(200);
    expect(mails).toHaveLength(1);
    expect(fetched.filter((url) => url.startsWith('https://challenges.cloudflare.com/'))).toHaveLength(1);
    // the captcha and the email (up to 10 s and 8 s) never hold the locks: a send from the same IP doesn't wait
    expect(heldOver).toEqual([]);
    const limits = mockSql.queries.filter(({ text }) => /auth_attempts|pg_advisory|lock_timeout/.test(text));
    expect(limits.every(({ transaction }) => transaction)).toBe(true);
    expect(limits.map(({ text, values }) => [text.split(' ')[0], ...values.slice(0, 2)])).toEqual([
      ['SELECT', '5s'],
      ['SELECT', `email:${EMAIL_KEY}`],
      ['SELECT', `send:${IP_HASH}`],
      ['SELECT', EMAIL_KEY],
      ['SELECT', IP_HASH],
      ['SELECT'],
      ['INSERT', 'email', EMAIL_KEY],
      ['INSERT', 'send', IP_HASH],
    ]);
    expect(limits[0].text).toBe("SELECT set_config('lock_timeout', $1, true)");
    expect(limits[1].text).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
    // (a request at once waits for the locks: it counts this code)
    expect(mockSql.find(/^DELETE FROM auth_attempts/)).toEqual([]);
  });

  it('takes back the code that didn’t go out: its rows of that moment deleted, one of each, out of the transaction', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mailFails = true;
    expect((await sendCode()).status).toBe(502);
    const deletes = mockSql.find(/^DELETE FROM auth_attempts/);
    expect(deletes.map(({ text, values, transaction }) => [text, values, transaction])).toEqual(
      [
        ['email', EMAIL_KEY],
        ['send', IP_HASH],
      ].map((values) => [
        'DELETE FROM auth_attempts WHERE ctid = ( SELECT ctid FROM auth_attempts ' +
          'WHERE kind = $1 AND key_hash = $2 AND created_at = $3::timestamptz LIMIT 1)',
        [...values, AT],
        false,
      ])
    );
    const [insert] = mockSql.find(/^INSERT INTO auth_attempts/);
    expect(insert.text).toBe(
      'INSERT INTO auth_attempts (kind, key_hash) VALUES ($1, $2) RETURNING created_at::text AS at'
    );
    expect(kept()).toEqual([]);
  });

  it('takes back the code where the send throws, and answers 500', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const auth = mockInstance.auth as Auth;
    jest.spyOn(auth, 'handler').mockRejectedValue(new Error('down'));
    expect((await sendCode()).status).toBe(500);
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toHaveLength(2);
    expect(kept()).toEqual([]);
  });

  it('answers as it would where the code can’t be taken back: it stays counted, logged and told', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockSql.respond(/^DELETE FROM auth_attempts/, new Error('connection lost'));
    mailFails = true;
    const { status, json } = await sendCode();
    expect(status).toBe(502);
    expect(json?.code).toBe('EMAIL_NOT_SENT');
    expect(reported()).toEqual([
      { fn: 'auth', fingerprint: 'server:auth:mail:Error' },
      { fn: 'auth', fingerprint: 'server:auth:release:Error' },
    ]);
    expect(error.mock.calls).toContainEqual(['[auth] the attempts of a code not sent stay counted: Error']);
  });

  it('takes Turnstile on every code: none is 400, a failed one 403, no email', async () => {
    const missing = await sendCode(EMAIL, { captcha: undefined });
    expect(missing.status).toBe(400);
    expect(missing.json?.code).toBe('MISSING_RESPONSE');
    turnstile = { success: false };
    const failed = await sendCode();
    expect(failed.status).toBe(403);
    expect(failed.json?.code).toBe('VERIFICATION_FAILED');
    expect(mails).toEqual([]);
    // the visitor's token: nothing to tell
    expect(reported()).toEqual([]);
  });

  it('counts nothing for a code without a token Turnstile takes: one who knows an address can’t hold its codes back', async () => {
    await sendCode(EMAIL, { captcha: undefined });
    turnstile = { success: false };
    await sendCode();
    // no lock, no count, no row: the next request for the address finds nothing of them
    expect(mockSql.find(/auth_attempts|pg_advisory|lock_timeout/)).toEqual([]);
    turnstile = { success: true };
    expect((await sendCode()).status).toBe(200);
    expect(mails).toHaveLength(1);
  });

  it('tells Error Tracking a check that Turnstile refused by our fault (our secret), not the visitor’s', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    turnstile = { success: false, 'error-codes': ['invalid-input-secret'] };
    expect((await sendCode()).status).toBe(403);
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:turnstile:invalid-input-secret' }]);
    reportErrorMock.mockClear();
    turnstile = { success: false, 'error-codes': ['timeout-or-duplicate'] };
    expect((await sendCode()).status).toBe(403);
    expect(reported()).toEqual([]);
  });

  it('sends one code a minute to an address: 429 with the seconds to wait, its token checked first', async () => {
    mockSql.respond(/WHERE kind = 'email'/, [{ day: 1, since: 21.5 }]);
    const { status, json } = await sendCode();
    expect(status).toBe(429);
    expect(json).toEqual({ code: 'TOO_SOON', message: expect.any(String), retryAfter: 39 });
    expect(fetched).toEqual([SITEVERIFY]);
    expect(mails).toEqual([]);
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toEqual([]);
  });

  it('sends 10 codes a day to an address', async () => {
    mockSql.respond(/WHERE kind = 'email'/, [{ day: 10, since: 3600 }]);
    const { status, json } = await sendCode();
    expect(status).toBe(429);
    expect(json?.code).toBe('TOO_MANY_EMAILS');
    expect(mails).toEqual([]);
  });

  it('sends 10 codes an hour from an IP', async () => {
    mockSql.respond(/AS hour, count/, [{ hour: 10, day: 10 }]);
    const { status, json } = await sendCode();
    expect(status).toBe(429);
    expect(json?.code).toBe('TOO_MANY_REQUESTS');
    const [count] = mockSql.find(/AS hour, count/);
    expect(count.text).toMatch(
      /WHERE kind = 'send' AND key_hash = \$1 AND created_at > now\(\) - interval '1 day'$/
    );
    expect(count.values).toEqual([IP_HASH]);
    expect(mails).toEqual([]);
  });

  it('sends 20 codes a day from an IP, however they spread over the hours', async () => {
    mockSql.respond(/AS hour, count/, [{ hour: 0, day: 20 }]);
    const { status, json } = await sendCode();
    expect(status).toBe(429);
    expect(json?.code).toBe('TOO_MANY_REQUESTS');
    expect(fetched).toEqual([SITEVERIFY]);
    expect(mails).toEqual([]);
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toEqual([]);
    mockSql.respond(/AS hour, count/, [{ hour: 9, day: 19 }]);
    expect((await sendCode()).status).toBe(200);
  });

  it('sends 100 codes a day from every IP together: then none until tomorrow, said in the log', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockSql.respond(/AS total FROM auth_attempts/, [{ total: 100 }]);
    const { status, json } = await sendCode();
    expect(status).toBe(429);
    expect(json).toEqual({ code: 'EMAILS_PAUSED', message: 'Sign-in emails are paused until tomorrow' });
    expect(fetched).toEqual([SITEVERIFY]);
    expect(mails).toEqual([]);
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toEqual([]);
    const [total] = mockSql.find(/AS total FROM auth_attempts/);
    expect(total.text).toBe(
      "SELECT count(*)::int AS total FROM auth_attempts WHERE kind = 'send' AND created_at > now() - interval '1 day'"
    );
    expect(total.transaction).toBe(true);
    expect(warn.mock.calls).toEqual([['[auth] 100 codes went out in a day: no more until tomorrow']]);
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:emails:paused' }]);
    expect(reportErrorMock.mock.calls[0][0].message).toBe(
      '100 codes went out in a day: no more until tomorrow'
    );
    reportErrorMock.mockClear();
    mockSql.respond(/AS total FROM auth_attempts/, [{ total: 99 }]);
    expect((await sendCode()).status).toBe(200);
    expect(reported()).toEqual([]);
  });

  it('warns Error Tracking with the code that reaches 80 of the 100 of the day, and with no other', async () => {
    mockSql.respond(/AS total FROM auth_attempts/, [{ total: 79 }]);
    expect((await sendCode()).status).toBe(200);
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:emails:quota', level: 'warning' }]);
    expect(reportErrorMock.mock.calls[0][0].message).toBe('80 of 100 codes of the day went out');
    for (const total of [78, 80]) {
      reportErrorMock.mockClear();
      mockSql.respond(/AS total FROM auth_attempts/, [{ total }]);
      expect((await sendCode(`n${total}@example.com`)).status).toBe(200);
      expect(reported()).toEqual([]);
    }
  });

  it('warns of nothing where the code that would reach 80 didn’t go out', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockSql.respond(/AS total FROM auth_attempts/, [{ total: 79 }]);
    mailFails = true;
    expect((await sendCode()).status).toBe(502);
    expect(fingerprints()).toEqual(['server:auth:mail:Error']);
  });

  it('answers 502 when the email didn’t go out, counts nothing and logs neither the address nor the code', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mailFails = true;
    const { status, json } = await sendCode();
    expect(status).toBe(502);
    expect(json).toEqual({ code: 'EMAIL_NOT_SENT', message: 'The email was not sent' });
    expect(kept()).toEqual([]);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(ADDRESS);
    expect(logged).not.toMatch(/\d{6}/);
    // the cause in Error Tracking (the reporter scrubs its message: report.spec.ts)
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:mail:Error' }]);
  });

  it.each([
    [new MailError(429), 'server:auth:mail:429'],
    [new MailError(401), 'server:auth:mail:401'],
    [new MailError(null), 'server:auth:mail:unreachable'],
    [new MailError(null, 'unconfigured'), 'server:auth:mail:unconfigured'],
  ])('tells Error Tracking why the email didn’t go out: %s', async (failure, fingerprint) => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mailFails = true;
    mailFailure = failure;
    expect((await sendCode()).status).toBe(502);
    expect(reported()).toEqual([{ fn: 'auth', fingerprint }]);
    expect(reportErrorMock.mock.calls[0][0]).toBe(failure);
  });

  it('refuses what is not an address with 400', async () => {
    expect((await sendCode('nobody')).status).toBe(400);
    expect((await call('POST', '/api/auth/email-otp/send-verification-otp', { body: 'x' })).status).toBe(400);
    expect(mails).toEqual([]);
  });
});

describe('POST /api/auth/sign-in/email-otp', () => {
  // (of the API alone: the requests the site passes to other services, /stave/* to PostHog, never carry it)
  it('signs in by the code: a cookie of the session, HttpOnly, Secure, Lax, of this host and /api, for 30 days', async () => {
    await sendCode();
    const { status, json, cookies } = await checkCode(lastCode());
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    const cookie = sessionCookieOf(cookies);
    expect(cookie).toMatch(
      /^__Secure-chisper\.session_token=[^;]+; Max-Age=2592000; Path=\/api; HttpOnly; Secure; SameSite=Lax$/
    );
    expect(cookie).not.toMatch(/Domain/i);
  });

  it('keeps the hash of the token of the session alone, no IP nor user agent; the user by its address', async () => {
    await sendCode();
    const { cookies } = await checkCode(lastCode());
    const token = tokenOfCookie(sessionCookieOf(cookies) as string);
    expect(memory.sessions).toHaveLength(1);
    const [session] = memory.sessions;
    expect(session['token']).toBe(sha256(token));
    expect(JSON.stringify(memory)).not.toContain(token);
    expect(session['ip_address']).toBeNull();
    expect(session['user_agent']).toBeNull();
    expect(session['method']).toBe('email');
    expect(memory.users).toEqual([
      expect.objectContaining({ email: ADDRESS, email_verified: true, name: '', image: null }),
    ]);
  });

  it('signs in with a new token every time', async () => {
    const first = await signIn();
    const second = await signIn();
    expect(tokenOfCookie(first)).not.toBe(tokenOfCookie(second));
    expect(memory.sessions).toHaveLength(2);
    expect(memory.users).toHaveLength(1);
  });

  it('ends the session of the cookie it replaces: a copy of that cookie signs in no more', async () => {
    deletingSessions();
    const before = await signIn();
    await sendCode();
    const { status, cookies } = await checkCode(lastCode(), EMAIL, { cookie: before });
    expect(status).toBe(200);
    expect(sessionDeletions()).toEqual([
      ['DELETE FROM sessions WHERE token = $1', [sha256(tokenOfCookie(before))]],
    ]);
    expect((await call('GET', '/api/me', { cookie: before })).status).toBe(401);
    expect((await call('GET', '/api/me', { cookie: jar(cookies) })).status).toBe(200);
  });

  it('leaves the session of the cookie be where the code is wrong', async () => {
    const before = await signIn();
    await sendCode();
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    expect((await checkCode(wrong, EMAIL, { cookie: before })).json?.code).toBe('INVALID_OTP');
    expect(sessionDeletions()).toEqual([]);
    expect((await call('GET', '/api/me', { cookie: before })).status).toBe(200);
  });

  it('answers a failure of that as an error, without the cookie of the new session', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const before = await signIn();
    mockSql.respond(/^DELETE FROM sessions/, new Error('the DB is down'));
    await sendCode();
    const { status, json, cookies } = await checkCode(lastCode(), EMAIL, { cookie: before });
    expect(status).toBe(500);
    expect(json?.code).toBe('FAILED');
    expect(cookies).toEqual([]);
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:Error' }]);
  });

  it('takes the address and the code alone', async () => {
    await sendCode();
    await call('POST', '/api/auth/sign-in/email-otp', {
      captcha: 'token',
      body: { email: EMAIL, otp: lastCode(), name: 'Admin', image: 'https://evil.example/x.png' },
    });
    expect(memory.users[0]).toEqual(expect.objectContaining({ name: '', image: null }));
  });

  it('takes a code once', async () => {
    await sendCode();
    const code = lastCode();
    expect((await checkCode(code)).status).toBe(200);
    const again = await checkCode(code);
    expect(again.status).toBe(400);
    expect(again.json?.code).toBe('INVALID_OTP');
  });

  it('takes the latest code alone', async () => {
    await sendCode();
    const first = lastCode();
    await sendCode();
    if (first !== lastCode()) expect((await checkCode(first)).json?.code).toBe('INVALID_OTP');
    expect((await checkCode(lastCode())).status).toBe(200);
  });

  it('takes a code for 10 minutes', async () => {
    await sendCode();
    const [verification] = memory.verifications;
    expect((verification['expires_at'] as Date).getTime() - Date.now()).toBeGreaterThan(599_000);
    expect((verification['expires_at'] as Date).getTime() - Date.now()).toBeLessThanOrEqual(600_000);
    verification['expires_at'] = new Date(Date.now() - 1000);
    const { status, json } = await checkCode(lastCode());
    expect(status).toBe(400);
    expect(json?.code).toBe('OTP_EXPIRED');
  });

  it('takes Turnstile on every check: none is 400, a failed one 403, neither spends a try of the code', async () => {
    await sendCode();
    // (the queries of the checks alone)
    mockSql.queries.length = 0;
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) {
      const missing = await checkCode(wrong, EMAIL, { captcha: undefined });
      expect(missing.status).toBe(400);
      expect(missing.json?.code).toBe('MISSING_RESPONSE');
    }
    turnstile = { success: false };
    for (let i = 0; i < 3; i++) {
      const failed = await checkCode(wrong);
      expect(failed.status).toBe(403);
      expect(failed.json?.code).toBe('VERIFICATION_FAILED');
    }
    // nor a check of the IP: no lock, no count, no row
    expect(mockSql.find(/auth_attempts|pg_advisory|lock_timeout/)).toEqual([]);
    // (a stranger who knows the address: the code of its owner works on)
    turnstile = { success: true };
    expect((await checkCode(lastCode())).status).toBe(200);
  });

  it('takes 3 tries of a code: then not even the right one', async () => {
    await sendCode();
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) expect((await checkCode(wrong)).json?.code).toBe('INVALID_OTP');
    const { status, json } = await checkCode(lastCode());
    expect(status).toBe(403);
    expect(json?.code).toBe('TOO_MANY_ATTEMPTS');
    expect(memory.sessions).toEqual([]);
  });

  it('checks 30 codes an hour from an IP, each counted at once under the lock of the IP', async () => {
    await checkCode('123456');
    expect(mockSql.find(/^INSERT INTO auth_attempts/).map(({ values }) => values)).toEqual([
      ['check', IP_HASH],
    ]);
    expect(mockSql.find(/pg_advisory_xact_lock/).map(({ values }) => values)).toEqual([[`check:${IP_HASH}`]]);
    expect(mockSql.find(/auth_attempts|pg_advisory/).every(({ transaction }) => transaction)).toBe(true);
    mockSql.respond(/AS count FROM auth_attempts/, (query) => [
      { count: query.values[0] === 'check' ? 30 : 0 },
    ]);
    const { status, json } = await checkCode('123456');
    expect(status).toBe(429);
    expect(json?.code).toBe('TOO_MANY_REQUESTS');
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toHaveLength(1);
  });

  it('refuses what is not a code of 6 digits with 400', async () => {
    expect((await checkCode('12345')).status).toBe(400);
    expect((await checkCode('abcdef')).status).toBe(400);
  });
});

describe('GET /api/me', () => {
  it('is the user of the session: its address, its name, how it signed in', async () => {
    const cookie = await signIn();
    const { status, json, headers } = await call('GET', '/api/me', { cookie, origin: null });
    expect(status).toBe(200);
    expect(json).toEqual({ email: ADDRESS, name: null, method: 'email' });
    expect(headers.get('cache-control')).toBe('private, no-store');
  });

  it('answers 401 without a session, without asking anything', async () => {
    const { status } = await call('GET', '/api/me', { origin: null });
    expect(status).toBe(401);
  });

  it('signs no one in with the token of a dump (its hash) nor with a cookie of another secret', async () => {
    await signIn();
    const hash = memory.sessions[0]['token'] as string;
    expect((await call('GET', '/api/me', { cookie: sessionCookie(hash) })).status).toBe(401);
    expect((await call('GET', '/api/me', { cookie: sessionCookie(hash, 'other') })).status).toBe(401);
  });

  it('renews the session once a day, its cookie with it', async () => {
    const cookie = await signIn();
    expect((await call('GET', '/api/me', { cookie })).cookies).toEqual([]);
    const [session] = memory.sessions;
    session['expires_at'] = new Date(Date.now() + 28 * DAY);
    session['updated_at'] = new Date(Date.now() - 2 * DAY);
    const { status, cookies } = await call('GET', '/api/me', { cookie });
    expect(status).toBe(200);
    expect(sessionCookieOf(cookies)).toMatch(/Max-Age=2592000/);
    expect((memory.sessions[0]['expires_at'] as Date).getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('answers 401 to an expired session', async () => {
    const cookie = await signIn();
    memory.sessions[0]['expires_at'] = new Date(Date.now() - 1000);
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401);
  });

  it('answers a failure of the DB as an error, never as no session (the synth would forget its sign-in)', async () => {
    const cookie = await signIn();
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    memory.sessions = null as unknown as Rows;
    const { status, json, headers } = await call('GET', '/api/me', { cookie });
    expect(status).toBe(500);
    expect(json).toEqual({ code: 'FAILED_TO_GET_SESSION', message: expect.any(String) });
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.stringify(error.mock.calls)).not.toContain(ADDRESS);
    // what Better Auth logged as an error, its cause (not the code it logs after it: its answer tells that)
    expect(fingerprints()).toEqual([
      'server:auth:better-auth:MemoryAdapter Model sessions not found in the DB',
    ]);
    expect(JSON.stringify(reportErrorMock.mock.calls)).not.toContain(ADDRESS);
  });
});

describe('POST /api/auth/sign-out', () => {
  it('deletes the session: its cookie signs in no more', async () => {
    const cookie = await signIn();
    const { status, json, cookies } = await call('POST', '/api/auth/sign-out', { cookie, body: {} });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    expect(sessionCookieOf(cookies)).toMatch(/Max-Age=0; Path=\/api;/);
    expect(memory.sessions).toEqual([]);
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401);
  });

  it('deletes its row itself too (Better Auth answers 200 where its deletion failed), by the hash of the token', async () => {
    const cookie = await signIn();
    await call('POST', '/api/auth/sign-out', { cookie, body: {} });
    expect(mockSql.find(/^DELETE FROM sessions/).map(({ text, values }) => [text, values])).toEqual([
      ['DELETE FROM sessions WHERE token = $1', [sha256(tokenOfCookie(cookie))]],
    ]);
  });

  it('answers a failure of that as an error, the cookie as it was: the page stays signed in and tries again', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const cookie = await signIn();
    mockSql.respond(/^DELETE FROM sessions/, new Error('the DB is down'));
    const { status, json, cookies } = await call('POST', '/api/auth/sign-out', { cookie, body: {} });
    expect(status).toBe(500);
    expect(json?.code).toBe('FAILED');
    expect(cookies).toEqual([]);
  });
});

describe('POST /api/auth/delete-user', () => {
  const PRESET = '0b5c7c8e-4a52-4d7e-9b0e-1f2a3b4c5d6e';
  const CLIP = '7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6';

  // the fake DB of the transaction of the deletion over the memory of Better Auth: the user locked where it is, the
  // codes deleted by their identifier, the user with its sessions and accounts (their foreign keys)
  beforeEach(() => {
    mockSql.respond(/^SELECT id FROM users WHERE id = \$1 FOR UPDATE/, (query) =>
      memory.users.filter(({ id }) => id === query.values[0]).map(({ id }) => ({ id }))
    );
    mockSql.respond(/^SELECT id FROM presets WHERE owner_id/, [{ id: PRESET }]);
    mockSql.respond(/^SELECT id FROM clips WHERE owner_id = \$1$/, [{ id: CLIP }]);
    mockSql.respond(/^DELETE FROM verifications WHERE identifier/, (query) => {
      memory.verifications = memory.verifications.filter(({ identifier }) => identifier !== query.values[0]);
      return [];
    });
    mockSql.respond(/^DELETE FROM users WHERE id/, (query) => {
      const of = ({ user_id }: Record<string, unknown>) => user_id !== query.values[0];
      memory.users = memory.users.filter(({ id }) => id !== query.values[0]);
      memory.sessions = memory.sessions.filter(of);
      memory.accounts = memory.accounts.filter(of);
      return [];
    });
  });

  // (a preset of the synth or of a pack, a clip a pack or a preset of another plays stay, of no one: the UPDATEs before
  // the cascade)
  it('deletes the account with its sessions, accounts and codes in one transaction, then purges its presets and clips', async () => {
    const cookie = await signIn();
    await sendCode();
    const other = await signIn('other@example.com');
    const userId = memory.users[0]['id'];
    const before = mockSql.queries.length;
    const { status, json, cookies } = await call('POST', '/api/auth/delete-user', { cookie, body: {} });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, presets: [PRESET], clips: [CLIP] });
    expect(sessionCookieOf(cookies)).toMatch(/Max-Age=0/);
    expect(memory.users.map(({ email }) => email)).toEqual(['other@example.com']);
    expect(memory.sessions.map(({ user_id }) => user_id)).not.toContain(userId);
    expect(memory.verifications).toEqual([]);
    // the user locked first, then its clips: a save under it waits and fails with it, a preset of someone else that
    // takes one of its clips waits for the check
    const queries = mockSql.queries.slice(before);
    expect(queries.every(({ transaction }) => transaction)).toBe(true);
    expect(queries.map(({ text, values }) => [text, values])).toEqual([
      ['SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]],
      ['SELECT id FROM clips WHERE owner_id = $1 ORDER BY id FOR UPDATE', [userId]],
      [
        'UPDATE presets SET owner_id = NULL, hidden = true WHERE owner_id = $1 AND (factory OR ' +
          'EXISTS (SELECT 1 FROM pack_items WHERE preset_id = presets.id)) AND private RETURNING id',
        [userId],
      ],
      [
        'UPDATE presets SET owner_id = NULL WHERE owner_id = $1 AND (factory OR EXISTS ' +
          '(SELECT 1 FROM pack_items WHERE preset_id = presets.id))',
        [userId],
      ],
      [
        'UPDATE clips SET owner_id = NULL WHERE owner_id = $1 AND NOT private AND ( ' +
          'EXISTS (SELECT 1 FROM pack_items WHERE clip_id = clips.id) ' +
          'OR EXISTS ( SELECT 1 FROM presets WHERE clip_id = clips.id AND owner_id IS DISTINCT FROM $2 ' +
          'AND id <> ALL($3::uuid[])))',
        [userId, userId, []],
      ],
      ['SELECT id FROM presets WHERE owner_id = $1', [userId]],
      ['SELECT id FROM clips WHERE owner_id = $1', [userId]],
      ['DELETE FROM verifications WHERE identifier = $1', [expect.any(String)]],
      ['DELETE FROM users WHERE id = $1', [userId]],
    ]);
    expect(JSON.stringify(queries)).not.toContain(ADDRESS);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${PRESET}`, `clip-${CLIP}`] });
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401);
    expect((await call('GET', '/api/me', { cookie: other })).status).toBe(200);
  });

  // (a preset of the synth or of a pack the account made private: of no one, hidden and private, as deleted to everyone:
  // it holds neither a public name nor a public sound, a private row of no one is a hidden one alone)
  it('keeps a private preset of the site hidden, of no one, its private clip deleted with the account', async () => {
    const cookie = await signIn();
    const userId = memory.users[0]['id'];
    const KEPT = '8e1f7d2b-3c4d-4e5f-9a01-b2c3d4e5f607';
    mockSql.respond(/^UPDATE presets SET owner_id = NULL, hidden = true/, [{ id: KEPT }]);
    const before = mockSql.queries.length;
    const { status } = await call('POST', '/api/auth/delete-user', { cookie, body: {} });
    expect(status).toBe(200);
    const texts = mockSql.queries.slice(before).map(({ text, values }) => [text, values]);
    // (no free name looked for: it holds none)
    expect(texts.some(([text]) => String(text).includes('lower(name)'))).toBe(false);
    // its clip (private: no public preset nor a pack opens with it) stays of the account, deleted with it; a public
    // one a preset of no one opens with stays, but where that preset is the one hidden
    const [, values] =
      texts.find(([text]) => String(text).startsWith('UPDATE clips SET owner_id = NULL')) ?? [];
    expect(values).toEqual([userId, userId, [KEPT]]);
  });

  it('deletes the account of a sign-in with Google with its account', async () => {
    const { cookies } = await (async () => {
      const started = await call('GET', '/auth/google', { origin: null });
      const location = new URL(started.headers.get('location') as string);
      const params = new URLSearchParams({
        code: 'google-code',
        state: location.searchParams.get('state') as string,
      });
      return call('GET', `/api/auth/callback/google?${params}`, {
        origin: null,
        cookie: jar(started.cookies),
      });
    })();
    expect(memory.accounts).toHaveLength(1);
    const { status } = await call('POST', '/api/auth/delete-user', { cookie: jar(cookies), body: {} });
    expect(status).toBe(200);
    expect(memory).toEqual(expect.objectContaining({ users: [], sessions: [], accounts: [] }));
  });

  it('answers the account deleted once its transaction is over, whatever Better Auth does after it', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const cookie = await signIn();
    mockSql.respond(/^DELETE FROM users WHERE id/, (query) => {
      memory.users = memory.users.filter(({ id }) => id !== query.values[0]);
      // Better Auth's own deletion of the sessions after it fails
      Reflect.deleteProperty(memory, 'sessions');
      return [];
    });
    const { status, json } = await call('POST', '/api/auth/delete-user', { cookie, body: {} });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, presets: [PRESET], clips: [CLIP] });
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${PRESET}`, `clip-${CLIP}`] });
  });

  it('deletes nothing and purges nothing where its transaction fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const cookie = await signIn();
    mockSql.respond(/^DELETE FROM users WHERE id/, new Error('the DB is down'));
    const { status } = await call('POST', '/api/auth/delete-user', { cookie, body: {} });
    expect(status).toBe(500);
    expect(memory.users).toHaveLength(1);
    expect(purgeCacheMock).not.toHaveBeenCalled();
    expect((await call('GET', '/api/me', { cookie })).status).toBe(200);
  });

  it('takes a sign-in of the last day: an older one answers SESSION_EXPIRED and deletes nothing', async () => {
    const cookie = await signIn();
    memory.sessions[0]['created_at'] = new Date(Date.now() - DAY - 1000);
    const { status, json } = await call('POST', '/api/auth/delete-user', { cookie, body: {} });
    expect(status).toBe(400);
    expect(json?.code).toBe('SESSION_EXPIRED');
    expect(memory.users).toHaveLength(1);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('deletes the user of the session alone, whatever the body says', async () => {
    const cookie = await signIn();
    await signIn('other@example.com');
    const otherId = memory.users[1]['id'];
    await call('POST', '/api/auth/delete-user', {
      cookie,
      body: { userId: otherId, token: 'x', password: 'y' },
    });
    expect(memory.users.map(({ id }) => id)).toEqual([otherId]);
  });

  it('answers 401 without a session', async () => {
    expect((await call('POST', '/api/auth/delete-user', { body: {} })).status).toBe(401);
  });
});

describe('the sign-in with Google', () => {
  const start = async (site = SITE) => {
    const answer = await call('GET', '/auth/google', { origin: null, site });
    return { ...answer, location: new URL(answer.headers.get('location') as string, site) };
  };

  // Google's answer to the callback with the state of a start (in a browser with the cookie of a session, `session`)
  const callback = async (query?: Record<string, string>, session?: string) => {
    const { location, cookies } = await start();
    const state = location.searchParams.get('state') as string;
    const params = new URLSearchParams(query ?? { code: 'google-code', state });
    if (query) params.set('state', state);
    const cookie = [jar(cookies), session].filter(Boolean).join('; ');
    return call('GET', `/api/auth/callback/google?${params}`, { origin: null, cookie });
  };

  it('starts at Google with a state and PKCE, its scopes openid email profile, the redirect of the site', async () => {
    const { status, location, cookies, headers } = await start();
    expect(status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const params = location.searchParams;
    expect(params.get('scope')?.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
    expect(params.get('redirect_uri')).toBe(`${SITE}/api/auth/callback/google`);
    expect(params.get('state')).toMatch(/.{16,}/);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/.{43}/);
    expect(cookies.length).toBeGreaterThan(0);
    expect(
      cookies.every(
        (cookie) =>
          cookie.startsWith('__Secure-chisper.') && /Path=\/api; HttpOnly; Secure; SameSite=Lax/.test(cookie)
      )
    ).toBe(true);
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(mockSql.find(/^INSERT INTO auth_attempts/).map(({ values }) => values)).toEqual([
      ['google', IP_HASH],
    ]);
  });

  it('is not on the other site (nothing wrong), nor without its client (told to Error Tracking)', async () => {
    expect((await start(OTHER_SITE)).location.pathname + (await start(OTHER_SITE)).location.search).toBe(
      '/auth/done?error=unavailable'
    );
    expect(reported()).toEqual([]);
    mockInstance.google = false;
    expect((await start()).location.search).toBe('?error=unavailable');
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:google:unconfigured' }]);
  });

  it('starts 30 sign-ins an hour from an IP, each counted at once under the lock of the IP', async () => {
    await start();
    expect(mockSql.find(/^INSERT INTO auth_attempts/).map(({ values }) => values)).toEqual([
      ['google', IP_HASH],
    ]);
    expect(mockSql.find(/pg_advisory_xact_lock/).map(({ values }) => values)).toEqual([
      [`google:${IP_HASH}`],
    ]);
    mockSql.respond(/AS count FROM auth_attempts/, [{ count: 30 }]);
    const { location } = await start();
    expect(location.pathname + location.search).toBe('/auth/done?error=too_many_requests');
    expect(mockSql.find(/^INSERT INTO auth_attempts/)).toHaveLength(1);
    // a limit: nothing wrong
    expect(reported()).toEqual([]);
  });

  it('signs in on its answer: the cookie of a session, then the page that tells the synth', async () => {
    const { status, headers, cookies } = await callback();
    expect(status).toBe(302);
    expect(headers.get('location')).toBe(`${SITE}/auth/done`);
    const cookie = sessionCookieOf(cookies) as string;
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const me = await call('GET', '/api/me', { cookie: jar([cookie]), origin: null });
    expect(me.json).toEqual({ email: ADDRESS, name: 'Some One', method: 'google' });
    expect(reported()).toEqual([]);
  });

  it('ends the session of the cookie it replaces', async () => {
    deletingSessions();
    const before = await signIn();
    const { headers, cookies } = await callback(undefined, before);
    expect(headers.get('location')).toBe(`${SITE}/auth/done`);
    expect(sessionCookieOf(cookies)).toBeDefined();
    expect(sessionDeletions()).toEqual([
      ['DELETE FROM sessions WHERE token = $1', [sha256(tokenOfCookie(before))]],
    ]);
    expect((await call('GET', '/api/me', { cookie: before })).status).toBe(401);
  });

  it('leaves it be on a refusal; a failure of its deletion ends the window as failed, signed in to nothing', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const before = await signIn();
    const refused = await callback({ error: 'access_denied' }, before);
    expect(refused.headers.get('location')).toMatch(/\/auth\/done\?error=access_denied/);
    expect(sessionDeletions()).toEqual([]);
    mockSql.respond(/^DELETE FROM sessions/, new Error('the DB is down'));
    const { headers, cookies } = await callback(undefined, before);
    expect(headers.get('location')).toBe('/auth/done?error=failed');
    expect(cookies).toEqual([]);
    expect(error).toHaveBeenCalledWith('[auth] Error: the DB is down');
    expect(reported()).toEqual([{ fn: 'auth', fingerprint: 'server:auth:google:Error' }]);
  });

  it('keeps no token of Google and no picture', async () => {
    await callback();
    expect(memory.accounts).toEqual([
      expect.objectContaining({
        provider_id: 'google',
        account_id: 'google-1',
        access_token: null,
        refresh_token: null,
        id_token: null,
        password: null,
      }),
    ]);
    expect(memory.users[0]['image']).toBeNull();
    expect(JSON.stringify(memory)).not.toContain('google-access-token');
    expect(JSON.stringify(memory)).not.toContain('google-refresh-token');
    expect(memory.sessions[0]['ip_address']).toBeNull();
  });

  it('joins the account of an address Google verified', async () => {
    await signIn();
    await callback();
    expect(memory.users).toHaveLength(1);
    expect(memory.accounts).toHaveLength(1);
  });

  it('never joins the account of an address Google didn’t verify', async () => {
    await signIn();
    googleProfile = { ...googleProfile, email_verified: false };
    const { headers, cookies } = await callback();
    expect(headers.get('location')).toMatch(
      /^https:\/\/chisper\.qvantor\.org\/auth\/done\?error=account_not_linked/
    );
    expect(sessionCookieOf(cookies)).toBeUndefined();
    expect(memory.accounts).toEqual([]);
    expect(memory.sessions).toHaveLength(1);
    expect(fingerprints()).toContain('server:auth:google:account_not_linked');
  });

  it('tells a refusal of the user as its code, and Error Tracking nothing', async () => {
    const { headers } = await callback({ error: 'access_denied' });
    expect(headers.get('location')).toMatch(/\/auth\/done\?error=access_denied/);
    expect(memory.sessions).toEqual([]);
    expect(reported()).toEqual([]);
  });

  it('takes no answer without the state of its start, its code told to Error Tracking', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { headers } = await call('GET', '/api/auth/callback/google?code=google-code&state=forged', {
      origin: null,
    });
    const code = new URL(headers.get('location') as string).searchParams.get('error');
    expect(code).toMatch(/^[a-z_]+$/);
    expect(memory.sessions).toEqual([]);
    expect(fingerprints()).toContain(`server:auth:google:${code}`);
  });
});

describe('/auth/done', () => {
  it('is a page without a script of its own in it, its policy as strict as it gets', async () => {
    const { status, headers, text } = await call('GET', '/auth/done?error=access_denied', { origin: null });
    expect(status).toBe(200);
    expect(headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(text).toContain('<script src="/auth/done.js"></script>');
    expect(text.match(/<script/g)).toHaveLength(1);
  });

  it('tells the synth the result alone on its channel, then closes', async () => {
    const { headers, text } = await call('GET', '/auth/done.js', { origin: null });
    expect(headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    const posted: unknown[] = [];
    const closed = jest.fn();
    const run = new Function('location', 'history', 'window', 'document', 'BroadcastChannel', text);
    for (const [search, result] of [
      ['', 'ok'],
      ['?error=access_denied', 'denied'],
      ['?error=account_not_linked', 'failed'],
    ]) {
      const element = { textContent: '' };
      run(
        { search, pathname: '/auth/done' },
        { replaceState: jest.fn() },
        { close: closed },
        { getElementById: () => element },
        class {
          constructor(readonly name: string) {}
          postMessage(message: unknown) {
            posted.push([this.name, message]);
          }
          close = jest.fn();
        }
      );
      expect(posted.pop()).toEqual(['chisper-auth', { type: 'chisper-auth', result }]);
    }
    expect(closed).toHaveBeenCalledTimes(3);
  });
});
