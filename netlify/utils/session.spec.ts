import { SESSION_SECRET as SECRET, sessionCookie, signedValue as sign } from '../tests/helpers';
import { sha256 } from './http';
import {
  hasSessionCookie,
  readSessionUserId,
  sessionUserId,
  setSessionTokenHash,
  signedToken,
} from './session';

const mockQueries: { text: string; values: unknown[] }[] = [];
let mockRows: unknown[] = [];
jest.mock('./db', () => ({
  db:
    () =>
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      mockQueries.push({ text: strings.join('$').replace(/\s+/g, ' ').trim(), values });
      return Promise.resolve(mockRows);
    },
}));

const requestWith = (cookie: string | null, origin: string | null = 'https://chisper.qvantor.org') => {
  const headers = new Headers();
  if (cookie !== null) headers.set('cookie', cookie);
  if (origin) headers.set('origin', origin);
  return new Request('https://chisper.qvantor.org/api/presets', { method: 'POST', headers });
};

beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = SECRET;
  process.env.BETTER_AUTH_URL = 'https://chisper.qvantor.org';
  mockQueries.length = 0;
  mockRows = [];
});

afterEach(() => {
  delete process.env.BETTER_AUTH_SECRET;
  delete process.env.BETTER_AUTH_URL;
});

describe('signedToken', () => {
  it('is the token of a value signed by the secret', () => {
    expect(signedToken(sign('abc'), SECRET)).toBe('abc');
  });

  it.each([
    ['another secret', sign('abc', 'other')],
    ['no signature', 'abc'],
    ['an empty token', '.xyz'],
    ['a cut signature', sign('abc').slice(0, -4)],
  ])('is none of %s', (_, value) => {
    expect(signedToken(value, SECRET)).toBeNull();
  });
});

describe('sessionUserId', () => {
  const cookie = `other=1; ${sessionCookie('abc')}`;

  it('is the user of the session of the hash of the token, while it lasts', async () => {
    mockRows = [{ userId: 'u1' }];
    expect(await sessionUserId(requestWith(cookie))).toBe('u1');
    expect(mockQueries).toEqual([
      {
        text: 'SELECT user_id AS "userId" FROM sessions WHERE token = $ AND expires_at > now()',
        values: [sha256('abc')],
      },
    ]);
  });

  it('is none of a session that is gone', async () => {
    expect(await sessionUserId(requestWith(cookie))).toBeNull();
  });

  it('is none without the cookie, without accounts or of a cookie not signed by the secret, asking nothing', async () => {
    expect(await sessionUserId(requestWith(null))).toBeNull();
    expect(await sessionUserId(requestWith(sessionCookie('abc', 'other')))).toBeNull();
    delete process.env.BETTER_AUTH_SECRET;
    expect(await sessionUserId(requestWith(cookie))).toBeNull();
    expect(mockQueries).toEqual([]);
  });

  it.each([null, 'https://evil.example', 'http://chisper.qvantor.org'])(
    'refuses the cookie from a page of another site (%s) with 403',
    async (origin) => {
      await expect(sessionUserId(requestWith(cookie, origin))).rejects.toMatchObject({ status: 403 });
      expect(mockQueries).toEqual([]);
    }
  );

  it('takes the cookie from the other site of the synth', async () => {
    mockRows = [{ userId: 'u1' }];
    expect(await sessionUserId(requestWith(cookie, 'https://waveform.playtronica.com'))).toBe('u1');
  });

  it('knows a request with the cookie', () => {
    expect(hasSessionCookie(requestWith(cookie))).toBe(true);
    expect(hasSessionCookie(requestWith('__Secure-chisper.session_data=1'))).toBe(false);
  });
});

describe('readSessionUserId', () => {
  const cookie = sessionCookie('abc');
  const reading = (headers: Record<string, string>) =>
    new Request('https://chisper.qvantor.org/api/presets/mine', { headers: { cookie, ...headers } });

  it('is the user of the session of a GET of a page of ours, which sends no Origin', async () => {
    mockRows = [{ userId: 'u1' }];
    expect(await readSessionUserId(reading({}))).toBe('u1');
    expect(await readSessionUserId(reading({ 'sec-fetch-site': 'same-origin' }))).toBe('u1');
    expect(await readSessionUserId(reading({ origin: 'https://chisper.qvantor.org' }))).toBe('u1');
    expect(mockQueries[0].values).toEqual([sha256('abc')]);
  });

  it.each<Record<string, string>>([{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }])(
    'reads a request a page of another site sent (%o) as one without a session, asking nothing',
    async (headers) => {
      mockRows = [{ userId: 'u1' }];
      expect(await readSessionUserId(reading(headers))).toBeNull();
      expect(mockQueries).toEqual([]);
    }
  );

  it('is none without the cookie or without accounts', async () => {
    expect(await readSessionUserId(new Request('https://chisper.qvantor.org/api/presets/mine'))).toBeNull();
    delete process.env.BETTER_AUTH_SECRET;
    expect(await readSessionUserId(reading({}))).toBeNull();
    expect(mockQueries).toEqual([]);
  });
});

describe('setSessionTokenHash', () => {
  const answerSetting = (...cookies: string[]) => {
    const headers = new Headers();
    for (const cookie of cookies) headers.append('Set-Cookie', cookie);
    return new Response(null, { headers });
  };
  const ATTRIBUTES = 'Max-Age=2592000; Path=/api; HttpOnly; Secure; SameSite=Lax';

  it('is the hash of the token of the session whose cookie an answer sets', () => {
    const response = answerSetting(
      `__Secure-chisper.state=x; ${ATTRIBUTES}`,
      `${sessionCookie('abc')}; ${ATTRIBUTES}`
    );
    expect(setSessionTokenHash(response)).toBe(sha256('abc'));
  });

  it('is none where the answer sets no session, expires it or sets one of another secret', () => {
    expect(setSessionTokenHash(answerSetting())).toBeNull();
    expect(
      setSessionTokenHash(answerSetting('__Secure-chisper.session_token=; Max-Age=0; Path=/api'))
    ).toBeNull();
    expect(setSessionTokenHash(answerSetting(`${sessionCookie('abc', 'other')}; ${ATTRIBUTES}`))).toBeNull();
    delete process.env.BETTER_AUTH_SECRET;
    expect(setSessionTokenHash(answerSetting(`${sessionCookie('abc')}; ${ATTRIBUTES}`))).toBeNull();
  });
});
