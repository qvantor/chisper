import type { Config, Context } from '@netlify/functions';
import { z } from 'zod';
import { type Auth, AUTH_DONE_PATH as DONE, type Deleted, deletion, mailing } from '../utils/auth';
import { getAuth, hasGoogle } from '../utils/auth-instance';
import { AUTH_LIMITS, type CodeRefusal, emailKey, sendCounted, takeAttempt } from '../utils/auth-limits';
import { authOrigin, authOrigins, isOwnOrigin, SITE_ORIGINS } from '../utils/auth-origins';
import { clipTag, presetTag, purgeTags } from '../utils/cdn-cache';
import { db } from '../utils/db';
import { getIpHash, HttpError, readJson } from '../utils/http';
import { causeOf, redact, reportError } from '../utils/report';
import { hasSessionCookie, sessionTokenHash, setSessionTokenHash } from '../utils/session';
import { verifyTurnstile } from '../utils/turnstile';

// Accounts: what a page of the synth asks about them, given to Better Auth (utils/auth.ts) and its answers reshaped.
// A route of Better Auth that isn't here answers 404 (the sessions listed, a user updated, an account linked...), a
// request that writes comes from a page of ours (Origin) or answers 403, no answer is cached or shared (CORS), the
// token of a session goes in its cookie alone (never in a body), a code sent or checked takes a token of Turnstile
// before anything is counted, and our limits are counted before the handler.
// GET /api/me is the user of the session; /auth/google starts the sign-in with Google in the window the synth opened,
// /auth/done ends it there (it tells the synth on a BroadcastChannel and closes)

const BASE = '/api/auth';
// the routes of the function by their paths, but those of /auth/done
const ROUTES: Record<string, 'GET' | 'POST'> = {
  [`${BASE}/email-otp/send-verification-otp`]: 'POST',
  [`${BASE}/sign-in/email-otp`]: 'POST',
  [`${BASE}/sign-out`]: 'POST',
  [`${BASE}/delete-user`]: 'POST',
  [`${BASE}/callback/google`]: 'GET',
  '/api/me': 'GET',
  '/auth/google': 'GET',
};
const MAX_BODY_BYTES = 2048;

// every answer: of this browser alone, never kept by the CDN
const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

class AuthError extends HttpError {
  constructor(
    status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(status, message);
  }
}

// an answer of ours, with the cookies Better Auth set in its own
const answer = (body: unknown, status = 200, from?: Response, headers: Record<string, string> = {}) => {
  const out = new Headers({ ...PRIVATE, ...headers });
  if (body !== undefined) out.set('Content-Type', 'application/json');
  for (const cookie of from?.headers.getSetCookie() ?? []) out.append('Set-Cookie', cookie);
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: out });
};

const redirect = (location: string, from?: Response) => answer(undefined, 302, from, { Location: location });

// the request a route gives to Better Auth: the headers it needs alone (no address of the browser, no user agent)
const FORWARDED = ['cookie', 'origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'];

const toAuth = (
  auth: Auth,
  req: Request,
  path: string,
  {
    method,
    body,
    search = '',
    origin,
  }: { method: 'GET' | 'POST'; body?: unknown; search?: string; origin?: string }
) => {
  const headers = new Headers();
  for (const name of FORWARDED) {
    const value = req.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (origin) headers.set('origin', origin);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const url = new URL(`${BASE}${path}${search}`, req.url);
  return auth.handler(
    new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  );
};

// an error of Better Auth as it gave it: its code and its message
const authFailure = async (response: Response) => {
  const body = (await response.json().catch(() => null)) as { code?: unknown; message?: unknown } | null;
  const code = typeof body?.code === 'string' ? body.code : 'FAILED';
  const message = typeof body?.message === 'string' ? redact(body.message) : 'Failed';
  return answer({ code, message }, response.status, response);
};

// an answer of Better Auth that says nothing more than that it went: ours, with its cookies
const okOrFailure = (response: Response) =>
  response.ok ? answer({ ok: true }, 200, response) : authFailure(response);

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const sendSchema = z.object({ email });
const checkSchema = z.object({ email, otp: z.string().regex(/^\d{6}$/) });

const parse = <T,>(schema: z.ZodType<T>, body: unknown, code: string) => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AuthError(400, code, 'Invalid request');
  return parsed.data;
};

const tooManyRequests = () => new AuthError(429, 'TOO_MANY_REQUESTS', 'Too many requests');

const codeRefused = (refusal: CodeRefusal) => {
  switch (refusal.code) {
    case 'TOO_SOON':
      return new AuthError(429, 'TOO_SOON', 'Wait before asking for another code', {
        retryAfter: refusal.retryAfter,
      });
    case 'TOO_MANY_EMAILS':
      return new AuthError(429, 'TOO_MANY_EMAILS', 'Too many codes for this email');
    case 'TOO_MANY_REQUESTS':
      return tooManyRequests();
    case 'EMAILS_PAUSED':
      return new AuthError(429, 'EMAILS_PAUSED', 'Sign-in emails are paused until tomorrow');
  }
};

// The token of Turnstile of a request (x-captcha-response), of a widget on a site of ours: none answers 400
// MISSING_RESPONSE, one Turnstile refuses 403 VERIFICATION_FAILED (the codes the synth knows). Before any limit: a
// request counted before its check left its rows while siteverify answered, and one who knew an address held its codes
// back with tokens of nothing (TOO_SOON, then the codes of the day)
const checkCaptcha = async (req: Request, context: Context) => {
  const token = req.headers.get('x-captcha-response');
  if (!token) throw new AuthError(400, 'MISSING_RESPONSE', 'Missing CAPTCHA response');
  const hostnames = authOrigins().map((site) => new URL(site).hostname);
  if (!(await verifyTurnstile(token, context.ip, { hostnames, fn: 'auth' })))
    throw new AuthError(403, 'VERIFICATION_FAILED', 'Captcha verification failed');
};

// a code to an address: the same answer for an address of an account and a new one. Turnstile first, then the limits
// (the code counted under the locks of the address and the IP, let go before the email; taken back where it doesn't go
// out), then the email
const sendCode = async (auth: Auth, req: Request, context: Context) => {
  const { email } = parse(sendSchema, await readJson(req, MAX_BODY_BYTES), 'INVALID_EMAIL');
  await checkCaptcha(req, context);
  const counted = await sendCounted(emailKey(email), getIpHash(context), async () => {
    const mail = { sent: false };
    const response = await mailing.run(mail, () =>
      toAuth(auth, req, '/email-otp/send-verification-otp', {
        method: 'POST',
        body: { email, type: 'sign-in' },
      })
    );
    return { response, sent: mail.sent };
  });
  if (counted.refused) {
    if (counted.refused.code === 'EMAILS_PAUSED') {
      const text = `${AUTH_LIMITS.sendsTotalPerDay} codes went out in a day: no more until tomorrow`;
      console.warn(`[auth] ${text}`);
      void reportError(new Error(text), { fn: 'auth', fingerprint: 'server:auth:emails:paused' });
    }
    throw codeRefused(counted.refused);
  }
  const { sent, total } = counted;
  if (!sent.response.ok) return authFailure(sent.response);
  if (!sent.sent) throw new AuthError(502, 'EMAIL_NOT_SENT', 'The email was not sent');
  // the code that reaches the warning of the day (the ones at once that go past it tell nothing: rare)
  if (total + 1 === AUTH_LIMITS.sendsTotalWarning)
    void reportError(new Error(`${total + 1} of ${AUTH_LIMITS.sendsTotalPerDay} codes of the day went out`), {
      fn: 'auth',
      fingerprint: 'server:auth:emails:quota',
      level: 'warning',
    });
  return answer({ ok: true }, 200, sent.response);
};

// A sign-in ends the session of the cookie it replaces: Better Auth leaves it be, so a copy of that cookie signed in
// for its 30 days, through a sign-out after it (which deletes the new session alone). Where its deletion fails it
// throws, and the sign-in answers that without the cookie of its session (whose row no one has the token of)
const endReplaced = async (req: Request, response: Response) => {
  const replaced = sessionTokenHash(req);
  const set = setSessionTokenHash(response);
  if (replaced && set && replaced !== set) await db()`DELETE FROM sessions WHERE token = ${replaced}`;
};

// a code checked: its session in the cookie, nothing of it in the body. Only the address and the code go on (no name
// nor picture of the user's choosing). Turnstile first (as for a send: a check without its token spends no try of the
// code nor of the IP), then the limit, then the code
const checkCode = async (auth: Auth, req: Request, context: Context) => {
  const { email, otp } = parse(checkSchema, await readJson(req, MAX_BODY_BYTES), 'INVALID_OTP');
  await checkCaptcha(req, context);
  if (!(await takeAttempt('check', getIpHash(context), AUTH_LIMITS.checksPerHour))) throw tooManyRequests();
  const response = await toAuth(auth, req, '/sign-in/email-otp', { method: 'POST', body: { email, otp } });
  await endReplaced(req, response);
  return okOrFailure(response);
};

// signed out: the session's row deleted by us too (Better Auth answers 200 where its deletion failed: a copy of the
// cookie would sign in on), a failure of that an error without the cookie expired (the page stays signed in, tries
// again)
const signOut = async (auth: Auth, req: Request) => {
  const response = await toAuth(auth, req, '/sign-out', { method: 'POST', body: {} });
  if (!response.ok) return authFailure(response);
  const token = sessionTokenHash(req);
  if (token) await db()`DELETE FROM sessions WHERE token = ${token}`;
  return answer({ ok: true }, 200, response);
};

// the account deleted with its sessions, accounts, codes, presets and clips (one transaction: auth.ts), their links
// purged from the CDN after the answer; a sign-in older than a day answers SESSION_EXPIRED. Once the transaction is
// over the account is gone whatever Better Auth does after it (its session's row too). The ids of the presets and the
// clips go back to the synth (its keys of them are of no use any more, a clip of the track is saved no more)
const deleteAccount = async (auth: Auth, req: Request, context: Context) => {
  const held: { deleted?: Deleted } = {};
  const response = await deletion.run(held, () =>
    toAuth(auth, req, '/delete-user', { method: 'POST', body: {} })
  );
  const { deleted } = held;
  if (!deleted) return authFailure(response);
  const tags = [...deleted.presets.map(presetTag), ...deleted.clips.map(clipTag)];
  if (tags.length > 0) context.waitUntil(purgeTags(tags));
  return answer({ ok: true, presets: deleted.presets, clips: deleted.clips }, 200, response);
};

// a sign-in with Google that failed (not one the user canceled) in Error Tracking: the code of Better Auth or Google
// (a closed list of theirs) in its fingerprint, or `other`
const reportGoogle = (code: string) => {
  const cause = /^[A-Za-z0-9_]{1,40}$/.test(code) ? code.toLowerCase() : 'other';
  void reportError(new Error(`The sign-in with Google failed: ${cause}`), {
    fn: 'auth',
    fingerprint: `server:auth:google:${cause}`,
  });
};

// Google's answer: the session's cookie set, then the page that tells the synth (an error too, as its code)
const googleCallback = async (auth: Auth, req: Request) => {
  const response = await toAuth(auth, req, '/callback/google', {
    method: 'GET',
    search: new URL(req.url).search,
  });
  try {
    await endReplaced(req, response);
  } catch (error) {
    logError(error, `server:auth:google:${causeOf(error)}`);
    return redirect(`${DONE}?error=failed`);
  }
  const location = response.headers.get('location');
  const own = authOrigin();
  if (
    response.status >= 300 &&
    response.status < 400 &&
    location &&
    own &&
    new URL(location, own).origin === own
  ) {
    const error = new URL(location, own).searchParams.get('error');
    if (error && error !== 'access_denied') reportGoogle(error);
    return redirect(location, response);
  }
  reportGoogle(`answer_${response.status}`);
  return redirect(`${DONE}?error=failed`, response);
};

// The sign-in with Google, in the window the synth opened on a click: its state and PKCE kept by Better Auth (the
// DB and a cookie), then Google. Only on the site of its redirect: elsewhere (waveform.playtronica.com) the synth
// shows a link to that site in place of its button
const startGoogle = async (auth: Auth | null, req: Request, context: Context) => {
  const own = authOrigin();
  const { origin } = new URL(req.url);
  // a site of ours that isn't the one of the redirect: the synth there has no button (no error)
  if (SITE_ORIGINS.includes(origin) && origin !== own) return redirect(`${DONE}?error=unavailable`);
  if (!auth || !own || !hasGoogle()) {
    reportGoogle('unconfigured');
    return redirect(`${DONE}?error=unavailable`);
  }
  if (!(await takeAttempt('google', getIpHash(context), AUTH_LIMITS.googlePerHour)))
    return redirect(`${DONE}?error=too_many_requests`);
  const response = await toAuth(auth, req, '/sign-in/social', {
    method: 'POST',
    origin: own,
    body: {
      provider: 'google',
      callbackURL: `${own}${DONE}`,
      errorCallbackURL: `${own}${DONE}`,
      disableRedirect: true,
    },
  });
  const body = (await response.json().catch(() => null)) as { url?: unknown } | null;
  const url = typeof body?.url === 'string' ? body.url : '';
  if (!response.ok || !url.startsWith('https://accounts.google.com/')) {
    reportGoogle(response.ok ? 'start_url' : `start_${response.status}`);
    return redirect(`${DONE}?error=failed`);
  }
  return redirect(url, response);
};

// the user of the session (its renewal's cookie, once a day), or 401. A failure of Better Auth (the DB down a moment)
// is no answer of no session: it goes as it is, and the synth keeps its sign-in (a 401 makes it forget it)
const me = async (auth: Auth, req: Request) => {
  if (!hasSessionCookie(req)) throw new AuthError(401, 'UNAUTHORIZED', 'Not signed in');
  const response = await toAuth(auth, req, '/get-session', { method: 'GET' });
  if (!response.ok && response.status !== 401) return authFailure(response);
  const body = response.ok
    ? ((await response.json().catch(() => null)) as {
        user?: { email?: string; name?: string };
        session?: { method?: string };
      } | null)
    : null;
  if (!body?.user?.email) return answer({ code: 'UNAUTHORIZED', message: 'Not signed in' }, 401, response);
  return answer(
    {
      email: body.user.email,
      name: body.user.name || null,
      method: body.session?.method === 'google' ? 'google' : 'email',
    },
    200,
    response
  );
};

// The page Google's sign-in ends on, in its window: it tells the synth "signed in" or the code of an error, never
// more (a token stays in the cookie), and closes; a window it can't close (a tab of a phone) says where to go
const DONE_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Chisper</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-content: center; gap: 4px; padding: 24px;
        background: #ecf0f1; color: #2c3e50; text-align: center;
        font: 16px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
      a { color: #2c3e50; font-weight: 600; }
    </style>
  </head>
  <body>
    <p id="text">Signing in…</p>
    <p><a href="/">Back to Chisper</a></p>
    <script src="/auth/done.js"></script>
  </body>
</html>
`;

// the channel the synth listens on (AUTH_CHANNEL of the app's account/services/google-window.ts)
const AUTH_CHANNEL = 'chisper-auth';

const DONE_SCRIPT = `(() => {
  const error = new URLSearchParams(location.search).get('error');
  const result = !error ? 'ok' : error === 'access_denied' ? 'denied' : 'failed';
  try {
    const channel = new BroadcastChannel('${AUTH_CHANNEL}');
    channel.postMessage({ type: '${AUTH_CHANNEL}', result });
    channel.close();
  } catch {}
  history.replaceState(null, '', location.pathname);
  window.close();
  document.getElementById('text').textContent =
    result === 'ok'
      ? 'You are signed in. Go back to Chisper.'
      : result === 'denied'
        ? 'Google sign-in canceled. Go back to Chisper.'
        : 'Google sign-in didn’t work. Go back to Chisper and try again.';
})();
`;

const page = (body: string, type: string) =>
  new Response(body, {
    headers: {
      ...PRIVATE,
      'Content-Type': `${type}; charset=utf-8`,
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    },
  });

// an error of ours in the log, nothing of an address or a code in it, and in Error Tracking
const logError = (error: unknown, fingerprint: string) => {
  console.error(
    `[auth] ${redact(error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error')}`
  );
  void reportError(error, { fn: 'auth', fingerprint });
};

// a thrown error: ours as it says, another one a 500 that logs nothing of an address or a code
const errorAnswer = (error: unknown) => {
  if (error instanceof AuthError)
    return answer({ code: error.code, message: error.message, ...error.extra }, error.status);
  if (error instanceof HttpError)
    return answer({ code: 'INVALID_REQUEST', message: error.message }, error.status);
  logError(error, `server:auth:${causeOf(error)}`);
  return answer({ code: 'FAILED', message: 'Internal error' }, 500);
};

export default async (req: Request, context: Context) => {
  try {
    const path = new URL(req.url).pathname.replace(/(.)\/+$/, '$1');
    if (path === DONE || path === `${DONE}.js`) {
      if (req.method !== 'GET') throw new AuthError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      return path === DONE ? page(DONE_PAGE, 'text/html') : page(DONE_SCRIPT, 'text/javascript');
    }
    const method = ROUTES[path];
    if (!method) throw new AuthError(404, 'NOT_FOUND', 'Not found');
    if (req.method !== method) throw new AuthError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    if (method === 'POST' && !isOwnOrigin(req)) throw new AuthError(403, 'INVALID_ORIGIN', 'Forbidden');
    const auth = getAuth();
    // a navigation of the window of Google ends on the page that closes it, whatever happens
    if (path === '/auth/google') return await startGoogle(auth, req, context);
    if (!auth) {
      if (path === `${BASE}/callback/google`) return redirect(`${DONE}?error=unavailable`);
      throw new AuthError(503, 'UNAVAILABLE', 'Accounts are not available here');
    }
    switch (path) {
      case '/api/me':
        return await me(auth, req);
      case `${BASE}/email-otp/send-verification-otp`:
        return await sendCode(auth, req, context);
      case `${BASE}/sign-in/email-otp`:
        return await checkCode(auth, req, context);
      case `${BASE}/sign-out`:
        return await signOut(auth, req);
      case `${BASE}/delete-user`:
        return await deleteAccount(auth, req, context);
      case `${BASE}/callback/google`:
        return await googleCallback(auth, req);
      default:
        throw new AuthError(404, 'NOT_FOUND', 'Not found');
    }
  } catch (error) {
    return errorAnswer(error);
  }
};

// literals alone: Netlify reads the config without running the module (a name or a template there fails the deploy)
export const config: Config = {
  path: ['/api/auth/*', '/api/me', '/auth/google', '/auth/done', '/auth/done.js'],
};
