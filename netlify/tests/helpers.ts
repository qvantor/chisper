import { createHmac } from 'node:crypto';
import type { Context } from '@netlify/functions';
import { sha256 } from '../utils/http';

export const ID = '0b5c7c8e-4a52-4d7e-9b0e-1f2a3b4c5d6e';
export const OTHER_ID = '7d0f6c1a-2b3c-4d5e-8f90-a1b2c3d4e5f6';

// the work a function hands to `waitUntil` (purges of the cache): the runtime finishes it after the answer, `caller`
// awaits it (`settled`)
const pending: Promise<unknown>[] = [];

export const context = {
  ip: '1.2.3.4',
  waitUntil: (promise: Promise<unknown>) => {
    pending.push(promise);
  },
} as Context;

// specs set process.env.IP_HASH_SALT to IP_SALT, getIpHash(context) then returns IP_HASH
export const IP_SALT = 'salt';
export const IP_HASH = sha256(`${context.ip}:${IP_SALT}`);

// the work handed to `waitUntil` so far, over
export const settled = () => Promise.all(pending.splice(0));

export const request = (method: string, path: string, body?: unknown) =>
  new Request(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

// a request to a function's handler: its status, headers and JSON body (none when empty), once the work it handed to
// `waitUntil` is over
export const caller =
  (handler: (req: Request, context: Context) => Promise<Response>) =>
  async (method: string, path: string, body?: unknown) => {
    const response = await handler(request(method, path, body), context);
    await settled();
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
  };

// a request with the cookie of a session, signed by SESSION_SECRET as Better Auth signs it, from a page of `origin`;
// specs set process.env.BETTER_AUTH_SECRET to SESSION_SECRET and BETTER_AUTH_URL to SITE (signedIn does)
export const SITE = 'https://chisper.qvantor.org';
export const SESSION_SECRET = 'a-secret-of-the-tests-of-more-than-32-bytes';
export const SESSION_TOKEN = 't'.repeat(32);
export const USER_ID = '3f1e2d3c-4b5a-4968-8776-655443322110';
// the query of the user of a session (utils/session.ts), the hash of the token its value
export const SESSION_QUERY = /^SELECT user_id AS "userId" FROM sessions WHERE token/;

// the value of the cookie of a session as Better Auth signs its token, and the Cookie header of it
export const signedValue = (token: string, secret = SESSION_SECRET) =>
  `${token}.${createHmac('sha256', secret).update(token).digest('base64')}`;
export const sessionCookie = (token = SESSION_TOKEN, secret = SESSION_SECRET) =>
  `__Secure-chisper.session_token=${encodeURIComponent(signedValue(token, secret))}`;

export const signedIn = () => {
  process.env.BETTER_AUTH_SECRET = SESSION_SECRET;
  process.env.BETTER_AUTH_URL = SITE;
};

export const sessionRequest = (
  method: string,
  path: string,
  body?: unknown,
  origin: string | null = SITE
) => {
  const headers = new Headers({ cookie: sessionCookie() });
  if (origin) headers.set('origin', origin);
  return new Request(`${SITE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

export const SESSION_TOKEN_HASH = sha256(SESSION_TOKEN);
