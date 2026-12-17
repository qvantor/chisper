import { env } from './env';
import { reportError } from './report';

// the error codes of siteverify that are of our request, not of the visitor's token: our secret refused or missing, a
// request it can't read, its own failure (every check fails with them: Error Tracking, not the visitor alone, is told)
const OURS = ['missing-input-secret', 'invalid-input-secret', 'bad-request', 'internal-error'];

// the first of the error codes of an answer of siteverify that is ours (none: the visitor's, or none at all)
const ourTurnstileCode = (codes: unknown) =>
  Array.isArray(codes)
    ? codes.find((code): code is string => typeof code === 'string' && OURS.includes(code))
    : undefined;

// a check of Turnstile that failed by our fault (of `fn`: ours, or the one of a sign-in) in Error Tracking
const reportTurnstile = (cause: string, fn: string) =>
  void reportError(new Error(`Turnstile refused a check: ${cause}`), {
    fn,
    fingerprint: `server:turnstile:${cause}`,
  });

// a key of Turnstile's tests (its dummy secrets pass every token, of any host)
const isDummySecret = (secret: string) => /^[123]x0+AA$/.test(secret);

interface Options {
  // the hosts a widget of ours runs on: the token of another one is refused (not with the keys of Turnstile's tests:
  // theirs are of no host)
  hostnames?: string[];
  // the function that checks it, in Error Tracking
  fn?: string;
}

export const verifyTurnstile = async (
  token: string,
  ip: string,
  { hostnames, fn = 'turnstile' }: Options = {}
) => {
  const secret = env('TURNSTILE_SECRET');
  const body = new URLSearchParams({ secret, response: token, remoteip: ip });
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body,
  });
  if (!response.ok) {
    reportTurnstile(`http_${response.status}`, fn);
    return false;
  }
  const result = (await response.json()) as { success: boolean; 'error-codes'?: unknown; hostname?: unknown };
  if (!result.success) {
    const ours = ourTurnstileCode(result['error-codes']);
    if (ours) reportTurnstile(ours, fn);
    return false;
  }
  // a token of a host of no widget of ours: a host of ours Turnstile doesn't take is our fault too
  if (
    hostnames &&
    !isDummySecret(secret) &&
    !(typeof result.hostname === 'string' && hostnames.includes(result.hostname))
  ) {
    reportTurnstile('hostname_mismatch', fn);
    return false;
  }
  return true;
};
