import { captureApiError } from '../../common/services/analytics';

// The requests of an account (netlify/functions/auth.mts): the session is in its cookie alone (HttpOnly), nothing of
// it in a body. An answer with an error has the code of the server, a request with no answer NETWORK

export type SignInMethod = 'email' | 'google';

export interface AccountUser {
  email: string;
  // Google's (none of an email sign-in)
  name: string | null;
  method: SignInMethod;
}

export class AccountError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null,
    // TOO_SOON: the seconds before another code
    readonly retryAfter: number | null = null
  ) {
    super(status === null ? 'No answer' : `The server answered ${status} ${code}`);
    this.name = 'AccountError';
  }
}

// what the user is told and nothing is wrong (a wrong code, a limit, the check of Turnstile, no session, no
// connection): not reported. The others (an email that didn't go out, the codes of the day all gone: EMAILS_PAUSED,
// a 500) are, by their route and status, with the code of the server
const TOLD = new Set([
  'NETWORK',
  'INVALID_EMAIL',
  'INVALID_OTP',
  'OTP_EXPIRED',
  'TOO_MANY_ATTEMPTS',
  'TOO_SOON',
  'TOO_MANY_EMAILS',
  'TOO_MANY_REQUESTS',
  'VERIFICATION_FAILED',
  'MISSING_RESPONSE',
  'SESSION_EXPIRED',
  'UNAUTHORIZED',
]);

interface Init {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

// JSON in and out (never the address nor the code in a report)
const call = async <T>(path: string, { method = 'GET', body, headers }: Init = {}) => {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new AccountError('NETWORK', null);
  }
  const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return answer as T;
  const code = typeof answer['code'] === 'string' ? answer['code'] : 'FAILED';
  const retryAfter = typeof answer['retryAfter'] === 'number' ? answer['retryAfter'] : null;
  const error = new AccountError(code, response.status, retryAfter);
  if (!TOLD.has(code)) captureApiError(path, method, response.status, code);
  throw error;
};

// the user of the session; none without one (401)
export const getMe = async () => {
  try {
    return await call<AccountUser>('/api/me');
  } catch (error) {
    if (error instanceof AccountError && error.status === 401) return null;
    throw error;
  }
};

// a code to the address, with a token of Turnstile (single use)
export const sendCode = (email: string, captchaToken: string) =>
  call<{ ok: true }>('/api/auth/email-otp/send-verification-otp', {
    method: 'POST',
    body: { email },
    headers: { 'x-captcha-response': captchaToken },
  });

// the code checked, behind a token of Turnstile: the cookie of the session set
export const verifyCode = (email: string, otp: string, captchaToken: string) =>
  call<{ ok: true }>('/api/auth/sign-in/email-otp', {
    method: 'POST',
    body: { email, otp },
    headers: { 'x-captcha-response': captchaToken },
  });

export const signOut = () => call<{ ok: true }>('/api/auth/sign-out', { method: 'POST', body: {} });

// the account deleted with what it saved: the ids of its presets and its clips
export const deleteAccount = () =>
  call<{ ok: true; presets: string[]; clips: string[] }>('/api/auth/delete-user', {
    method: 'POST',
    body: {},
  });
