import { createHmac, timingSafeEqual } from 'node:crypto';
import { isOwnOrigin } from './auth-origins';
import { db } from './db';
import { HttpError, sha256 } from './http';

// The cookies of Better Auth (auth.ts), the session's among them: over HTTPS (`__Secure-`), of the host that set them
// (no Domain), sent with the requests of the API alone (every function that reads a session is under /api). At
// Path=/ (`__Host-`) the browser sent the session with every request of the site, those Netlify passes to other
// services with their cookies too (/stave/* to PostHog, /files/* to the buckets). Better Auth names it
// `<prefix>.session_token`
export const SESSION_COOKIE_PREFIX = '__Secure-chisper';
export const SESSION_COOKIE_PATH = '/api';
const SESSION_COOKIE = `${SESSION_COOKIE_PREFIX}.session_token`;

const cookieOf = (req: Request, name: string) => {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(at + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
};

// the token of a signed value of the cookie (`<token>.<base64 of its HMAC-SHA256 by the secret>`, as Better Auth
// signs it), none when the signature isn't the secret's
export const signedToken = (value: string, secret: string) => {
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const token = value.slice(0, dot);
  const signature = Buffer.from(value.slice(dot + 1), 'base64');
  const expected = createHmac('sha256', secret).update(token).digest();
  return signature.length === expected.length && timingSafeEqual(signature, expected) ? token : null;
};

export const hasSessionCookie = (req: Request) => cookieOf(req, SESSION_COOKIE) !== null;

// the token of a value of the cookie as the DB keeps it, its hash (auth-adapter.ts): none where the value isn't signed
// by the secret (or where accounts aren't configured: a deploy preview)
const tokenHashOf = (value: string | null) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  const token = value && secret ? signedToken(value, secret) : null;
  return token ? sha256(token) : null;
};

// the token of the session of a request, as the DB keeps it
export const sessionTokenHash = (req: Request) => tokenHashOf(cookieOf(req, SESSION_COOKIE));

// the token of the session whose cookie an answer sets (a sign-in), as the DB keeps it: none where it sets none, or
// expires it
export const setSessionTokenHash = (response: Response) => {
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0];
    const at = pair.indexOf('=');
    if (at < 0 || pair.slice(0, at).trim() !== SESSION_COOKIE) continue;
    try {
      return tokenHashOf(decodeURIComponent(pair.slice(at + 1).trim()));
    } catch {
      return null;
    }
  }
  return null;
};

// the user of the session of the cookie of a request, while it lasts (looked up by the hash of its token, as Better
// Auth stores it; never renewed here)
const userOfSession = async (req: Request) => {
  const token = sessionTokenHash(req);
  if (!token) return null;
  const [row] = await db()<{ userId: string }[]>`
    SELECT user_id AS "userId" FROM sessions WHERE token = ${token} AND expires_at > now()`;
  return row?.userId ?? null;
};

// The user of the session of a request that writes something (a preset, a clip saved): none without a session (or
// where accounts aren't configured: a deploy preview). A cookie sent from a page of another site is refused (403): a
// write on behalf of a session comes from ours. Handlers the CDN keeps never call it
export const sessionUserId = async (req: Request): Promise<string | null> => {
  if (!hasSessionCookie(req) || !process.env.BETTER_AUTH_SECRET) return null;
  if (!isOwnOrigin(req)) throw new HttpError(403, 'Forbidden');
  return await userOfSession(req);
};

// The user of the session of a request that reads what is its own (a private preset, Mine): a GET of a page of ours
// sends no Origin, so a request a page of another site sent (an Origin not ours, or Sec-Fetch-Site cross-site: a link
// followed) is read as one without a session. Its answer is never one the CDN keeps (`Cache-Control: private`)
export const readSessionUserId = async (req: Request): Promise<string | null> => {
  if (!hasSessionCookie(req) || !process.env.BETTER_AUTH_SECRET) return null;
  if (req.headers.get('origin') !== null && !isOwnOrigin(req)) return null;
  if (req.headers.get('sec-fetch-site') === 'cross-site') return null;
  return await userOfSession(req);
};

// a request about what is an account's alone without a session
export const signInError = (what: string) => new HttpError(401, `Sign in to ${what}`);

// the session of a request that writes something is of the owner of a row (none: of no one)
export const isOwnerSession = async (req: Request, ownerId: string | null) =>
  ownerId !== null && (await sessionUserId(req)) === ownerId;

// a row opens for the request: a public one for anyone, a private one for the session of its owner alone (looked up
// only then)
export const opensFor = async (req: Request, row: { private: boolean; ownerId: string | null }) =>
  !row.private || (await readSessionUserId(req)) === row.ownerId;

// the headers of an answer of the session of its request: neither the CDN nor the browser keeps it
export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };
